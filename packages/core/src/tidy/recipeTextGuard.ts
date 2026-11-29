// Port of coquina_flutter lib/domain/tidy/recipe_text_guard.dart (Kotlin RecipeTextGuard.kt): FoodClaims (diet and
// allergy words) and RecipeNumbers (every number in a line with its unit). The server twin is
// Claude/firebase/functions/lib/aiGuards.js; both refuse an AI rewrite that cannot be shown to keep a recipe's numbers,
// units and claims.
//
// Regex notes (Kotlin is the source of truth, and the Dart port spelled every Java difference out, so this follows it):
// - Java `\s` is ASCII only: every `\s` is JavaRegex.whitespace.
// - Kotlin IGNORE_CASE also folds 'ſ', the Kelvin sign, 'İ' and 'ı' onto ASCII letters, so letters are spelled as
//   classes (ignoreCase / ignoreCaseLetter) and the patterns run case-sensitively.
// - Java `\b` is JavaRegexExt.wordBoundary (needs the `u` flag), Java `$` is JavaRegexExt.dollar.
import { kotlinDoubleEquals, kotlinDoubleToString, LONG_MAX, LONG_MIN } from '../kotlin/numbers';
import { JavaRegex, JavaRegexExt, kotlinLowercase } from '../kotlin/strings';

const WS = JavaRegex.whitespace;
const WS_CHARS = JavaRegex.whitespaceChars;
const WB = JavaRegexExt.wordBoundary;
const LETTER = JavaRegexExt.ignoreCaseLetter;
const ci = JavaRegexExt.ignoreCase;

/** A global copy of a regex, so matchAll / replace see every match. */
const g = (rx: RegExp): RegExp => new RegExp(rx.source, rx.flags.includes('g') ? rx.flags : `${rx.flags}g`);

/** Kotlin `regex.find(input, start)`: lookbehinds and word boundaries still see the text before start. */
function findFrom(rx: RegExp, input: string, start: number): RegExpExecArray | null {
  const r = g(rx);
  r.lastIndex = start;
  return r.exec(input);
}

/** Dart `double.round()` on the VM: half away from zero; throws on NaN/Infinity; saturates to the Int64 range. */
function dartRound(d: number): string {
  if (!Number.isFinite(d)) throw new Error(`Unsupported operation: ${d}.round()`);
  const r = Math.sign(d) * Math.round(Math.abs(d));
  if (Math.abs(r) < Number.MAX_SAFE_INTEGER) return String(r === 0 ? 0 : r);
  const b = BigInt(r);
  return String(b > LONG_MAX ? LONG_MAX : b < LONG_MIN ? LONG_MIN : b);
}

/** Diet and allergy words. The AI may never add or remove one. Same list as the server's lib/aiGuards.js. */
export const FoodClaims = {
  rx: new RegExp(
    `${WB}(?:(?:gluten|dairy|lactose|nuts?|peanut|egg|soy|wheat|sugar|grain|shellfish|fish|milk|allergen|fat|salt|sodium|carb) free` +
      '|free of \\w+|vegan|vegetarian|pescatarian|keto\\w*|paleo|whole30|halal|kosher|celiac|coeliac|diabetic' +
      '|hypoallergenic|allerg\\w*|fodmap|low (?:carb|fat|sodium|sugar|calorie))' +
      `${WB}`,
    'gu',
  ),

  /** The claims in text, in order of first appearance (a Kotlin LinkedHashSet). */
  of(text: string): Set<string> {
    const s = kotlinLowercase(RecipeNumbers.plain(text)).replace(/[-‐‑–]/g, ' ').replace(new RegExp(`${WS}+`, 'g'), ' ');
    const out = new Set<string>();
    for (const m of s.matchAll(FoodClaims.rx)) out.add(m[0]);
    return out;
  },

  adds(original: string, rewritten: string): boolean {
    const before = FoodClaims.of(original);
    for (const c of FoodClaims.of(rewritten)) if (!before.has(c)) return true;
    return false;
  },

  same(a: string, b: string): boolean {
    const x = FoodClaims.of(a);
    const y = FoodClaims.of(b);
    if (x.size !== y.size) return false;
    for (const c of x) if (!y.has(c)) return false;
    return true;
  },
};

/** Kotlin `RecipeNumbers.Num`: one number in a line, the unit after it (null when the next word is not a unit we know)
 * and that next word ("" when there is none or the unit is a symbol). */
export interface RecipeNumbersNum {
  readonly value: number;
  readonly unit: string | null;
  readonly word: string;
}

export const recipeNumbersNum = (value: number, unit: string | null, word: string): RecipeNumbersNum => ({ value, unit, word });
export const recipeNumbersNumToString = (n: RecipeNumbersNum): string =>
  `Num(value=${kotlinDoubleToString(n.value)}, unit=${n.unit}, word=${n.word})`;
export const recipeNumbersNumEquals = (a: RecipeNumbersNum, b: RecipeNumbersNum): boolean =>
  kotlinDoubleEquals(a.value, b.value) && a.unit === b.unit && a.word === b.word;

const NAMED: Readonly<Record<string, string>> = {
  amp: '&', nbsp: ' ', deg: '°', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '–',
  mdash: '—', times: '×', frasl: '/', frac12: '½', frac14: '¼', frac34: '¾', frac13: '⅓',
  frac23: '⅔', frac18: '⅛', frac38: '⅜', frac58: '⅝', frac78: '⅞',
};

const TAG_RX = new RegExp(`</?${LETTER}[^>]*>`, 'g');
const HEX_RX = /&#[xX]([0-9a-fA-F]{1,6});/g;
const DEC_RX = /&#(\d{1,7});/g;
const NAME_RX = new RegExp(`&(${LETTER}+\\d*);`, 'g');

/** Kotlin `String(Character.toChars(n))`, or a space when n is not a code point (a surrogate gives a lone one). */
const codePoint = (n: number): string => (Number.isNaN(n) || n < 0 || n > 0x10ffff ? ' ' : String.fromCodePoint(n));

const GLYPHS: ReadonlyMap<string, number> = new Map([
  ['½', 1.0 / 2], ['⅓', 1.0 / 3], ['⅔', 2.0 / 3], ['¼', 1.0 / 4], ['¾', 3.0 / 4], ['⅕', 1.0 / 5], ['⅖', 2.0 / 5],
  ['⅗', 3.0 / 5], ['⅘', 4.0 / 5], ['⅙', 1.0 / 6], ['⅚', 5.0 / 6], ['⅛', 1.0 / 8], ['⅜', 3.0 / 8], ['⅝', 5.0 / 8], ['⅞', 7.0 / 8],
]);
const GLYPH_CLASS = [...GLYPHS.keys()].join('');

/** Number words (Kotlin `internal val words`). Insertion order is the regex alternation order. */
const WORDS: ReadonlyMap<string, number> = new Map([
  ['one', 1.0], ['two', 2.0], ['three', 3.0], ['four', 4.0], ['five', 5.0], ['six', 6.0], ['seven', 7.0], ['eight', 8.0],
  ['nine', 9.0], ['ten', 10.0], ['eleven', 11.0], ['twelve', 12.0], ['thirteen', 13.0], ['fourteen', 14.0], ['fifteen', 15.0],
  ['sixteen', 16.0], ['seventeen', 17.0], ['eighteen', 18.0], ['nineteen', 19.0], ['twenty', 20.0], ['thirty', 30.0],
  ['forty', 40.0], ['fifty', 50.0], ['sixty', 60.0], ['seventy', 70.0], ['eighty', 80.0], ['ninety', 90.0], ['hundred', 100.0],
  ['dozen', 12.0], ['half', 0.5], ['quarter', 0.25], ['third', 1.0 / 3], ['fourth', 0.25], ['fifth', 0.2], ['sixth', 1.0 / 6],
  ['eighth', 1.0 / 8], ['halves', 0.5], ['quarters', 0.25], ['thirds', 1.0 / 3], ['fourths', 0.25], ['fifths', 0.2],
  ['sixths', 1.0 / 6], ['eighths', 1.0 / 8],
]);

const COUNTS = 'one|two|three|four|five|six|seven|eight|nine|ten';
const PARTS = 'hal(?:f|ves)|thirds?|quarters?|fourths?|fifths?|sixths?|eighths?';

/** Groups: 1-3 mixed number, 4-5 number + glyph, 6-7 fraction, 8 glyph, 9-10 counted fraction, 11 plain number,
 * 12 number word. */
const NUM_RX = new RegExp(
  `(\\d+)(?:${WS}+|-|${WS}*(?:${ci('and')}|&)${WS}*)(\\d+)${WS}*/${WS}*(\\d+)(?![\\d.])` +
    `|(\\d+)(?:${WS}*|-|${WS}*(?:${ci('and')}|&)${WS}*)([${GLYPH_CLASS}])` +
    `|(\\d+)${WS}*/${WS}*(\\d+)(?![\\d.])` +
    `|([${GLYPH_CLASS}])` +
    `|${WB}(\\d+|${ci(COUNTS)})[${WS_CHARS}-]+(${ci(PARTS)})${WB}` +
    '|(\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|\\.\\d+)' +
    `|${WB}(${ci([...WORDS.keys()].join('|'))})${WB}`,
  'gu',
);

/** Unit spellings by unit (Kotlin `internal val unitAliases`). */
const UNIT_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ['cup', ['cup', 'cups', 'c']],
  ['tbsp', ['tbsp', 'tbsps', 'tbs', 'tbl', 'tablespoon', 'tablespoons']],
  ['tsp', ['tsp', 'tsps', 'teaspoon', 'teaspoons']],
  ['oz', ['oz', 'ounce', 'ounces']],
  ['lb', ['lb', 'lbs', 'pound', 'pounds']],
  ['pint', ['pint', 'pints', 'pt']],
  ['quart', ['quart', 'quarts', 'qt', 'qts']],
  ['gallon', ['gallon', 'gallons', 'gal']],
  ['g', ['g', 'gram', 'grams', 'gr', 'gm']],
  ['kg', ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms']],
  ['mg', ['mg']],
  ['ml', ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres']],
  ['l', ['l', 'liter', 'liters', 'litre', 'litres']],
  ['min', ['min', 'mins', 'minute', 'minutes']],
  ['hour', ['h', 'hr', 'hrs', 'hour', 'hours']],
  ['sec', ['sec', 'secs', 'second', 'seconds']],
  ['day', ['day', 'days']],
  ['week', ['week', 'weeks']],
  ['month', ['month', 'months']],
  ['inch', ['inch', 'inches']],
  ['cm', ['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres']],
  ['mm', ['mm']],
  ['pct', ['percent']],
  ['degF', ['fahrenheit', 'farenheit', 'fahrenhiet', 'farenheight']],
  ['degC', ['celsius', 'celcius', 'centigrade']],
]);

/** Spelling -> unit (Kotlin `internal val unitOf`). */
const UNIT_OF: ReadonlyMap<string, string> = new Map(
  [...UNIT_ALIASES.entries()].flatMap(([unit, names]) => names.map((n) => [n, unit] as [string, string])),
);

const DEG_RX = new RegExp(`^${WS}*(?:°|${ci('degrees?')}(?!${LETTER})|${ci('deg')}${WB}\\.?)${WS}*(${LETTER}*)`, 'u');
const UNIT_RX = new RegExp(
  `(?:°|(?<!${LETTER})(?:${ci('degrees?')}|${ci('deg')}${WB}\\.?))${WS}*(${LETTER}*)|%|${LETTER}+(?:['’]${LETTER}+)*`,
  'gu',
);
const PCT_RX = new RegExp(`^${WS}*%`);
const INCH_MARK_RX = new RegExp(`^${WS}?["”″]`);
const WORD_RX = new RegExp(`^[${WS_CHARS}-]*(?:(?:${ci('an?')}|${ci('of')})${WS}+)*(${LETTER}+)`);
const NEGATIVE_RX = new RegExp(`[^\\d${WS_CHARS}]${WS}+-${JavaRegexExt.dollar}`);

/** Kotlin `words.getValue(raw.lowercase())`: throws for a word the regex matched but the map does not hold ("fıve"). */
function wordValue(raw: string): number {
  const key = kotlinLowercase(raw);
  const v = WORDS.get(key);
  if (v === undefined) throw new Error(`Key ${key} is missing in the map.`);
  return v;
}

/** Dart `double.parse` of a run of ASCII digits / a decimal: throws on anything else ("fıve"). */
function parseDouble(s: string): number {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) throw new Error(`Invalid double: ${s}`);
  return Number(s);
}

function degreeUnit(word: string): string {
  const w = kotlinLowercase(word);
  if (w === 'f' || w === 'c') return `deg${w.toUpperCase()}`;
  const known = UNIT_OF.get(w);
  if (known === 'degF' || known === 'degC') return known;
  for (const u of ['degF', 'degC']) if (w.length >= 6 && RecipeNumbers.misspelled(w, u)) return u;
  return 'deg';
}

function unitAfter(rest: string, value: number): [string | null, string] {
  const deg = DEG_RX.exec(rest);
  if (deg !== null) return [degreeUnit(deg[1]!), ''];
  if (PCT_RX.test(rest)) return ['pct', ''];
  if (INCH_MARK_RX.test(rest)) return ['inch', ''];
  const m = WORD_RX.exec(rest);
  if (m === null) return [null, ''];
  const raw = m[1]!;
  if (raw === 'T') return ['tbsp', raw];
  if (raw === 't') return ['tsp', raw];
  if (raw === 'F') return ['degF', raw];
  if ((raw === 'c' || raw === 'C') && (value < 0 || value >= 30)) return ['degC', raw];
  const w = kotlinLowercase(raw);
  return [UNIT_OF.get(w) ?? null, w];
}

function numberAt(m: RegExpMatchArray, s: string): RecipeNumbersNum {
  const v = (i: number): string => m[i] ?? '';
  const num = (i: number): number => parseDouble(v(i));
  let value: number;
  if (v(1) !== '') value = num(1) + num(2) / num(3);
  else if (v(4) !== '') value = num(4) + GLYPHS.get(v(5))!;
  else if (v(6) !== '') value = num(6) / num(7);
  else if (v(8) !== '') value = GLYPHS.get(v(8))!;
  else if (v(9) !== '') value = (WORDS.get(kotlinLowercase(v(9))) ?? num(9)) * wordValue(v(10));
  else if (v(11) !== '') value = parseDouble(v(11).replace(/,/g, ''));
  else value = wordValue(v(12));
  const start = m.index!;
  if (NEGATIVE_RX.test(s.substring(0, start))) value = -value;
  const [unit, word] = unitAfter(s.substring(start + m[0].length), value);
  return { value, unit, word };
}

/** Each number with the index just after it. */
function withEnds(text: string): [number, RecipeNumbersNum][] {
  const s = RecipeNumbers.plain(text);
  return [...s.matchAll(NUM_RX)].map((m) => [m.index + m[0].length, numberAt(m, s)]);
}

/** Every unit, time and temperature word in the text, in order, as [unit, ""] for one we know and [null, word] for
 * any other word. Inches are left to the per-number check. */
function unitsIn(text: string): [string | null, string][] {
  const s = RecipeNumbers.plain(text);
  const numbers = withEnds(text);
  const out: [string | null, string][] = [];
  let from = 0;
  for (;;) {
    const m = findFrom(UNIT_RX, s, from);
    if (m === null) return out;
    from = m.index + m[0].length;
    const after = m[1];
    if (after !== undefined) {
      const unit = degreeUnit(after);
      out.push([unit, '']);
      if (unit === 'deg') from -= after.length;
      continue;
    }
    const raw = m[0];
    const word = kotlinLowercase(raw);
    let unit: string | null = UNIT_OF.get(word) ?? null;
    if (raw === '%') unit = 'pct';
    else if (raw === 'T') unit = 'tbsp';
    else if (raw === 't') unit = 'tsp';
    else if (raw === 'F') unit = 'degF';
    else if (word === 'c') {
      let before: RecipeNumbersNum | null = null;
      for (const [end, n] of numbers) if (end <= m.index) before = n;
      if (before !== null && (before.value < 0 || before.value >= 30)) unit = 'degC';
    }
    if (unit !== 'inch') out.push(unit !== null ? [unit, ''] : [null, word]);
  }
}

/** The same units in the same order; only a misspelled one ("tabelspoons") may turn into a unit. */
function sameUnits(original: string, rewritten: string): boolean {
  const after = unitsIn(rewritten).flatMap(([u]) => (u !== null ? [u] : []));
  let reach = new Set<number>([0]);
  for (const [unit, word] of unitsIn(original)) {
    const next = new Set<number>();
    for (const at of reach) {
      if (unit !== null) {
        if (at < after.length && after[at] === unit) next.add(at + 1);
      } else {
        next.add(at);
        if (at < after.length && RecipeNumbers.misspelled(word, after[at]!)) next.add(at + 1);
      }
    }
    reach = next;
  }
  return reach.has(after.length);
}

function sameUnit(a: RecipeNumbersNum, b: RecipeNumbersNum): boolean {
  if (a.unit === b.unit) return true;
  if (a.unit === null) return (b.unit === 'inch' && a.word === 'in') || RecipeNumbers.misspelled(a.word, b.unit!);
  return a.unit === 'inch' && b.unit === null && b.word === 'in';
}

const sameValue = (a: number, b: number): boolean => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.006;

// Todd's change (1.0.25), mirrors trivialKey in lib/aiGuards.js (plain ECMAScript regexes, as in the Dart port).
const BIG_T = /(?<=\d\s*)T\b\.?/g;
const SMALL_T = /(?<=\d\s*)t\b\.?/g;
const RANGE = /(n\d+)\s*(?:to|-|–|—)\s*(?=n\d)/g;
const ASCII_WORD = /[a-z]+/g;
const NOT_KEY = /[^\p{L}\p{N}<>&]+/gu;

/** Every number in a line, in order, with the unit after it, so "1/2 c. flour" and "½ cup flour" compare equal and
 * "350°F" and "350°C" do not. Mirrors lib/aiGuards.js; when it cannot show two lines agree, they count as different. */
export const RecipeNumbers = {
  words: WORDS,
  unitAliases: UNIT_ALIASES,
  unitOf: UNIT_OF,

  /** Entities decoded and HTML tags dropped, so markup numbers are not recipe numbers. */
  plain(text: string): string {
    return text
      .replace(TAG_RX, ' ')
      .replace(HEX_RX, (_m, h: string) => codePoint(parseInt(h, 16)))
      .replace(DEC_RX, (_m, d: string) => codePoint(parseInt(d, 10)))
      .replace(NAME_RX, (m, n: string) => NAMED[kotlinLowercase(n)] ?? m)
      .replace(TAG_RX, ' ')
      .replaceAll('⁄', '/')
      .replaceAll('−', '-')
      .replaceAll('˚', '°')
      .replaceAll('º', '°')
      .replaceAll(' ', ' ');
  },

  of(text: string): RecipeNumbersNum[] {
    return withEnds(text).map(([, n]) => n);
  },

  /** Levenshtein distance over UTF-16 code units. */
  editDistance(a: string, b: string): number {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = new Array<number>(b.length + 1).fill(0);
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const replace = prev[j - 1]! + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1);
        row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, replace);
      }
      prev = row;
    }
    return prev[b.length]!;
  },

  /** "tabelspoons" may become "tablespoons"; a unit that was not there may not be invented. */
  misspelled(word: string, unit: string): boolean {
    if (word.length < 4) return false;
    const allowed = word.length < 7 ? 1 : 2;
    return (UNIT_ALIASES.get(unit) ?? []).some((it) => it.length >= 3 && RecipeNumbers.editDistance(word, it) <= allowed);
  },

  /** A line's identity for "is this edit trivial?" (Todd's change, 1.0.25). */
  trivialKey(text: string): string {
    const s = text.replaceAll('⁄', '/').replace(BIG_T, ' tbsp ').replace(SMALL_T, ' tsp ');
    // Dart replaceAllMapped hands each match over; numberAt needs its groups and index, so walk matchAll.
    let numbered = '';
    let last = 0;
    for (const m of s.matchAll(NUM_RX)) {
      numbered += `${s.substring(last, m.index)} n${dartRound(numberAt(m, s).value * 1000)} `;
      last = m.index + m[0].length;
    }
    numbered += s.substring(last);
    return numbered
      .toLowerCase()
      .replace(RANGE, (_m, n: string) => `${n} `)
      .replace(ASCII_WORD, (w) => UNIT_OF.get(w) ?? w)
      .replace(NOT_KEY, '');
  },

  /** True when after differs from before only in a way trivialKey ignores. */
  isTrivialEdit(before: string, after: string): boolean {
    return before !== after && RecipeNumbers.trivialKey(before) === RecipeNumbers.trivialKey(after);
  },

  same(original: string, rewritten: string): boolean {
    const a = RecipeNumbers.of(original);
    const b = RecipeNumbers.of(rewritten);
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i]!.value, b[i]!.value) || !sameUnit(a[i]!, b[i]!)) return false;
    }
    return sameUnits(original, rewritten);
  },
};
