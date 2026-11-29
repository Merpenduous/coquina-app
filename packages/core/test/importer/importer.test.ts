// Twin of the page-level cases in coquina_flutter test/importer/importer_web_parity_test.dart, plus the fetch path of
// web_recipe_importer_test.dart: every web fixture and 90 generated pages parse exactly as the compiled Kotlin
// :importer did, normalise matches OkHttp, and the kotlinx lenient JSON reader matches on JSON-LD blocks.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { kx } from '../../src/kotlin/jsonElement';
import { Jsoup } from '../../src/importer/jsoup';
import { parseLenientJson } from '../../src/importer/lenientJson';
import { JsoupRecipeParser, MediaType, pageHasRecipe, SharedText, WebRecipeImporter, type PageFetch, type ParsedRecipe } from '../../src/importer/webImporter';

type Case = Record<string, unknown>;
const dir = join(__dirname, '..', 'fixtures', 'importer');
const d = JSON.parse(process.env.COQUINA_IMPORTER_PARITY ? readFileSync(process.env.COQUINA_IMPORTER_PARITY, 'utf8') : readFileSync(join(dir, 'importer_web_parity.json'), 'utf8')) as Record<string, unknown>;
const cases = (key: string): Case[] => d[key] as Case[];
const q = (v: unknown): string => JSON.stringify(v);

function parsedJson(p: ParsedRecipe | null): Record<string, unknown> {
  if (p === null) return { null: true };
  return {
    method: p.method,
    missing: p.missing,
    title: p.draft.title,
    description: p.draft.description,
    servings: p.draft.servings,
    yieldText: p.draft.yieldText,
    prepMinutes: p.draft.prepMinutes,
    cookMinutes: p.draft.cookMinutes,
    totalMinutes: p.draft.totalMinutes,
    ingredients: p.draft.ingredients,
    steps: p.draft.steps,
    sourceUrl: p.draft.sourceUrl,
    sourceName: p.draft.sourceName,
    photo: p.draft.photo,
    tags: p.draft.tags,
    ingredientSections: p.ingredientSections,
    stepSections: p.stepSections,
  };
}

const noMismatches = (bad: string[]): void => expect(bad.slice(0, 40).join('\n')).toBe('');

test('every web fixture parses exactly as Kotlin did', () => {
  const bad: string[] = [];
  const fixtures = cases('fixtures');
  expect(fixtures.length).toBe(17);
  for (const f of fixtures) {
    const name = f.name as string;
    const html = readFileSync(join(dir, name), 'utf8');
    const got = parsedJson(JsoupRecipeParser.parse(html, f.url as string));
    const want = f.parsed ?? { null: true };
    if (q(got) !== q(want)) bad.push(`${name}\n  ts:     ${q(got)}\n  kotlin: ${q(want)}`);
    const blocked = JsoupRecipeParser.looksBlocked(Jsoup.parse(html));
    if (blocked !== f.blocked) bad.push(`${name} looksBlocked ${blocked}`);
  }
  noMismatches(bad);
});

test('90 generated pages (microdata blobs, heuristic blogs, JSON-LD shapes) parse as Kotlin did', () => {
  const bad: string[] = [];
  const pages = cases('pages');
  expect(pages.length).toBe(90);
  for (const c of pages) {
    const html = c.in as string;
    const got = parsedJson(JsoupRecipeParser.parse(html, 'https://www.page.test/r/1'));
    const want = c.parsed ?? { null: true };
    if (q(got) !== q(want)) bad.push(`${q(html)}\n  ts:     ${q(got)}\n  kotlin: ${q(want)}`);
  }
  noMismatches(bad);
});

test('normalise matches OkHttp', () => {
  const bad: string[] = [];
  for (const c of cases('normalise')) {
    const got = WebRecipeImporter.normalise(c.in as string)?.toString() ?? null;
    if (got !== c.out) bad.push(`normalise ${q(c.in)}: ${q(got)} vs ${q(c.out)}`);
  }
  noMismatches(bad);
});

test('kotlinx lenient JSON (JSON-LD blocks)', () => {
  const bad: string[] = [];
  for (const c of cases('jsonld')) {
    const s = c.in as string;
    let got: string | null;
    try {
      got = kx.toString(parseLenientJson(s));
    } catch {
      got = null;
    }
    if (got !== c.out) bad.push(`${q(s)}: ${q(got)} vs ${q(c.out)}`);
  }
  noMismatches(bad);
});

test('pageHasRecipe and SharedText', () => {
  expect(pageHasRecipe(readFileSync(join(dir, 'yoast-graph.html'), 'utf8'))).toBe(true);
  expect(pageHasRecipe(readFileSync(join(dir, 'microdata.html'), 'utf8'))).toBe(true);
  expect(pageHasRecipe(readFileSync(join(dir, 'no-recipe.html'), 'utf8'))).toBe(false);
  expect(SharedText.firstUrl('Check this out! https://x.test/pie?a=1). via Chrome')).toBe('https://x.test/pie?a=1');
  expect(SharedText.firstUrl('no link')).toBeNull();
});

test('MediaType reads type, subtype and charset as OkHttp does', () => {
  const m = MediaType.parse('Text/HTML; charset="ISO-8859-1"')!;
  expect([m.type, m.subtype, m.charset()]).toEqual(['text', 'html', 'iso-8859-1']);
  expect(MediaType.parse('text/html;charset=nope')!.charset()).toBeNull();
  expect(MediaType.parse('garbage')).toBeNull();
});

// ------------------------------------------------------------------------------------------------ fetch path

const page = readFileSync(join(dir, 'yoast-graph.html'), 'utf8');
const enc = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;

function fake(o: { status?: number; type?: string | null; body?: ArrayBuffer; url?: string; fail?: unknown; length?: string }): PageFetch {
  return async (url) => {
    if (o.fail !== undefined) throw o.fail;
    const headers = new Map<string, string>();
    if (o.type !== null) headers.set('content-type', o.type ?? 'text/html; charset=utf-8');
    if (o.length !== undefined) headers.set('content-length', o.length);
    return {
      url: o.url ?? url,
      status: o.status ?? 200,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
      arrayBuffer: async () => o.body ?? enc(page),
    };
  };
}

test('import: a page parses, and the final URL after redirects is the source', async () => {
  const r = await new WebRecipeImporter({ fetch: fake({ url: 'https://www.final.test/pie' }) }).import('x.test/pie');
  expect(r.kind).toBe('success');
  if (r.kind === 'success') {
    expect(r.finalUrl).toBe('https://www.final.test/pie');
    expect(r.parsed.draft.sourceUrl).toBe('https://www.final.test/pie');
    expect(r.parsed.method).toBe('JSON_LD');
  }
});

test('import: failures map to ImportError and never throw', async () => {
  const err = async (f: PageFetch, url = 'https://x.test/p') => {
    const r = await new WebRecipeImporter({ fetch: f }).import(url);
    return r.kind === 'failure' ? r.error : 'success';
  };
  expect(await err(fake({}), 'not a link')).toBe('INVALID_URL');
  expect(await err(fake({}), 'ftp://x.test')).toBe('INVALID_URL');
  expect(await err(fake({ status: 404 }))).toBe('NOT_FOUND');
  expect(await err(fake({ status: 403 }))).toBe('BLOCKED');
  expect(await err(fake({ status: 500 }))).toBe('UNKNOWN');
  expect(await err(fake({ type: 'image/jpeg' }))).toBe('NO_RECIPE');
  expect(await err(fake({ length: String(6 * 1024 * 1024) }))).toBe('TOO_LARGE');
  expect(await err(fake({ body: new ArrayBuffer(5 * 1024 * 1024 + 1), type: null }))).toBe('TOO_LARGE');
  expect(await err(fake({ body: enc('<html><body><p>Nothing here</p></body></html>') }))).toBe('NO_RECIPE');
  expect(await err(fake({ body: enc('<html><body><form><input type=password></form></body></html>') }))).toBe('BLOCKED');
  expect(await err(fake({ fail: new TypeError('Network request failed') }))).toBe('NO_NETWORK');
  expect(await err(fake({ fail: new Error('boom') }))).toBe('UNKNOWN');
  const slow: PageFetch = (_u, init) =>
    new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('Aborted'))));
  const r = await new WebRecipeImporter({ fetch: slow, timeoutMillis: 20 }).import('https://x.test/p');
  expect(r.kind === 'failure' ? r.error : 'success').toBe('TIMEOUT');
});

test('import: a charset named only in the page is used', async () => {
  const html = '<html><head><meta charset="iso-8859-1"><title>Crème</title></head><body><h2>Ingredients</h2><ul><li>1 egg</li><li>2 cups milk</li></ul></body></html>';
  const bytes = Uint8Array.from(html, (c) => c.charCodeAt(0));
  const r = await new WebRecipeImporter({ fetch: fake({ type: 'text/html', body: bytes.buffer as ArrayBuffer }) }).import('https://x.test/p');
  expect(r.kind === 'success' ? r.parsed.draft.title : r).toBe('Crème');
});

test('importHtml parses the page the in-app browser already has', () => {
  const r = new WebRecipeImporter({ fetch: fake({ fail: new Error('no fetch') }) }).importHtml(page, 'https://x.test/a');
  expect(r.kind === 'success' ? r.finalUrl : r).toBe('https://x.test/a');
});
