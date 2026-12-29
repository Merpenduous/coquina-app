// A recipe from a Facebook, TikTok or Instagram post. Todd (2026-12-29): "similar to how you can paste a webpage and
// pull that in, you should be able to share a facebook or tiktok or instagram to pull the recipe in".
//
// A post is not a recipe page: there is no recipe data in it, only the words its creator typed under the video (the
// caption), and often not even that (the recipe is spoken). So this file does three small things and nothing clever:
//
//   1. keeps the words shared along with the link (SocialPosts.shared): when an app hands over the caption, it is used;
//   2. reads a caption the site itself shows to anyone who is not signed in (SocialPostReader). Checked live on
//      2026-12-29, one request each, as the phone makes it:
//        TikTok     the public video page carries the caption and the creator's name. Read.
//        Instagram  the post page is an empty shell without signing in, and Meta's oEmbed (no token needed since June
//                   2026) returns the embed code only: no caption, no name. Nothing to read, so nothing is asked.
//        Facebook   the page refuses a plain request (HTTP 400) and oEmbed returns the embed code only. Nothing asked.
//      A site that refuses, wants a login, or changes its page is taken at its word: no retry, no second way in;
//   3. turns a caption into a draft for the check screen (SocialPosts.draft) by MOVING its lines: a line is an
//      ingredient or a step only when the caption wrote it. Nothing is added, guessed or reworded; a caption with no
//      written recipe gives no draft, and the screen says so.
//
// No AI is used: an import costs nothing and uses none of the AI allowance.
import { kotlinTrim } from '../kotlin/strings';
import { PasteSplitter, type RecipeDraft } from '../parse/parsing';
import { SharedText, WebRecipeImporter, type PageFetch } from './webImporter';

export type SocialSite = 'tiktok' | 'instagram' | 'facebook';

export const SOCIAL_SITE_NAMES: Readonly<Record<SocialSite, string>> = { tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook' };

const HOSTS: readonly (readonly [RegExp, SocialSite])[] = [
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)instagram\.com$/, 'instagram'],
  [/^instagr\.am$/, 'instagram'],
  [/(^|\.)facebook\.com$/, 'facebook'],
  [/^fb\.watch$/, 'facebook'],
  [/^fb\.com$/, 'facebook'],
];

/** What a share handed over: the link, and the words that came with it (null when there were none worth keeping). */
export interface SharedPost {
  readonly url: string;
  readonly site: SocialSite;
  readonly caption: string | null;
}

/** The creator, as the site names them. */
export interface PostCreator {
  /** "@budgetbytes" (with the @), or null. */
  readonly handle: string | null;
  /** "Budget Bytes", or null. */
  readonly name: string | null;
}

/** A caption read into a draft. */
export interface CaptionDraft {
  readonly draft: RecipeDraft;
  /** The post, kept as the recipe's source link. */
  readonly sourceUrl: string;
  /** "Budget Bytes (@budgetbytes) on TikTok": the creator kept as the source's name. */
  readonly sourceName: string;
}

export type CaptionResult =
  | { readonly kind: 'recipe'; readonly recipe: CaptionDraft; readonly recipeLink: string | null }
  /** The caption has no written recipe (it is spoken in the video, or the caption only points elsewhere). */
  | { readonly kind: 'noRecipe'; readonly recipeLink: string | null };

const hostOf = (url: string): string | null => WebRecipeImporter.normalise(url)?.host.toLowerCase() ?? null;

const URL_RX = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const HASHTAG_RX = /(^|\s)#[\p{L}\p{N}_]+/gu;
/** Leading decoration on a caption line: bullets, dashes, emoji and the like (never a digit, letter or fraction). */
const LEAD_RX = /^[^\p{L}\p{N}½⅓⅔¼¾⅛⅜⅝⅞(]+/u;
const QUANTITY_RX = /^(?:\d+(?:[.,/]\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞])/;
const ING_HEAD = /^(?:ingredients?|what you(?:'|’)?ll need|what you need|you(?:'|’)?ll need|you will need|shopping list)$/i;
const STEP_HEAD = /^(?:method|instructions?|directions?|steps?|how to make it|how to|preparation|to make|recipe)$/i;
/** The same headings written inside a one-paragraph caption: "Ingredients: ... Method: ...". */
const INLINE_HEAD = /\b(ingredients?|what you(?:'|’)?ll need|you(?:'|’)?ll need|method|instructions?|directions?|steps|how to make it|preparation)\s*[:：]/gi;

const headingOf = (line: string): 'ingredients' | 'steps' | null => {
  const t = kotlinTrim(line.replace(/[:：\-–—]+$/, '')).replace(/\*+/g, '');
  if (t.length > 24) return null;
  return ING_HEAD.test(t) ? 'ingredients' : STEP_HEAD.test(t) ? 'steps' : null;
};

/** One caption line without its bullet, emoji or hashtags; '' when nothing is left. */
function tidyLine(line: string): string {
  return kotlinTrim(line.replace(HASHTAG_RX, '$1').replace(LEAD_RX, '').replace(/\s+/g, ' '));
}

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u)
    .map((s) => kotlinTrim(s))
    .filter((s) => s !== '');

const listItems = (text: string): string[] =>
  text
    .split(/\s*[,;•·|]\s*|\s+[-–—]\s+/)
    .map((s) => kotlinTrim(s.replace(/[.]$/, '')))
    .filter((s) => s !== '');

/** A one-paragraph caption with headings inside it, as lines under those headings; otherwise the caption as it is. */
function unfold(caption: string): string {
  if (caption.includes('\n') && caption.split('\n').filter((l) => kotlinTrim(l) !== '').length > 2) return caption;
  const marks = [...caption.matchAll(INLINE_HEAD)];
  if (marks.length === 0) return caption;
  const out: string[] = [kotlinTrim(caption.substring(0, marks[0]!.index))];
  marks.forEach((m, i) => {
    const word = m[1]!.toLowerCase();
    const body = kotlinTrim(caption.substring(m.index + m[0].length, marks[i + 1]?.index ?? caption.length));
    const ingredients = ING_HEAD.test(word);
    out.push(ingredients ? 'Ingredients' : 'Method');
    out.push(...(ingredients ? listItems(body) : sentences(body)));
  });
  return out.filter((l) => l !== '').join('\n');
}

export const SocialPosts = {
  /** Which of the three a link belongs to; null for any other site (the ordinary web import reads those). */
  siteOf(url: string | null | undefined): SocialSite | null {
    if (url === null || url === undefined) return null;
    const host = hostOf(url);
    if (host === null) return null;
    for (const [rx, site] of HOSTS) if (rx.test(host)) return site;
    return null;
  },

  /**
   * What was shared or pasted: the first link, when it is a post on one of the three, and the words around it. The
   * words count as a caption only when there is something to them (a line of its own, or a few words); "Check this
   * out!" beside a link is not a caption.
   */
  shared(text: string | null | undefined): SharedPost | null {
    const url = SharedText.firstUrl(text);
    const site = SocialPosts.siteOf(url);
    if (url === null || site === null || text === null || text === undefined) return null;
    const rest = kotlinTrim(text.replace(url, ' '));
    const worth = rest.length >= 40 || rest.split('\n').filter((l) => kotlinTrim(l) !== '').length >= 3;
    return { url, site, caption: worth ? rest : null };
  },

  /** The creator's handle when the link itself carries it (tiktok.com/@name/video/1, facebook.com/name/videos/1,
   * instagram.com/name/reel/x); null when it does not (a short link, instagram.com/reel/x). Nothing is looked up. */
  creatorFromUrl(url: string): PostCreator | null {
    const site = SocialPosts.siteOf(url);
    const path = WebRecipeImporter.normalise(url)?.toString().replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0] ?? '';
    const parts = path.split('/').filter((p) => p !== '');
    let handle: string | null = null;
    if (site === 'tiktok' && parts[0]?.startsWith('@')) handle = parts[0].substring(1);
    else if ((site === 'instagram' || site === 'facebook') && parts.length >= 3 && /^(p|reel|reels|tv|posts|videos)$/.test(parts[1]!)) handle = parts[0]!;
    if (handle === null || !/^[A-Za-z0-9._-]{2,60}$/.test(handle) || /^(share|watch|reel|reels|p|tv|groups|story\.php|permalink\.php)$/.test(handle)) return null;
    return { handle: `@${handle}`, name: null };
  },

  /** "Budget Bytes (@budgetbytes) on TikTok"; "TikTok" alone when the creator is not known. */
  sourceName(site: SocialSite, creator: PostCreator | null): string {
    const on = SOCIAL_SITE_NAMES[site];
    const handle = creator?.handle != null && kotlinTrim(creator.handle) !== '' ? `@${kotlinTrim(creator.handle).replace(/^@+/, '')}` : null;
    const name = creator?.name != null && kotlinTrim(creator.name) !== '' ? kotlinTrim(creator.name) : null;
    if (name !== null && handle !== null && name.toLowerCase() !== handle.substring(1).toLowerCase()) return `${name} (${handle}) on ${on}`;
    if (handle !== null) return `${handle} on ${on}`;
    if (name !== null) return `${name} on ${on}`;
    return on;
  },

  /** A recipe page the caption points to ("Full recipe: https://..."): the first link that is not one of the three. */
  recipeLink(caption: string): string | null {
    for (const m of caption.matchAll(URL_RX)) {
      const raw = m[0].replace(/[.,);!?]+$/, '');
      const url = /^https?:/i.test(raw) ? raw : `https://${raw}`;
      if (hostOf(url) !== null && SocialPosts.siteOf(url) === null) return url;
    }
    return null;
  },

  /**
   * A caption as a draft recipe, or 'noRecipe' when it has none written out.
   *
   * It counts as written when the caption has an "Ingredients" heading with lines under it, or at least two lines that
   * start with an amount ("2 cups flour"). Then:
   *   title        the caption's first line, when it is a short line of its own before the recipe; else "Recipe from
   *                (the creator)", which is a label, not a guess at the dish
   *   ingredients  the lines under the ingredients heading (or, with no headings, the lines that start with an amount)
   *   steps        the lines under a method heading (or, with no headings, the sentences after the last ingredient)
   * Each is the caption's own words with its bullet, emoji and hashtags taken off. Nothing else is filled in: no
   * amounts, no times, no servings.
   */
  draft(caption: string, post: { url: string; site: SocialSite; creator?: PostCreator | null }): CaptionResult {
    const recipeLink = SocialPosts.recipeLink(caption);
    const words = caption.replace(URL_RX, ' ');
    const lines = unfold(words)
      .split('\n')
      .map((raw) => ({ heading: headingOf(tidyLine(raw)), text: tidyLine(raw) }))
      .filter((l) => l.text !== '');

    const firstHead = lines.findIndex((l) => l.heading !== null);
    const hasIngredientHead = lines.some((l) => l.heading === 'ingredients');
    const isAmount = (t: string): boolean => QUANTITY_RX.test(t) && t.length < 100;
    const intro: string[] = [];
    const ingredients: string[] = [];
    const steps: string[] = [];

    if (hasIngredientHead) {
      let mode: 'intro' | 'ingredients' | 'steps' = 'intro';
      for (const l of lines) {
        if (l.heading !== null) mode = l.heading;
        else if (mode === 'intro') intro.push(l.text);
        else if (mode === 'ingredients') ingredients.push(l.text);
        else steps.push(l.text);
      }
    } else {
      const first = lines.findIndex((l) => l.heading === null && isAmount(l.text));
      let last = -1;
      lines.forEach((l, i) => {
        if (l.heading === null && isAmount(l.text)) last = i;
      });
      lines.forEach((l, i) => {
        if (l.heading !== null) return;
        if (first < 0 || i < Math.min(first, firstHead < 0 ? first : firstHead)) intro.push(l.text);
        else if (isAmount(l.text)) ingredients.push(l.text);
        // Words between two amount lines belong to the list ("salt and pepper"); after the list they are the method.
        else if (i < last) ingredients.push(l.text);
        else steps.push(l.text);
      });
    }

    const written = hasIngredientHead ? ingredients.length >= 1 : ingredients.filter(isAmount).length >= 2;
    if (!written) return { kind: 'noRecipe', recipeLink };

    const sourceName = SocialPosts.sourceName(post.site, post.creator ?? null);
    const head = intro[0];
    const title = head !== undefined && head.length <= 80 && !isAmount(head) ? head.replace(/[.!:–—-]+$/, '').trim() : '';
    const clean = (xs: readonly string[]): string[] => PasteSplitter.splitLines(xs.join('\n'));
    return {
      kind: 'recipe',
      recipeLink,
      recipe: {
        sourceUrl: post.url,
        sourceName,
        draft: {
          title: title !== '' ? title : `Recipe from ${sourceName.replace(/ on (TikTok|Instagram|Facebook)$/, '')}`,
          // The rest of what the creator said before the recipe, kept as written.
          description: intro.slice(title !== '' ? 1 : 0).join(' '),
          servings: null,
          yieldText: null,
          prepMinutes: null,
          cookMinutes: null,
          totalMinutes: null,
          ingredients: clean(ingredients),
          steps: clean(steps),
        },
      },
    };
  },
};

// ------------------------------------------------------------------------------------------------ reading a post

/** Why a post's caption could not be read from the site. */
export type PostUnreadable =
  /** The site gives a post's words only to someone signed in (Instagram, Facebook): nothing was asked for. */
  | 'SIGN_IN_ONLY'
  /** The site answered no (a login wall, "forbidden", or a page without the post's data). Taken at its word. */
  | 'REFUSED'
  /** Private, removed, or not there. */
  | 'GONE'
  | 'NO_NETWORK'
  | 'TIMEOUT'
  | 'UNKNOWN';

export type PostRead =
  | { readonly kind: 'caption'; readonly caption: string; readonly creator: PostCreator; readonly url: string }
  | { readonly kind: 'unreadable'; readonly why: PostUnreadable };

const unreadable = (why: PostUnreadable): PostRead => ({ kind: 'unreadable', why });

const TIKTOK_DATA = /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/;

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && kotlinTrim(v) !== '' ? v : null);

/** The caption and creator in a public TikTok video page, as TikTok itself puts them there for its own page. */
export function readTikTokPage(html: string, pageUrl: string): PostRead {
  const m = TIKTOK_DATA.exec(html);
  if (m === null) return unreadable('REFUSED');
  let data: unknown;
  try {
    data = JSON.parse(m[1]!);
  } catch {
    return unreadable('REFUSED');
  }
  const scope = obj(obj(data)?.['__DEFAULT_SCOPE__']);
  const detail = obj(scope?.['webapp.reflow.video.detail']) ?? obj(scope?.['webapp.video-detail']);
  if (detail === null) return unreadable('REFUSED');
  // TikTok's own status for the video: anything but 0 is private, removed, or kept for signed-in viewers.
  if (typeof detail['statusCode'] === 'number' && detail['statusCode'] !== 0) return unreadable('GONE');
  const item = obj(obj(detail['itemInfo'])?.['itemStruct']);
  if (item === null) return unreadable('GONE');
  const author = obj(item['author']);
  return {
    kind: 'caption',
    caption: str(item['desc']) ?? '',
    creator: { handle: str(author?.['uniqueId']), name: str(author?.['nickname']) },
    url: pageUrl.split(/[?#]/)[0]!,
  };
}

export class SocialPostReader {
  /** A video page is about 200 KB; anything far bigger is not one. */
  static readonly maxBytes = 3 * 1024 * 1024;

  private readonly fetcher: PageFetch;
  private readonly timeoutMillis: number;

  constructor(o: { fetch?: PageFetch; timeoutMillis?: number } = {}) {
    this.fetcher = o.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.timeoutMillis = o.timeoutMillis ?? WebRecipeImporter.callTimeoutMillis;
  }

  /** Whether the site shows a post's words to someone who is not signed in. Only then is anything asked of it. */
  static readable(site: SocialSite): boolean {
    return site === 'tiktok';
  }

  /** One request for the post's public page, never more, and none at all where the site gives nothing. Never throws. */
  async read(url: string, site: SocialSite): Promise<PostRead> {
    if (!SocialPostReader.readable(site)) return unreadable('SIGN_IN_ONLY');
    const target = WebRecipeImporter.normalise(url);
    if (target === null) return unreadable('GONE');
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, this.timeoutMillis);
    try {
      const response = await this.fetcher(target.toString(), {
        headers: { 'User-Agent': WebRecipeImporter.userAgent, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-US,en;q=0.8' },
        signal: abort.signal,
      });
      const code = response.status;
      if (code === 404 || code === 410) return unreadable('GONE');
      if (code < 200 || code > 299) return unreadable(code === 401 || code === 403 || code === 451 || code === 400 || code === 429 ? 'REFUSED' : 'UNKNOWN');
      // A short link (vm.tiktok.com) that led off the site, or to its front page, is not a post.
      if (SocialPosts.siteOf(response.url) !== site) return unreadable('GONE');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > SocialPostReader.maxBytes) return unreadable('UNKNOWN');
      return readTikTokPage(new TextDecoder('utf-8').decode(bytes), response.url);
    } catch (e) {
      if (timedOut) return unreadable('TIMEOUT');
      const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
      if (m.includes('timed out') || m.includes('timeout')) return unreadable('TIMEOUT');
      return unreadable(e instanceof TypeError || m.includes('network') ? 'NO_NETWORK' : 'UNKNOWN');
    } finally {
      clearTimeout(timer);
    }
  }
}

/** What the screen says when a post gave no recipe, in plain words. */
export const SocialPostWords = {
  unreadable(site: SocialSite, why: PostUnreadable): string {
    const on = SOCIAL_SITE_NAMES[site];
    switch (why) {
      case 'SIGN_IN_ONLY':
        return `${on} only shows a post's words to someone signed in to ${on}, so Coquina can't read this one.`;
      case 'REFUSED':
        return `${on} wouldn't show this post to Coquina.`;
      case 'GONE':
        return "That post is private, was removed, or the link isn't a post.";
      case 'NO_NETWORK':
        return "You're offline. Connect and try again.";
      case 'TIMEOUT':
        return `${on} took too long to answer. Try again in a moment.`;
      case 'UNKNOWN':
        return `Something went wrong reading that post.`;
    }
  },
  /** The caption was read, and it has no recipe written in it. */
  noRecipe: (site: SocialSite): string =>
    `This post's caption has no written recipe. On ${SOCIAL_SITE_NAMES[site]} the recipe is often only spoken or shown in the video.`,
  /** What to do instead. */
  instead: (site: SocialSite): string =>
    `If the recipe is written under the post, copy it in ${SOCIAL_SITE_NAMES[site]} and paste it here. If it is only on screen, take a screenshot and use a photo.`,
  fromCaption: (sourceName: string): string =>
    `From ${sourceName}. We only moved the caption's own lines into ingredients and steps; check them against the post.`,
};

// ------------------------------------------------------------------------------------------------ the whole import

/** How a post import ended: a draft for the check screen, or plain words for why there is none. */
export type PostOutcome =
  | { readonly kind: 'recipe'; readonly recipe: CaptionDraft; readonly note: string; readonly recipeLink: string | null }
  | { readonly kind: 'none'; readonly site: SocialSite; readonly message: string; readonly instead: string; readonly recipeLink: string | null };

/**
 * One post, start to finish: the site is asked once where it shows a post to anyone (TikTok); the caption it gives is
 * tried first, then the words that were shared with the link. The first with a written recipe becomes the draft.
 * Never throws.
 */
export async function importPost(post: SharedPost, reader: { read(url: string, site: SocialSite): Promise<PostRead> } = new SocialPostReader()): Promise<PostOutcome> {
  const read = await reader.read(post.url, post.site);
  const url = read.kind === 'caption' ? read.url : post.url;
  const fromPage = read.kind === 'caption' ? read.creator : null;
  const creator = fromPage !== null && (fromPage.handle !== null || fromPage.name !== null) ? fromPage : SocialPosts.creatorFromUrl(url);
  const captions = [read.kind === 'caption' ? read.caption : null, post.caption].filter((c): c is string => c !== null && kotlinTrim(c) !== '');
  let recipeLink: string | null = null;
  for (const caption of captions) {
    const r = SocialPosts.draft(caption, { url, site: post.site, creator });
    recipeLink = recipeLink ?? r.recipeLink;
    if (r.kind === 'recipe') return { kind: 'recipe', recipe: r.recipe, note: SocialPostWords.fromCaption(r.recipe.sourceName), recipeLink };
  }
  // No caption at all, and the site would not give one: say why. A caption with no recipe in it: say that.
  const message = captions.length === 0 && read.kind === 'unreadable' ? SocialPostWords.unreadable(post.site, read.why) : SocialPostWords.noRecipe(post.site);
  return { kind: 'none', site: post.site, message, instead: SocialPostWords.instead(post.site), recipeLink };
}
