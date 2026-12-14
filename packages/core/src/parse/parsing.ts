// Port of coquina_flutter lib/domain/parse/parsing.dart (Kotlin domain/parse/Parsing.kt): IngredientParser,
// TimerDetector, PasteSplitter, StepLinker. Checked against parsing_parity.json, recorded from the compiled Kotlin on
// java.util.regex.
//
// Regex notes, as in the Dart port: Java `\s` is ASCII only (JavaRegex.whitespace), Java `$` also matches before ONE
// final line terminator (dollar), Java `.` does not match U+0085 (dot), and Kotlin's IGNORE_CASE folds 'ſ', the
// Kelvin sign and 'İ'/'ı' onto ASCII letters, so those patterns spell every letter as a class (ci) and run
// case-sensitively. Whatever a match captured is read back through Kotlin's lowercase().
import { GroceryMerger } from '../grocery/merger';
import { kotlinRoundToInt, kotlinToLongOrNull, INT_MAX, INT_MIN } from '../kotlin/numbers';
import {
  JavaRegex,
  JavaRegexExt,
  KotlinChar,
  kotlinLines,
  kotlinLowercase,
  kotlinMatches,
  kotlinSplit,
  kotlinTrim,
  trimEndChars,
  trimStartChars,
} from '../kotlin/strings';
import { amount as mkAmount, ingredient, type Amount, type Ingredient, type MeasureUnit } from '../model/units';
import { FreeUnits, Fractions, GLYPH_TEXT, UnitConverter } from '../units/units';

const WS = JavaRegex.whitespace;
const WS_CHARS = JavaRegex.whitespaceChars;
const DOLLAR = JavaRegexExt.dollar;
const DOT = JavaRegexExt.dot;
const LETTER = JavaRegexExt.ignoreCaseLetter;
const ci = JavaRegexExt.ignoreCase;

const spacesRx = new RegExp(`${WS}+`, 'g');
const end = (m: RegExpExecArray): number => m.index + m[0].length;

export { step, type Step } from '../model/units';
import { step, type Step } from '../model/units';

export interface DetectedTimer {
  readonly label: string;
  readonly seconds: number;
  readonly start: number;
  readonly endExclusive: number;
}

/** What "Write my own / paste it all" produced before the check screen. */
export interface RecipeDraft {
  readonly title: string;
  readonly description: string;
  readonly servings: number | null;
  readonly yieldText: string | null;
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly totalMinutes: number | null;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
}

const emptyDraft = (): RecipeDraft => ({
  title: '', description: '', servings: null, yieldText: null, prepMinutes: null, cookMinutes: null,
  totalMinutes: null, ingredients: [], steps: [],
});

// ------------------------------------------------------------------------------------------------ IngredientParser

const GLYPHS = '½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚';
const bulletRx = new RegExp(`^[${WS_CHARS}•●▪◦·▢□☐✓✔*\\-–—]+`);
const prefixRx = new RegExp(`^(?:[\\d./⁄${GLYPHS}\\-–—]+|${WS}+|to(?=${WS}))*`);
const NUM = `(?:\\d+${WS}+\\d+/\\d+|\\d+${WS}*-${WS}*\\d+/\\d+|\\d+/\\d+|\\d*\\.\\d+|\\d+)`;
const amountRx = new RegExp(`^(${NUM})(?:(?:${WS}*[-–—]${WS}*|${WS}+to${WS}+|${WS}+or${WS}+)(${NUM}))?(?![\\d/])`);
const parenStartRx = new RegExp(`^\\(([^)]*)\\)${WS}*`);
const wordRx = new RegExp(`^([A-Za-z.]+)(?=${WS}|${DOLLAR}|,|\\()`);
const twoWordRx = new RegExp(`^([A-Za-z.]+${WS}+[A-Za-z.]+)(?=${WS}|${DOLLAR}|,|\\()`);
const ofRx = new RegExp(`^${ci('of')}${WS}+`, 'g');
const tailRx = new RegExp(
  `${WS}+(${ci('to taste|as needed|or to taste|for serving|for garnish|for frying|for greasing|optional|if desired')})${DOLLAR}`,
);
const NOT_UNITS = new Set(['large', 'small', 'medium', 'extra', 'whole']);
const sizedContainerRx = new RegExp(
  `^(?:[xX]${WS}+)?(\\d+(?:\\.\\d+)?)${WS}*-?${WS}*([A-Za-z]+\\.?)${WS}+([A-Za-z]+\\.?)(?=${WS}|${DOLLAR}|,|\\()`,
);
const SIZE_UNITS: ReadonlySet<MeasureUnit> = new Set(['OZ', 'LB', 'G', 'KG', 'ML', 'L', 'FL_OZ']);

const sameAmount = (a: Amount | null, b: Amount | null): boolean =>
  a === null || b === null ? a === b : Object.is(a.min, b.min) && Object.is(a.max, b.max);
const sameIngredient = (a: Ingredient, b: Ingredient): boolean =>
  a.raw === b.raw && sameAmount(a.amount, b.amount) && a.unit === b.unit && a.unitText === b.unitText &&
  a.name === b.name && a.note === b.note && a.section === b.section;

export const IngredientParser = {
  /** Unicode fractions, "1 1/2", "2-3", "2 to 3", "1 (14 oz) can", "salt to taste", "Juice of 1 lemon". Never throws. */
  parse: (raw: string, section: string | null = null): Ingredient => parseSafe(raw, section, true),

  /** Kotlin's parse, without Todd's 1.0.2 sized-container change. Only the Kotlin parity sweeps use it. */
  parseAsKotlin: (raw: string, section: string | null = null): Ingredient => parseSafe(raw, section, false),

  changedFromKotlin: (raw: string): boolean =>
    !sameIngredient(IngredientParser.parse(raw), IngredientParser.parseAsKotlin(raw)),

  /** Every "(...)" of s becomes a space and its words a note. Linear in the input. */
  takeInnerParens(s: string, notes: string[] | null): string {
    if (!s.includes('(')) return s;
    let out = '';
    let i = 0;
    for (;;) {
      const open = s.indexOf('(', i);
      const close = open < 0 ? -1 : s.indexOf(')', open);
      if (close < 0) return out + s.substring(i);
      out += s.substring(i, open) + ' ';
      notes?.push(kotlinTrim(s.substring(open + 1, close)));
      i = close + 1;
    }
  },

  /** Todd's change (1.0.2): "15-oz can black beans" -> size "15-oz", container "can", end of the match. */
  sizedContainer(rest: string): { size: string; container: string; end: number } | null {
    const m = sizedContainerRx.exec(rest);
    if (m === null) return null;
    const size = UnitConverter.parseUnit(m[2]!);
    if (size === null || !SIZE_UNITS.has(size) || !FreeUnits.isFreeUnit(m[3]!)) return null;
    const full = m[0];
    const from = full.indexOf(m[1]!);
    const to = full.indexOf(m[2]!, from + m[1]!.length) + m[2]!.length;
    return {
      size: full.substring(from, to).replace(spacesRx, ' '),
      container: trimEndChars(kotlinLowercase(m[3]!), '.'),
      end: end(m),
    };
  },
};

function parseSafe(raw: string, section: string | null, sizedContainers: boolean): Ingredient {
  try {
    return parseInternal(raw, section, sizedContainers);
  } catch {
    return ingredient(raw, { name: kotlinTrim(raw), section });
  }
}

function parseInternal(raw: string, section: string | null, sizedContainers: boolean): Ingredient {
  let s = kotlinTrim(raw.replaceAll(' ', ' ').replace(bulletRx, '').replace(spacesRx, ' '));
  if (s === '') return ingredient(raw, { name: '', section });
  const prefix = prefixRx.exec(s)?.[0] ?? '';
  s = kotlinTrim((normaliseFractions(prefix) + s.substring(prefix.length)).replace(spacesRx, ' '));

  let amount: Amount | null = null;
  let rest = s;
  const m = amountRx.exec(s);
  if (m !== null) {
    const min = Fractions.parse(m[1]!);
    const maxText = m[2];
    const max = maxText === undefined ? null : Fractions.parse(maxText);
    if (min !== null) {
      amount = mkAmount(min, max !== null && max !== min ? max : null);
      rest = s.substring(end(m));
    }
  }
  rest = kotlinTrim(trimStartChars(kotlinTrim(rest), '-–'));

  const notes: string[] = [];
  let unit: MeasureUnit | null = null;
  let unitText: string | null = null;
  if (amount !== null) {
    rest = takeParen(rest, notes);
    const sized = sizedContainers ? IngredientParser.sizedContainer(rest) : null;
    if (sized !== null) {
      notes.push(sized.size);
      unitText = sized.container;
      rest = rest.substring(sized.end);
    }
    const two = sized !== null ? undefined : twoWordRx.exec(rest)?.[1];
    const twoUnit = two === undefined ? null : UnitConverter.parseUnit(two);
    if (sized !== null) {
      // The container is the unit (taken above).
    } else if (two !== undefined && twoUnit !== null) {
      unit = twoUnit;
      rest = rest.substring(two.length);
    } else {
      const word = wordRx.exec(rest)?.[1];
      if (word !== undefined && !NOT_UNITS.has(trimEndChars(kotlinLowercase(word), '.'))) {
        const u = UnitConverter.parseUnit(word);
        if (u !== null) {
          unit = u;
          rest = rest.substring(word.length);
        } else if (FreeUnits.isFreeUnit(word)) {
          unitText = trimEndChars(kotlinLowercase(word), '.');
          rest = rest.substring(word.length);
        }
      }
    }
    if (unit !== null || unitText !== null) {
      rest = kotlinTrim(rest);
      rest = takeParen(rest, notes);
      rest = rest.replace(ofRx, '');
    }
  }

  let name = kotlinTrim(rest);
  let commaNote: string | null = null;
  const comma = name.indexOf(',');
  if (comma >= 0) {
    commaNote = kotlinTrim(name.substring(comma + 1));
    name = name.substring(0, comma);
  }
  name = kotlinTrim(trimEndChars(kotlinTrim(IngredientParser.takeInnerParens(name, notes).replace(spacesRx, ' ')), '.;:'));
  let tailNote: string | null = null;
  const tail = tailRx.exec(name);
  if (tail !== null) {
    tailNote = tail[1]!;
    name = kotlinTrim(name.substring(0, tail.index));
  }
  if (commaNote !== null) notes.push(commaNote);
  if (tailNote !== null) notes.push(tailNote);
  if (name === '') name = amount === null ? trimEndChars(s, '.') : s;
  const joined = notes
    .map((it) => kotlinTrim(trimEndChars(kotlinTrim(it), '.')))
    .filter((it) => it !== '')
    .join(', ');
  return ingredient(raw, { amount, unit, unitText, name, note: joined !== '' ? joined : null, section });
}

function takeParen(text: string, notes: string[]): string {
  const p = parenStartRx.exec(text);
  if (p === null) return text;
  notes.push(kotlinTrim(p[1]!));
  return kotlinTrim(text.substring(end(p)));
}

function normaliseFractions(prefix: string): string {
  let sb = '';
  let last = -1;
  for (let i = 0; i < prefix.length; i++) {
    const ch = prefix[i]!;
    const c = prefix.charCodeAt(i);
    const text = GLYPH_TEXT.get(ch);
    if (text !== undefined) {
      if (last >= 0 && KotlinChar.isDigit(last)) sb += ' ';
      sb += text;
      last = text.charCodeAt(text.length - 1);
    } else if (c === 0x2044) {
      sb += '/';
      last = 0x2f;
    } else {
      sb += ch;
      last = c;
    }
  }
  return sb;
}

// ------------------------------------------------------------------------------------------------ TimerDetector

const WORDS: ReadonlyMap<string, number> = new Map([
  ['a', 1.0], ['an', 1.0], ['one', 1.0], ['two', 2.0], ['three', 3.0], ['four', 4.0], ['five', 5.0],
  ['six', 6.0], ['seven', 7.0], ['eight', 8.0], ['nine', 9.0], ['ten', 10.0], ['eleven', 11.0],
  ['twelve', 12.0], ['fifteen', 15.0], ['twenty', 20.0], ['thirty', 30.0], ['forty', 40.0],
  ['forty-five', 45.0], ['sixty', 60.0],
]);
const G = '½¼¾⅓⅔⅛';
const T_NUM =
  `(?:\\d+${WS}+\\d+/\\d+|\\d+/\\d+|\\d+(?:\\.\\d+)?(?:${WS}?[${G}])?|[${G}]|` +
  `${ci('forty-five|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|sixty|an|a')})`;
const T_UNIT = `(${ci('hours?|hrs?\\.?|minutes?|mins?\\.?|seconds?|secs?\\.?')})`;
const timerRx = new RegExp(
  `(?<![\\w.])(${T_NUM})(?:${WS}*(?:-|–|—|${ci('to|or')})${WS}*(${T_NUM}))?${WS}*-?${WS}*${T_UNIT}(?!${LETTER})` +
    `(?:${WS}+(?:${ci('and')}${WS}+)?(${T_NUM})${WS}*-?${WS}*${T_UNIT}(?!${LETTER}))?`,
  'g',
);

const VERBS: readonly (readonly [string, string])[] = [
  ['Let it sit', `${ci('let')}${WS}+(?:${ci('it')}${WS}+)?${ci('sit')}`],
  ['Bake', ci('bak(?:e|es|ed|ing)')], ['Roast', ci('roast(?:s|ed|ing)?')],
  ['Simmer', ci('simmer(?:s|ed|ing)?')], ['Boil', ci('boil(?:s|ed|ing)?')],
  ['Cook', ci('cook(?:s|ed|ing)?')], ['Rest', ci('rest(?:s|ed|ing)?')],
  ['Chill', ci('chill(?:s|ed|ing)?')], ['Refrigerate', ci('refrigerat(?:e|es|ed|ing)')],
  ['Freeze', ci('freez(?:e|es|ing)|frozen')], ['Rise', ci('ris(?:e|es|ing)')],
  ['Proof', ci('proof(?:s|ed|ing)?')], ['Marinate', ci('marinat(?:e|es|ed|ing)')],
  ['Fry', ci('fr(?:y|ies|ied|ying)')], ['Sauté', ci('saut(?:e|é)(?:s|ed|ing|éed)?')],
  ['Grill', ci('grill(?:s|ed|ing)?')], ['Steam', ci('steam(?:s|ed|ing)?')],
  ['Toast', ci('toast(?:s|ed|ing)?')], ['Broil', ci('broil(?:s|ed|ing)?')],
  ['Knead', ci('knead(?:s|ed|ing)?')], ['Cool', ci('cool(?:s|ed|ing)?')],
  ['Soak', ci('soak(?:s|ed|ing)?')], ['Stand', ci('stand(?:s|ing)?')],
];
const verbRx = new RegExp(`(?<!${LETTER})(?:${VERBS.map(([, p]) => `(${p})`).join('|')})(?!${LETTER})`, 'g');

export const TimerDetector = {
  /** "Roast for 35 minutes" -> [Roast, 2100 s]; "bake 10 to 12 min" -> [Bake, 720 s]; "1 hour 15 minutes". */
  find(stepText: string): DetectedTimer[] {
    try {
      const out: DetectedTimer[] = [];
      for (const m of stepText.matchAll(timerRx)) {
        const min = number(m[1] ?? '');
        if (min === null) continue;
        const maxText = m[2];
        const max = maxText === undefined ? null : number(maxText);
        const article = /^an?$/i.test(m[1] ?? '') && maxText === undefined;
        // "In a second bowl", "add a second layer": the ordinal, not one second.
        if (article && /^s/i.test(m[3] ?? '')) continue;
        let seconds = (max ?? min) * unitSeconds(m[3] ?? '');
        const extraText = m[4];
        const extra = extraText === undefined ? null : number(extraText);
        if (extra !== null) seconds += extra * unitSeconds(m[5] ?? '');
        let start = m.index;
        let end = m.index + m[0].length;
        if (article && extra === null) {
          // "half an hour" is half of it; "an hour and a half" is one and a half.
          const before = /half\s+$/i.exec(stepText.slice(0, start));
          const after = /^\s+and\s+a\s+half(?![A-Za-z])/i.exec(stepText.slice(end));
          if (before !== null) {
            seconds /= 2;
            start = before.index;
          } else if (after !== null) {
            seconds *= 1.5;
            end += after[0].length;
          }
        }
        const total = kotlinRoundToInt(seconds);
        if (total <= 0) continue;
        out.push({ label: labelFor(stepText, m.index), seconds: total, start, endExclusive: end });
      }
      return out;
    } catch {
      return [];
    }
  },

  /** Whole duration text like "1 hr 15 mins" -> seconds, or null when it is not only a duration. */
  parseDurationSeconds(text: string): number | null {
    const t = kotlinTrim(text);
    const found = TimerDetector.find(t);
    if (found.length === 0) return null;
    let leftover = t;
    for (const timer of found) leftover = leftover.replaceAll(t.substring(timer.start, timer.endExclusive), () => ' ');
    for (let i = 0; i < leftover.length; i++) if (KotlinChar.isLetterOrDigit(leftover.charCodeAt(i))) return null;
    // Kotlin `sumOf { it.seconds }` is an Int sum: it wraps at 32 bits.
    let sum = 0;
    for (const timer of found) sum = (sum + timer.seconds) | 0;
    return sum;
  },
};

function number(text: string): number | null {
  const t = kotlinLowercase(kotlinTrim(text));
  return WORDS.get(t) ?? Fractions.parse(t);
}

function unitSeconds(unit: string): number {
  const u = kotlinLowercase(unit);
  if (u.startsWith('h')) return 3600.0;
  if (u.startsWith('m')) return 60.0;
  return 1.0;
}

function labelFor(text: string, start: number): string {
  let sentenceStart = 0;
  for (let i = start - 1; i >= 0; i--) {
    const c = text.charCodeAt(i);
    const boundary =
      c === 0x21 || c === 0x3f || c === 0x3b || c === 0x0a ||
      (c === 0x2e && (i + 1 >= text.length || KotlinChar.isWhitespace(text.charCodeAt(i + 1))));
    if (boundary) {
      sentenceStart = i + 1;
      break;
    }
  }
  const before = text.substring(sentenceStart, start);
  const all = [...before.matchAll(verbRx)];
  const last = all[all.length - 1];
  if (last === undefined) return 'Timer';
  for (let idx = 1; idx <= VERBS.length; idx++) if (last[idx] !== undefined) return VERBS[idx - 1]![0];
  return 'Timer';
}

// ------------------------------------------------------------------------------------------------ PasteSplitter

interface Line {
  readonly text: string;
  readonly numbered: boolean;
  readonly bulleted: boolean;
}

const pasteBulletRx = new RegExp(`^[•●▪◦·▢□☐✓✔*\\-–—]+${WS}*`);
const numberRx = new RegExp(`^(?:${ci('step')}${WS}*\\d+${WS}*[:.)\\-–]?|\\d+${WS}*[.)](?!\\d))${WS}*`);
const INGREDIENT_HEADINGS = new Set([
  'ingredients', 'ingredient list', 'you will need', "you'll need", "what you'll need", 'what you need',
]);
const STEP_HEADINGS = new Set(['directions', 'instructions', 'method', 'steps', 'preparation', 'how to make it', 'how to make']);
const JUNK = new Set([
  'print', 'print recipe', 'jump to recipe', 'jump to video', 'pin', 'pin recipe', 'pin it', 'save',
  'save recipe', 'share', 'rate this recipe', 'advertisement', 'ad', 'watch the video', 'skip to content',
]);
const servingsRx = new RegExp(`^(${ci('serves|servings|serving|yield|yields|makes')})${WS}*:?${WS}*(\\d${DOT}*)${DOLLAR}`);
const kotlinTimeRx = new RegExp(
  `^(?:(${ci('prep|preparation|total')})|(${ci('cook|cooking|bake|baking')}))(?:${WS}+${ci('time')})?${WS}*:?${WS}*(\\d${DOT}*)${DOLLAR}`,
);
// "Prep 10 min", "Total 1 hour", "Cook time 20 min", "Bake: 45 minutes". A bare "Bake 45 minutes." is a step, not a
// header line: the cooking verbs need their "time" or colon (pasted text without headings lost that step).
const timeRx = new RegExp(
  `^(?:(${ci('prep|preparation|total')})(?:${WS}+${ci('time')})?${WS}*:?|(${ci('cook|cooking|bake|baking')})(?:${WS}+${ci('time')}${WS}*:?|${WS}*:))${WS}*(\\d${DOT}*)${DOLLAR}`,
);
const plainYieldRx = new RegExp(`^\\d+${WS}*(${ci('servings?|people|portions?')})?${DOLLAR}`);
const leadingNumberRx = /^(\d+)/;
const quantityStartRx = /^(?:\d|[½⅓⅔¼¾⅛⅜⅝⅞])/;

type Mode = 'header' | 'ingredients' | 'steps';

function splitPaste(text: string, kotlin: boolean): RecipeDraft {
  const lines = cleanAll(text);
  if (lines.length === 0) return emptyDraft();
  let mode: Mode = 'header';
  let hasHeadings = false;
  const header: Line[] = [];
  const ingredients: Line[] = [];
  const steps: Line[] = [];
  let servings: number | null = null;
  let yieldText: string | null = null;
  let prep: number | null = null;
  let cook: number | null = null;
  let total: number | null = null;

  for (const line of lines) {
    if (isJunk(line.text)) continue;
    const key = kotlinLowercase(kotlinTrim(trimEndChars(line.text, ':')));
    if (INGREDIENT_HEADINGS.has(key)) {
      mode = 'ingredients';
      hasHeadings = true;
      continue;
    }
    if (STEP_HEADINGS.has(key)) {
      mode = 'steps';
      hasHeadings = true;
      continue;
    }
    const sm = servingsRx.exec(line.text);
    if (sm !== null && !line.numbered) {
      const word = kotlinLowercase(sm[1] ?? '');
      const value = kotlinTrim(sm[2] ?? '');
      const digits = leadingNumberRx.exec(value)?.[1];
      const n = digits === undefined ? null : toIntOrNull(digits);
      if (word === 'makes') yieldText = line.text;
      else if (word.startsWith('yield') && !kotlinMatches(value, plainYieldRx)) yieldText = line.text;
      else servings = n;
      continue;
    }
    const tm = line.numbered || mode === 'steps' ? null : (kotlin ? kotlinTimeRx : timeRx).exec(line.text);
    if (tm !== null) {
      const secs = TimerDetector.parseDurationSeconds(tm[3] ?? '');
      if (secs !== null) {
        const minutes = kotlinRoundToInt(secs / 60.0);
        switch (kotlinLowercase(tm[1] ?? tm[2] ?? '')) {
          case 'prep':
          case 'preparation':
            prep = minutes;
            break;
          case 'total':
            total = minutes;
            break;
          default:
            cook = minutes;
        }
        continue;
      }
    }
    let hasDigit = false;
    for (let i = 0; i < line.text.length; i++) if (KotlinChar.isDigit(line.text.charCodeAt(i))) hasDigit = true;
    const isSubheading = line.text.endsWith(':') && !hasDigit;
    if (mode === 'header') header.push(line);
    else if (mode === 'ingredients') {
      if (!isSubheading) ingredients.push(line);
    } else if (!isSubheading) steps.push(line);
  }

  let title = '';
  let description = '';
  let ingOut: string[];
  let stepOut: string[];
  if (hasHeadings) {
    const head = join(header);
    title = head.length === 0 ? '' : head[0]!.text;
    description = head.slice(1).map((it) => it.text).join(' ');
    ingOut = join(ingredients, !kotlin).map((it) => it.text);
    stepOut = join(steps).map((it) => it.text);
  } else {
    const all = join(header);
    const first = all[0];
    if (
      first !== undefined &&
      !first.numbered &&
      !quantityStartRx.test(first.text) &&
      first.text.length <= 80 &&
      !first.text.endsWith('.')
    ) {
      title = first.text;
      all.shift();
    }
    ingOut = [];
    stepOut = [];
    for (const line of all) (looksLikeIngredient(line) ? ingOut : stepOut).push(line.text);
  }
  return { title, description, servings, yieldText, prepMinutes: prep, cookMinutes: cook, totalMinutes: total, ingredients: ingOut, steps: stepOut };
}

export const PasteSplitter = {
  /** Kotlin's split: a bare "Bake 45 minutes" header line read as the cook time, and a lowercase ingredient line glued
   * onto a long line above it. Only the Kotlin parity sweeps use it. */
  splitAsKotlin: (text: string): RecipeDraft => splitPaste(text, true),

  /** A whole pasted recipe -> title, servings, times, ingredient lines and step lines. */
  split: (text: string): RecipeDraft => splitPaste(text, false),

  /** One item per line: strips bullets and leading numbers ("1.", "Step 2:"), drops blanks. */
  splitLines: (text: string): string[] => join(cleanAll(text)).map((it) => it.text),
};

const cleanAll = (text: string): Line[] =>
  kotlinLines(text).map(clean).filter((l): l is Line => l !== null);

function toIntOrNull(digits: string): number | null {
  const v = kotlinToLongOrNull(digits);
  return v === null || v > BigInt(INT_MAX) || v < BigInt(INT_MIN) ? null : Number(v);
}

function clean(rawLine: string): Line | null {
  let t = kotlinTrim(rawLine.replaceAll(' ', ' '));
  let bulleted = false;
  let numbered = false;
  const b = pasteBulletRx.exec(t);
  if (b !== null) {
    t = t.substring(end(b));
    bulleted = true;
  }
  const n = numberRx.exec(t);
  if (n !== null) {
    t = t.substring(end(n));
    numbered = true;
  }
  t = kotlinTrim(t.replace(spacesRx, ' '));
  return t === '' ? null : { text: t, numbered, bulleted };
}

/** An ingredient line that visibly runs on: it ends in a comma, an open bracket, "and" or "or". */
function runsOn(text: string): boolean {
  const opened = (text.match(/\(/g) ?? []).length > (text.match(/\)/g) ?? []).length;
  return opened || /(?:[,(]|\b(?:and|or))$/i.test(text.trimEnd());
}

/** Joins a line that is clearly a wrapped continuation (starts lowercase, previous line long and unfinished).
 * [ingredients]: a list line of its own often starts lowercase ("kosher salt"), so the line above must also visibly
 * run on; a long line alone is not enough (it glued "kosher salt" onto the tomatoes above it). */
function join(lines: readonly Line[], ingredients = false): Line[] {
  const out: Line[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (
      prev !== undefined &&
      !line.numbered &&
      !line.bulleted &&
      KotlinChar.isLowerCase(line.text.charCodeAt(0)) &&
      prev.text.length >= 40 &&
      !'.!?:'.includes(prev.text[prev.text.length - 1]!) &&
      (!ingredients || runsOn(prev.text))
    ) {
      out[out.length - 1] = { ...prev, text: `${prev.text} ${line.text}` };
    } else {
      out.push(line);
    }
  }
  return out;
}

function isJunk(text: string): boolean {
  const k = kotlinTrim(trimEndChars(kotlinTrim(kotlinLowercase(text)), '.!:'));
  return JUNK.has(k) || k.startsWith('advertisement');
}

function looksLikeIngredient(line: Line): boolean {
  if (line.numbered) return false;
  const t = line.text;
  if (quantityStartRx.test(t)) return t.length < 100 && !t.endsWith('.');
  const parts = t.split(' ');
  const first = parts[0]!;
  if ((UnitConverter.parseUnit(first) !== null && first.length > 1) || FreeUnits.isFreeUnit(first)) return true;
  return parts.length <= 6 && !t.endsWith('.');
}

// ------------------------------------------------------------------------------------------------ StepLinker

const STOP_HEADS = new Set(['and', 'or', 'of', 'the', 'a', 'with', 'for', 'to', 'in']);
/** Container-ish last words: "vanilla extract" is mentioned as "vanilla", "garlic cloves" as "garlic". */
const GENERIC_HEADS = new Set(['extract', 'clove', 'leaf', 'sprig', 'stalk', 'fillet', 'piece', 'slice']);
const notWordRx = /[^a-zà-ÿ]+/;

function heads(key: readonly string[]): string[] {
  if (key.length === 0) return [];
  const last = key[key.length - 1]!;
  const out: string[] = [];
  if (!STOP_HEADS.has(last)) out.push(last);
  if (GENERIC_HEADS.has(last) && key.length > 1 && !STOP_HEADS.has(key[key.length - 2]!)) out.push(key[key.length - 2]!);
  return out;
}

function indexOfSubList(source: readonly string[], target: readonly string[]): number {
  const max = source.length - target.length;
  outer: for (let i = 0; i <= max; i++) {
    for (let j = 0; j < target.length; j++) if (source[i + j] !== target[j]) continue outer;
    return i;
  }
  return -1;
}

export const StepLinker = {
  /** Fills Step.ingredientRefs by matching ingredient names mentioned in each step. */
  link(ingredients: readonly Ingredient[], steps: readonly Step[]): Step[] {
    const keys = ingredients.map((it) => StepLinker.tokens(GroceryMerger.keyOf(it.name)));
    return steps.map((s) => {
      const text = StepLinker.tokens(s.text);
      const full: number[] = [];
      keys.forEach((k, i) => {
        if (k.length > 0 && indexOfSubList(text, k) >= 0) full.push(i);
      });
      const covered = new Set(full.flatMap((i) => keys[i]!));
      const byHead: number[] = [];
      keys.forEach((k, i) => {
        if (!full.includes(i) && heads(k).some((h) => text.includes(h) && !covered.has(h))) byHead.push(i);
      });
      return { ...s, ingredientRefs: [...full, ...byHead].sort((a, b) => a - b) };
    });
  },

  /**
   * Todd 2026-12-01 (audit item 7): link, then give every step without a "detail" line the names of the ingredients
   * it uses (lowercase, comma-separated), as the server's Simplify used to write them. The server no longer asks the
   * model for that line, so this keeps Cook mode's ingredient line under each simplified step.
   */
  linkWithDetail(ingredients: readonly Ingredient[], steps: readonly Step[]): Step[] {
    return StepLinker.link(ingredients, steps).map((s) => {
      if (s.detail !== null && s.detail !== undefined && s.detail.trim() !== '') return s;
      const names = s.ingredientRefs.map((i) => ingredients[i]?.name.trim().toLowerCase() ?? '').filter((n) => n !== '');
      return { ...s, detail: names.length > 0 ? [...new Set(names)].join(', ') : null };
    });
  },

  /** Lower-cased words of text (letters a-z and à-ÿ only), each made singular. */
  tokens: (text: string): string[] =>
    kotlinSplit(kotlinLowercase(text), notWordRx).filter((it) => it !== '').map(GroceryMerger.singular),
};
