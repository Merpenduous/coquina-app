// Port of coquina_flutter lib/importer/recipe_importer.dart, impl.dart and page_has_recipe.dart (Kotlin
// RecipeImporter.kt, Impl.kt): the import contracts, JsoupRecipeParser (JSON-LD, then microdata, then the heuristic)
// and WebRecipeImporter (one GET, mapped to ImportError, never throws).
//
// The fetch is the platform's `fetch` (React Native's on the phone). Accepted differences from OkHttp, all in what
// happens around a page rather than in how it is read: redirects are followed by the platform (final URL from
// `response.url`), the body is read whole and then measured against the 5 MB cap (a Content-Length over the cap is
// refused before reading), and a network failure the platform does not describe is reported as "offline".
import { kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinTrim, KotlinChar, JavaRegex, trimEndChars } from '../kotlin/strings';
import type { RecipeDraft } from '../parse/parsing';
import { JavaCharsets, type JavaCharset } from './charsets';
import { HeuristicExtractor } from './heuristic';
import { HttpUrl } from './httpUrl';
import { JsonLdExtractor } from './jsonLd';
import { J, Jsoup, type JDocument } from './jsoup';
import { MicrodataExtractor } from './microdata';
import { TextUtils } from './textUtils';
import { attempt, CancellationError, hasBody, Work, type Extracted } from './work';

/** Which parts of a recipe the page gave us. The check screen names the missing ones plainly. */
export type RecipePart = 'TITLE' | 'INGREDIENTS' | 'STEPS' | 'PHOTO' | 'TIMES' | 'SERVINGS';
/** How the recipe was found on the page, best first. */
export type ParseMethod = 'JSON_LD' | 'MICRODATA' | 'HEURISTIC';

/** contracts RecipeDraft with the fields an import carries (the paste splitter has none of them). */
export interface ImportedDraft extends RecipeDraft {
  readonly sourceUrl: string | null;
  readonly sourceName: string | null;
  readonly photo: string | null;
  readonly tags: readonly string[];
}

export interface ParsedRecipe {
  readonly draft: ImportedDraft;
  readonly method: ParseMethod;
  /** In Kotlin's order: title, ingredients, steps, photo, times, servings. */
  readonly missing: readonly RecipePart[];
  /** Ingredient lines carry their section, e.g. "For the glaze", in parallel with draft.ingredients (null = none). */
  readonly ingredientSections: readonly (string | null)[];
  readonly stepSections: readonly (string | null)[];
}

export type ImportError = 'INVALID_URL' | 'NO_NETWORK' | 'TIMEOUT' | 'NOT_FOUND' | 'BLOCKED' | 'TOO_LARGE' | 'NO_RECIPE' | 'UNKNOWN';

/** Kotlin `ImportError.message`: why a link could not be imported, in plain English. */
export const IMPORT_ERROR_MESSAGES: Readonly<Record<ImportError, string>> = {
  INVALID_URL: "That doesn't look like a web link. Check it and try again.",
  NO_NETWORK: "You're offline. Connect and try again, or write it in by hand.",
  TIMEOUT: 'The site took too long to answer. Try again in a moment.',
  NOT_FOUND: "That page wasn't found. The link may be old.",
  BLOCKED: "That page needs a login or subscription, so we can't read it.",
  TOO_LARGE: 'That page is too big to read.',
  NO_RECIPE: "We couldn't find a recipe on that page. You can paste it in instead.",
  UNKNOWN: 'Something went wrong reading that page.',
};

export type ImportResult =
  | { readonly kind: 'success'; readonly parsed: ParsedRecipe; readonly finalUrl: string }
  | { readonly kind: 'failure'; readonly error: ImportError; readonly detail: string | null };

const failure = (error: ImportError, detail: string | null = null): ImportResult => ({ kind: 'failure', error, detail });

export interface RecipeHtmlParser {
  /** Null when the page has no recognisable recipe. */
  parse(html: string, pageUrl: string): ParsedRecipe | null;
}

// ------------------------------------------------------------------------------------------------ JsoupRecipeParser

function fillFrom(e: Extracted, other: Extracted | null): Extracted {
  if (other === null) return e;
  return {
    ...e,
    title: e.title === '' ? other.title : e.title,
    description: e.description === '' ? other.description : e.description,
    image: e.image ?? other.image,
    prepMinutes: e.prepMinutes ?? other.prepMinutes,
    cookMinutes: e.cookMinutes ?? other.cookMinutes,
    totalMinutes: e.totalMinutes ?? other.totalMinutes,
    servings: e.servings ?? other.servings,
    yieldText: e.yieldText ?? other.yieldText,
    tags: e.tags.length === 0 ? other.tags : e.tags,
    publisherName: e.publisherName ?? other.publisherName,
  };
}

const padTo = (xs: readonly (string | null)[], n: number): (string | null)[] =>
  xs.length === n ? [...xs] : Array.from({ length: n }, (_, i) => (i < xs.length ? xs[i]! : null));

function build(e: Extracted, method: ParseMethod, doc: JDocument, pageUrl: string): ParsedRecipe {
  const title = e.title !== '' ? e.title : TextUtils.clean(HeuristicExtractor.meta(doc, 'og:title') ?? J.title(doc));
  const image = e.image ?? TextUtils.resolveUrl(HeuristicExtractor.meta(doc, 'og:image'), pageUrl);
  const siteName = HeuristicExtractor.meta(doc, 'og:site_name');
  const cleanedSite = siteName === null ? null : TextUtils.clean(siteName);
  const sourceName = (cleanedSite !== null && cleanedSite !== '' ? cleanedSite : null) ?? e.publisherName ?? TextUtils.hostName(pageUrl);
  const draft: ImportedDraft = {
    title,
    description: e.description,
    servings: e.servings,
    yieldText: e.yieldText,
    prepMinutes: e.prepMinutes,
    cookMinutes: e.cookMinutes,
    totalMinutes: e.totalMinutes,
    ingredients: e.ingredients,
    steps: e.steps,
    sourceUrl: kotlinIsBlank(pageUrl) ? null : pageUrl,
    sourceName,
    photo: image,
    tags: e.tags,
  };
  const missing: RecipePart[] = [];
  if (kotlinIsBlank(draft.title)) missing.push('TITLE');
  if (draft.ingredients.length === 0) missing.push('INGREDIENTS');
  if (draft.steps.length === 0) missing.push('STEPS');
  if (draft.photo === null) missing.push('PHOTO');
  if (draft.prepMinutes === null && draft.cookMinutes === null && draft.totalMinutes === null) missing.push('TIMES');
  if (draft.servings === null && draft.yieldText === null) missing.push('SERVINGS');
  return {
    draft,
    method,
    missing,
    ingredientSections: padTo(e.ingredientSections, e.ingredients.length),
    stepSections: padTo(e.stepSections, e.steps.length),
  };
}

const PAYWALL_PHRASES = [
  'subscribe to continue', 'subscribe to read', 'sign in to read', 'sign in to continue',
  'log in to continue', 'log in to read', 'create a free account to continue',
  'this content is for subscribers', 'subscribers only', 'already a subscriber',
];

export const JsoupRecipeParser: RecipeHtmlParser & {
  parseDocument(doc: JDocument, pageUrl: string, work?: Work): ParsedRecipe | null;
  looksBlocked(doc: JDocument): boolean;
} = {
  parse(html: string, pageUrl: string): ParsedRecipe | null {
    return JsoupRecipeParser.parseDocument(Jsoup.parse(html, pageUrl), pageUrl);
  },

  parseDocument(doc: JDocument, pageUrl: string, work?: Work): ParsedRecipe | null {
    const w = work ?? new Work();
    const jsonLd = attempt(() => JsonLdExtractor.extract(doc, pageUrl, w));
    if (jsonLd !== null && hasBody(jsonLd)) return build(jsonLd, 'JSON_LD', doc, pageUrl);

    const micro = attempt(() => MicrodataExtractor.extract(doc, pageUrl, w));
    if (micro !== null && hasBody(micro)) return build(fillFrom(micro, jsonLd), 'MICRODATA', doc, pageUrl);

    const h = attempt(() => HeuristicExtractor.extract(doc, pageUrl, w));
    if (h !== null) {
      // The page's <title> is a guess; a structured name, when there is one, is the real title.
      const title = jsonLd !== null && jsonLd.title !== '' ? jsonLd.title : h.title;
      return build(fillFrom({ ...h, title }, jsonLd), 'HEURISTIC', doc, pageUrl);
    }

    // A JSON-LD recipe with a name but no body is still better than nothing: the check screen names what's missing.
    if (jsonLd !== null && jsonLd.title !== '') return build(jsonLd, 'JSON_LD', doc, pageUrl);
    return null;
  },

  /** A login wall or paywall rather than a page without a recipe. */
  looksBlocked(doc: JDocument): boolean {
    if (J.select(doc, 'input[type=password]').length > 0) return true;
    const body = J.body(doc);
    if (body === null) return false;
    const text = kotlinLowercase(J.text(body));
    return PAYWALL_PHRASES.some((p) => text.includes(p));
  },
};

/** Todd's change (1.0.17): does a page carry schema.org Recipe data? Uses the importer's own readers. Never throws. */
export function pageHasRecipe(html: string, pageUrl = ''): boolean {
  try {
    const doc = Jsoup.parse(html, pageUrl);
    if (JsonLdExtractor.extract(doc, pageUrl) !== null) return true;
    return MicrodataExtractor.extract(doc, pageUrl) !== null;
  } catch {
    return false;
  }
}

/** Pulls the first http(s) URL out of shared text ("Check this out! https://... via Chrome"). */
export const SharedText = {
  firstUrl(text: string | null | undefined): string | null {
    if (text === null || text === undefined) return null;
    const m = new RegExp(`[hH][tT][tT][pP][sS]?://[^${JavaRegex.whitespaceChars}<>"']+`).exec(text);
    return m === null ? null : trimEndChars(m[0], '.,);!?');
  },
};

// ------------------------------------------------------------------------------------------------ MediaType

const TOKEN = "[a-zA-Z0-9\\-!#$%&'*+.^_`{|}~]+";
const TYPE_SUBTYPE = new RegExp(`^(${TOKEN})/(${TOKEN})`);
const PARAMETER = new RegExp(`;${JavaRegex.whitespace}*(?:(${TOKEN})=(?:(${TOKEN})|"([^"]*)"))?`, 'y');

/** OkHttp `MediaType`: the parts of a Content-Type the importer reads. */
export class MediaType {
  private constructor(
    private readonly text: string,
    readonly type: string,
    readonly subtype: string,
    private readonly params: readonly string[],
  ) {}

  /** Kotlin `String.toMediaTypeOrNull()`. */
  static parse(text: string): MediaType | null {
    const ts = TYPE_SUBTYPE.exec(text);
    if (ts === null) return null;
    const params: string[] = [];
    let s = ts[0].length;
    while (s < text.length) {
      PARAMETER.lastIndex = s;
      const p = PARAMETER.exec(text);
      if (p === null) return null;
      const name = p[1];
      if (name !== undefined) {
        const token = p[2];
        let value: string;
        if (token === undefined) value = p[3]!;
        else if (token.startsWith("'") && token.endsWith("'") && token.length > 2) value = token.substring(1, token.length - 1);
        else value = token;
        params.push(name, value);
      }
      s = PARAMETER.lastIndex;
    }
    return new MediaType(text, ts[1]!.toLowerCase(), ts[2]!.toLowerCase(), params);
  }

  parameter(name: string): string | null {
    for (let i = 0; i < this.params.length; i += 2) if (kotlinEqualsIgnoreCase(this.params[i]!, name)) return this.params[i + 1]!;
    return null;
  }

  /** OkHttp `MediaType.charset()`: the named charset, or null when it is missing or unknown. */
  charset(): JavaCharset | null {
    return JavaCharsets.forName(this.parameter('charset'));
  }

  toString(): string {
    return this.text;
  }
}

// ------------------------------------------------------------------------------------------------ WebRecipeImporter

/** What the importer needs from one GET: the platform `fetch` by default, a fake in tests. */
export interface PageFetch {
  (url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<{
    readonly url: string;
    readonly status: number;
    readonly headers: { get(name: string): string | null };
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
}

export class ImportTimeoutError extends Error {
  constructor() {
    super('timeout');
    this.name = 'TimeoutException';
  }
}

const CHARSET_META = new RegExp(`<meta[^>]+charset${JavaRegex.whitespace}*=${JavaRegex.whitespace}*["']?([A-Za-z0-9_\\-:.]+)`, 'i');
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HOST_PORT = /^[^/]+:\d+/;

function isHtmlLike(type: string, subtype: string): boolean {
  const t = kotlinLowercase(type);
  const s = kotlinLowercase(subtype);
  return s.includes('html') || (t === 'text' && s === 'plain') || (t === 'application' && s === 'xml') || (t === 'text' && s === 'xml');
}

function sniffCharset(bytes: Uint8Array): JavaCharset | null {
  const head = JavaCharsets.decode(bytes.length > 4096 ? bytes.subarray(0, 4096) : bytes, 'iso-8859-1');
  const m = CHARSET_META.exec(head);
  return m === null ? null : JavaCharsets.forName(m[1]!);
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function failureFor(e: unknown): ImportResult {
  const detail = messageOf(e);
  if (e instanceof ImportTimeoutError) return failure('TIMEOUT', detail);
  const m = detail.toLowerCase();
  if (m.includes('timed out') || m.includes('timeout')) return failure('TIMEOUT', detail);
  // React Native's fetch rejects every transport failure with TypeError('Network request failed').
  if (
    e instanceof TypeError ||
    m.includes('network request failed') ||
    m.includes('failed host lookup') ||
    m.includes('refused') ||
    m.includes('unreachable') ||
    m.includes('no route') ||
    m.includes('enotfound') ||
    m.includes('econnrefused')
  ) {
    return failure('NO_NETWORK', detail);
  }
  return failure('UNKNOWN', detail);
}

export class WebRecipeImporter {
  /** 5 MB: real recipe pages are 100 KB to 2 MB; anything bigger is not a recipe page. */
  static readonly maxBytes = 5 * 1024 * 1024;
  static readonly userAgent =
    'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  /** Kotlin's 20 s call timeout. */
  static readonly callTimeoutMillis = 20_000;

  private readonly fetcher: PageFetch;
  private readonly parser: RecipeHtmlParser;
  private readonly timeoutMillis: number;

  constructor(o: { fetch?: PageFetch; parser?: RecipeHtmlParser; timeoutMillis?: number } = {}) {
    this.fetcher = o.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.parser = o.parser ?? JsoupRecipeParser;
    this.timeoutMillis = o.timeoutMillis ?? WebRecipeImporter.callTimeoutMillis;
  }

  /** Trim, add https:// when there is no scheme, accept only http(s) with a real-looking host. */
  static normalise(input: string): HttpUrl | null {
    const trimmed = kotlinTrim(input);
    if (trimmed === '') return null;
    for (let i = 0; i < trimmed.length; i++) if (KotlinChar.isWhitespace(trimmed.charCodeAt(i))) return null;
    let withScheme: string;
    if (trimmed.startsWith('//')) withScheme = `https:${trimmed}`;
    else if (SCHEME.test(trimmed) && !HOST_PORT.test(trimmed)) withScheme = trimmed;
    else withScheme = `https://${trimmed}`;
    const url = HttpUrl.parse(withScheme);
    if (url === null) return null;
    if (url.scheme !== 'http' && url.scheme !== 'https') return null;
    const host = url.host;
    return host.includes('.') || host === 'localhost' || host.includes(':') ? url : null;
  }

  /** isCancelled stands in for the coroutine job: parsing checks it now and then and stops with a CancellationError,
   * which is thrown rather than reported. Never throws otherwise. */
  async import(url: string, isCancelled?: () => boolean): Promise<ImportResult> {
    const target = WebRecipeImporter.normalise(url);
    if (target === null) return failure('INVALID_URL');
    try {
      return await this.fetchAndParse(
        target,
        new Work({
          check: () => {
            if (isCancelled?.()) throw new CancellationError();
          },
        }),
      );
    } catch (e) {
      if (e instanceof CancellationError) throw e;
      return failureFor(e);
    }
  }

  /** Todd's change (1.0.17): the in-app browser hands over the page it already shows. Never throws. */
  importHtml(html: string, pageUrl: string): ImportResult {
    try {
      return this.parsePage(html, pageUrl, new Work());
    } catch (e) {
      return failureFor(e);
    }
  }

  private async fetchAndParse(url: HttpUrl, work: Work): Promise<ImportResult> {
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, this.timeoutMillis);
    try {
      let response;
      try {
        response = await this.fetcher(url.toString(), {
          headers: {
            'User-Agent': WebRecipeImporter.userAgent,
            Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
            'Accept-Language': 'en-US,en;q=0.8',
          },
          signal: abort.signal,
        });
      } catch (e) {
        if (timedOut) throw new ImportTimeoutError();
        throw e;
      }
      const code = response.status;
      const discard = (): void => abort.abort();
      if (code === 404 || code === 410) {
        discard();
        return failure('NOT_FOUND', `HTTP ${code}`);
      }
      if (code === 401 || code === 402 || code === 403 || code === 451) {
        discard();
        return failure('BLOCKED', `HTTP ${code}`);
      }
      if (code < 200 || code > 299) {
        discard();
        return failure('UNKNOWN', `HTTP ${code}`);
      }
      const header = response.headers.get('content-type');
      const contentType = header === null ? null : MediaType.parse(header);
      if (contentType !== null && !isHtmlLike(contentType.type, contentType.subtype)) {
        discard();
        return failure('NO_RECIPE', `Not a web page (${contentType.toString()})`);
      }
      const length = Number(response.headers.get('content-length') ?? NaN);
      if (Number.isFinite(length) && length > WebRecipeImporter.maxBytes) {
        discard();
        return failure('TOO_LARGE');
      }
      let buffer: ArrayBuffer;
      try {
        buffer = await response.arrayBuffer();
      } catch (e) {
        if (timedOut) throw new ImportTimeoutError();
        throw e;
      }
      const bytes = new Uint8Array(buffer);
      if (bytes.length > WebRecipeImporter.maxBytes) return failure('TOO_LARGE');
      const charset = contentType?.charset() ?? sniffCharset(bytes) ?? 'utf-8';
      const html = JavaCharsets.decode(bytes, charset);
      const finalUrl = HttpUrl.parse(response.url)?.toString() ?? url.toString();
      return this.parsePage(html, finalUrl, work);
    } finally {
      clearTimeout(timer);
    }
  }

  private parsePage(html: string, finalUrl: string, work: Work): ImportResult {
    const doc = Jsoup.parse(html, finalUrl);
    const parsed = this.parser === JsoupRecipeParser ? JsoupRecipeParser.parseDocument(doc, finalUrl, work) : this.parser.parse(html, finalUrl);
    if (parsed === null) return failure(JsoupRecipeParser.looksBlocked(doc) ? 'BLOCKED' : 'NO_RECIPE');
    return { kind: 'success', parsed: { ...parsed, draft: { ...parsed.draft, sourceUrl: finalUrl } }, finalUrl };
  }
}

/** The editor's extras for a parsed page (draftToRecipe's second argument). */
export const importExtras = (p: ParsedRecipe) => ({
  sourceUrl: p.draft.sourceUrl,
  sourceName: p.draft.sourceName,
  photo: p.draft.photo,
  tags: p.draft.tags,
  ingredientSections: p.ingredientSections,
  stepSections: p.stepSections,
});

