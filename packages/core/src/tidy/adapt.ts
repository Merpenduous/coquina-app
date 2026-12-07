// Port of coquina_flutter lib/domain/tidy/adapt.dart and adapt_precheck.dart. Todd's changes (1.0.21, 1.0.22):
// "Adapt to my preferences", the `adapt` AI kind (one use), its payload, the app's own check of the answer on top of
// the server's (functions lib/aiGuards.js adaptProblem), the review lines and the NEW copy it is saved as. The original
// recipe is never changed. Swaps are the point; what is still refused, as on the server: an empty rewrite, and any
// diet or allergy word the original did not already have. AdaptPreCheck flags the obvious no-gos on the phone before
// any use is spent.
import { kotlinJsonEncode } from '../kotlin/json';
import { kotlinIsBlank, kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import { recipe, type Recipe } from '../model/models';
import { OptionalIngredients } from '../model/optionalIngredients';
import { step } from '../model/units';
import { IngredientParser } from '../parse/parsing';
import { DietTags } from '../search/dietTags';
import { CleanUpLogic, cleanedText, type CleanedText, type LineChange } from './cleanUp';
import { AiAnswers, AiJson, type AiAnswer } from './organize';
import { FoodClaims } from './recipeTextGuard';
import { dartTrim, dartTrimLeft } from './tidyFilters';

/** What the model judged before rewriting. */
export type AdaptVerdict = 'adaptable' | 'partly' | 'not';

/** A checked adapt answer. text is empty for "not"; unmet = the preferences a "partly" answer could not meet;
 * saveToken = what Save sends back so the server charges the one use then. */
export interface AdaptAnswer {
  readonly verdict: AdaptVerdict;
  readonly text: CleanedText;
  readonly unmet: readonly string[];
  readonly reason: string;
  readonly saveToken: string | null;
}

/** Paid only when saved (the server gave the use back and holds saveToken). */
export const paysOnSave = (a: AdaptAnswer): boolean => a.verdict === 'partly';

const BANNER_BOLD = 'Auto-adapted.';
const BANNER_REST = 'Not for allergies or medical diets. Check every ingredient.';
const BANNER_TEXT = `${BANNER_BOLD} ${BANNER_REST}`;
const TITLE_SUFFIX = ' (adapted)';
const MAX_PREFERENCES = 8;
const MAX_PREFERENCE_CHARS = 120;

const nonBlankLines = (l: readonly string[]): string[] => l.map(kotlinTrim).filter((t) => t !== '');

export const AdaptLogic = {
  /** The suggestion chips. Plain words; none of them is a diet name with a promise. */
  suggestions: [
    'No dairy', 'No gluten', 'No eggs', 'Vegetarian swap', 'Vegan swap', 'Less spicy', 'No mushrooms', 'Use chicken instead of beef',
  ] as readonly string[],

  /** Todd's exact words; functions config.js ADAPT_DISCLAIMER holds the same text: change both and bump the version. */
  disclaimerText:
    'Adapted recipes are created automatically as a convenience. They may miss ' +
    'ingredients, substitutions or cross-contact. Do not rely on them for food allergies, intolerances or medical ' +
    'diets. Always check every label and ingredient yourself.',
  disclaimerVersion: 1,

  bannerText: BANNER_TEXT,
  bannerBold: BANNER_BOLD,
  bannerRest: BANNER_REST,
  titleSuffix: TITLE_SUFFIX,
  maxPreferences: MAX_PREFERENCES,
  maxPreferenceChars: MAX_PREFERENCE_CHARS,
  maxPayloadChars: CleanUpLogic.maxPayloadChars,

  /** The preferences to send: trimmed, blank and repeated ones (any case) left out, at most 8. */
  preferences(picked: Iterable<string>): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of picked) {
      let p = kotlinTrim(raw).replace(/\s+/g, ' ');
      if (p === '') continue;
      if (p.length > MAX_PREFERENCE_CHARS) p = kotlinTrim(p.substring(0, MAX_PREFERENCE_CHARS));
      const key = kotlinLowercase(p);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
      if (out.length === MAX_PREFERENCES) break;
    }
    return out;
  },

  hasText: (r: Recipe): boolean => CleanUpLogic.hasText(r),

  /** `{"title", "ingredients", "steps", "preferences"}` (functions lib/aiKinds.js `adapt`). */
  payload: (r: Recipe, preferences: readonly string[]): string =>
    kotlinJsonEncode({
      title: r.title,
      ingredients: CleanUpLogic.ingredientLines(r),
      steps: CleanUpLogic.stepLines(r),
      preferences: [...preferences],
    }),

  tooLong: (r: Recipe, preferences: readonly string[]): boolean => AdaptLogic.payload(r, preferences).length > AdaptLogic.maxPayloadChars,

  /** `{"token"}` for the `adaptsave` kind. */
  savePayload: (token: string): string => kotlinJsonEncode({ token }),

  parse(r: Recipe, text: string): AiAnswer<AdaptAnswer> {
    const o = AiJson.parseObject(text);
    if (o === null) return AiAnswers.refused('unreadable');
    if (AiJson.isStub(o)) return AiAnswers.stub;
    // A 1.0.21 server sends no verdict (it charged when asked): read as "adaptable".
    const v = o.get('verdict');
    const verdict: AdaptVerdict = v === 'partly' ? 'partly' : v === 'not' ? 'not' : 'adaptable';
    const reason = kotlinTrim(AiJson.text(o, 'reason') ?? '');
    if (verdict === 'not') return AiAnswers.ok({ verdict, text: cleanedText('', [], [], []), unmet: [], reason, saveToken: null });
    const title = AiJson.text(o, 'title');
    const ingredients = AiJson.texts(o, 'ingredients');
    const steps = AiJson.texts(o, 'steps');
    const changes = AiJson.texts(o, 'changes');
    if (title === null || ingredients === null || steps === null || changes === null) return AiAnswers.refused('unreadable');
    const unmet = nonBlankLines(AiJson.texts(o, 'unmetPreferences') ?? []);
    const token = o.get('saveToken');
    const checked = AdaptLogic.check(r, cleanedText(kotlinTrim(title), nonBlankLines(ingredients), nonBlankLines(steps), nonBlankLines(changes)));
    if (checked.kind !== 'ok') return checked as AiAnswer<never>;
    return AiAnswers.ok({ verdict, text: checked.value, unmet, reason, saveToken: typeof token === 'string' && token !== '' ? token : null });
  },

  /** The app's own check. Swaps are allowed; an empty rewrite or a new diet / allergy word is refused. */
  check(r: Recipe, answer: CleanedText): AiAnswer<CleanedText> {
    if (kotlinIsBlank(answer.title)) return AiAnswers.refused('title');
    if (r.ingredients.length > 0 && answer.ingredients.length === 0) return AiAnswers.refused('ingredients');
    if (r.steps.length > 0 && answer.steps.length === 0) return AiAnswers.refused('steps');
    // " . " keeps the lines apart, so words from two lines never join into one claim ("dairy" / "free").
    const original = [r.title, ...CleanUpLogic.ingredientLines(r), ...CleanUpLogic.stepLines(r)].join(' . ');
    const rewritten = [answer.title, ...answer.ingredients, ...answer.steps, ...answer.changes].join(' . ');
    if (FoodClaims.adds(original, rewritten)) return AiAnswers.refused('diet or allergy word');
    return AiAnswers.ok(answer);
  },

  /** The review: the title, then ingredients and steps paired by position. A line only on one side shows against "".
   * Unchanged lines are left out. */
  diff(r: Recipe, adapted: CleanedText): LineChange[] {
    const out: LineChange[] = [];
    const pair = (a: readonly string[], b: readonly string[]): void => {
      for (let i = 0; i < a.length || i < b.length; i++) {
        const before = i < a.length ? a[i]! : '';
        const after = i < b.length ? b[i]! : '';
        if (before !== after) out.push({ before, after });
      }
    };
    if (r.title !== adapted.title) out.push({ before: r.title, after: adapted.title });
    pair(CleanUpLogic.ingredientLines(r), adapted.ingredients);
    pair(CleanUpLogic.stepLines(r), adapted.steps);
    return out;
  },

  copyTitle(title: string): string {
    const t = kotlinTrim(title);
    return t.endsWith(kotlinTrim(TITLE_SUFFIX)) ? t : `${t}${TITLE_SUFFIX}`;
  },

  /** The notes of the saved copy: the banner line first, then what was asked, what could not be changed, what changed,
   * then the original's notes. */
  copyNotes(original: Recipe, preferences: readonly string[], adapted: CleanedText, unmet: readonly string[] = []): string {
    const asked = [`Made from "${original.title}". You asked for: ${preferences.join(', ')}.`];
    if (unmet.length > 0) asked.push(`Not changed: ${unmet.join(', ')}.`);
    const parts = [BANNER_TEXT, asked.join('\n')];
    if (adapted.changes.length > 0) parts.push(['What changed:', ...adapted.changes.map((c) => `- ${c}`)].join('\n'));
    if (!kotlinIsBlank(original.notes)) parts.push(AdaptLogic.notesWithoutBanner(original.notes));
    return parts.join('\n\n');
  },

  /** The notes start with the banner line (an adapted copy, wherever it was made). */
  hasBanner: (notes: string): boolean => dartTrim(dartTrimLeft(notes).split('\n')[0]!) === BANNER_TEXT,

  /** The notes without the banner line (and the blank lines after it); unchanged when there is none. */
  notesWithoutBanner(notes: string): string {
    if (!AdaptLogic.hasBanner(notes)) return notes;
    return dartTrimLeft(dartTrimLeft(notes).split('\n').slice(1).join('\n'));
  },

  /** A NEW recipe (blank id: the repository gives it one): never the original overwritten. Rating, favorite, cook count
   * and Simplify start empty, and the original's diet tags are not carried over. Photo and source stay. */
  copy(original: Recipe, preferences: readonly string[], adapted: CleanedText, unmet: readonly string[] = []): Recipe {
    return recipe('', AdaptLogic.copyTitle(adapted.title), {
      description: original.description,
      photo: original.photo,
      photoRef: original.photoRef,
      prepMinutes: original.prepMinutes,
      cookMinutes: original.cookMinutes,
      totalMinutes: original.totalMinutes,
      servings: original.servings,
      yieldText: original.yieldText,
      sourceUrl: original.sourceUrl,
      sourceName: original.sourceName,
      ingredients: OptionalIngredients.markFound(adapted.ingredients.map((line) => IngredientParser.parse(line))),
      steps: adapted.steps.map((line) => step(line)),
      tags: original.tags.filter((t) => !DietTags.isDiet(t)),
      courses: original.courses,
      notes: AdaptLogic.copyNotes(original, preferences, adapted, unmet),
      boxId: original.boxId,
    });
  },
};

// ------------------------------------------------------------------------------------------------ AdaptPreCheck

const NO_DAIRY = /\bdairy\b|\bno (?:milk|cheese|cream|butter)\b|\blactose\b/;
const NO_EGGS = /\beggs?\b/;
const NO_MEAT = /\bvegetarian\b|\bvegan\b|\bmeatless\b|\bno meat\b|\bwithout meat\b/;
const DAIRY_DISH = new RegExp(
  '\\b(?:cheesecake|cheese|cheesy|queso|fondue|alfredo|ricotta|mascarpone' +
    '|paneer|custard|panna cotta|ice cream|gelato|buttercream|butter cookies?|shortbread|milkshake|tres leches' +
    '|bechamel|cream cheese|whipped cream|creme brulee)\\b',
);
const DAIRY_LINE = new RegExp(
  '\\b(?:milk|cream|cheese|cheddar|parmesan|mozzarella|butter|yogurt|yoghurt' + '|ricotta|mascarpone|buttermilk|ghee)\\b',
);
const EGG_DISH = new RegExp(
  '\\b(?:meringues?|custard|souffle|quiche|frittata|omelet|omelette|flan|pavlova' + '|eggs?|creme brulee|eggnog|angel food)\\b',
);
const MEAT_DISH = new RegExp(
  '\\b(?:steaks?|brisket|ribs|pork chops?|roast beef|prime rib|meatloaf' +
    '|meatballs?|pulled pork|roast chicken|fried chicken|chicken wings|rack of lamb|lamb chops?|roast turkey' +
    '|pot roast|bacon|beef jerky|carnitas|pork belly|baked ham|glazed ham)\\b',
);
const ACCENTS: readonly [string, string][] = [
  ['é', 'e'], ['è', 'e'], ['ê', 'e'], ['û', 'u'], ['ù', 'u'], ['â', 'a'], ['à', 'a'], ['î', 'i'], ['ô', 'o'], ['ç', 'c'],
];

/** Lower case, accents off the few letters recipe titles use, dashes and spaces as one space. */
function plain(s: string): string {
  let t = kotlinLowercase(s);
  for (const [a, b] of ACCENTS) t = t.replaceAll(a, b);
  return kotlinTrim(t.replace(/[-‐‑–\s]+/g, ' '));
}

/** At least 3 ingredient lines and most of them dairy. */
function mostlyDairy(r: Recipe): boolean {
  const lines = r.ingredients.map((i) => plain(i.raw));
  if (lines.length < 3) return false;
  return lines.filter((l) => DAIRY_LINE.test(l)).length * 2 > lines.length;
}

/** Todd's change (1.0.22): "make it so people aren't wasting money". Deliberately conservative: only a dish whose
 * TITLE names the thing the preference takes out (or, for dairy, a recipe where most ingredient lines are dairy). */
export const AdaptPreCheck = {
  /** The first preference that obviously cannot be met for the recipe, or null (send it to the server). */
  flag(r: Recipe, preferences: readonly string[]): string | null {
    const title = plain(r.title);
    for (const p of preferences) {
      const pref = plain(p);
      // "Use chicken instead of beef" names a swap, not a removal: never flagged here.
      if (pref.includes('instead')) continue;
      if (NO_DAIRY.test(pref) && (DAIRY_DISH.test(title) || mostlyDairy(r))) return p;
      if (pref.startsWith('no ') && NO_EGGS.test(pref) && EGG_DISH.test(title)) return p;
      if (NO_MEAT.test(pref) && MEAT_DISH.test(title)) return p;
    }
    return null;
  },
};
