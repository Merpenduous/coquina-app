// Port of coquina_flutter lib/domain/tidy/tidy_filters.dart. Todd's change (1.0.25): the app's half of the Clean up /
// Organize repair (the server's half is repairAnswer in functions/lib/aiGuards.js). Kept apart from CleanUpLogic and
// OrganizeLogic on purpose: those stay a line-for-line port of the frozen Kotlin code, and these run around them.
import { copyRecipe, COURSE_LABELS, COURSES, type Recipe } from '../model/models';
import { CleanUpLogic, cleanedText, type CleanedText } from './cleanUp';
import { OrganizeLogic, type OrganizeSuggestion } from './organize';
import { FoodClaims, RecipeNumbers } from './recipeTextGuard';

/** Dart String.trim: JS trim plus U+0085. */
export const dartTrim = (s: string): string => s.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');
export const dartTrimLeft = (s: string): string => s.replace(/^[\s\u0085]+/, '');

/** Dart int.tryParse without a radix: optional sign, decimal or 0x hex, surrounding whitespace ignored; null past
 * Int64. Returned as a JS number (only small values matter to callers). */
export function dartIntTryParse(s: string): number | null {
  const m = /^([+-]?)(?:0[xX]([0-9a-fA-F]+)|([0-9]+))$/.exec(dartTrim(s));
  if (m === null) return null;
  const v = m[2] !== undefined ? BigInt(`0x${m[2]}`) : BigInt(m[3]!);
  const signed = m[1] === '-' ? -v : v;
  if (signed > 0x7fffffffffffffffn || signed < -0x8000000000000000n) return null;
  return Number(signed);
}

/** Mirrors STOP_WORDS in functions/lib/aiGuards.js. */
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'for', 'from', 'has', 'have', 'how', 'i', 'if',
  'in', 'into', 'is', 'it', 'its', 'no', 'not', 'of', 'on', 'or', 'so', 'than', 'that', 'the', 'then', 'this', 'to',
  'too', 'us', 'we', 'what', 'when', 'with', 'you', 'your', 'yours', 'our', 'very', 'just', 'only', 'also', 'more',
  'most', 'some', 'any', 'all', 'each', 'per', 'via', 'etc', 'misc', 'other', 'others', 'none', 'recipe', 'recipes',
]);
const NOT_LETTER = /[^\p{L}]/gu;
const WORD_SPLIT = /[^\p{L}\p{N}']+/u;
const A_LETTER = /\p{L}/u;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function scrubOne(batch: readonly Recipe[], courses: ReadonlySet<string>, o: Obj): Obj {
  const at = typeof o['id'] === 'string' ? dartIntTryParse(o['id']) : null;
  if (at === null || at < 1 || at > batch.length) return o; // parse refuses an unknown id
  const r = batch[at - 1]!;
  const stated = [r.title, ...r.tags, ...r.ingredients.map((it) => `${it.raw} . ${it.name}`)].join(' . ');
  const keepTag = (t: unknown): boolean => typeof t === 'string' && !TidyFilters.isJunkTag(t) && !FoodClaims.adds(stated, t);
  const out: Obj = { ...o };
  if (Array.isArray(o['tags'])) out['tags'] = (o['tags'] as unknown[]).filter(keepTag);
  const c = o['cuisine'];
  if (typeof c === 'string' && dartTrim(c) !== '' && !keepTag(c)) out['cuisine'] = '';
  if (Array.isArray(o['courses'])) out['courses'] = (o['courses'] as unknown[]).filter((x) => typeof x === 'string' && courses.has(x));
  return out;
}

export const TidyFilters = {
  stopWords: STOP_WORDS as ReadonlySet<string>,

  /** A stop-word, a single letter, a number, an amount or punctuation: never worth keeping as a tag. */
  isJunkTag(tag: string): boolean {
    const t = dartTrim(tag);
    if (t === '') return true;
    if (t.replace(NOT_LETTER, '').length < 2) return true; // "A", "12", "1/2", "--", "3 C"
    const words = t.toLowerCase().split(WORD_SPLIT).filter((w) => w !== '');
    return words.length > 0 && words.every((w) => STOP_WORDS.has(w) || !A_LETTER.test(w));
  },

  /** cleaned with every trivially edited line (and title) put back as it was. The model's list of changes is passed
   * on only when no line was put back, since it may describe one that was. */
  dropTrivial(r: Recipe, cleaned: CleanedText): CleanedText {
    const ing = CleanUpLogic.ingredientLines(r);
    const steps = CleanUpLogic.stepLines(r);
    const keep = (before: readonly string[], after: readonly string[]): string[] =>
      after.map((a, i) => (i < before.length && RecipeNumbers.isTrivialEdit(before[i]!, a) ? before[i]! : a));
    const title = RecipeNumbers.isTrivialEdit(r.title, cleaned.title) ? r.title : cleaned.title;
    const keptIng = keep(ing, cleaned.ingredients);
    const keptSteps = keep(steps, cleaned.steps);
    const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
    const undone = title !== cleaned.title || !same(keptIng, cleaned.ingredients) || !same(keptSteps, cleaned.steps);
    return cleanedText(title, keptIng, keptSteps, undone ? [] : cleaned.changes);
  },

  /** The Organize answer text for batch (ids "1".."n" by position) with claim tags, junk tags and unknown courses
   * taken out, unknown and repeated ids dropped, and a recipe left out put back with no suggestion (Todd's feedback,
   * 1.0.35: "Organize keeps stopping early"). Text that is not a JSON object with a "recipes" list comes back as is. */
  scrubOrganizeAnswer(batch: readonly Recipe[], text: string): string {
    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      return text;
    }
    if (!isObj(decoded) || !Array.isArray(decoded['recipes'])) return text;
    const courses = new Set(COURSES.map((c) => COURSE_LABELS[c]));
    const seen = new Set<string>();
    const recipes: unknown[] = [];
    for (const el of decoded['recipes'] as unknown[]) {
      if (!isObj(el)) continue;
      const rawId = el['id'];
      // Dart reads an int id; JSON.parse cannot tell 5 from 5.0, so an integral number counts (a deviation only for 5.0).
      const id = typeof rawId === 'string' ? dartTrim(rawId) : typeof rawId === 'number' && Number.isInteger(rawId) ? `${rawId}` : null;
      const at = id === null ? null : dartIntTryParse(id);
      if (at === null || at < 1 || at > batch.length || seen.has(`${at}`)) continue;
      seen.add(`${at}`);
      const one = scrubOne(batch, courses, { ...el, id: `${at}` });
      if (!Array.isArray(one['courses'])) one['courses'] = [];
      if (!Array.isArray(one['tags'])) one['tags'] = [];
      recipes.push(one);
    }
    for (let i = 1; i <= batch.length; i++) {
      if (!seen.has(`${i}`)) recipes.push({ id: `${i}`, courses: [], tags: [], cuisine: '' });
    }
    return JSON.stringify({ ...decoded, recipes });
  },

  /** OrganizeLogic.apply, then without the junk tags the recipe already had ("If"). */
  applyOrganize(r: Recipe, s: OrganizeSuggestion, replace: boolean): Recipe {
    const next = OrganizeLogic.apply(r, s, replace);
    const tags = next.tags.filter((t) => !TidyFilters.isJunkTag(t));
    return tags.length === next.tags.length ? next : copyRecipe(next, { tags });
  },
};
