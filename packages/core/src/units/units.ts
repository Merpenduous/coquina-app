// Port of coquina_flutter lib/domain/units/units.dart (Kotlin domain/units/Units.kt): Fractions, UnitConverter,
// FreeUnits, Scaler, IngredientFormatter.
//
// Every number that reaches a string goes through Kotlin-exact helpers: kitchen fractions and whole numbers come from
// `roundToLong` (ties toward +infinity), decimals from `BigDecimal.valueOf(v).setScale(n, HALF_UP)` on the shortest
// decimal string, never from JavaScript's toString/toFixed. Checked against units_parity.json, recorded from the
// compiled Kotlin.
import {
  bigDecimalHalfUp,
  bigDecimalHalfUpToDouble,
  bigDecimalStripTrailingZeros,
  coerceAtLeast,
  coerceIn,
  kotlinDoubleToLong,
  kotlinRoundToLong,
  kotlinToLongOrNull,
  roundToLongN,
} from '../kotlin/numbers';
import { JavaRegex, kotlinLowercase, kotlinMatches, kotlinReplace, kotlinSplit, kotlinTrim, trimEndChars } from '../kotlin/strings';
import {
  amount as mkAmount,
  isRange,
  MEASURE_UNITS,
  timesAmount,
  type Amount,
  type DisplayIngredient,
  type Ingredient,
  type MeasureUnit,
  type UnitSystem,
} from '../model/units';

const spacesRx = new RegExp(`${JavaRegex.whitespace}+`);

const GLYPHS: readonly (readonly [number, string])[] = [
  [1.0 / 8, '⅛'], [1.0 / 4, '¼'], [1.0 / 3, '⅓'], [3.0 / 8, '⅜'], [1.0 / 2, '½'],
  [5.0 / 8, '⅝'], [2.0 / 3, '⅔'], [3.0 / 4, '¾'], [7.0 / 8, '⅞'],
];

/** Every unicode vulgar fraction we read, with its value. */
export const GLYPH_VALUES: ReadonlyMap<string, number> = new Map([
  ['½', 0.5], ['⅓', 1.0 / 3], ['⅔', 2.0 / 3], ['¼', 0.25], ['¾', 0.75],
  ['⅛', 0.125], ['⅜', 0.375], ['⅝', 0.625], ['⅞', 0.875],
  ['⅕', 0.2], ['⅖', 0.4], ['⅗', 0.6], ['⅘', 0.8], ['⅙', 1.0 / 6], ['⅚', 5.0 / 6],
]);

/** Same characters as "n/d" text, for normalising ingredient lines. */
export const GLYPH_TEXT: ReadonlyMap<string, string> = new Map([
  ['½', '1/2'], ['⅓', '1/3'], ['⅔', '2/3'], ['¼', '1/4'], ['¾', '3/4'],
  ['⅛', '1/8'], ['⅜', '3/8'], ['⅝', '5/8'], ['⅞', '7/8'],
  ['⅕', '1/5'], ['⅖', '2/5'], ['⅗', '3/5'], ['⅘', '4/5'], ['⅙', '1/6'], ['⅚', '5/6'],
]);

const dashFractionRx = new RegExp(`(\\d)${JavaRegex.whitespace}*-${JavaRegex.whitespace}*(\\d+/\\d+)`);
const digitGlyphRx = /(\d)([½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])/;
const decimalRx = /\d*\.?\d+/;

export const Fractions = {
  /** 0.5 -> "½", 1.333 -> "1⅓", 4.5 -> "4½", 2.0 -> "2", 0.1 -> "0.1". */
  format(value: number): string {
    if (!Number.isFinite(value)) return '0';
    if (value < 0) return `-${Fractions.format(-value)}`;
    if (value >= 20) return kotlinRoundToLong(value).toString();
    if (value >= 10) {
      const halves = roundToLongN(value * 2);
      const whole = Math.trunc(halves / 2);
      return halves % 2 === 0 ? String(whole) : `${whole}½`;
    }
    const snapped = snap(value);
    if (snapped === null) return Fractions.decimal(value);
    const [whole, glyphIndex] = snapped;
    if (glyphIndex < 0) return String(whole);
    if (whole === 0) return GLYPHS[glyphIndex]![1];
    return `${whole}${GLYPHS[glyphIndex]![1]}`;
  },

  /** "1 1/2", "1½", "½", "1.5", "3/4", "1-1/2" -> number, or null. */
  parse(text: string): number | null {
    let s = kotlinTrim(text).replaceAll('⁄', '/');
    if (s === '') return null;
    s = kotlinReplace(s, dashFractionRx, '$1 $2');
    // "1½" and "1 ½" both read as a whole plus a fraction.
    s = kotlinReplace(s, digitGlyphRx, '$1 $2');
    const tokens = kotlinSplit(s, spacesRx).filter((t) => t !== '');
    switch (tokens.length) {
      case 1:
        return parseToken(tokens[0]!);
      case 2: {
        const whole = kotlinToLongOrNull(tokens[0]!);
        if (whole === null) return null;
        const frac = parseToken(tokens[1]!);
        if (frac === null) return null;
        if (tokens[1]!.includes('/') || (tokens[1]!.length === 1 && GLYPH_VALUES.has(tokens[1]!))) {
          return frac >= 1.0 ? null : Number(whole) + frac;
        }
        return null;
      }
      default:
        return null;
    }
  },

  /** Snap to the nearest 1/8, 1/4 or 1/3 when within ~4%, else round to 2 decimals. */
  roundFriendly(value: number): number {
    if (!Number.isFinite(value)) return 0.0;
    if (value < 0) return -Fractions.roundFriendly(-value);
    if (value >= 20) return Number(kotlinRoundToLong(value));
    if (value >= 10) return roundToLongN(value * 2) / 2.0;
    const snapped = snap(value);
    if (snapped === null) return bigDecimalHalfUpToDouble(value, 2);
    const [whole, glyphIndex] = snapped;
    return glyphIndex < 0 ? whole : whole + GLYPHS[glyphIndex]![0];
  },

  /** Plain decimal with at most `places` places and no trailing zeros: 0.1, 1.35, 2. Throws for NaN/infinity. */
  decimal(value: number, places = 2): string {
    return bigDecimalStripTrailingZeros(bigDecimalHalfUp(value, places));
  },
};

function parseToken(t: string): number | null {
  if (t.length === 1 && GLYPH_VALUES.has(t)) return GLYPH_VALUES.get(t)!;
  if (t.includes('/')) {
    const parts = t.split('/');
    if (parts.length !== 2) return null;
    const a = kotlinToLongOrNull(parts[0]!);
    if (a === null) return null;
    const b = kotlinToLongOrNull(parts[1]!);
    if (b === null) return null;
    if (b === 0n) return null;
    return Number(a) / Number(b);
  }
  if (!kotlinMatches(t, decimalRx)) return null;
  // ASCII digits with at most one dot, so Kotlin's toDoubleOrNull and Number() read the same value.
  return Number(t);
}

/** [whole part, glyph index or -1 for none] when `value` is within tolerance of a kitchen fraction. */
function snap(value: number): [number, number] | null {
  const whole = Number(kotlinDoubleToLong(Math.floor(value)));
  const frac = value - whole;
  const tolerance = coerceIn(value * 0.04, 0.015, 0.05);
  let best: [number, number] | null = null;
  let bestDiff = Number.MAX_VALUE;
  const consider = (diff: number, candidate: [number, number]) => {
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  };
  if (whole > 0) consider(frac, [whole, -1]);
  for (let i = 0; i < GLYPHS.length; i++) consider(Math.abs(frac - GLYPHS[i]![0]), [whole, i]);
  consider(1.0 - frac, [whole + 1, -1]);
  return bestDiff <= tolerance + 1e-9 ? best : null;
}

const FACTORS: Readonly<Record<MeasureUnit, number>> = {
  TSP: 4.92892, TBSP: 14.7868, CUP: 236.588, FL_OZ: 29.5735, PINT: 473.176, QUART: 946.353, GALLON: 3785.41,
  ML: 1.0, L: 1000.0, OZ: 28.3495, LB: 453.592, G: 1.0, KG: 1000.0, INCH: 2.54, CM: 1.0,
};

const UNIT_TABLE: ReadonlyMap<string, MeasureUnit> = (() => {
  const map = new Map<string, MeasureUnit>();
  const put = (unit: MeasureUnit, names: string[]) => names.forEach((n) => map.set(n, unit));
  put('TSP', ['tsp', 'tsps', 'teaspoon', 'teaspoons', 'tspn']);
  put('TBSP', ['tbsp', 'tbsps', 'tbs', 'tbl', 'tbls', 'tblsp', 'tablespoon', 'tablespoons']);
  put('CUP', ['cup', 'cups', 'c']);
  put('FL_OZ', ['fl oz', 'floz', 'fl ozs', 'fluid ounce', 'fluid ounces', 'fl ounce', 'fl ounces']);
  put('PINT', ['pt', 'pts', 'pint', 'pints']);
  put('QUART', ['qt', 'qts', 'quart', 'quarts']);
  put('GALLON', ['gal', 'gals', 'gallon', 'gallons']);
  put('ML', ['ml', 'mls', 'milliliter', 'milliliters', 'millilitre', 'millilitres']);
  put('L', ['l', 'liter', 'liters', 'litre', 'litres', 'lt']);
  put('OZ', ['oz', 'ozs', 'ounce', 'ounces']);
  put('LB', ['lb', 'lbs', 'pound', 'pounds']);
  put('G', ['g', 'gr', 'gram', 'grams', 'gramme', 'grammes']);
  put('KG', ['kg', 'kgs', 'kilogram', 'kilograms', 'kilo', 'kilos']);
  put('INCH', ['in', 'inch', 'inches']);
  put('CM', ['cm', 'cms', 'centimeter', 'centimeters', 'centimetre', 'centimetres']);
  return map;
})();

/** Kotlin Long arithmetic: round, multiply, wrap at 64 bits, then back to a double. */
const roundTimes = (v: number, k: bigint): number => Number(BigInt.asIntN(64, kotlinRoundToLong(v) * k));

export const UnitConverter = {
  /** Size of one unit in its kind's base unit (ml, g or cm). */
  baseFactor: (unit: MeasureUnit): number => FACTORS[unit],

  /** Converts to the other system's natural unit. Same-system input is returned unchanged. */
  convert(a: Amount, from: MeasureUnit, to: UnitSystem): [Amount, MeasureUnit] {
    const targetUs = to === 'US';
    if (MEASURE_UNITS[from].us === targetUs) return [a, from];
    const base = a.min * FACTORS[from];
    const baseMax = a.max === null ? null : a.max * FACTORS[from];
    let target: MeasureUnit;
    const kind = MEASURE_UNITS[from].kind;
    if (targetUs) {
      target = kind === 'VOLUME' ? (base < 15 ? 'TSP' : base < 60 ? 'TBSP' : 'CUP') : kind === 'WEIGHT' ? (base < 454 ? 'OZ' : 'LB') : 'INCH';
    } else {
      target = kind === 'VOLUME' ? (base >= 1000 ? 'L' : 'ML') : kind === 'WEIGHT' ? (base >= 1000 ? 'KG' : 'G') : 'CM';
    }
    const conv = (b: number) => roundFor(target, b / FACTORS[target]);
    return [mkAmount(conv(base), baseMax === null ? null : conv(baseMax)), target];
  },

  /** "cups", "c.", "Tbsp", "T", "tsp", "t", "lbs", "grams", "ml", "fl oz" ... -> unit, or null. */
  parseUnit(token: string): MeasureUnit | null {
    const t = kotlinTrim(token);
    if (t === '') return null;
    const stripped = trimEndChars(t, '.');
    switch (stripped) {
      case 'T':
      case 'Tb':
      case 'TB':
      case 'Tbs':
      case 'TBS':
        return 'TBSP';
      case 't':
        return 'TSP';
    }
    const key = kotlinTrim(kotlinReplace(kotlinLowercase(stripped).replaceAll('.', ' '), spacesRx, ' '));
    return UNIT_TABLE.get(key) ?? null;
  },

  /** CUP -> "cup"/"cups", TBSP -> "tbsp", G -> "g". */
  label(unit: MeasureUnit, plural: boolean): string {
    switch (unit) {
      case 'TSP': return 'tsp';
      case 'TBSP': return 'tbsp';
      case 'CUP': return plural ? 'cups' : 'cup';
      case 'FL_OZ': return 'fl oz';
      case 'PINT': return plural ? 'pints' : 'pint';
      case 'QUART': return plural ? 'quarts' : 'quart';
      case 'GALLON': return plural ? 'gallons' : 'gallon';
      case 'ML': return 'ml';
      case 'L': return 'L';
      case 'OZ': return 'oz';
      case 'LB': return 'lb';
      case 'G': return 'g';
      case 'KG': return 'kg';
      case 'INCH': return plural ? 'inches' : 'inch';
      case 'CM': return 'cm';
    }
  },
};

function roundFor(unit: MeasureUnit, v: number): number {
  switch (unit) {
    case 'ML':
    case 'G':
      return roundMetric(v);
    case 'L':
    case 'KG':
      return roundToLongN(v * 20) / 20.0;
    case 'CM':
      return v >= 5 ? roundToLongN(v) : roundToLongN(v * 2) / 2.0;
    default:
      return kitchenSnap(v);
  }
}

/** Converted US amounts always land on an eighth or a third (250 ml reads "1 cup", not "1.06 cups"). */
function kitchenSnap(v: number): number {
  if (v >= 20) return roundToLongN(v);
  if (v >= 10) return roundToLongN(v * 2) / 2.0;
  const eighth = roundToLongN(v * 8) / 8.0;
  const third = roundToLongN(v * 3) / 3.0;
  const best = Math.abs(third - v) < Math.abs(eighth - v) ? third : eighth;
  return coerceAtLeast(best, 0.125);
}

function roundMetric(v: number): number {
  if (v < 1) return coerceAtLeast(roundToLongN(v * 10) / 10.0, 0.1);
  if (v <= 50) return roundToLongN(v);
  if (v <= 250) return roundTimes(v / 5, 5n);
  return roundTimes(v / 10, 10n);
}

const FORMS: ReadonlyMap<string, string> = new Map([
  ['clove', 'cloves'], ['can', 'cans'], ['jar', 'jars'], ['package', 'packages'], ['pkg', 'pkgs'],
  ['bunch', 'bunches'], ['sprig', 'sprigs'], ['pinch', 'pinches'], ['dash', 'dashes'],
  ['slice', 'slices'], ['stick', 'sticks'], ['head', 'heads'], ['stalk', 'stalks'],
  ['handful', 'handfuls'], ['piece', 'pieces'], ['box', 'boxes'], ['bag', 'bags'], ['bottle', 'bottles'],
  ['container', 'containers'], ['packet', 'packets'], ['envelope', 'envelopes'], ['loaf', 'loaves'],
  ['sheet', 'sheets'], ['strip', 'strips'], ['fillet', 'fillets'], ['drop', 'drops'], ['splash', 'splashes'],
  ['knob', 'knobs'], ['cube', 'cubes'], ['ear', 'ears'], ['rib', 'ribs'], ['tin', 'tins'], ['carton', 'cartons'],
]);

/** Kotlin `forms.entries.associate { (s, p) -> p to s } + forms.keys.associateWith { it }` (the right side wins). */
const SINGULAR_OF: ReadonlyMap<string, string> = new Map([
  ...[...FORMS].map(([s, p]) => [p, s] as [string, string]),
  ...[...FORMS.keys()].map((s) => [s, s] as [string, string]),
]);

/** Units we keep as text (clove, can, pinch...): recognition and singular/plural forms. */
export const FreeUnits = {
  isFreeUnit: (word: string): boolean => SINGULAR_OF.has(trimEndChars(kotlinLowercase(word), '.')),

  /** Singular for the merge key: "Cloves" -> "clove". Unknown text is lowercased as is. */
  singular(text: string): string {
    const lower = trimEndChars(kotlinLowercase(kotlinTrim(text)), '.');
    return SINGULAR_OF.get(lower) ?? lower;
  },

  /** "clove" + plural -> "cloves"; "cans" + singular -> "can". Unknown text: adds "s" when plural. */
  inflect(text: string, plural: boolean): string {
    const lower = trimEndChars(kotlinLowercase(kotlinTrim(text)), '.');
    const sing = SINGULAR_OF.get(lower);
    if (sing !== undefined) return plural ? FORMS.get(sing)! : sing;
    if (plural && !lower.endsWith('s')) return `${lower}s`;
    return lower;
  },
};

export const Scaler = {
  /** target / base; base null or <= 0 -> 1.0. */
  factor: (baseServings: number | null, targetServings: number): number =>
    baseServings === null || baseServings <= 0 ? 1.0 : targetServings / baseServings,

  /** Multiplies the amount; unit unchanged (display handles promotion). */
  scale: (ing: Ingredient, factor: number): Ingredient => ({
    ...ing,
    amount: ing.amount === null ? null : timesAmount(ing.amount, factor),
  }),
};

const nonEmpty = (s: string | null | undefined): string | null => (s === null || s === undefined || s === '' ? null : s);

// ------------------------------------------------------------------------------------------- metric kitchen units
// Bug hunt 2026-12-02 (phase 1, item 26): Metric units read "470 ml flour" and "15 ml sugar": dry goods by volume in
// millilitres, which no metric cook measures. Now a US volume (tsp to gallon) in Metric shows: grams for the dry
// ingredients whose weight per cup is known; millilitres for liquids; otherwise it stays as written (cups, tbsp),
// which a metric kitchen reads as well (and better than a made-up ml figure for "1 cup chopped onion").

/** Liquids that win over any dry word ("rice vinegar", "almond milk", "peanut oil", "buttermilk"). */
const STRONG_LIQUID = /\b(water|milk|buttermilk|oil|stock|broth|juice|wine|vinegar|beer|sauce|syrup|coffee|tea|rum|vodka|whiske?y|brandy|bourbon|liqueur|soda|extract|espresso|kefir|lemonade|liquid|cider)\b/;
/** Softer liquids, after the dry list ("cream cheese" is weighed, "sour cream" poured). */
const SOFT_LIQUID = /\b(cream|half[- ]and[- ]half|yogh?urt|honey|molasses|ketchup)\b/;
/** Grams in one US cup (236.6 ml), first match wins: the usual kitchen-chart weights. */
const CUP_GRAMS: readonly (readonly [RegExp, number])[] = [
  [/\balmond (flour|meal)\b/, 96],
  [/\bcoconut flour\b/, 112],
  [/\b(whole[- ]?wheat|wholemeal) flour\b/, 120],
  [/\bflour\b/, 125],
  [/\bbrown sugar\b/, 213],
  [/\b(powdered|confectioners'?|icing) sugar\b/, 120],
  [/\bsugar\b/, 200],
  [/\bpeanut butter\b/, 250],
  [/\bbutter\b/, 227],
  [/\bshortening\b/, 190],
  [/\bcocoa\b/, 85],
  [/\b(cornstarch|corn starch|cornflour)\b/, 128],
  [/\b(cornmeal|polenta)\b/, 150],
  [/\b(oats|oatmeal)\b/, 90],
  [/\brice\b/, 185],
  [/\bpanko\b/, 60],
  [/\b(breadcrumbs|bread crumbs)\b/, 110],
  [/\bcream cheese\b/, 232],
  [/\b(cottage cheese|ricotta)\b/, 245],
  [/\bparmesan\b/, 100],
  [/\bcheese\b/, 113],
  [/\b(chocolate chips|chips)\b/, 170],
  [/\b(walnuts|pecans)\b/, 120],
  [/\balmonds\b/, 140],
  [/\braisins\b/, 150],
  [/\bbaking (soda|powder)\b/, 230],
  [/\bsalt\b/, 288],
];

/** The Kotlin app's rules (ml for every US volume in Metric, "½ eggs"), for the parity tests recorded from it before
 * the 2026-12-02 change. Never set by the apps. */
export const KotlinUnitParity = { on: false };

const kitchenName = (name: string): string => kotlinLowercase(name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

export const KitchenMetric = {
  /** Grams per millilitre for a dry ingredient whose cup weight is known; null for a liquid or an unknown one. */
  gramsPerMl(name: string): number | null {
    const n = kitchenName(name);
    if (STRONG_LIQUID.test(n)) return null;
    for (const [rx, g] of CUP_GRAMS) if (rx.test(n)) return g / FACTORS.CUP;
    return null;
  },

  isLiquid(name: string): boolean {
    const n = kitchenName(name);
    return STRONG_LIQUID.test(n) || (KitchenMetric.gramsPerMl(name) === null && SOFT_LIQUID.test(n));
  },

  /** A US volume [a] of [name] as a metric kitchen shows it: grams, millilitres, or the US unit as it was. */
  volume(a: Amount, unit: MeasureUnit, name: string): [Amount, MeasureUnit] {
    const perMl = KitchenMetric.gramsPerMl(name);
    if (perMl !== null) {
      const grams = a.min * FACTORS[unit] * perMl;
      const gramsMax = a.max === null ? null : a.max * FACTORS[unit] * perMl;
      const target: MeasureUnit = grams >= 1000 ? 'KG' : 'G';
      const conv = (g: number) => roundFor(target, g / FACTORS[target]);
      return [mkAmount(conv(grams), gramsMax === null ? null : conv(gramsMax)), target];
    }
    // Spoons and cups stay as written for anything else (a metric kitchen has them); pints, quarts, gallons and fluid
    // ounces are American only, so they still become millilitres.
    if (KitchenMetric.isLiquid(name) || (unit !== 'TSP' && unit !== 'TBSP' && unit !== 'CUP')) return UnitConverter.convert(a, unit, 'METRIC');
    return promote(a, unit);
  },
};

// ------------------------------------------------------------------------------------------------ counted things
// Bug hunt 2026-12-02 (phase 1, item 25): "2 eggs" scaled to serve 1 read "½ eggs". A counted ingredient (no unit)
// scaled from more than one to one or less takes the singular: "½ egg", "1 large onion". Only words this is sure of
// change; anything else stays as written rather than risk a wrong word.
const SINGULAR_NOUNS: ReadonlyMap<string, string> = new Map([
  ['leaves', 'leaf'], ['loaves', 'loaf'], ['halves', 'half'], ['knives', 'knife'],
  ['berries', 'berry'], ['strawberries', 'strawberry'], ['blueberries', 'blueberry'], ['raspberries', 'raspberry'], ['cherries', 'cherry'],
  ['anchovies', 'anchovy'], ['chilies', 'chili'], ['chillies', 'chilli'], ['cookies', 'cookie'], ['brownies', 'brownie'], ['pies', 'pie'],
]);
/** Plural-looking words that are not plurals of a counted thing. */
const NOT_PLURAL = new Set(['molasses', 'hummus', 'couscous', 'asparagus', 'oats', 'grits', 'greens', 'brussels', 'swiss', 'lentils', 'peas', 'chickpeas', 'beans', 'sprinkles', 'noodles', 'oats', 'citrus', 'octopus', 'series', 'species']);

export const CountedNouns = {
  /** "eggs" -> "egg", "large tomatoes" -> "large tomato"; the last word only, and only when it is surely a plural. */
  singular(name: string): string {
    const m = /^(.*?)([A-Za-z\u00C0-\u024F]+)$/.exec(name);
    if (m === null) return name;
    const [, head, word] = m as unknown as [string, string, string];
    const lower = kotlinLowercase(word);
    const keep = (sing: string): string => head + (word === word.toUpperCase() && word.length > 1 ? sing.toUpperCase() : word[0] === word[0]!.toUpperCase() ? sing[0]!.toUpperCase() + sing.slice(1) : sing);
    const known = SINGULAR_NOUNS.get(lower);
    if (known !== undefined) return keep(known);
    if (NOT_PLURAL.has(lower) || lower.length < 4 || !lower.endsWith('s')) return name;
    if (/(ss|us|is|ies|ves)$/.test(lower)) return name;
    if (/(oes|ches|shes|xes|zes)$/.test(lower)) return keep(lower.slice(0, -2));
    return keep(lower.slice(0, -1));
  },
};

export const IngredientFormatter = {
  /** Scales, converts and rounds for display: "4½ lb" + "ripe tomatoes"; no amount -> amountText "". */
  display(ing: Ingredient, factor = 1.0, system: UnitSystem = 'US'): DisplayIngredient {
    const rest = buildRest(ing);
    const scaled = ing.amount === null ? null : timesAmount(ing.amount, factor);
    if (scaled === null) return { amountText: '', rest };
    const unit = ing.unit;
    if (unit !== null) {
      const [a, shownUnit] =
        system === 'METRIC' && MEASURE_UNITS[unit].us && MEASURE_UNITS[unit].kind === 'VOLUME' && !KotlinUnitParity.on
          ? KitchenMetric.volume(scaled, unit, ing.name)
          : MEASURE_UNITS[unit].us !== (system === 'US')
            ? UnitConverter.convert(scaled, unit, system)
            : promote(scaled, unit);
      return {
        amountText: `${IngredientFormatter.formatAmount(a, shownUnit)} ${UnitConverter.label(shownUnit, isPlural(a))}`,
        rest,
      };
    }
    const number = IngredientFormatter.formatAmount(scaled, null);
    const unitText = nonEmpty(ing.unitText === null ? null : kotlinTrim(ing.unitText));
    // "½ egg", not "½ eggs": a counted thing scaled down to one or less.
    const counted = !KotlinUnitParity.on && unitText === null && !isPlural(scaled) && isPlural(ing.amount!) && ing.name.trim() !== '';
    return {
      amountText: unitText !== null ? `${number} ${FreeUnits.inflect(unitText, isPlural(scaled))}` : number,
      rest: counted ? buildRest({ ...ing, name: CountedNouns.singular(kotlinTrim(ing.name)) }) : rest,
    };
  },

  /** "1½", "2–3" (en dash); metric units get plain decimals, US units and counts get kitchen fractions. */
  formatAmount(a: Amount, unit: MeasureUnit | null): string {
    const fmt = unit !== null && !MEASURE_UNITS[unit].us ? (v: number) => Fractions.decimal(v) : Fractions.format;
    return a.max !== null && isRange(a) ? `${fmt(a.min)}–${fmt(a.max)}` : fmt(a.min);
  },
};

function buildRest(ing: Ingredient): string {
  const name = kotlinTrim(ing.name);
  const note = nonEmpty(ing.note === null ? null : kotlinTrim(ing.note));
  if (note === null) return name;
  if (name === '') return note;
  return `${name}, ${note}`;
}

const isPlural = (a: Amount): boolean => Fractions.roundFriendly(a.max ?? a.min) > 1.0 + 1e-9;

/** US volumes only: 3 tsp -> 1 tbsp, 16 tbsp -> 1 cup, but only when the result is a friendly number. */
function promote(start: Amount, startUnit: MeasureUnit): [Amount, MeasureUnit] {
  let a = start;
  let u = startUnit;
  // A range is promoted only when both ends come out friendly ("4-5 tbsp" stays: 5/16 cup is not a measure). Kotlin
  // looked at the low end alone and showed "¼–0.31 cup" (KotlinUnitParity).
  if (u === 'TSP' && a.min >= 3.0 - 1e-6 && isMultiple(a.min / 3, 0.5) && (KotlinUnitParity.on || a.max === null || isMultiple(a.max / 3, 0.5))) {
    a = mkAmount(a.min / 3, a.max === null ? null : a.max / 3);
    u = 'TBSP';
  }
  if (u === 'TBSP' && a.min >= 4.0 - 1e-6) {
    const cups = a.min / 16;
    const friendly = (v: number): boolean => isMultiple(v, 0.125) || isMultiple(v, 1.0 / 3);
    if (friendly(cups) && (KotlinUnitParity.on || a.max === null || friendly(a.max / 16))) {
      a = mkAmount(cups, a.max === null ? null : a.max / 16);
      u = 'CUP';
    }
  }
  return [a, u];
}

function isMultiple(v: number, step: number): boolean {
  const q = v / step;
  return Math.abs(q - Number(kotlinRoundToLong(q))) < 0.02;
}
