// Port of coquina_flutter lib/domain/tidy/clean_up.dart (Kotlin CleanUp.kt): "Clean up recipes", the `tidy` AI kind
// (one recipe per use), its payload, the app's own guard on top of the server's, and applying an accepted answer.
//
// Regex notes, as in the Dart port: the step-numbering pattern is Kotlin IGNORE_CASE, so letters are spelled as
// classes (ci / ignoreCaseLetter) and matched case-sensitively; Java `\s` is ASCII only. The apostrophe pattern
// `(?<=\p{L})['’](?=\p{L})` is applied by hand (dropApostrophes): java.util.regex runs that lookbehind over ONE char,
// so a supplementary letter before the apostrophe does not count.
import { GroceryMerger } from '../grocery/merger';
import { kotlinJsonEncode } from '../kotlin/json';
import { JavaRegex, JavaRegexExt, kotlinIsBlank, kotlinLowercase, kotlinTrim, removePrefix, removeSuffix } from '../kotlin/strings';
import { copyRecipe, ingredientsEqual, stepsEqual, stringsEqual, type Recipe } from '../model/models';
import { OptionalIngredients } from '../model/optionalIngredients';
import type { Ingredient, Step } from '../model/units';
import { IngredientParser } from '../parse/parsing';
import { AiAnswers, AiJson, type AiAnswer } from './organize';
import { FoodClaims, RecipeNumbers } from './recipeTextGuard';

/** A checked rewrite of one recipe's text. Same number of lines as the original, every number kept. */
export interface CleanedText {
  readonly title: string;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
  readonly changes: readonly string[];
}

export const cleanedText = (
  title: string,
  ingredients: readonly string[],
  steps: readonly string[],
  changes: readonly string[],
): CleanedText => ({ title, ingredients, steps, changes });

const ktStrings = (xs: readonly string[]): string => `[${xs.join(', ')}]`;

export const cleanedTextToString = (c: CleanedText): string =>
  `CleanedText(title=${c.title}, ingredients=${ktStrings(c.ingredients)}, steps=${ktStrings(c.steps)}, changes=${ktStrings(c.changes)})`;

/** One line the review shows: what it says now and what it would say. */
export interface LineChange {
  readonly before: string;
  readonly after: string;
}

export const lineChangeToString = (c: LineChange): string => `LineChange(before=${c.before}, after=${c.after})`;

const WS = JavaRegex.whitespace;
const NUMBERING_RX = new RegExp(
  `^(?:${JavaRegexExt.ignoreCase('step')}${WS}*(\\d{1,3})${WS}*[.):-]?|(\\d{1,3})${WS}*[.):])(?:${WS}+|(?=${JavaRegexExt.ignoreCaseLetter}))`,
);
const NOT_NORM_WORD = /[^\p{L}\p{N}½⅓⅔¼¾⅛⅜⅝⅞]+/gu;
const LETTERS = /\p{L}+/gu;
const APOSTROPHE_BEFORE_LETTER = /['’](?=\p{L})/gu;
const ONE_LETTER = /^\p{L}$/u;

const norm = (s: string): string => kotlinTrim(kotlinLowercase(RecipeNumbers.plain(s)).replace(NOT_NORM_WORD, ' '));

/** Words that say nothing about which food it is. ("or" does: butter or oil is not butter and oil.) */
const FILLER = new Set([
  'a', 'an', 'the', 'of', 'and', 'about', 'approximately', 'approx', 'plus', 'to', 'for', 'in', 'with', 'into',
  'step', 'then', 'it', 'is', 'are', 'be', 'at',
]);

/** Short forms and what they stand for. Anything else that merely starts alike (egg / eggplant) is another food. */
const ABBREVIATIONS: ReadonlyMap<string, string> = new Map([
  ['choc', 'chocolate'], ['pkg', 'package'], ['pkgs', 'package'], ['pkt', 'packet'], ['lg', 'large'], ['lrg', 'large'],
  ['sm', 'small'], ['med', 'medium'], ['veg', 'vegetable'], ['marg', 'margarine'], ['parm', 'parmesan'], ['mozz', 'mozzarella'],
  ['worc', 'worcestershire'], ['conf', 'confectioner'], ['powd', 'powdered'], ['gran', 'granulated'], ['mayo', 'mayonnaise'],
  ['chix', 'chicken'], ['env', 'envelope'], ['ctn', 'carton'], ['btl', 'bottle'], ['evap', 'evaporated'], ['cond', 'condensed'],
  ['refrig', 'refrigerated'], ['reg', 'regular'], ['temp', 'temperature'], ['opt', 'optional'], ['till', 'until'],
  ['til', 'until'], ['xtra', 'extra'],
]);

/** Real words one typo apart: swapping one for another is never a spelling fix. */
const REAL_WORDS = new Set([
  'butter', 'batter', 'bitter', 'custard', 'mustard', 'sherry', 'cherry', 'berry', 'pasta', 'paste', 'chive',
  'chile', 'boiled', 'broiled', 'boil', 'broil', 'roast', 'toast', 'roasted', 'toasted', 'steak', 'steam',
  'steamed', 'shallot', 'scallop', 'riced', 'diced', 'sliced', 'peach', 'bread', 'breaded', 'cream', 'creamed',
  'beans', 'beats', 'bacon', 'baked', 'flour', 'floured', 'flower', 'walnut', 'chestnut', 'grated', 'stewed',
  'stirred', 'clove', 'olive', 'onion', 'lemon', 'melon', 'grape', 'grate', 'sweet', 'wheat', 'white', 'whole',
  'heavy', 'light',
]);

/** Words that decide how a step is cooked. */
const COOKING = new Set([
  'no', 'not', 'never', 'without', 'until', 'unless', 'before', 'after', 'low', 'medium', 'high', 'warm', 'cold',
  'hot', 'boil', 'simmer', 'broil', 'bake', 'roast', 'fry', 'grill', 'saute', 'steam', 'poach', 'raw', 'cooked',
  'pink', 'cover', 'uncover', 'drain', 'chill', 'freeze', 'refrigerate', 'preheat', 'optional', 'or',
]);

const letterRuns = (s: string): string[] => [...s.matchAll(LETTERS)].map((m) => m[0]);

const foodWords = (line: string): string[] =>
  letterRuns(kotlinLowercase(RecipeNumbers.plain(line)))
    .filter((it) => it.length > 1 && !FILLER.has(it) && !RecipeNumbers.unitOf.has(it) && !RecipeNumbers.words.has(it))
    .map(GroceryMerger.singular);

/** Nearly the same word: a fixed spelling, or the long form of an abbreviation ("choc" / "chocolate"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if ((ABBREVIATIONS.get(a) ?? a) === (ABBREVIATIONS.get(b) ?? b)) return true;
  if (REAL_WORDS.has(a) && REAL_WORDS.has(b)) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  // Salted and unsalted, sweetened and unsweetened, bone and boneless: alike in letters, not the same food.
  if (long.startsWith('un') && removePrefix(long, 'un') === short) return false;
  if (long.endsWith('less') && removeSuffix(long, 'less') === short) return false;
  const allowed = long.length >= 8 ? 2 : long.length >= 5 ? 1 : 0;
  return RecipeNumbers.editDistance(short, long) <= allowed;
}

const unitsOf = (line: string): string[] =>
  letterRuns(kotlinLowercase(RecipeNumbers.plain(line))).flatMap((it) => {
    const u = RecipeNumbers.unitOf.get(it);
    return u === undefined ? [] : [u];
  });

/** Kotlin MutableList.remove(element): the first occurrence. */
function removeFirst(xs: string[], x: string): void {
  const i = xs.indexOf(x);
  if (i >= 0) xs.splice(i, 1);
}

function cookingWord(word: string): string | null {
  let w: string;
  switch (word) {
    case 'dont': case 'cannot': case 'cant': case 'wont': case 'shouldnt': case 'isnt': w = 'not'; break;
    case 'till': case 'til': case 'untill': case 'untl': w = 'until'; break;
    case 'med': w = 'medium'; break;
    case 'sauté': case 'sautéed': case 'sautéing': w = 'saute'; break;
    case 'opt': w = 'optional'; break;
    case 'fried': w = 'fry'; break;
    case 'frozen': case 'froze': w = 'freeze'; break;
    default: w = word;
  }
  if (COOKING.has(w)) return w;
  const stems = [
    removeSuffix(w, 'ing'),
    removeSuffix(w, 'ed'),
    removeSuffix(w, 's'),
    `${removeSuffix(w, 'ing')}e`,
    `${removeSuffix(w, 'ed')}e`,
    removeSuffix(w, 'd'),
  ];
  return stems.find((it) => COOKING.has(it)) ?? null;
}

/** Kotlin `s.replace(Regex("(?<=\\p{L})['’](?=\\p{L})"), "")`, with Java's one-char lookbehind. */
const dropApostrophes = (s: string): string =>
  s.replace(APOSTROPHE_BEFORE_LETTER, (m: string, i: number) => (i > 0 && ONE_LETTER.test(s[i - 1]!) ? '' : m));

const cookingWords = (line: string): string[] =>
  letterRuns(dropApostrophes(kotlinLowercase(RecipeNumbers.plain(line)))).flatMap((it) => {
    const w = cookingWord(it);
    return w === null ? [] : [w];
  });

function problem(before: readonly string[], after: readonly string[], steps: boolean): string | null {
  if (before.length !== after.length) return 'line count';
  let allNumbered = before.length > 1;
  for (let i = 0; allNumbered && i < before.length; i++) if (CleanUpLogic.withoutNumbering(before[i]!, i) === null) allNumbered = false;
  const originals = before.map(norm);
  for (let i = 0; i < before.length; i++) {
    const b = before[i]!;
    const a = after[i]!;
    if (kotlinIsBlank(b) !== kotlinIsBlank(a)) return 'blank line';
    const bare = steps || allNumbered ? CleanUpLogic.withoutNumbering(b, i) : null;
    if (!RecipeNumbers.same(b, a) && !(bare !== null && RecipeNumbers.same(bare, a))) return 'number';
    if (!FoodClaims.same(b, a)) return 'diet or allergy word';
    const now = norm(a);
    if (now !== '' && now !== originals[i]) {
      for (let j = 0; j < originals.length; j++) if (j !== i && originals[j] === now) return 'moved line';
    }
  }
  return null;
}

/** Kotlin list[i]: throws IndexOutOfBoundsException past the end. */
function at<T>(xs: readonly T[], i: number): T {
  if (i < 0 || i >= xs.length) throw new RangeError(`Index ${i} out of bounds for length ${xs.length}`);
  return xs[i]!;
}

const applyIngredient = (old: Ingredient, line: string): Ingredient =>
  line === (kotlinIsBlank(old.raw) ? old.name : old.raw) ? old : OptionalIngredients.keepFlags(old, IngredientParser.parse(line, old.section));

const applyStep = (old: Step, line: string): Step =>
  line === old.text ? old : { ...old, text: line, highlights: old.highlights.filter((it) => line.includes(it)) };

/** "Clean up recipes": the `tidy` AI kind (one recipe per use), its payload, the app's own guard, and applying it. */
export const CleanUpLogic = {
  /** Kotlin MAX_PAYLOAD_CHARS: a longer recipe would likely run out of time on the server. */
  maxPayloadChars: 12000,

  ingredientLines: (r: Recipe): string[] => r.ingredients.map((it) => (kotlinIsBlank(it.raw) ? it.name : it.raw)),

  stepLines: (r: Recipe): string[] => r.steps.map((it) => it.text),

  /** `{"title":...,"ingredients":[...],"steps":[...]}` exactly as kotlinx prints it. */
  payload: (r: Recipe): string =>
    kotlinJsonEncode({ title: r.title, ingredients: CleanUpLogic.ingredientLines(r), steps: CleanUpLogic.stepLines(r) }),

  /** Todd's change (1.0.38): batch Clean up (`tidybatch`); ids are the recipes' places ("r0", "r1", ...). */
  batchPayload: (recipes: readonly Recipe[]): string =>
    kotlinJsonEncode({
      recipes: recipes.map((r, i) => ({
        id: `r${i}`,
        title: r.title,
        ingredients: CleanUpLogic.ingredientLines(r),
        steps: CleanUpLogic.stepLines(r),
      })),
    }),

  hasText: (r: Recipe): boolean => r.ingredients.length > 0 || r.steps.length > 0,

  tooLong: (r: Recipe): boolean => CleanUpLogic.payload(r).length > CleanUpLogic.maxPayloadChars,

  parse(r: Recipe, text: string): AiAnswer<CleanedText> {
    const o = AiJson.parseObject(text);
    if (o === null) return AiAnswers.refused('unreadable');
    if (AiJson.isStub(o)) return AiAnswers.stub;
    const title = AiJson.text(o, 'title');
    if (title === null) return AiAnswers.refused('unreadable');
    const ingredients = AiJson.texts(o, 'ingredients');
    if (ingredients === null) return AiAnswers.refused('unreadable');
    const steps = AiJson.texts(o, 'steps');
    if (steps === null) return AiAnswers.refused('unreadable');
    const changes = AiJson.texts(o, 'changes');
    if (changes === null) return AiAnswers.refused('unreadable');
    return CleanUpLogic.check(
      r,
      cleanedText(kotlinTrim(title), ingredients.map(kotlinTrim), steps.map(kotlinTrim), changes.map(kotlinTrim).filter((t) => t !== '')),
    );
  },

  /** The app's own guard, on top of the server's. Refuses the whole answer when a line or a number went missing; a
   * line that gained or lost a food word, or a step that says something else, keeps its original text. Throws where
   * RecipeNumbers throws (Kotlin does too). */
  check(r: Recipe, answer: CleanedText): AiAnswer<CleanedText> {
    if (kotlinIsBlank(r.title) !== kotlinIsBlank(answer.title)) return AiAnswers.refused('title');
    if (!RecipeNumbers.same(r.title, answer.title) || !FoodClaims.same(r.title, answer.title)) return AiAnswers.refused('title');
    const ing = CleanUpLogic.ingredientLines(r);
    const steps = CleanUpLogic.stepLines(r);
    const ingredientProblem = problem(ing, answer.ingredients, false);
    if (ingredientProblem !== null) return AiAnswers.refused(ingredientProblem);
    const stepProblem = problem(steps, answer.steps, true);
    if (stepProblem !== null) return AiAnswers.refused(stepProblem);
    const original = [r.title, ...ing, ...steps].join(' . ');
    if (FoodClaims.adds(original, answer.changes.join(' . '))) return AiAnswers.refused('diet or allergy word');
    const foods = new Set(ing.flatMap(foodWords));
    const kept = answer.ingredients.map((line, i) => (CleanUpLogic.sameFood(ing[i]!, line) ? line : ing[i]!));
    const keptSteps = answer.steps.map((line, i) => (CleanUpLogic.sameStep(steps[i]!, line, foods) ? line : steps[i]!));
    const changes = stringsEqual(kept, answer.ingredients) && stringsEqual(keptSteps, answer.steps) ? answer.changes : [];
    return AiAnswers.ok({ ...answer, ingredients: kept, steps: keptSteps, changes });
  },

  /** "2. Mix" as the second line, without its numbering; null when the line carries none. Kotlin `internal`. */
  withoutNumbering(line: string, index: number): string | null {
    const s = kotlinTrim(RecipeNumbers.plain(line));
    const m = NUMBERING_RX.exec(s);
    if (m === null) return null;
    const g1 = m[1] ?? '';
    const n = Number.parseInt(g1 === '' ? (m[2] ?? '') : g1, 10);
    return n === index + 1 ? s.substring(m.index + m[0].length) : null;
  },

  /** The same food words in the same order ("salt ... sugar" is not "sugar ... salt"). Kotlin `internal`. */
  sameFood(before: string, after: string): boolean {
    const b = foodWords(after);
    // A misspelled unit ("tabelspoons") reads as a food word on one side only: it is a unit the new line gained.
    const gained = unitsOf(after);
    for (const it of unitsOf(before)) removeFirst(gained, it);
    let pos = 0;
    for (const w of foodWords(before)) {
      if (pos < b.length && sameWord(w, b[pos]!)) pos++;
      else {
        const unit = gained.find((it) => RecipeNumbers.misspelled(w, it));
        if (unit === undefined) return false;
        removeFirst(gained, unit);
      }
    }
    return pos === b.length;
  },

  /** A tidied step may lose stray text, but never gains a word, keeps its order, its cooking words and every food of
   * this recipe, and keeps at least half of what it said. Kotlin `internal`. */
  sameStep(before: string, after: string, foods: ReadonlySet<string>): boolean {
    if (!stringsEqual(cookingWords(before), cookingWords(after))) return false;
    const a = foodWords(dropApostrophes(before));
    const b = foodWords(dropApostrophes(after));
    let pos = 0;
    for (const w of a) {
      if (pos < b.length && sameWord(w, b[pos]!)) pos++;
      else if (foods.has(w)) return false;
    }
    return pos === b.length && b.length * 2 >= a.length;
  },

  /** What would change, line by line, in reading order. Empty = nothing to fix. */
  diff(r: Recipe, cleaned: CleanedText): LineChange[] {
    const zip = (a: readonly string[], b: readonly string[]): [string, string][] =>
      a.slice(0, Math.min(a.length, b.length)).map((x, i) => [x, b[i]!]);
    const pairs: [string, string][] = [
      [r.title, cleaned.title],
      ...zip(CleanUpLogic.ingredientLines(r), cleaned.ingredients),
      ...zip(CleanUpLogic.stepLines(r), cleaned.steps),
    ];
    return pairs.filter(([a, b]) => a !== b).map(([before, after]) => ({ before, after }));
  },

  /** Only the lines that changed are re-read; everything else stays. A Simplify version of steps that changed is
   * dropped. Throws when cleaned has fewer lines than the recipe (Kotlin IndexOutOfBoundsException). */
  apply(r: Recipe, cleaned: CleanedText): Recipe {
    return copyRecipe(r, {
      simplifiedSteps: stringsEqual(cleaned.steps, CleanUpLogic.stepLines(r)) ? r.simplifiedSteps : null,
      title: kotlinIsBlank(cleaned.title) ? r.title : cleaned.title,
      ingredients: r.ingredients.map((it, i) => applyIngredient(it, at(cleaned.ingredients, i))),
      steps: r.steps.map((it, i) => applyStep(it, at(cleaned.steps, i))),
    });
  },

  /** The same text that was sent: false = the recipe was edited since. */
  sameText: (a: Recipe, b: Recipe): boolean =>
    a.title === b.title && ingredientsEqual(a.ingredients, b.ingredients) && stepsEqual(a.steps, b.steps),
};
