// Port of coquina_flutter lib/importer/file/html_formats.dart (Kotlin HtmlFormats.kt): Recipe Keeper and Copy Me That
// pages, and pages with recipe data in them.
//
// Deviation from the Dart port: Kotlin streams Recipe Keeper and Copy Me That pages block by block with jsoup's
// StreamParser, and Dart imitates that with its own tag tokenizer (html_blocks.dart). Here the page is parsed whole with
// the jsoup port (the same tree builder Kotlin's StreamParser runs) and each finished block is handed over innermost
// first; then everything before it is removed and it is emptied, as jsoup's removals leave it. Memory is the page, not one recipe; the page is
// already bounded by the file size limit.
import { defaultTreeAdapter } from 'parse5';
import { KxArray, KxObject, type JsonElement } from '../../kotlin/jsonElement';
import { JavaRegex, JavaRegexExt, containsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinTrim, removePrefix, removeSuffix, trimEndChars } from '../../kotlin/strings';
import { J, Jsoup, isElement, isText, javaTrim, normaliseWhitespace, type JDocument, type JElement, type JNode } from '../jsoup';
import { RecipeKeeperBlockReader, RecipeKeeperImporter, type RecipeKeeperRecipe } from '../recipekeeper/recipeKeeper';
import { RecipeKeeperMapper } from '../recipekeeper/recipeKeeperMapper';
import { JsoupRecipeParser, type ParsedRecipe } from '../webImporter';
import type { ImportedRecipe, ImportFormat } from './importModel';
import { ImportRefused, type Budget } from './importSafety';
import { useStream } from './javaIo';
import { JsonFormats, readTree } from './jsonFormats';
import { RecipeBuilder, Sink, type Ctx } from './recipeBuilder';
import { Txt, type TextSource } from './safeText';
import type { SafeZip } from './safeZip';

export interface HtmlFormatsMarks {
  readonly recipeKeeper: boolean;
  readonly copyMeThat: boolean;
  readonly jsonLd: boolean;
  readonly html: boolean;
}

const MAX_LINES = 2000;
const WS = JavaRegex.whitespace;
const ci = JavaRegexExt.ignoreCase;
const WB = JavaRegexExt.wordBoundary;
const RK_RX = new RegExp(`${ci('class')}${WS}{0,3}=${WS}{0,3}["']?[^"'<>]{0,100}${WB}${ci('recipe-details')}${WB}`, 'u');
const CMT_NAME_RX = new RegExp(`${ci('id')}${WS}{0,3}=${WS}{0,3}["']?${ci('name')}${WB}`, 'u');
const CMT_BODY_RX = new RegExp(`${ci('id')}${WS}{0,3}=${WS}{0,3}["']?${ci('recipe')}(?:${ci('ingredients')}|${ci('instructions')})${WB}`, 'u');
const HTML_RX = new RegExp(`<(?:!${ci('doctype')}${WS}{1,3}${ci('html')}|${['html', 'head', 'body', 'script', 'div', 'p', 'table', 'ul'].map(ci).join('|')}|${ci('h')}[1-6])${WB}`, 'u');
const PRESERVE = new Set(['pre', 'listing', 'plaintext', 'title', 'textarea', 'script']);

const one = (el: JElement, css: string): JElement | null => J.selectFirst(el, css);
const startsWithIgnoreCase = (s: string, p: string): boolean => s.length >= p.length && s.substring(0, p.length).toLowerCase() === p.toLowerCase();
const parentEl = (n: JNode): JElement | null => {
  const p = (n as { parentNode?: JNode | null }).parentNode ?? null;
  return p !== null && isElement(p) ? p : null;
};

function readAll(src: TextSource, ctx: Ctx, max: number | null): string {
  return useStream(src.reader(), (r) => {
    const buf = new Uint16Array(32 * 1024);
    const parts: string[] = [];
    let length = 0;
    for (;;) {
      ctx.budget.check();
      const n = r.read(buf, 0, buf.length);
      if (n < 0) break;
      let s = '';
      for (let i = 0; i < n; i += 4096) s += String.fromCharCode(...buf.subarray(i, Math.min(n, i + 4096)));
      parts.push(s);
      length += n;
      if (max !== null && length > max) throw new ImportRefused('LIMIT', 'page size');
    }
    return parts.join('');
  });
}

/** Each finished element matching css, innermost first; once handed over, it is emptied and everything before it goes. */
function blocks(src: TextSource, ctx: Ctx, css: string, each: (el: JElement) => void): void {
  const doc = Jsoup.parse(readAll(src, ctx, null), '');
  const matches = new Set(J.select(doc, css));
  const post: JElement[] = [];
  const walk = (n: JNode): void => {
    for (const c of ((n as { childNodes?: JNode[] }).childNodes ?? [])) walk(c);
    if (isElement(n) && matches.has(n)) post.push(n);
  };
  walk(doc as unknown as JNode);
  for (const el of post) {
    ctx.budget.check();
    each(el);
    // As HtmlFormats does after selectNext: everything before the block goes, and the block is emptied (an outer block
    // then holds the inner one empty and nothing that came before it).
    for (let n: JNode = el; ; ) {
      const parent: JNode | null | undefined = (n as { parentNode?: JNode | null }).parentNode;
      if (parent === null || parent === undefined) break;
      const siblings = (parent as { childNodes: JNode[] }).childNodes;
      for (const before of siblings.slice(0, siblings.indexOf(n))) defaultTreeAdapter.detachNode(before as never);
      n = parent;
    }
    for (const c of [...((el as { childNodes?: JNode[] }).childNodes ?? [])]) defaultTreeAdapter.detachNode(c as never);
  }
}

/** A deep copy of a parse5 node (jsoup clone()). */
function cloneNode(n: JNode): JNode {
  if (isElement(n)) {
    const e = defaultTreeAdapter.createElement(n.tagName, n.namespaceURI, n.attrs.map((a) => ({ ...a })));
    for (const c of n.childNodes as JNode[]) defaultTreeAdapter.appendChild(e, cloneNode(c) as never);
    return e;
  }
  if (isText(n)) return defaultTreeAdapter.createTextNode(n.value) as unknown as JNode;
  const c = n as { nodeName: string; data?: string };
  if (c.nodeName === '#comment') return defaultTreeAdapter.createCommentNode(c.data ?? '') as unknown as JNode;
  return defaultTreeAdapter.createTextNode('') as unknown as JNode;
}

/** jsoup Element.ownText(). */
function ownText(el: JElement): string {
  let accum = '';
  const lastIsSpace = (): boolean => accum !== '' && accum.endsWith(' ');
  const preserve = (start: JElement | null): boolean => {
    let e = start;
    let i = 0;
    do {
      if (e === null) return false;
      if (PRESERVE.has(J.normalName(e))) return true;
      e = parentEl(e);
      i++;
    } while (i < 6 && e !== null);
    return false;
  };
  for (const child of el.childNodes as JNode[]) {
    if (isText(child)) {
      if (preserve(el)) accum += child.value;
      else {
        let t = normaliseWhitespace(child.value);
        if (lastIsSpace() && t.startsWith(' ')) t = t.substring(1);
        accum += t;
      }
    } else if (isElement(child) && J.normalName(child) === 'br' && !lastIsSpace()) accum += ' ';
  }
  return javaTrim(accum);
}

/** css under root, outermost only. open = a class that may hold others. */
function outermost(root: JElement, css: string, budget: Budget, open: string | null = null): JElement[] {
  const out: JElement[] = [];
  let last: JElement | null = null;
  const all = J.select(root, css);
  for (let i = 0; i < all.length; i++) {
    const e = all[i]!;
    if ((i & 0xff) === 0) budget.check();
    let p = parentEl(e);
    while (p !== null && p !== last && p !== root) p = parentEl(p);
    if (last !== null && p === last) continue;
    out.push(e);
    if (open === null || !J.hasClass(e, open)) last = e;
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

const headingText = (el: JElement): string => (one(el, '.recipeIngredient, .recipeIngredient_note, .instruction, div, li') === null ? J.text(el) : ownText(el));

function fromRecipeKeeper(rk: RecipeKeeperRecipe, zip: SafeZip | null, ctx: Ctx, label: string, own: readonly string[]): ImportedRecipe {
  const b = new RecipeBuilder(ctx, 'RECIPE_KEEPER', label);
  for (const it of own) if (zip !== null || !it.includes('not in the zip')) b.warn(it.substring(0, 300));
  b.externalId = rk.recipeId;
  b.titleOf(rk.draft.title);
  for (let i = 0; i < rk.draft.ingredients.length; i++) b.ingredient(rk.draft.ingredients[i], rk.ingredientSections[i] ?? null);
  for (let i = 0; i < rk.draft.steps.length; i++) b.step(rk.draft.steps[i], rk.stepSections[i] ?? null);
  b.minutes('prep', rk.draft.prepMinutes);
  b.minutes('cook', rk.draft.cookMinutes);
  b.minutes('total', rk.draft.totalMinutes);
  b.rating(`${rk.rating}`);
  b.favorite = rk.favourite;
  if (rk.course !== null) b.tag(rk.course);
  b.tags(rk.categories);
  b.note(RecipeKeeperMapper.notesOf(rk));
  b.source(rk.source);
  for (const it of rk.photoEntries) b.photoEntry(zip!, it);
  const r = b.build();
  // The mapper works from this copy, so it must be inside the limits too.
  const safe: RecipeKeeperRecipe = {
    ...rk,
    recipeId: rk.recipeId.substring(0, 200),
    draft: {
      ...rk.draft,
      title: r.title,
      ingredients: r.ingredients.map((it) => it.text),
      steps: r.steps.map((it) => it.text),
      yieldText: rk.draft.yieldText === null ? null : rk.draft.yieldText.substring(0, 80),
      prepMinutes: r.prepMinutes,
      cookMinutes: r.cookMinutes,
      totalMinutes: r.totalMinutes,
      sourceName: rk.draft.sourceName === null ? null : rk.draft.sourceName.substring(0, 300),
      tags: r.tags,
    },
    ingredientSections: r.ingredients.map((it) => it.section),
    stepSections: r.steps.map((it) => it.section),
    course: rk.course === null ? null : rk.course.substring(0, 60),
    categories: rk.categories.slice(0, ctx.limits.maxTags).map((it) => it.substring(0, 60)),
    source: rk.source === null ? null : rk.source.substring(0, 2000),
    notes: r.notes,
    nutrition: new Map(), // already in the notes
    photoEntries: r.photos.flatMap((p) => (p.entry === null ? [] : [p.entry])),
  };
  return { ...r, servings: rk.draft.servings, yieldText: safe.draft.yieldText, recipeKeeper: safe };
}

function copyMeThatOne(el: JElement, b: RecipeBuilder, budget: Budget, photo: (path: string) => [SafeZip, string] | null): void {
  const text = (id: string): string | null => {
    const e = one(el, `[id=${id}]`);
    return e === null ? null : J.text(e);
  };
  b.titleOf(text('name'));
  b.descriptionOf(text('description'));
  const a = one(el, 'a[id=original_link]');
  if (a !== null) {
    b.sourceUrl(J.attr(a, 'href'));
    b.source(J.text(a));
  }
  b.servings(text('recipeYield') ?? text('servings'));
  let section: string | null = null;
  const ingredients = one(el, '[id=recipeIngredients]');
  if (ingredients !== null) {
    for (const li of outermost(ingredients, '.recipeIngredient, .recipeIngredient_subheader, .recipeIngredient_note', budget, 'recipeIngredient_subheader')) {
      if (J.hasClass(li, 'recipeIngredient_subheader')) section = headingText(li);
      else b.ingredient(J.text(li), section);
    }
  }
  section = null;
  const instructions = one(el, '[id=recipeInstructions]');
  if (instructions !== null) {
    for (const li of outermost(instructions, '.instruction, .instruction_subheader', budget, 'instruction_subheader')) {
      if (J.hasClass(li, 'instruction_subheader')) section = headingText(li);
      else b.step(J.text(li), section);
    }
  }
  const n = one(el, '[id=recipeNotes]');
  if (n !== null) {
    const items = outermost(n, 'li.recipeNote', budget);
    if (items.length === 0) b.note(J.wholeText(n));
    else for (const it of items) b.note(J.text(it));
  }
  for (const it of outermost(el, 'span.recipeCategory', budget)) b.tag(J.text(it));
  b.rating(text('ratingValue'));
  b.favorite = one(el, '[id=starred]') !== null;
  const paths = new Set<string>();
  for (const img of J.select(el, 'img.recipeImage')) {
    const p = kotlinTrim(J.attr(img, 'src'));
    if (p !== '') paths.add(p);
  }
  for (const path of paths) {
    const found = photo(path);
    if (found !== null) b.photoEntry(found[0], found[1]);
    else if (Txt.link(path) !== null || startsWithIgnoreCase(path, 'data:')) b.image(path);
    else b.warn(RecipeBuilder.photoLost);
  }
}

function builderOf(p: ParsedRecipe, ctx: Ctx, format: ImportFormat, label: string): RecipeBuilder {
  const b = new RecipeBuilder(ctx, format, label);
  const d = p.draft;
  b.titleOf(d.title);
  b.descriptionOf(d.description);
  for (let i = 0; i < d.ingredients.length; i++) b.ingredient(d.ingredients[i], p.ingredientSections[i] ?? null);
  for (let i = 0; i < d.steps.length; i++) b.step(d.steps[i], p.stepSections[i] ?? null);
  if (d.servings !== null) b.servings(`${d.servings}`);
  b.yields(d.yieldText);
  b.minutes('prep', d.prepMinutes);
  b.minutes('cook', d.cookMinutes);
  b.minutes('total', d.totalMinutes);
  b.tags(d.tags);
  b.source(d.sourceName);
  b.image(d.photo);
  return b;
}

function sizeOf(el: JsonElement): number {
  let n = 1;
  if (el instanceof KxObject) for (const v of el.content.values()) n += sizeOf(v);
  else if (el instanceof KxArray) for (const v of el.content) n += sizeOf(v);
  return n;
}

function readBlock(raw: string, ctx: Ctx): JsonElement | null {
  let s = kotlinTrim(removeSuffix(removePrefix(kotlinTrim(raw), '<!--'), '-->'));
  s = kotlinTrim(removePrefix(removePrefix(s, '//<![CDATA['), '<![CDATA['));
  s = kotlinTrim(removeSuffix(removeSuffix(s, '//]]>'), ']]>'));
  return s === '' ? null : readTree(s, ctx);
}

export const HtmlFormats = {
  marks(src: TextSource, ctx: Ctx): HtmlFormatsMarks {
    let rk = false;
    let name = false;
    let body = false;
    let ld = false;
    let html = false;
    useStream(src.reader(), (r) => {
      const buf = new Uint16Array(32 * 1024);
      let carry = '';
      for (;;) {
        ctx.budget.check();
        const n = r.read(buf, 0, buf.length);
        if (n < 0) break;
        let s = carry;
        for (let i = 0; i < n; i += 4096) s += String.fromCharCode(...buf.subarray(i, Math.min(n, i + 4096)));
        rk = rk || RK_RX.test(s);
        name = name || CMT_NAME_RX.test(s);
        body = body || CMT_BODY_RX.test(s);
        ld = ld || containsIgnoreCase(s, 'application/ld+json');
        html = html || HTML_RX.test(s);
        carry = s.substring(Math.max(0, s.length - 200));
      }
    });
    return { recipeKeeper: rk, copyMeThat: name && body && !rk, jsonLd: ld, html };
  },

  /** zip and entry null for a bare recipes.html (no photos). */
  recipeKeeper(src: TextSource, zip: SafeZip | null, entry: string | null, sink: Sink): void {
    const baseDir = entry === null || entry.lastIndexOf('/') < 0 ? '' : entry.substring(0, entry.lastIndexOf('/'));
    const notes: string[] = [];
    const reader = new RecipeKeeperBlockReader((path) => (zip === null ? null : RecipeKeeperImporter.resolvePhoto(baseDir, path, (p) => zip.resolve(p))), notes);
    blocks(src, sink.ctx, 'div.recipe-details', (el) => {
      const label = sink.nextLabel();
      const rk = reader.read(el);
      const own = [...notes];
      notes.length = 0;
      if (rk === null) {
        const n = one(el, '[itemprop=name]');
        const nm = n === null ? null : J.hasAttr(n, 'content') ? J.attr(n, 'content') : J.text(n);
        sink.skip(nm !== null && !kotlinIsBlank(nm) ? nm : label, own[0]?.substring(0, 300) ?? Sink.unreadable);
      } else {
        sink.guard(
          () => rk.draft.title,
          () => sink.add(fromRecipeKeeper(rk, zip, sink.ctx, label, own)),
        );
      }
    });
  },

  copyMeThat(src: TextSource, zip: SafeZip | null, entry: string | null, sink: Sink): void {
    const baseDir = entry === null || entry.lastIndexOf('/') < 0 ? '' : entry.substring(0, entry.lastIndexOf('/'));
    blocks(src, sink.ctx, 'div.recipe', (el) => {
      // Ids repeat in every recipe, so always look inside the block.
      if (one(el, '[id=name]') === null || J.hasClass(el, 'recipe-details')) return;
      const label = sink.nextLabel();
      sink.guard(
        () => {
          const e = one(el, '[id=name]');
          const t = e === null ? null : J.text(e);
          return t !== null && !kotlinIsBlank(t) ? t : label;
        },
        () => {
          const b = new RecipeBuilder(sink.ctx, 'COPY_ME_THAT', label);
          copyMeThatOne(el, b, sink.ctx.budget, (path) => {
            if (zip === null) return null;
            const found = RecipeKeeperImporter.resolvePhoto(baseDir, path, (p) => zip.resolve(p));
            return found === null ? null : [zip, found];
          });
          sink.add(b.build());
        },
      );
    });
  },

  /** Every JSON-LD recipe; else every microdata recipe; else (when guess) one guess, for review. */
  page(src: TextSource, sink: Sink, guess: boolean): ImportFormat | null {
    const doc: JDocument = Jsoup.parse(readAll(src, sink.ctx, sink.ctx.limits.maxHtmlPageBytes), '');
    const roots: JsonElement[] = [];
    let values = 0;
    for (const s of J.select(doc, 'script[type]')) {
      sink.ctx.budget.check();
      if (!kotlinLowercase(kotlinTrim(J.attr(s, 'type'))).startsWith('application/ld+json')) continue;
      const block = readBlock(J.data(s), sink.ctx);
      if (block === null) continue;
      // The limit is for the page, not for each block of it.
      values += sizeOf(block);
      if (values > sink.ctx.limits.maxJsonNodes) {
        sink.warn('This page holds more data than we can read at once. Some of it was left out.');
        break;
      }
      roots.push(block);
    }
    JsonFormats.schemaOrg(roots, sink, sink.nextLabel(), 'SCHEMA_ORG');
    sink.ctx.staging.dropBlobs();
    if (sink.recipes.length > 0) return 'SCHEMA_ORG';

    const scopes = J.select(doc, '[itemscope][itemtype]').filter((it) =>
      kotlinLowercase(J.attr(it, 'itemtype'))
        .split(' ')
        .some((t) => trimEndChars(t, '/').endsWith('schema.org/recipe')),
    );
    const read = (scope: JElement): boolean => {
      const before = sink.recipes.length;
      const label = sink.nextLabel();
      sink.ctx.budget.check();
      sink.guard(
        () => label,
        () => {
          const single = Jsoup.parse('<html><body></body></html>', '');
          const body = J.selectFirst(single, 'body')!;
          defaultTreeAdapter.appendChild(body, cloneNode(scope) as never);
          const p = JsoupRecipeParser.parseDocument(single, '', sink.ctx.work());
          if (p !== null && p.method === 'MICRODATA') {
            const b = builderOf(p, sink.ctx, 'SCHEMA_ORG', label);
            const img = one(scope, 'img[itemprop=image]');
            if (img !== null) b.image(J.attr(img, 'src'));
            sink.add(b.build());
          }
        },
      );
      return sink.recipes.length > before;
    };
    // Recipes inside recipes are one recipe. Only when the outer one gives nothing are the innermost looked at.
    const isScope = new Set(scopes);
    const outer = new Map<JElement, JElement[]>();
    const holdsOthers = new Set<JElement>();
    for (const scope of scopes) {
      let top = scope;
      let p = parentEl(scope);
      while (p !== null) {
        if (isScope.has(p)) {
          top = p;
          holdsOthers.add(p);
        }
        p = parentEl(p);
      }
      if (!outer.has(top)) outer.set(top, []);
      outer.get(top)!.push(scope);
    }
    for (const [k, v] of [...outer].slice(0, sink.ctx.limits.maxRecipes)) {
      if (!read(k)) for (const it of v) if (it !== k && !holdsOthers.has(it)) read(it);
    }
    if (sink.recipes.length > 0) return 'SCHEMA_ORG';
    if (!guess) return null;
    const label = sink.nextLabel();
    sink.guard(
      () => label,
      () => {
        const p = JsoupRecipeParser.parseDocument(doc, '', sink.ctx.work());
        if (p !== null) {
          const b = builderOf(p, sink.ctx, 'WEB_PAGE', label);
          b.needsReview = true;
          sink.add(b.build());
        }
      },
    );
    return sink.recipes.length > 0 ? 'WEB_PAGE' : null;
  },
};
