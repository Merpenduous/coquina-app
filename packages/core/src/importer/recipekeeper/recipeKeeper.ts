// Port of coquina_flutter lib/importer/recipekeeper/recipe_keeper_importer.dart and recipe_keeper_html_parser.dart
// (Kotlin RecipeKeeperImporter.kt, RecipeKeeperHtmlParser.kt): a Recipe Keeper export ("Export all recipes" -> a zip of
// recipes.html + images/). recipes.html has one `<div class="recipe-details">` per recipe, fields as microdata
// (`itemprop=recipeId`, `recipeIsFavourite`, `recipeRating`, `name`, `recipeCourse`, `recipeCategory`, `recipeSource`,
// `recipeYield`, `prepTime`, `cookTime`, `recipeIngredients`, `recipeDirections`, `recipeNotes`, `recipeNut*`,
// `photo*`). Values come from `content` on `<meta>` and from text elsewhere.
import { coerceIn, kotlinDoubleToInt, kotlinToIntOrNull } from '../../kotlin/numbers';
import { sha1Hex } from '../../kotlin/sha1';
import {
  JavaRegex,
  JavaRegexExt,
  KotlinChar,
  kotlinEqualsIgnoreCase,
  kotlinIsBlank,
  kotlinLines,
  kotlinLowercase,
  kotlinTake,
  kotlinTrim,
  removePrefix,
  substringBefore,
  trimEndChars,
} from '../../kotlin/strings';
import { J, Jsoup, type JElement } from '../jsoup';
import { TextUtils } from '../textUtils';
import type { ImportedDraft } from '../webImporter';
import { ZipContents, ZipRejected } from './zipContents';

/** One recipe from a Recipe Keeper export. draft carries what every importer produces; the rest is Recipe Keeper's. */
export interface RecipeKeeperRecipe {
  /** Recipe Keeper's own id (a GUID). Stable across exports, so re-imports can be recognised. */
  readonly recipeId: string;
  readonly draft: ImportedDraft;
  readonly ingredientSections: readonly (string | null)[];
  readonly stepSections: readonly (string | null)[];
  readonly favourite: boolean;
  /** 0..5 exactly as exported; 0 means "not rated". */
  readonly rating: number;
  readonly course: string | null;
  readonly categories: readonly string[];
  readonly source: string | null;
  readonly notes: string;
  /** Keys without the "recipeNut" prefix (Calories, TotalFat, ...), in export order. */
  readonly nutrition: ReadonlyMap<string, string>;
  /** Paths inside the zip, main photo first. Only ones that really exist in the zip. */
  readonly photoEntries: readonly string[];
}

export interface RecipeKeeperImport {
  readonly recipes: readonly RecipeKeeperRecipe[];
  readonly warnings: readonly string[];
  readonly zip: ZipContents;
}

export const RecipeKeeperImports = {
  photoBytes: (i: RecipeKeeperImport, entry: string): Uint8Array | null => i.zip.bytes(entry),
  mainPhotoBytes: (i: RecipeKeeperImport, r: RecipeKeeperRecipe): Uint8Array | null => (r.photoEntries.length === 0 ? null : i.zip.bytes(r.photoEntries[0]!)),
};

export type RecipeKeeperError = 'NOT_A_ZIP' | 'TOO_LARGE' | 'UNSAFE' | 'NO_RECIPES_FILE' | 'NO_RECIPES';
export const RECIPE_KEEPER_ERROR_MESSAGES: Readonly<Record<RecipeKeeperError, string>> = {
  NOT_A_ZIP: "That file isn't a zip we can open. Export again from Recipe Keeper and pick the zip.",
  TOO_LARGE: 'That export is too big to import in one go.',
  UNSAFE: "That zip has files in places it shouldn't, so we didn't open it.",
  NO_RECIPES_FILE: "That zip has no recipes.html, so it isn't a Recipe Keeper export.",
  NO_RECIPES: "We didn't find any recipes in that export.",
};

export type RecipeKeeperResult =
  | { readonly kind: 'Success'; readonly import: RecipeKeeperImport }
  | { readonly kind: 'Failure'; readonly error: RecipeKeeperError; readonly detail: string | null };

const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** Reads a Recipe Keeper export. Never throws: the whole file is refused with a Failure, and a single bad recipe is
 * skipped with a line in warnings. */
export class RecipeKeeperImporter {
  constructor(
    readonly maxTotalBytes: number = ZipContents.defaultMaxTotalBytes,
    readonly maxEntries: number = ZipContents.defaultMaxEntries,
  ) {}

  import(bytes: Uint8Array): RecipeKeeperResult {
    let zip: ZipContents;
    try {
      zip = ZipContents.read(bytes, { maxTotalBytes: this.maxTotalBytes, maxEntries: this.maxEntries });
    } catch (e) {
      if (e instanceof ZipRejected) {
        const error: RecipeKeeperError = e.reason === 'NOT_A_ZIP' ? 'NOT_A_ZIP' : e.reason === 'UNSAFE_PATH' ? 'UNSAFE' : 'TOO_LARGE';
        return { kind: 'Failure', error, detail: e.message };
      }
      return { kind: 'Failure', error: 'NOT_A_ZIP', detail: String(e) };
    }
    return this.fromZip(zip);
  }

  fromZip(zip: ZipContents): RecipeKeeperResult {
    const htmlName = RecipeKeeperImporter.findRecipesHtml(zip);
    if (htmlName === null) return { kind: 'Failure', error: 'NO_RECIPES_FILE', detail: null };
    const html = zip.bytes(htmlName)!;
    const slash = htmlName.lastIndexOf('/');
    const baseDir = slash < 0 ? '' : htmlName.substring(0, slash);
    const parsed = RecipeKeeperHtmlParser.parse(html, (src) => RecipeKeeperImporter.resolvePhoto(baseDir, src, (p) => zip.resolve(p)));
    if (parsed.recipes.length === 0) return { kind: 'Failure', error: 'NO_RECIPES', detail: parsed.warnings[0] ?? null };
    return { kind: 'Success', import: { recipes: parsed.recipes, warnings: parsed.warnings, zip } };
  }

  /** The recipes.html nearest the top (fewest slashes; the first of equals). */
  private static findRecipesHtml(zip: ZipContents): string | null {
    let best: string | null = null;
    let bestDepth = Infinity;
    for (const n of zip.names) {
      const last = n.substring(n.lastIndexOf('/') + 1);
      if (!kotlinEqualsIgnoreCase(last, 'recipes.html')) continue;
      const depth = n.split('/').length - 1;
      if (depth < bestDepth) {
        best = n;
        bestDepth = depth;
      }
    }
    return best;
  }

  /** An img src -> a path that exists in the zip, or null (remote URLs and missing files are not photos we have). */
  static resolvePhoto(baseDir: string, src: string, resolve: (p: string) => string | null): string | null {
    const s = substringBefore(substringBefore(kotlinTrim(src), '?'), '#');
    if (s === '' || URI_SCHEME.test(s)) return null;
    let decoded: string;
    try {
      decoded = javaUrlDecode(s.replaceAll('+', '%2B'));
    } catch {
      decoded = s;
    }
    for (const c of [baseDir === '' ? decoded : `${baseDir}/${decoded}`, decoded]) {
      const r = resolve(c);
      if (r !== null) return r;
    }
    return null;
  }
}

/** Java `URLDecoder.decode(s, UTF_8)`: '+' is a space, runs of %XX are UTF-8 bytes (bad sequences U+FFFD). Throws on a
 * broken escape, like IllegalArgumentException. */
export function javaUrlDecode(s: string): string {
  let out = '';
  let i = 0;
  const n = s.length;
  const decoder = new TextDecoder('utf-8');
  while (i < n) {
    const c = s.charCodeAt(i);
    if (c === 0x2b) {
      out += ' ';
      i++;
    } else if (c === 0x25) {
      const bytes: number[] = [];
      while (i + 2 < n && s.charCodeAt(i) === 0x25) {
        const v = parseHexInt(s.substring(i + 1, i + 3));
        if (v < 0) throw new Error('URLDecoder: Illegal hex characters in escape (%) pattern - negative value');
        bytes.push(v & 0xff);
        i += 3;
      }
      if (i < n && s.charCodeAt(i) === 0x25) throw new Error('URLDecoder: Incomplete trailing escape (%) pattern');
      out += decoder.decode(Uint8Array.from(bytes));
    } else {
      out += s[i];
      i++;
    }
  }
  return out;
}

/** Java Integer.parseInt(s, 16) for two chars (a sign is allowed). */
function parseHexInt(s: string): number {
  let sign = 1;
  let digits = s;
  if (digits.startsWith('+') || digits.startsWith('-')) {
    if (digits.startsWith('-')) sign = -1;
    digits = digits.substring(1);
  }
  if (digits === '') throw new Error('URLDecoder: Illegal hex characters in escape (%) pattern');
  let v = 0;
  for (const ch of digits) {
    const c = ch.charCodeAt(0);
    const d = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x61 && c <= 0x66 ? c - 0x57 : c >= 0x41 && c <= 0x46 ? c - 0x37 : -1;
    if (d < 0) throw new Error('URLDecoder: Illegal hex characters in escape (%) pattern');
    v = v * 16 + d;
  }
  return sign * v;
}

/** Kotlin String.toDoubleOrNull (decimal forms; Java trims ASCII control/space first). */
function kotlinToDoubleOrNull(s: string): number | null {
  const t = s.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');
  if (!/^[+-]?(?:NaN|Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?)$/.test(t)) return null;
  return Number(t.replace(/[fFdD]$/, ''));
}

const WS = JavaRegex.whitespace;
const NUMBER_PREFIX = new RegExp(`^(?:${JavaRegexExt.ignoreCase('step')}${WS}*)?\\d{1,2}${WS}*[.)](?!\\d)${WS}*`, 'g');
/** An inline `(?i)` (no UNICODE_CASE) folds ASCII letters only. */
const ci = (text: string): string => text.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const PLAIN_SERVINGS = new RegExp(
  `^(?:${JavaRegexExt.ignoreCase('serves|servings?|serving')})?${WS}*:?${WS}*(\\d+)${WS}*(?:${JavaRegexExt.ignoreCase('servings?|people|persons|portions?')})?$`,
);
const SERVING_WORDS = new RegExp(`${JavaRegexExt.wordBoundary}(${ci('serves|serving|servings|people|persons|portions?')})${JavaRegexExt.wordBoundary}`, 'u');

const inRange = (digits: string | null | undefined): number | null => {
  if (digits == null) return null;
  const n = kotlinToIntOrNull(digits);
  return n !== null && n >= 1 && n <= 999 ? n : null;
};

export interface Sectioned {
  readonly lines: string[];
  readonly sections: (string | null)[];
}

export const RecipeKeeperHtmlParser = {
  block: 'div.recipe-details',

  /** resolvePhoto turns an img src into a path that exists in the zip, or null. */
  parse(html: Uint8Array, resolvePhoto: (src: string) => string | null): { recipes: RecipeKeeperRecipe[]; warnings: string[] } {
    const warnings: string[] = [];
    let doc;
    try {
      // jsoup reads the BOM / <meta charset>, and falls back to UTF-8.
      doc = Jsoup.parseBytes(html);
    } catch (e) {
      return { recipes: [], warnings: [`recipes.html could not be read: ${String(e)}`] };
    }
    const blocks = J.select(doc, RecipeKeeperHtmlParser.block);
    if (blocks.length === 0) return { recipes: [], warnings: ['No recipes found in recipes.html (no recipe-details blocks).'] };
    const reader = new RecipeKeeperBlockReader(resolvePhoto, warnings);
    const out: RecipeKeeperRecipe[] = [];
    for (const b of blocks) {
      const r = reader.read(b);
      if (r !== null) out.push(r);
    }
    return { recipes: out, warnings };
  },

  /** Heading lines ("For the glaze:", "TOPPING") label the lines after them. Used by the file importer too. */
  isHeading(line: string): boolean {
    const t = kotlinTrim(line);
    if (t === '' || t.length > 60) return false;
    if (t.endsWith(':')) return !kotlinIsBlank(t.substring(0, t.length - 1));
    const codes = [...t].flatMap((ch) => [...Array(ch.length).keys()].map((k) => ch.charCodeAt(k)));
    const letters = codes.filter(KotlinChar.isLetter);
    return t.length <= 40 && letters.length >= 3 && !codes.some(KotlinChar.isDigit) && letters.every(KotlinChar.isUpperCase);
  },

  /** "4" / "Serves 4" -> servings only; "Serves 6-8" -> 6 plus the text; "Makes 24" -> text only. */
  yieldOf(raw: string | null | undefined): [number | null, string | null] {
    const s = TextUtils.clean(raw);
    if (s === '') return [null, null];
    const plain = PLAIN_SERVINGS.exec(s);
    if (plain !== null) return [inRange(plain[1]), null];
    if (SERVING_WORDS.test(s)) return [inRange(/\d+/.exec(s)?.[0]), s];
    return [null, kotlinTake(s, 80)];
  },

  parseOne(block: JElement, resolvePhoto: (src: string) => string | null, warnings: string[], label: string): RecipeKeeperRecipe | null {
    const title = TextUtils.clean(valueOfFirst(block, 'name'));
    if (title === '') {
      warnings.push(`${label} has no name and was skipped.`);
      return null;
    }
    let recipeId = TextUtils.clean(valueOfFirst(block, 'recipeId'));
    if (recipeId === '') {
      // No id in the export: a stable stand-in from the title, so a re-import still matches.
      const synthetic = `title-${kotlinTake(sha1Hex(kotlinLowercase(title)), 12)}`;
      warnings.push(`"${title}" has no recipeId; used ${synthetic} instead.`);
      recipeId = synthetic;
    }
    const fav = valueOfFirst(block, 'recipeIsFavourite');
    const favourite = fav !== null && kotlinEqualsIgnoreCase(kotlinTrim(fav), 'true');
    const ratingText = valueOfFirst(block, 'recipeRating');
    const ratingValue = ratingText === null ? null : kotlinToDoubleOrNull(kotlinTrim(ratingText));
    const rating = ratingValue === null ? 0 : coerceIn(kotlinDoubleToInt(ratingValue), 0, 5);
    const course = nullIfEmpty(cleanOrNull(valueOfFirst(block, 'recipeCourse')));
    const categories: string[] = [];
    for (const it of all(block, 'recipeCategory')) {
      const c = TextUtils.clean(valueOf(it));
      if (c !== '' && !categories.includes(c)) categories.push(c);
    }
    const source = nullIfEmpty(cleanOrNull(valueOfFirst(block, 'recipeSource')));
    const [servings, yieldText] = RecipeKeeperHtmlParser.yieldOf(valueOfFirst(block, 'recipeYield'));
    const prep = TextUtils.minutes(valueOfFirst(block, 'prepTime'));
    const cook = TextUtils.minutes(valueOfFirst(block, 'cookTime'));
    const total = TextUtils.minutes(valueOfFirst(block, 'totalTime'));
    const ingredients = sectioned(linesIn(first(block, 'recipeIngredients')), false);
    const steps = sectioned(linesIn(first(block, 'recipeDirections')), true);
    const notesEl = J.selectFirst(block, '[itemprop=recipeNotes]') ?? J.selectFirst(block, '.recipe-notes');
    const notes = linesIn(notesEl).join('\n');
    const nutrition = new Map<string, string>();
    for (const el of J.select(block, '[itemprop^=recipeNut]')) {
      const key = kotlinTrim(removePrefix(J.attr(el, 'itemprop'), 'recipeNut'));
      const value = TextUtils.clean(valueOf(el));
      if (key !== '' && value !== '' && !nutrition.has(key)) nutrition.set(key, value);
    }
    const photos: string[] = [];
    for (const src of photoSources(block)) {
      const resolved = resolvePhoto(src);
      if (resolved === null) warnings.push(`"${title}": photo ${src} is not in the zip.`);
      else if (!photos.includes(resolved)) photos.push(resolved);
    }
    if (ingredients.lines.length === 0 && steps.lines.length === 0) warnings.push(`"${title}" has no ingredients or directions.`);
    const draft: ImportedDraft = {
      title,
      description: '',
      servings,
      yieldText,
      prepMinutes: prep,
      cookMinutes: cook,
      totalMinutes: total,
      ingredients: ingredients.lines,
      steps: steps.lines,
      sourceUrl: null,
      sourceName: source,
      photo: null,
      tags: [...(course === null ? [] : [course]), ...categories],
    };
    return {
      recipeId,
      draft,
      ingredientSections: ingredients.sections,
      stepSections: steps.sections,
      favourite,
      rating,
      course,
      categories,
      source,
      notes,
      nutrition,
      photoEntries: photos,
    };
  },
};

/** Reads blocks one at a time, so a big export can be streamed. Never throws; what it skips is in the warnings. */
export class RecipeKeeperBlockReader {
  private readonly seenIds = new Set<string>();
  private index = 0;
  constructor(
    private readonly resolvePhoto: (src: string) => string | null,
    private readonly warnings: string[],
  ) {}

  read(block: JElement): RecipeKeeperRecipe | null {
    const label = `Recipe ${++this.index}`;
    try {
      const recipe = RecipeKeeperHtmlParser.parseOne(block, this.resolvePhoto, this.warnings, label);
      if (recipe === null) return null;
      if (this.seenIds.has(recipe.recipeId)) {
        this.warnings.push(`${label} ("${recipe.draft.title}") repeats id ${recipe.recipeId}; skipped the second copy.`);
        return null;
      }
      this.seenIds.add(recipe.recipeId);
      return recipe;
    } catch (e) {
      this.warnings.push(`${label} could not be read and was skipped: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }
}

const nullIfEmpty = (s: string | null): string | null => (s === null || s === '' ? null : s);
const cleanOrNull = (s: string | null): string | null => (s === null ? null : TextUtils.clean(s));
const first = (block: JElement, prop: string): JElement | null => J.selectFirst(block, `[itemprop=${prop}]`);
const all = (block: JElement, prop: string): JElement[] => J.select(block, `[itemprop=${prop}]`);
const valueOfFirst = (block: JElement, prop: string): string | null => {
  const el = first(block, prop);
  return el === null ? null : valueOf(el);
};
/** `content` for meta (and anything carrying it), otherwise the element's text. Entities are already decoded. */
const valueOf = (el: JElement): string => (J.hasAttr(el, 'content') ? J.attr(el, 'content') : J.text(el));

/** One line per `<p>` (and per `<br>` inside one); blank lines dropped. Falls back to the block's own lines. */
function linesIn(el: JElement | null): string[] {
  if (el === null) return [];
  // Outermost only: the lines of one inside another are already among its own.
  const paragraphs = J.select(el, 'p').filter((p) => {
    for (const a of J.parents(p)) {
      if (a === el) return true;
      if (J.normalName(a) === 'p') return false;
    }
    return true;
  });
  // Plain text with line breaks of its own and no markup at all.
  if (J.children(el).length === 0) return kotlinLines(J.wholeText(el)).map((l) => TextUtils.clean(l)).filter((c) => c !== '');
  const raw = paragraphs.length === 0 ? TextUtils.linesOf(J.html(el)) : paragraphs.flatMap((p) => TextUtils.linesOf(J.html(p)));
  return raw.map((l) => TextUtils.clean(l)).filter((c) => c !== '');
}

function sectioned(lines: readonly string[], stripNumbers: boolean): Sectioned {
  const out: string[] = [];
  const sections: (string | null)[] = [];
  let current: string | null = null;
  for (const line of lines) {
    if (RecipeKeeperHtmlParser.isHeading(line)) {
      const h = kotlinTrim(trimEndChars(line, ': '));
      current = h === '' ? null : h;
      continue;
    }
    const text = stripNumbers ? stripStepNumber(line) : line;
    if (text === '') continue;
    out.push(text);
    sections.push(current);
  }
  return { lines: out, sections };
}

/** "1. Heat" / "2) Stir" / "Step 3. Bake" -> the text. "1.5 hours" and "350°F" are left alone. */
function stripStepNumber(line: string): string {
  const stripped = kotlinTrim(line.replace(NUMBER_PREFIX, ''));
  return stripped === '' ? line : stripped;
}

/** Main photo first, then photo0, photo1, ... in number order. */
function photoSources(block: JElement): string[] {
  const main = J.select(block, 'img.recipe-photo').map((it) => J.attr(it, 'src'));
  const extras = J.select(block, 'img[itemprop^=photo]')
    .map((it, i) => ({ it, i, n: kotlinToIntOrNull(removePrefix(J.attr(it, 'itemprop'), 'photo')) ?? 2147483647 }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map((x) => J.attr(x.it, 'src'));
  const out: string[] = [];
  for (const s of [...main, ...extras]) {
    const t = kotlinTrim(s);
    if (t !== '' && !out.includes(t)) out.push(t);
  }
  return out;
}
