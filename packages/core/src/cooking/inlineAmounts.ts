// Port of coquina_flutter lib/domain/cooking/inline_amounts.dart (Kotlin InlineAmounts.kt): cook mode writes each
// ingredient's amount into the step text ("Whisk in the flour" -> "Whisk in 2 cups flour"). JavaScript sorts are
// stable, like Kotlin's, so the ordering rules port directly.
import { GroceryMerger } from '../grocery/merger';
import { KotlinChar, kotlinIsBlank, kotlinLowercase, kotlinSplit, kotlinTrim, replaceFirstCharUppercase } from '../kotlin/strings';
import type { Ingredient, UnitSystem } from '../model/units';
import { StepLinker } from '../parse/parsing';
import { FreeUnits, IngredientFormatter, UnitConverter } from '../units/units';

/** One amount written into the step: [start, end) in InlineStep.text, and which ingredient. */
export interface InlineAmount {
  readonly start: number;
  readonly end: number;
  readonly ingredientIndex: number;
}

/** A change to the ORIGINAL step text: [start, end) replaced by replacement. */
export interface InlineEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface InlineStep {
  readonly original: string;
  readonly text: string;
  readonly amounts: readonly InlineAmount[];
  readonly edits: readonly InlineEdit[];
}

export const unchangedStep = (text: string): InlineStep => ({ original: text, text, amounts: [], edits: [] });

/** Moves an offset of the original text (a timer phrase, a highlight) to the same place in the built text. */
export function mapOffset(step: InlineStep, original: number): number {
  let shift = 0;
  for (const e of step.edits) {
    if (original >= e.end && e.start < original) shift = (shift + e.replacement.length - (e.end - e.start)) | 0;
    else if (original > e.start && original < e.end) return (e.start + shift) | 0;
  }
  return (original + shift) | 0;
}

export const inlineStepToString = (s: InlineStep): string =>
  `InlineStep(original=${s.original}, text=${s.text}, amounts=[${s.amounts
    .map((a) => `InlineAmount(start=${a.start}, end=${a.end}, ingredientIndex=${a.ingredientIndex})`)
    .join(', ')}], edits=[${s.edits.map((e) => `InlineEdit(start=${e.start}, end=${e.end}, replacement=${e.replacement})`).join(', ')}])`;

type Kind = 'word' | 'num' | 'punct';

interface Tok {
  readonly kind: Kind;
  readonly start: number;
  readonly end: number;
  readonly surface: string;
  readonly lower: string;
  readonly norm: string;
}

const tok = (kind: Kind, start: number, end: number, surface: string): Tok => {
  const lower = kotlinLowercase(surface);
  return { kind, start, end, surface, lower, norm: kind === 'word' ? GroceryMerger.singular(lower) : lower };
};

interface Candidate {
  readonly index: number;
  readonly keyTokens: number;
  readonly matched: number;
  readonly sameSection: boolean;
  readonly trimmed: boolean;
}

interface Mention {
  readonly headTok: number;
  readonly firstTok: number;
  readonly candidates: Candidate[];
}

/** Between the number and its unit in an inserted amount ("2 cups flour"). */
export const NBSP = ' ';

const GLYPHS = '½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚';
const tokenRx = new RegExp(`(\\d+(?:[./]\\d+)?[${GLYPHS}]?|[${GLYPHS}])|([A-Za-zÀ-ÖØ-öø-ÿ]+)|([.;:!?,()–—-])`, 'g');

const ARTICLES = new Set(['the', 'a', 'an', 'your']);
const DESCRIPTORS = new Set([
  'large', 'small', 'medium', 'fresh', 'freshly', 'ripe', 'chopped', 'minced', 'diced', 'sliced', 'softened',
  'melted', 'cold', 'warm', 'hot', 'unsalted', 'salted', 'grated', 'shredded', 'peeled', 'packed', 'beaten',
  'cubed', 'crushed', 'toasted', 'cooked', 'dried', 'whole', 'extra', 'virgin', 'finely', 'roughly', 'thinly',
  'lightly', 'sifted', 'drained', 'rinsed', 'halved', 'quartered', 'prepared', 'room', 'temperature',
]);
const NUMBER_WORDS = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'dozen', 'both']);
const PART_WORDS = new Set([
  'half', 'remaining', 'rest', 'remainder', 'reserved', 'leftover', 'another', 'more', 'some', 'third',
  'quarter', 'portion', 'other', 'each',
]);
const CONDITION_WORDS = new Set(['until', 'when', 'once', 'while', 'if', 'after', 'before', 'unless', 'as']);
const NOT_ADDING_BEFORE = new Set(['for', 'adjust', 'taste', 'without', 'no', 'extra']);
const NOT_ADDING_AFTER = new Set([
  'mixture', 'batter', 'dough', 'mix', 'juice', 'zest', 'liquid', 'dripping', 'fat', 'skin', 'edge', 'water',
  'seed', 'shell', 'peel', 'rind', 'pit', 'core', 'stem',
  'white', 'yolk', 'wash', 'paste', 'powder', 'crumb', 'flake', 'sauce', 'cheese', 'stock', 'broth', 'oil',
  'salt', 'pepper', 'cream', 'sugar', 'puree', 'purée',
]);
const KIND_QUALIFIERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['pepper', new Set(['bell', 'cayenne', 'chili', 'chile', 'jalapeno', 'jalapeño', 'poblano', 'serrano', 'habanero', 'sweet', 'banana'])],
  ['salt', new Set(['garlic', 'onion', 'celery', 'seasoned', 'seasoning'])],
]);
const FOOD_MODIFIERS = new Set([
  'brown', 'powdered', 'granulated', 'confectioner', 'sweet', 'sour', 'ice', 'bell', 'garlic', 'onion', 'celery',
  'cream', 'peanut', 'almond', 'coconut', 'sesame', 'olive', 'vegetable', 'canola', 'heavy', 'whipping', 'kosher',
  'sea', 'black', 'white', 'red', 'green', 'yellow', 'light', 'dark', 'baby', 'cherry', 'plum', 'roma', 'cheddar',
  'parmesan', 'mozzarella', 'chicken', 'beef', 'pork', 'tomato', 'lemon', 'lime', 'orange', 'apple', 'maple',
  'cayenne', 'chili', 'chile', 'jalapeno', 'jalapeño', 'smoked', 'sharp', 'evaporated', 'condensed', 'skim',
  'buttermilk', 'rice', 'wine', 'cider', 'balsamic', 'soy', 'fish', 'corn', 'potato', 'cake', 'bread', 'pastry',
  'whole', 'wheat', 'egg', 'goat', 'feta', 'ricotta', 'cottage', 'swiss', 'monterey', 'jack', 'blue',
]);
const AMBIGUOUS_HEADS = new Set(['sauce', 'mixture', 'paste', 'powder', 'seasoning', 'dressing', 'glaze', 'juice']);
const VERB_OBJECTS = new Set(['the', 'your', 'each', 'both', 'it', 'them']);
const CLAUSE_ENDS = new Set(['.', ';', ':', '!', '?']);
const GENERIC_HEADS = new Set(['extract', 'clove', 'leaf', 'sprig', 'stalk', 'fillet', 'piece', 'slice']);
const STOP_HEADS = new Set(['and', 'or', 'of', 'the', 'a', 'with', 'for', 'to', 'in']);
const EMPTY: ReadonlySet<string> = new Set();
const qualifiersOf = (head: string): ReadonlySet<string> => KIND_QUALIFIERS.get(head) ?? EMPTY;

export const InlineAmounts = {
  /** Never throws: on any error the step comes back unchanged. */
  build(stepText: string, ingredients: readonly Ingredient[], factor = 1.0, system: UnitSystem = 'US', section: string | null = null): InlineStep {
    try {
      return buildInternal(stepText, ingredients, factor, system, section);
    } catch {
      return unchangedStep(stepText);
    }
  },
};

function buildInternal(text: string, ingredients: readonly Ingredient[], factor: number, system: UnitSystem, section: string | null): InlineStep {
  if (kotlinIsBlank(text) || ingredients.length === 0) return unchangedStep(text);
  const toks: Tok[] = [...text.matchAll(tokenRx)].map((m) =>
    tok(m[1] !== undefined ? 'num' : m[2] !== undefined ? 'word' : 'punct', m.index, m.index + m[0].length, m[0]),
  );
  if (toks.length === 0) return unchangedStep(text);

  const keys = ingredients.map((ing) => keyForms(StepLinker.tokens(GroceryMerger.keyOf(ing.name))));
  const amountTexts = ingredients.map((ing) => (ing.amount === null ? '' : amountText(ing, factor, system)));

  // 1. Every place an ingredient's head word appears, with how much of its name matched just before it.
  const mentions: Mention[] = [];
  for (let p = 0; p < toks.length; p++) {
    const t = toks[p]!;
    if (t.kind !== 'word') continue;
    const cands: Candidate[] = [];
    let longest = 0;
    for (let i = 0; i < ingredients.length; i++) {
      let best: Candidate | null = null;
      const forms = keys[i]!;
      for (let k = 0; k < forms.length; k++) {
        const key = forms[k]!;
        if (key[key.length - 1] !== t.norm) continue;
        let l = 1;
        while (l < key.length && p - l >= 0 && toks[p - l]!.kind === 'word' && toks[p - l]!.norm === key[key.length - 1 - l]) l++;
        l = extendOverHyphens(toks, p, key, l);
        const c: Candidate = { index: i, keyTokens: key.length, matched: l, sameSection: section !== null && ingredients[i]!.section === section, trimmed: k > 0 };
        const head = key[key.length - 1]!;
        if (l < key.length && (key.slice(0, key.length - l).some((w) => qualifiersOf(head).has(w)) || AMBIGUOUS_HEADS.has(head))) continue;
        if (best === null || better(c, best)) best = c;
      }
      if (best !== null) {
        cands.push(best);
        longest = Math.max(longest, best.matched);
      }
    }
    if (cands.length === 0) continue;
    mentions.push({ headTok: p, firstTok: firstTokenOf(toks, p, longest), candidates: cands });
  }
  if (mentions.length === 0) return unchangedStep(text);

  // 2. Longer matches own their words: "chicken broth" hides the "chicken" inside it.
  const accepted: Mention[] = [];
  const byLength = [...mentions].sort((a, b) => b.headTok - b.firstTok - (a.headTok - a.firstTok) || a.headTok - b.headTok);
  for (const m of byLength) if (!accepted.some((a) => m.firstTok <= a.headTok && a.firstTok <= m.headTok)) accepted.push(m);
  accepted.sort((a, b) => a.headTok - b.headTok);

  // 3. Write the amounts in, first mention of each ingredient only.
  const consumed = new Set<number>();
  const partHeads = new Set<number>();
  const verbHeads = new Set<number>();
  const edits: [InlineEdit, number][] = [];
  for (const m of accepted) {
    const ranked = [...m.candidates].sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
    const top = ranked[0]!;
    const tied = ranked.filter((it) => !better(top, it) && !better(it, top));
    if (new Set(tied.map((it) => amountTexts[it.index])).size > 1) continue; // "the oil" with olive and sesame oil
    const idx = top.index;
    if (consumed.has(idx)) continue;
    const amount = amountTexts[idx]!;

    const after = toks[m.headTok + 1];
    if (after !== undefined && after.kind === 'word' && NOT_ADDING_AFTER.has(after.norm)) continue;

    // Walk left over descriptors, then an article.
    let j = m.firstTok - 1;
    let insertTok = m.firstTok;
    while (j >= 0 && toks[j]!.kind === 'word' && DESCRIPTORS.has(toks[j]!.lower)) {
      insertTok = j;
      j--;
    }
    let articleTok = -1;
    if (j >= 0 && toks[j]!.kind === 'word' && ARTICLES.has(toks[j]!.lower)) {
      articleTok = j;
      j--;
    }

    if (alreadyHasAmount(toks, j)) {
      consumed.add(idx);
      continue;
    }
    if (j >= 0 && toks[j]!.kind === 'word' && toks[j]!.lower === 'of' && articleTok < 0) continue; // "a pot of water"
    if (j >= 0 && toks[j]!.kind === 'word' && NOT_ADDING_BEFORE.has(toks[j]!.lower)) continue;
    const isPart = isPartBefore(toks, j) || (articleTok < 0 && insertTok === m.firstTok && joinedToOneOf(toks, j, partHeads));
    if (isPart) {
      partHeads.add(m.headTok);
      consumed.add(idx);
      continue;
    }
    if (
      articleTok < 0 &&
      j >= 0 &&
      toks[j]!.kind === 'word' &&
      (qualifiersOf(toks[m.headTok]!.norm).has(toks[j]!.norm) ||
        FOOD_MODIFIERS.has(toks[j]!.norm) ||
        (j - 1 >= 0 && toks[j - 1]!.kind === 'word' && ARTICLES.has(toks[j - 1]!.lower)) ||
        (KotlinChar.isUpperCase(toks[j]!.surface.charCodeAt(0)) &&
          j - 1 >= 0 &&
          !(toks[j - 1]!.kind === 'punct' && CLAUSE_ENDS.has(toks[j - 1]!.surface))))
    ) {
      continue;
    }
    // The ingredient used as a verb: "Flour the pan", "Butter and flour a dish", "Salt the water".
    if (articleTok < 0 && insertTok === m.firstTok) {
      const clauseStart = j < 0 || (toks[j]!.kind === 'punct' && CLAUSE_ENDS.has(toks[j]!.surface));
      const next = toks[m.headTok + 1];
      const objectNext = next !== undefined && next.kind === 'word' && VERB_OBJECTS.has(next.lower);
      const joinedVerb = joinedToOneOf(toks, j, verbHeads);
      if (clauseStart || objectNext || joinedVerb) {
        verbHeads.add(m.headTok);
        continue;
      }
    }
    if (lookBack(toks, j, CONDITION_WORDS, true)) continue;
    if (amount === '') continue;

    consumed.add(idx);
    const start = articleTok >= 0 ? toks[articleTok]!.start : toks[insertTok]!.start;
    const head = toks[m.headTok]!;
    const ing = ingredients[idx]!;
    const headWord =
      top.trimmed && ing.unit === null && isNullOrBlank(ing.unitText)
        ? `${head.surface} ${lastWord(ing.name) ?? ''}`
        : agreeingHead(head.surface, ing, factor);
    const middle = text.substring(toks[insertTok]!.start, head.start);
    edits.push([{ start, end: head.end, replacement: `${amount.replaceAll(' ', NBSP)} ${middle}${headWord}` }, idx]);
  }
  if (edits.length === 0) return unchangedStep(text);

  const sorted = [...edits].sort((a, b) => a[0].start - b[0].start);
  let sb = '';
  const amounts: InlineAmount[] = [];
  let pos = 0;
  for (const [e, idx] of sorted) {
    // Java's StringBuilder.append(text, pos, e.start) throws when pos > e.start.
    if (pos > e.start) throw new RangeError('overlapping edits');
    sb += text.substring(pos, e.start);
    const s = sb.length;
    sb += e.replacement;
    amounts.push({ start: s, end: sb.length, ingredientIndex: idx });
    pos = e.end;
  }
  sb += text.substring(pos);
  return { original: text, text: sb, amounts, edits: sorted.map(([e]) => e) };
}

function keyForms(full: readonly string[]): string[][] {
  const out: string[][] = [];
  if (full.length > 0 && !STOP_HEADS.has(full[full.length - 1]!)) out.push([...full]);
  if (full.length > 1 && GENERIC_HEADS.has(full[full.length - 1]!) && !STOP_HEADS.has(full[full.length - 2]!)) out.push(full.slice(0, -1));
  return out;
}

function amountText(ing: Ingredient, factor: number, system: UnitSystem): string {
  try {
    return kotlinTrim(IngredientFormatter.display(ing, factor, system).amountText);
  } catch {
    return '';
  }
}

const isNullOrBlank = (s: string | null): boolean => s === null || kotlinIsBlank(s);

/** More name matched first, then the step's own section, then fewer unmatched name words. */
function better(a: Candidate, b: Candidate): boolean {
  if (a.matched !== b.matched) return a.matched > b.matched;
  if (a.sameSection !== b.sameSection) return a.sameSection;
  return a.keyTokens - a.matched < b.keyTokens - b.matched;
}

function extendOverHyphens(toks: readonly Tok[], p: number, key: readonly string[], matched: number): number {
  let l = matched;
  let q = firstTokenOf(toks, p, l) - 1;
  while (l < key.length && q - 1 >= 0 && toks[q]!.kind === 'punct' && toks[q]!.surface === '-' && toks[q - 1]!.kind === 'word' && toks[q - 1]!.norm === key[key.length - 1 - l]) {
    l++;
    q -= 2;
    while (l < key.length && q >= 0 && toks[q]!.kind === 'word' && toks[q]!.norm === key[key.length - 1 - l]) {
      l++;
      q--;
    }
  }
  return l;
}

function firstTokenOf(toks: readonly Tok[], p: number, matched: number): number {
  let words = 1;
  let q = p;
  while (words < matched && q - 1 >= 0) {
    q--;
    if (toks[q]!.kind === 'word') words++;
  }
  return q;
}

function skipParen(toks: readonly Tok[], from: number): number {
  let j = from;
  while (j >= 0 && toks[j]!.surface !== '(') j--;
  return j - 1;
}

/** "2 cups (of) flour", "the 2 eggs", "1 tbsp of the butter", "two eggs": the step already says how much. */
function alreadyHasAmount(toks: readonly Tok[], from: number): boolean {
  let j = from;
  if (j >= 0 && toks[j]!.kind === 'word' && toks[j]!.lower === 'of') j--;
  if (j >= 0 && toks[j]!.surface === ')') j = skipParen(toks, j);
  let sawUnit = false;
  if (j >= 0 && toks[j]!.kind === 'word' && isUnit(toks[j]!.surface)) {
    sawUnit = true;
    j--;
    if (j >= 0 && toks[j]!.surface === ')') j = skipParen(toks, j);
  }
  if (j < 0) return false;
  const t = toks[j]!;
  return t.kind === 'num' || (t.kind === 'word' && (NUMBER_WORDS.has(t.lower) || (sawUnit && (t.lower === 'a' || t.lower === 'an'))));
}

function isPartBefore(toks: readonly Tok[], j: number): boolean {
  if (j < 0 || toks[j]!.kind !== 'word') return false;
  if (PART_WORDS.has(toks[j]!.lower)) return true;
  return toks[j]!.lower === 'of' && j - 1 >= 0 && toks[j - 1]!.kind === 'word' && PART_WORDS.has(toks[j - 1]!.lower);
}

function joinedTo(toks: readonly Tok[], j: number): number | null {
  if (j < 0) return null;
  const t = toks[j]!;
  const joiner = (t.kind === 'word' && (t.lower === 'and' || t.lower === 'or')) || (t.kind === 'punct' && t.surface === ',');
  if (!joiner) return null;
  let k = j - 1;
  if (k >= 0 && toks[k]!.kind === 'punct' && toks[k]!.surface === ',') k--;
  return k >= 0 && toks[k]!.kind === 'word' ? k : null;
}

function joinedToOneOf(toks: readonly Tok[], j: number, heads: ReadonlySet<number>): boolean {
  const k = joinedTo(toks, j);
  return k !== null && heads.has(k);
}

const isUnit = (word: string): boolean => (UnitConverter.parseUnit(word) !== null && word.length > 1) || FreeUnits.isFreeUnit(word);

/** Any of `words` earlier in the same clause (up to 8 tokens back). Clauses end at . ; : ! ? and "then". */
function lookBack(toks: readonly Tok[], from: number, words: ReadonlySet<string>, stopAtComma: boolean): boolean {
  let j = from;
  let seen = 0;
  while (j >= 0 && seen < 8) {
    const t = toks[j]!;
    if (t.kind === 'punct' && (CLAUSE_ENDS.has(t.surface) || (stopAtComma && t.surface === ','))) return false;
    if (t.kind === 'word') {
      if (t.lower === 'then') return false;
      if (stopAtComma && t.lower === 'and') return false;
      if (words.has(t.lower)) return true;
    }
    seen++;
    j--;
  }
  return false;
}

/** Count nouns without a unit follow the number: "the tomato" with "3 tomatoes" -> "3 tomatoes". */
function agreeingHead(stepWord: string, ing: Ingredient, factor: number): string {
  if (ing.unit !== null || !isNullOrBlank(ing.unitText)) return stepWord;
  if (ing.amount === null) return stepWord;
  const value = (ing.amount.max ?? ing.amount.min) * factor;
  const plural = value > 1.0 + 1e-6;
  const lower = kotlinLowercase(stepWord);
  const sing = GroceryMerger.singular(lower);
  const stepIsPlural = sing !== lower;
  if (plural === stepIsPlural) return stepWord;
  const ingLower = lastWord(ing.name);
  let replacement: string;
  if (ingLower !== null && GroceryMerger.singular(ingLower) === sing && (GroceryMerger.singular(ingLower) !== ingLower) === plural) replacement = ingLower;
  else if (plural) replacement = pluralOf(sing);
  else replacement = sing;
  return KotlinChar.isUpperCase(stepWord.charCodeAt(0)) ? replaceFirstCharUppercase(replacement) : replacement;
}

const notNameLetterRx = /[^A-Za-zÀ-ÖØ-öø-ÿ]+/;

function lastWord(name: string): string | null {
  const words = kotlinSplit(kotlinTrim(name), notNameLetterRx).filter((it) => it !== '');
  const last = words[words.length - 1];
  return last === undefined ? null : kotlinLowercase(last);
}

function pluralOf(word: string): string {
  if (word.endsWith('s') || word.endsWith('x') || word.endsWith('ch') || word.endsWith('sh') || word.endsWith('o')) return `${word}es`;
  if (word.endsWith('y') && word.length > 1 && !'aeiou'.includes(word[word.length - 2]!)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}
