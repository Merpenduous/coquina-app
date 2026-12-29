// Facebook, TikTok and Instagram posts (Todd 2026-12-29): which links are posts, the caption kept with a shared link,
// a caption read into a draft WITHOUT anything added to it, a caption with no recipe saying so, and the one site page
// that is read (TikTok's) against a cut-down copy of what it serves. The captions are made up, in the shapes real ones
// take; no creator's words are copied here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { shareArrivalOf } from '../../src/importer/shareInbox';
import { importPost, readTikTokPage, SocialPostReader, SocialPosts, type PostRead, type SocialSite } from '../../src/importer/socialPost';
import type { PageFetch } from '../../src/importer/webImporter';

const TIKTOK = 'https://www.tiktok.com/@weeknightpan/video/7300000000000000001';
const INSTA = 'https://www.instagram.com/reel/Cabc123xyz/';
const FACEBOOK = 'https://www.facebook.com/weeknightpan/videos/1614251518827491/';

const LISTED = `One pan lemon chicken 🍋 so easy!

Ingredients:
- 2 lbs chicken thighs
- 1 lemon, sliced
- 3 cloves garlic
- salt and pepper

Method:
1. Heat the oven to 425.
2. Toss everything in a pan.
3. Roast 35 minutes until golden.

#chicken #onepan #dinner`;

const BARE = `Garlic butter noodles
8 oz spaghetti
4 tbsp butter
6 cloves garlic, minced
½ cup parmesan
Boil the pasta. Melt the butter with the garlic. Toss it all together with the cheese.
#pasta #fyp`;

const ONE_LINE = 'Crispy smashed potatoes 🥔 Ingredients: 1 lb baby potatoes, 2 tbsp olive oil, flaky salt. Method: Boil until tender. Smash flat. Roast at 450 until crisp. #potatoes';

const SPOKEN = 'you NEED to try this 😍 full recipe in the video #dinner #easyrecipe #fyp';
const LINKED = 'The coziest soup of the season 🍲 Full recipe: https://weeknightpan.example.com/recipes/cozy-soup #soup';

test('which links are posts on the three sites, and which are ordinary pages', () => {
  const sites: [string, SocialSite | null][] = [
    [TIKTOK, 'tiktok'],
    ['https://vm.tiktok.com/ZMabc123/', 'tiktok'],
    ['https://m.tiktok.com/v/7300000000000000001', 'tiktok'],
    [INSTA, 'instagram'],
    ['instagram.com/p/Cabc123xyz', 'instagram'],
    ['https://instagr.am/p/Cabc123xyz/', 'instagram'],
    [FACEBOOK, 'facebook'],
    ['https://m.facebook.com/story.php?story_fbid=1&id=2', 'facebook'],
    ['https://fb.watch/abc123/', 'facebook'],
    ['https://www.allrecipes.com/recipe/1/waffles/', null],
    ['https://nottiktok.com/@a/video/1', null],
    ['https://tiktok.com.evil.example/@a/video/1', null],
    ['not a link', null],
  ];
  for (const [url, site] of sites) expect(SocialPosts.siteOf(url), url).toBe(site);
});

test('a share keeps the words that came with the link as the caption', () => {
  const post = SocialPosts.shared(`${LISTED}\n${INSTA}`);
  expect(post).toMatchObject({ url: INSTA, site: 'instagram' });
  expect(post!.caption).toContain('2 lbs chicken thighs');
  expect(post!.caption).not.toContain('instagram.com');
});

test('a few words beside the link are not a caption, and another site is not a post', () => {
  expect(SocialPosts.shared(`Check this out! ${TIKTOK}`)).toEqual({ url: TIKTOK, site: 'tiktok', caption: null });
  expect(SocialPosts.shared(TIKTOK)).toEqual({ url: TIKTOK, site: 'tiktok', caption: null });
  expect(SocialPosts.shared('Dinner https://www.allrecipes.com/recipe/1/')).toBeNull();
  expect(SocialPosts.shared(null)).toBeNull();
});

test("iPhone: the share sheet's text is handed over with a post's link, link first; other links go alone as before", () => {
  expect(shareArrivalOf({ url: INSTA, text: LISTED, files: [] }).link).toBe(`${INSTA}\n${LISTED}`);
  expect(SocialPosts.shared(shareArrivalOf({ url: INSTA, text: LINKED, files: [] }).link)!.url).toBe(INSTA);
  expect(shareArrivalOf({ url: 'https://www.allrecipes.com/recipe/1/', text: 'Waffles', files: [] }).link).toBe('https://www.allrecipes.com/recipe/1/');
});

test('a caption with headings becomes a draft made only of its own lines', () => {
  const r = SocialPosts.draft(LISTED, { url: TIKTOK, site: 'tiktok', creator: { handle: 'weeknightpan', name: 'Weeknight Pan' } });
  expect(r.kind).toBe('recipe');
  if (r.kind !== 'recipe') return;
  expect(r.recipe.draft.title).toBe('One pan lemon chicken 🍋 so easy');
  expect(r.recipe.draft.ingredients).toEqual(['2 lbs chicken thighs', '1 lemon, sliced', '3 cloves garlic', 'salt and pepper']);
  expect(r.recipe.draft.steps).toEqual(['Heat the oven to 425.', 'Toss everything in a pan.', 'Roast 35 minutes until golden.']);
  expect(r.recipe.sourceUrl).toBe(TIKTOK);
  expect(r.recipe.sourceName).toBe('Weeknight Pan (@weeknightpan) on TikTok');
  // Nothing the caption did not say.
  expect(r.recipe.draft).toMatchObject({ servings: null, yieldText: null, prepMinutes: null, cookMinutes: null, totalMinutes: null });
});

test('a caption with no headings: the lines that start with an amount are the ingredients, what follows is the method', () => {
  const r = SocialPosts.draft(BARE, { url: INSTA, site: 'instagram' });
  expect(r.kind).toBe('recipe');
  if (r.kind !== 'recipe') return;
  expect(r.recipe.draft.title).toBe('Garlic butter noodles');
  expect(r.recipe.draft.ingredients).toEqual(['8 oz spaghetti', '4 tbsp butter', '6 cloves garlic, minced', '½ cup parmesan']);
  expect(r.recipe.draft.steps).toEqual(['Boil the pasta. Melt the butter with the garlic. Toss it all together with the cheese.']);
  expect(r.recipe.sourceName).toBe('Instagram');
  expect(r.recipe.draft.title).not.toContain('#');
});

test('a one-paragraph caption with "Ingredients:" and "Method:" inside it is split at those words', () => {
  const r = SocialPosts.draft(ONE_LINE, { url: FACEBOOK, site: 'facebook', creator: SocialPosts.creatorFromUrl(FACEBOOK) });
  expect(r.kind).toBe('recipe');
  if (r.kind !== 'recipe') return;
  expect(r.recipe.draft.title).toBe('Crispy smashed potatoes 🥔');
  expect(r.recipe.draft.ingredients).toEqual(['1 lb baby potatoes', '2 tbsp olive oil', 'flaky salt']);
  expect(r.recipe.draft.steps).toEqual(['Boil until tender.', 'Smash flat.', 'Roast at 450 until crisp.']);
  expect(r.recipe.sourceName).toBe('@weeknightpan on Facebook');
});

test('every ingredient and step of a draft is text the caption holds: nothing is invented', () => {
  for (const caption of [LISTED, BARE, ONE_LINE]) {
    const r = SocialPosts.draft(caption, { url: TIKTOK, site: 'tiktok' });
    if (r.kind !== 'recipe') throw new Error('expected a recipe');
    for (const line of [...r.recipe.draft.ingredients, ...r.recipe.draft.steps]) expect(caption, line).toContain(line);
  }
});

test('a caption with no written recipe gives no draft, and a recipe page it links to is offered', () => {
  expect(SocialPosts.draft(SPOKEN, { url: TIKTOK, site: 'tiktok' })).toEqual({ kind: 'noRecipe', recipeLink: null });
  expect(SocialPosts.draft(LINKED, { url: TIKTOK, site: 'tiktok' })).toEqual({ kind: 'noRecipe', recipeLink: 'https://weeknightpan.example.com/recipes/cozy-soup' });
  expect(SocialPosts.draft('', { url: TIKTOK, site: 'tiktok' }).kind).toBe('noRecipe');
  // A link to another post, or to the creator's profile, is not a recipe page.
  expect(SocialPosts.recipeLink('more at https://www.instagram.com/weeknightpan and www.weeknightpan.example.com/soup.')).toBe('https://www.weeknightpan.example.com/soup');
});

test("the creator's handle is read from the link when the link carries it", () => {
  expect(SocialPosts.creatorFromUrl(TIKTOK)).toEqual({ handle: '@weeknightpan', name: null });
  expect(SocialPosts.creatorFromUrl(FACEBOOK)).toEqual({ handle: '@weeknightpan', name: null });
  expect(SocialPosts.creatorFromUrl('https://www.instagram.com/weeknightpan/reel/Cabc123xyz/')).toEqual({ handle: '@weeknightpan', name: null });
  expect(SocialPosts.creatorFromUrl(INSTA)).toBeNull();
  expect(SocialPosts.creatorFromUrl('https://vm.tiktok.com/ZMabc123/')).toBeNull();
  expect(SocialPosts.sourceName('tiktok', { handle: 'pan', name: 'pan' })).toBe('@pan on TikTok');
});

// ------------------------------------------------------------------------------------------------ reading TikTok

const tiktokPage = (detail: unknown): string =>
  `<html><head><title>TikTok - Make Your Day</title></head><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.app-context': {}, 'webapp.reflow.video.detail': detail } })}</script></body></html>`;
const item = (desc: string) => ({ statusCode: 0, itemInfo: { itemStruct: { id: '7300000000000000001', desc, author: { uniqueId: 'weeknightpan', nickname: 'Weeknight Pan' } } } });

test("TikTok's public page: the caption and creator are read from the data the page carries", () => {
  expect(readTikTokPage(tiktokPage(item(LISTED)), `${TIKTOK}?is_from_webapp=1`)).toEqual({
    kind: 'caption',
    caption: LISTED,
    creator: { handle: 'weeknightpan', name: 'Weeknight Pan' },
    url: TIKTOK,
  });
});

test('a TikTok page without the post (a login wall, a changed page, a private video) is taken at its word', () => {
  expect(readTikTokPage('<html><body><input type="password"></body></html>', TIKTOK)).toEqual({ kind: 'unreadable', why: 'REFUSED' });
  expect(readTikTokPage(tiktokPage({ statusCode: 10222, statusMsg: 'private' }), TIKTOK)).toEqual({ kind: 'unreadable', why: 'GONE' });
  expect(readTikTokPage('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{not json</script>', TIKTOK)).toEqual({ kind: 'unreadable', why: 'REFUSED' });
});

function fakeFetch(status: number, body: string, finalUrl: string): PageFetch & { calls: string[] } {
  const calls: string[] = [];
  const f: PageFetch = async (url) => {
    calls.push(url);
    return { url: finalUrl, status, headers: { get: () => 'text/html; charset=utf-8' }, arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer };
  };
  return Object.assign(f, { calls });
}

test('Instagram and Facebook give nothing without signing in, so nothing is asked of them', async () => {
  for (const [url, site] of [[INSTA, 'instagram'], [FACEBOOK, 'facebook']] as const) {
    const fetch = fakeFetch(200, '', url);
    expect(await new SocialPostReader({ fetch }).read(url, site)).toEqual({ kind: 'unreadable', why: 'SIGN_IN_ONLY' });
    expect(fetch.calls).toEqual([]);
  }
});

test('TikTok is asked once; a refusal, a missing post and a short link that leads nowhere each stop there', async () => {
  const ok = fakeFetch(200, tiktokPage(item(LISTED)), TIKTOK);
  expect((await new SocialPostReader({ fetch: ok }).read(TIKTOK, 'tiktok')).kind).toBe('caption');
  expect(ok.calls).toEqual([TIKTOK]);
  for (const [status, why] of [[403, 'REFUSED'], [429, 'REFUSED'], [404, 'GONE'], [500, 'UNKNOWN']] as const) {
    const f = fakeFetch(status, '', TIKTOK);
    expect(await new SocialPostReader({ fetch: f }).read(TIKTOK, 'tiktok')).toEqual({ kind: 'unreadable', why });
    expect(f.calls.length).toBe(1);
  }
  const home = fakeFetch(200, '<html></html>', 'https://www.tiktok.com/?_r=1');
  expect(await new SocialPostReader({ fetch: home }).read('https://vm.tiktok.com/ZMabc123/', 'tiktok')).toEqual({ kind: 'unreadable', why: 'REFUSED' });
  const away = fakeFetch(200, '<html></html>', 'https://example.com/');
  expect(await new SocialPostReader({ fetch: away }).read('https://vm.tiktok.com/ZMabc123/', 'tiktok')).toEqual({ kind: 'unreadable', why: 'GONE' });
  const offline: PageFetch = async () => {
    throw new TypeError('Network request failed');
  };
  expect(await new SocialPostReader({ fetch: offline }).read(TIKTOK, 'tiktok')).toEqual({ kind: 'unreadable', why: 'NO_NETWORK' });
});

// ------------------------------------------------------------------------------------------------ the whole import

const reads = (r: PostRead) => ({ read: async () => r });
const signInOnly = reads({ kind: 'unreadable', why: 'SIGN_IN_ONLY' });

test("TikTok: the page's caption becomes the draft, with the creator's name and the post kept as the source", async () => {
  const out = await importPost({ url: 'https://vm.tiktok.com/ZMabc123/', site: 'tiktok', caption: null }, reads({ kind: 'caption', caption: LISTED, creator: { handle: 'weeknightpan', name: 'Weeknight Pan' }, url: TIKTOK }));
  expect(out.kind).toBe('recipe');
  if (out.kind !== 'recipe') return;
  expect(out.recipe.sourceUrl).toBe(TIKTOK);
  expect(out.recipe.sourceName).toBe('Weeknight Pan (@weeknightpan) on TikTok');
  expect(out.note).toContain('check them against the post');
});

test('Instagram and Facebook: the caption shared with the link becomes the draft', async () => {
  const out = await importPost(SocialPosts.shared(`${FACEBOOK}\n${BARE}`)!, signInOnly);
  expect(out).toMatchObject({ kind: 'recipe', recipe: { sourceUrl: FACEBOOK, sourceName: '@weeknightpan on Facebook', draft: { title: 'Garlic butter noodles' } } });
});

test('a bare Instagram or Facebook link says plainly that the site keeps the words for signed-in people', async () => {
  const out = await importPost({ url: INSTA, site: 'instagram', caption: null }, signInOnly);
  expect(out).toMatchObject({ kind: 'none', recipeLink: null });
  if (out.kind !== 'none') return;
  expect(out.message).toBe("Instagram only shows a post's words to someone signed in to Instagram, so Coquina can't read this one.");
  expect(out.instead).toContain('copy it in Instagram and paste it here');
  expect(out.instead).toContain('screenshot');
});

test('a caption with no recipe says so, and offers the recipe page it links to', async () => {
  const spoken = await importPost({ url: TIKTOK, site: 'tiktok', caption: null }, reads({ kind: 'caption', caption: SPOKEN, creator: { handle: null, name: null }, url: TIKTOK }));
  expect(spoken).toMatchObject({ kind: 'none', recipeLink: null });
  if (spoken.kind === 'none') expect(spoken.message).toContain('no written recipe');
  const linked = await importPost({ url: INSTA, site: 'instagram', caption: LINKED }, signInOnly);
  expect(linked).toMatchObject({ kind: 'none', recipeLink: 'https://weeknightpan.example.com/recipes/cozy-soup' });
});

// ------------------------------------------------------------------------------------------------ the screens

const mobile = (p: string): string => readFileSync(join(__dirname, '../../../../apps/mobile', p), 'utf8');

test('the app keeps the shared caption and sends posts through the post import, never the page reader', () => {
  const app = mobile('App.tsx');
  expect(app).toContain('SocialPosts.shared(text)');
  const screen = mobile('src/ui/screens/EditRecipeScreen.tsx');
  expect(screen).toContain('importPost(');
  expect(screen).toContain('SocialPosts.siteOf(');
  // No AI in this import: nothing here can spend the allowance.
  expect(readFileSync(join(__dirname, '../../src/importer/socialPost.ts'), 'utf8')).not.toMatch(/AiGate|recipeAi|anthropic/i);
});
