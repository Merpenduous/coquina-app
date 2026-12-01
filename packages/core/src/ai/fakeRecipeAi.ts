// Port of coquina_flutter lib/domain/ai/fake_recipe_ai.dart (Kotlin FakeRecipeAi.kt): FakeRecipeAi (the offline,
// rule-based RecipeAi) and Simplifier (the rules behind simplify, the fallback used in production whenever the server
// AI can't help).
//
// Regex notes, as in the Dart port: Java `\s` is ASCII only (JavaRegex.whitespace), Java `.` is JavaRegexExt.dot, Java
// `\b` is JavaRegexExt.wordBoundary (needs the `u` flag), and Kotlin IGNORE_CASE patterns spell every letter as a class
// (ci / ignoreCaseLetter) and run case-sensitively. Kotlin's inline `(?-i:[a-z])` is then simply `[a-z]`.
import type { StandardizeAnswer } from './standardizeIngredients';
import { GroceryMerger } from '../grocery/merger';
import {
  containsIgnoreCase,
  JavaRegex,
  JavaRegexExt,
  KotlinChar,
  kotlinIsBlank,
  kotlinLowercase,
  kotlinReplace,
  kotlinSplit,
  kotlinTrim,
  kotlinTrimEnd,
  replaceFirstCharLowercase,
  replaceFirstCharUppercase,
  trimEndChars,
} from '../kotlin/strings';
import { copyRecipe, recipeToString, type Recipe } from '../model/models';
import { step as mkStep, type Ingredient, type Step } from '../model/units';
import { PantryNames } from '../pantry/names';
import { StepLinker, TimerDetector } from '../parse/parsing';

const WS = JavaRegex.whitespace;
const WB = JavaRegexExt.wordBoundary;
const DOT = JavaRegexExt.dot;
const LETTER = JavaRegexExt.ignoreCaseLetter;
const ci = JavaRegexExt.ignoreCase;
const SPACES = new RegExp(`${WS}+`, 'g');

/** Tidy result of RecipeAi.cleanUp. */
export interface CleanUpResult {
  readonly recipe: Recipe;
  readonly removedLines: number;
  readonly summary: string;
}
export const cleanUpResultToString = (r: CleanUpResult): string =>
  `CleanUpResult(recipe=${recipeToString(r.recipe)}, removedLines=${r.removedLines}, summary=${r.summary})`;

/** The AI behind the app (Kotlin `interface RecipeAi`). */
export interface RecipeAi {
  /** Fewest steps, same result. Must not mutate the recipe; the result goes in Recipe.simplifiedSteps. */
  simplify(r: Recipe): Promise<Step[]>;
  /** Todd's change (1.0.26): "Go further": one bolder pass (2 or 3) over the current simplified steps; null when it
   * could not go further. */
  simplifyFurther(r: Recipe, current: readonly Step[], pass: number): Promise<Step[] | null>;
  /** Tidy an imported/pasted recipe: trim story text, fix capitalisation, drop "Advertisement" lines. */
  cleanUp(r: Recipe): Promise<CleanUpResult>;
  /** Up to 3 suggested tags not already on the recipe. */
  suggestTags(r: Recipe): Promise<string[]>;
  /** One-line substitution for an ingredient the user is out of, or null. */
  substitute(ingredientName: string): Promise<string | null>;
  /** Todd 2026-12-01 (item 8): the ingredient list in the house style and order of use (1 use, server only). Absent =
   * not offered (the offline rules have no Standardize). */
  standardizeIngredients?(r: Recipe): Promise<StandardizeAnswer>;
}

/** Recipe.effectiveTotalMinutes: prep + cook when total is missing (Kotlin Int). */
export function effectiveTotalMinutes(r: Recipe): number | null {
  if (r.totalMinutes !== null) return r.totalMinutes;
  if (r.prepMinutes === null && r.cookMinutes === null) return null;
  return ((r.prepMinutes ?? 0) + (r.cookMinutes ?? 0)) | 0;
}

const JUNK = new Set([
  'advertisement', 'ad', 'ads', 'jump to recipe', 'jump to video', 'print recipe', 'print', 'pin', 'pin it',
  'pin recipe', 'rate this recipe', 'watch the video', 'save recipe', 'save', 'share', 'skip to content',
]);
const NOT_WORD = /[^a-zà-ÿ]+/;
const MEAT = new Set([
  'chicken', 'beef', 'pork', 'sausage', 'bacon', 'turkey', 'ham', 'lamb', 'fish', 'salmon', 'tuna',
  'shrimp', 'anchovy', 'steak', 'prosciutto', 'pancetta', 'chorizo', 'cod', 'tilapia', 'veal', 'crab',
  'lobster', 'scallop', 'clam', 'mussel',
]);
const HERBS = ['basil', 'parsley', 'thyme', 'rosemary', 'oregano', 'dill', 'cilantro', 'sage', 'mint', 'tarragon', 'herb'];
const SUBSTITUTES: readonly [string, string][] = [
  ['self-rising flour', 'Use 1 cup all-purpose flour plus 1½ tsp baking powder and ¼ tsp salt for each cup.'],
  ['cake flour', 'Use 1 cup all-purpose flour minus 2 tbsp, plus 2 tbsp cornstarch, for each cup.'],
  ['brown sugar', 'Use 1 cup white sugar plus 1 tbsp molasses for each cup.'],
  ['buttermilk', 'Stir 1 tbsp lemon juice into 1 cup milk and let it stand 5 minutes.'],
  ['heavy cream', 'Melt ¼ cup butter into ¾ cup milk for each cup (for cooking, not whipping).'],
  ['sour cream', 'Use the same amount of plain yogurt.'],
  ['baking powder', 'Use ¼ tsp baking soda plus ½ tsp cream of tartar for each tsp.'],
  ['butter', 'Use ¾ cup oil for each cup of butter, or the same amount of margarine.'],
  ['egg', 'Use 1 tbsp ground flax plus 3 tbsp water for each egg; let it sit 5 minutes.'],
  ['honey', 'Use the same amount of maple syrup.'],
  ['wine', 'Use the same amount of broth plus a splash of vinegar.'],
];
const BAKE_RX = new RegExp(`${WB}bak(e|es|ed|ing)${WB}|${WB}oven${WB}`, 'u');
const FRESH_RX = new RegExp(`${WB}fresh${WB}`, 'u');
const HERB_RXS = HERBS.map((h) => new RegExp(`${WB}${h}`, 'u'));
const titleRxs = new Map<string, RegExp>();
const titleWordRx = (word: string): RegExp => {
  let rx = titleRxs.get(word);
  if (rx === undefined) {
    rx = new RegExp(`(?<![a-z])${word}`);
    titleRxs.set(word, rx);
  }
  return rx;
};

const count = (n: number, word: string): string => (n === 1 ? `1 ${word}` : `${n} ${word}s`);
const nonEmpty = (s: string | null): string | null => (s === null || s === '' ? null : s);

/** Offline, rule-based stand-in for the real AI. Deterministic so it can be unit tested. */
export const FakeRecipeAi = {
  /** Kotlin `internal`. */
  isJunk(text: string): boolean {
    const k = kotlinTrim(trimEndChars(kotlinLowercase(FakeRecipeAi.collapse(text)), '.!: '));
    return k === '' || JUNK.has(k) || k.startsWith('advertisement');
  },

  /** No-break spaces become spaces, runs of Java `\s` one space, then Kotlin trim(). */
  collapse: (text: string): string => kotlinTrim(text.replaceAll(' ', ' ').replace(SPACES, ' ')),

  /** Lower-cased words of text (letters a-z and à-ÿ only); unlike StepLinker.tokens, no singular. */
  tokens: (text: string): string[] => kotlinSplit(kotlinLowercase(text), NOT_WORD).filter((it) => it !== ''),

  simplifySync: (r: Recipe): Step[] => Simplifier.simplify(r),

  cleanUpSync(r: Recipe): CleanUpResult {
    const c = FakeRecipeAi.collapse;
    const keptIngredients: Ingredient[] = r.ingredients
      .filter((ing) => !FakeRecipeAi.isJunk(kotlinIsBlank(ing.raw) ? ing.name : ing.raw) && !kotlinIsBlank(ing.name))
      .map((ing) => ({
        ...ing,
        raw: c(ing.raw),
        name: kotlinTrim(trimEndChars(c(ing.name), '. ')),
        note: nonEmpty(ing.note === null ? null : c(ing.note)),
        unitText: nonEmpty(ing.unitText === null ? null : c(ing.unitText)),
      }));
    const keptSteps: Step[] = r.steps.filter((s) => !FakeRecipeAi.isJunk(s.text)).map((s) => ({ ...s, text: replaceFirstCharUppercase(c(s.text)) }));
    const removed = r.ingredients.length - keptIngredients.length + (r.steps.length - keptSteps.length);
    const cleaned = copyRecipe(r, {
      title: c(r.title),
      description: c(r.description),
      ingredients: keptIngredients,
      steps: StepLinker.link(keptIngredients, keptSteps),
    });
    const found = `Found ${count(keptIngredients.length, 'ingredient')} and ${count(keptSteps.length, 'step')}.`;
    return { recipe: cleaned, removedLines: removed, summary: removed > 0 ? `Skipped ${count(removed, 'line')} of ads and clutter. ${found}` : found };
  },

  suggestTagsSync(r: Recipe): string[] {
    const have = new Set(r.tags.map((t) => kotlinLowercase(kotlinTrim(t))));
    const title = kotlinLowercase(r.title);
    const keys = r.ingredients.map((ing) => FakeRecipeAi.tokens(GroceryMerger.keyOf(ing.name)));
    const steps = kotlinLowercase(r.steps.map((it) => it.text).join(' '));
    const anyKey = (words: ReadonlySet<string>): boolean => keys.some((k) => k.some((w) => words.has(w)));
    const titleHas = (words: readonly string[]): boolean => words.some((w) => titleWordRx(w).test(title));
    const hasMeat = anyKey(MEAT);
    const out: string[] = [];
    if (anyKey(new Set(['flour'])) && (BAKE_RX.test(steps) || titleHas(['bake']))) out.push('Baking');
    if (titleHas(['soup', 'stew'])) out.push('Soups');
    if (titleHas(['cookie', 'cake', 'brownie', 'bread pudding', 'chocolate', 'pie', 'cupcake']) || anyKey(new Set(['chocolate']))) out.push('Dessert');
    const total = effectiveTotalMinutes(r);
    if (total !== null && total <= 30) out.push('Under 30');
    if (r.ingredients.length > 0 && !hasMeat) out.push('Vegetarian');
    if (hasMeat) out.push('Dinner');
    if (titleHas(['breakfast', 'pancake', 'waffle', 'omelet', 'omelette', 'frittata', 'scramble', 'french toast', 'granola', 'egg'])) out.push('Breakfast');
    return [...new Set(out.filter((it) => !have.has(kotlinLowercase(it))))].slice(0, 3);
  },

  substituteSync(ingredientName: string): string | null {
    const lower = kotlinLowercase(ingredientName);
    if (FRESH_RX.test(lower) && HERB_RXS.some((rx) => rx.test(lower))) return 'Use 1 tsp dried for each 1 tbsp fresh.';
    for (const [key, text] of SUBSTITUTES) if (PantryNames.matches(key, ingredientName)) return text;
    return null;
  },
};

/** FakeRecipeAi as a RecipeAi (the work is synchronous, as in Kotlin). */
export const fakeRecipeAi: RecipeAi = {
  simplify: async (r) => Simplifier.simplify(r),
  simplifyFurther: async () => null, // Todd's change (1.0.26): the kitchen rules on this phone have no bolder pass
  cleanUp: async (r) => FakeRecipeAi.cleanUpSync(r),
  suggestTags: async (r) => FakeRecipeAi.suggestTagsSync(r),
  substitute: async (name) => FakeRecipeAi.substituteSync(name),
};

// ------------------------------------------------------------------------------------------------ Simplifier

type Kind = 'PREP' | 'ADD' | 'COOK' | 'FINISH' | 'OTHER';

interface Out {
  readonly text: string;
  readonly section: string | null;
  readonly kind: Kind;
  readonly detail: string | null;
  readonly highlights: readonly string[];
}

const LEADING_FILLER_RX = new RegExp(
  `^(?:(?:${ci("next|then|now|finally|first|lastly|after that|afterwards|to begin|to start|once done|when done|once that'?s done")})${WS}*,?${WS}+)+`,
);
const FILLER_RX = new RegExp(
  `${WB}(?:${ci("be sure to|make sure (?:to|you)|don'?t forget to|you(?:'ll| will) want to|go ahead and|simply|please")})${WS}+`,
  'u',
);
const SEE_NOTE_RX = new RegExp(
  `${WS}*\\((?:${ci('see|check')})${WS}+(?:${ci('the')}${WS}+)?(?:${ci('recipe')}${WS}+)?${ci('notes?')}(?:${WS}+(?:${ci('above|below')}))?\\)`,
);
const DEGREES = `(\\d)${WS}*(?:°${WS}*|${ci('degrees?')}${WS}+|${ci('deg')}\\.?${WS}+)`;
const FAHRENHEIT_RX = new RegExp(`${DEGREES}(?:${ci('f')}${WB}|${ci('fahrenheit')}${WB})`, 'u');
const CELSIUS_RX = new RegExp(`${DEGREES}(?:${ci('c')}${WB}|${ci('celsius')}${WB}|${ci('centigrade')}${WB})`, 'u');
const BARE_F_RX = new RegExp(`${WB}(\\d{3})${WS}?F${WB}`, 'u');
const BARE_DEGREES_RX = new RegExp(`(\\d)${WS}*${ci('degrees?')}${WB}(?!${WS}*[fFcC])`, 'u');
const TIME_NUM = '(\\d|[½¼¾⅓⅔⅛])';
/** An abbreviation's dot is dropped only mid-sentence ("20 min. or until golden"). */
const ABBR_DOT = `(?:\\.(?=${WS}+[a-z]))?`;
const MINUTES_RX = new RegExp(`${TIME_NUM}${WS}*-?${WS}*(?:${ci('minutes?')}|${ci('mins?')}${ABBR_DOT})(?!${LETTER})`);
const HOURS_RX = new RegExp(`${TIME_NUM}${WS}*-?${WS}*(?:${ci('hours?')}|${ci('hrs?')}${ABBR_DOT})(?!${LETTER})`);
const SECONDS_RX = new RegExp(`${TIME_NUM}${WS}*-?${WS}*(?:${ci('seconds?')}|${ci('secs?')}${ABBR_DOT})(?!${LETTER})`);

const PREP_RX = new RegExp(
  `^(?:${ci('preheat|heat the oven|line|grease|lightly grease|butter|spray|oil|coat|set (?:out|aside)')}|${ci('bring ')}${DOT}*${ci(' to room temperature')})${WB}`,
  'u',
);
const ADD_RX = new RegExp(
  `^(?:${ci('add|stir in|whisk|mix|beat|combine|fold|pour|cream|sift|toss|place|put|in a')}${WB}|${ci('in another')}${WB}|` +
    `${ci('in the bowl|chop|dice|mince|slice|cut|peel|grate|measure|melt|mash')})${WB}`,
  'u',
);
const FINISH_RX = new RegExp(
  `^(?:${ci('stir|season|serve|garnish|taste|sprinkle|top|drizzle|let (?:it |them )?(?:cool|rest|stand|sit)|cool|remove|transfer|enjoy|squeeze|adjust')})${WB}`,
  'u',
);
const COOK_RX = new RegExp(
  `${WB}(?:${ci('bake|simmer|boil|roast|fry|saut')}[eEéÉ]|${ci('cook|grill|broil|sear|brown|bring')}${WB}${DOT}*${WB}${ci('boil|reduce the heat|heat')})${WB}`,
  'u',
);
const TEMP_RX = new RegExp(`\\d${WS}*°`);
const SENTENCE_END_RX = new RegExp(`[.!?](?=${WS}+[A-Z0-9("“])`, 'g');

function kindOf(text: string): Kind {
  const t = kotlinTrim(text);
  if (containsIgnoreCase(t, 'preheat') || PREP_RX.test(t)) return 'PREP';
  if (ADD_RX.test(t) && TimerDetector.find(t).length === 0 && !TEMP_RX.test(t)) return 'ADD';
  if (FINISH_RX.test(t) && TimerDetector.find(t).length === 0) return 'FINISH';
  if (COOK_RX.test(t) || TimerDetector.find(t).length > 0 || TEMP_RX.test(t)) return 'COOK';
  if (ADD_RX.test(t)) return 'ADD';
  return 'OTHER';
}

/** Preheat + the first prep; consecutive additions/mixing; consecutive cooking; consecutive finishing. */
function related(a: Kind, b: Kind): boolean {
  switch (a) {
    case 'PREP': return b === 'PREP' || b === 'ADD';
    case 'ADD': return b === 'ADD';
    case 'COOK': return b === 'COOK';
    case 'FINISH': return b === 'FINISH';
    case 'OTHER': return false;
  }
}

/** The rules behind FakeRecipeAi.simplify (Todd 2026-11-23: "reduce the number of steps... I don't want 11 long winded
 * steps just being 11 short ones"), done deterministically: shorten every step (filler out, temperatures and times
 * standardised, numbers never removed), then combine adjacent closely related steps, then any short neighbours, until
 * the count is about half. Each combined step stays within maxChars and maxSentences, never across sections. */
export const Simplifier = {
  maxChars: 200,
  maxSentences: 2,

  /** About half, rounded up; at least 2 once the original has 4+ steps; 1-2 step recipes keep their count. */
  targetCount(n: number): number {
    if (n <= 2) return n;
    if (n === 3) return 2;
    return Math.max(2, Math.trunc(((n + 1) | 0) / 2));
  },

  simplify(r: Recipe): Step[] {
    const outs: Out[] = [];
    for (const s of r.steps) {
      const text = Simplifier.shorten(s.text);
      if (text === '') continue;
      outs.push({ text, section: s.section, kind: kindOf(text), detail: s.detail, highlights: s.highlights.filter((h) => text.includes(h)) });
    }
    if (outs.length === 0) return [];
    const target = Simplifier.targetCount(r.steps.length);
    // Pass 1: only closely related neighbours. Pass 2: any short neighbours in the same section.
    for (const strict of [true, false]) {
      while (outs.length > target) {
        let best = -1;
        let bestLen = 0x7fffffff;
        for (let i = 0; i < outs.length - 1; i++) {
          const a = outs[i]!;
          const b = outs[i + 1]!;
          if (a.section !== b.section || (strict && !related(a.kind, b.kind))) continue;
          const joined = Simplifier.join(a.text, b.text);
          if (joined.length > Simplifier.maxChars || Simplifier.sentences(joined) > Simplifier.maxSentences) continue;
          if (joined.length < bestLen) {
            best = i;
            bestLen = joined.length;
          }
        }
        if (best < 0) break;
        const a = outs[best]!;
        const b = outs[best + 1]!;
        const parts = new Set<string>();
        for (const d of [a.detail, b.detail]) {
          if (d === null) continue;
          for (const part of d.split(', ')) {
            const t = kotlinTrim(part);
            if (t !== '') parts.add(t);
          }
        }
        const detail = [...parts].join(', ');
        outs[best] = {
          text: Simplifier.join(a.text, b.text),
          section: a.section,
          kind: a.kind === 'PREP' ? b.kind : a.kind,
          detail: detail !== '' ? detail : null,
          highlights: [...a.highlights, ...b.highlights],
        };
        outs.splice(best + 1, 1);
      }
    }
    const finalSteps = outs.map((out) => {
      const timers = TimerDetector.find(out.text).map((t) => out.text.substring(t.start, t.endExclusive));
      return mkStep(out.text, {
        section: out.section,
        detail: out.detail,
        highlights: [...new Set([...out.highlights, ...timers].filter((h) => out.text.includes(h)))],
      });
    });
    const linked = StepLinker.link(r.ingredients, finalSteps.map((it) => ({ ...it, text: `${it.text} ${it.detail ?? ''}` })));
    return finalSteps.map((s, idx) => ({ ...s, ingredientRefs: linked[idx]!.ingredientRefs }));
  },

  /** Same cooking content in fewer words. Never removes a number. */
  shorten(raw: string): string {
    let s = FakeRecipeAi.collapse(raw);
    if (s === '') return s;
    s = kotlinReplace(s, SEE_NOTE_RX, '');
    s = kotlinReplace(s, LEADING_FILLER_RX, '');
    s = kotlinReplace(s, FILLER_RX, '');
    s = kotlinReplace(s, FAHRENHEIT_RX, '$1°F');
    s = kotlinReplace(s, CELSIUS_RX, '$1°C');
    s = kotlinReplace(s, BARE_F_RX, '$1°F');
    s = kotlinReplace(s, BARE_DEGREES_RX, '$1°');
    s = kotlinReplace(s, MINUTES_RX, '$1 min');
    s = kotlinReplace(s, HOURS_RX, '$1 hr');
    s = kotlinReplace(s, SECONDS_RX, '$1 sec');
    s = FakeRecipeAi.collapse(s).replaceAll(' ,', ',').replaceAll(' .', '.');
    if (s === '') return s;
    s = replaceFirstCharUppercase(s);
    const last = s.charCodeAt(s.length - 1);
    if (KotlinChar.isLetterOrDigit(last) || last === 0x29 || last === 0xb0) s += '.';
    return s;
  },

  sentences: (text: string): number => [...kotlinTrim(text).matchAll(SENTENCE_END_RX)].length + 1,

  /** "Beat in the eggs." + "Stir in the vanilla." -> "Beat in the eggs, then stir in the vanilla." when both are one
   * plain sentence; otherwise the two are kept as consecutive sentences. */
  join(a: string, b: string): string {
    const first = kotlinTrimEnd(a);
    const second = kotlinTrim(b);
    const canChain =
      first.endsWith('.') &&
      Simplifier.sentences(first) === 1 &&
      Simplifier.sentences(second) === 1 &&
      !first.includes(', then ') &&
      !second.includes(', then ') &&
      second.length > 1 &&
      KotlinChar.isLowerCase(second.charCodeAt(1));
    if (canChain) return `${first.substring(0, first.length - 1)}, then ${replaceFirstCharLowercase(second)}`;
    const ended = first.endsWith('.') || first.endsWith('!') || first.endsWith('?') ? first : `${first}.`;
    return `${ended} ${second}`;
  },
};
