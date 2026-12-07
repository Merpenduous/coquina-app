// Port of more of coquina_flutter lib/domain/pantry/pantry.dart and pantry_index.dart: pantry marks, canMake and the
// SpiceStarter first-run lists. The draw-down (PantryDraw), probablyLow (needs PantryDraw.drains) and PantryMatcher
// come next.
import { AisleCategorizer } from '../grocery/merger';
import { kotlinIsBlank, kotlinLowercase, kotlinTrim, trimChars } from '../kotlin/strings';
import { OptionalIngredients } from '../model/optionalIngredients';
import { pantryItem, type AisleCategory, type PantryCategory, type PantryItem, type PantryLevel, type Recipe } from '../model/models';
import { PantryIndex, PantryNames } from './names';

export type PantryMark = 'HAVE_IT' | 'LOW' | 'NEED' | 'UNKNOWN';

const LEVEL_ORDER: Record<PantryLevel, number> = { FULL: 0, HALF: 1, LOW: 2, OUT: 3 };
const MAX_MARKS = 16384;

/** PantryIndex with marks: each distinct name is worked out once. */
export class MarkingPantryIndex extends PantryIndex {
  private readonly marks = new Map<string, PantryMark>();

  /** The fullest level among the matching items, or null when nothing matches. */
  bestLevel(ingredientName: string): PantryLevel | null {
    let best: PantryLevel | null = null;
    for (const it of this.matching(ingredientName)) {
      if (best === null || LEVEL_ORDER[it.level] < LEVEL_ORDER[best]) best = it.level;
    }
    return best;
  }

  mark(name: string): PantryMark {
    const known = this.marks.get(name);
    if (known !== undefined) return known;
    let mark: PantryMark;
    if (kotlinIsBlank(name)) mark = 'UNKNOWN';
    else if (PantryNames.isAssumed(name)) mark = 'HAVE_IT';
    else {
      const level = this.bestLevel(name);
      mark = level === 'FULL' || level === 'HALF' ? 'HAVE_IT' : level === 'LOW' ? 'LOW' : 'NEED';
    }
    if (this.marks.size < MAX_MARKS) this.marks.set(name, mark);
    return mark;
  }
}

export const PantryLogic = {
  /** One ingredient name; for several against the same pantry build one MarkingPantryIndex. */
  mark: (name: string, pantry: readonly PantryItem[]): PantryMark => new MarkingPantryIndex(pantry).mark(name),

  /** Recipes whose every ingredient (bar allowMissing) is in the pantry at FULL/HALF/LOW or always assumed. */
  canMake(recipes: readonly Recipe[], pantry: readonly PantryItem[], allowMissing = 0, keepGoing: () => void = () => {}): Recipe[] {
    const index = new MarkingPantryIndex(pantry);
    const out: Recipe[] = [];
    for (const r of recipes) {
      keepGoing();
      let real = 0;
      let missing = 0;
      for (const ing of r.ingredients) {
        if (kotlinIsBlank(ing.name)) continue;
        if (OptionalIngredients.isOptional(ing)) continue; // never "missing" (2026-12-07)
        real++;
        if (index.mark(ing.name) === 'NEED' && ++missing > allowMissing) break;
      }
      if (real > 0 && missing <= allowMissing) out.push(r);
    }
    return out;
  },
};

// ------------------------------------------------------------------------------------------------ SpiceStarter

export interface StarterVariant {
  readonly base: string;
  readonly options: readonly string[];
}

export interface RackSection {
  readonly key: string;
  readonly title: string;
  readonly category: PantryCategory;
  readonly common: readonly string[];
  readonly more: readonly string[];
  readonly variants: readonly StarterVariant[];
}

/** Kotlin `equals(other, ignoreCase = true)`: per UTF-16 char, equal, or equal upper cases, or equal lower cases of
 *  those (simple one-char mappings, so 'ı' equals 'i' through 'I'). */
const upper1 = (c: string): string => {
  const u = c.toUpperCase();
  return u.length === 1 ? u : c;
};
const lower1 = (c: string): string => {
  // Java's simple mapping of U+0130 'İ' is plain 'i' (JavaScript's full mapping gives two chars).
  if (c === '\u0130') return 'i';
  const l = c.toLowerCase();
  return l.length === 1 ? l : c;
};
function eqIgnoreCase(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    const ux = upper1(x);
    const uy = upper1(y);
    if (ux !== uy && lower1(ux) !== lower1(uy)) return false;
  }
  return true;
}

/** Names that only appear once "More options" is open (variant kinds already among `common` excluded). */
export const rackExtras = (r: RackSection): string[] =>
  [...new Set([...r.more, ...r.variants.flatMap((v) => v.options)])].filter((e) => !r.common.some((it) => eqIgnoreCase(it, e)));
export const rackAllNames = (r: RackSection): string[] => [...new Set([...r.common, ...rackExtras(r)])];

const list = (xs: readonly string[]): string => `[${xs.join(', ')}]`;
export const variantToString = (v: StarterVariant): string => `StarterVariant(base=${v.base}, options=${list(v.options)})`;
export const rackToString = (r: RackSection): string =>
  `RackSection(key=${r.key}, title=${r.title}, category=${r.category}, common=${list(r.common)}, ` +
  `more=${list(r.more)}, variants=[${r.variants.map(variantToString).join(', ')}])`;

const HERBS = ['Basil', 'Oregano', 'Thyme', 'Rosemary', 'Dill', 'Bay leaves', 'Parsley', 'Sage'];
const SPICES = [
  'Cinnamon', 'Cumin', 'Paprika', 'Smoked paprika', 'Chili powder', 'Nutmeg', 'Garlic powder', 'Ginger',
  'Turmeric', 'Red pepper flakes', 'Cloves',
];
const BASICS = ['Kosher salt', 'Black pepper', 'Vanilla'];
const BLENDS = ['Italian seasoning', 'Curry powder', 'Garam masala', 'Chinese five-spice'];
const MORE_HERBS = [
  'Tarragon', 'Chervil', 'Marjoram', 'Lovage', 'Savory', 'Lemongrass', 'Curry leaves', 'Fenugreek leaves',
  'Mint', 'Chives', 'Cilantro', 'Makrut lime leaves',
];
const MORE_SPICES = [
  'Sumac', "Za'atar", 'Star anise', 'Green cardamom', 'Black cardamom', 'Juniper berries', 'Asafoetida', 'Ajwain',
  'Nigella seeds', 'Mace', 'Fenugreek seed', 'Annatto', 'Long pepper', 'Allspice', 'Coriander seed',
  'Fennel seed', 'Mustard seed', 'Caraway seed', 'Celery seed', 'Saffron',
];
const MORE_BASICS = ['Sea salt', 'Flaky salt', 'Sichuan peppercorns', 'Vanilla beans', 'Almond extract'];
const MORE_BLENDS = [
  'Ras el hanout', 'Baharat', 'Berbere', 'Herbes de Provence', 'Furikake', 'Shichimi togarashi',
  'Pumpkin pie spice', 'Cajun seasoning', 'Jerk seasoning', 'Dukkah', 'Everything bagel seasoning',
];
const PAPRIKA: StarterVariant = { base: 'Paprika', options: ['Sweet paprika', 'Smoked paprika', 'Hot paprika'] };
const PEPPER: StarterVariant = { base: 'Pepper', options: ['Black pepper', 'White pepper', 'Pink peppercorns'] };
const CHILI: StarterVariant = { base: 'Chili', options: ['Chili flakes', 'Chili powder', 'Chipotle powder', 'Ancho chili powder'] };

const RACK: readonly RackSection[] = [
  { key: 'herbs', title: 'Herbs', category: 'HERBS', common: HERBS, more: MORE_HERBS, variants: [] },
  { key: 'spices', title: 'Spices', category: 'SPICES', common: SPICES, more: MORE_SPICES, variants: [PAPRIKA, CHILI] },
  { key: 'basics', title: 'Basics', category: 'BASICS', common: BASICS, more: MORE_BASICS, variants: [PEPPER] },
  // Blends file under Spices: PantryCategory is stored by name and an older build would not know a BLENDS value.
  { key: 'blends', title: 'Blends', category: 'SPICES', common: BLENDS, more: MORE_BLENDS, variants: [] },
];
const STAPLES = [
  'All-purpose flour', 'Sugar', 'Brown sugar', 'Baking soda', 'Baking powder', 'Rolled oats', 'Olive oil',
  'Vegetable oil', 'Rice', 'Pasta', 'Honey', 'Soy sauce', 'Vinegar', 'Chicken stock',
];
const FRIDGE = ['Eggs', 'Butter', 'Milk', 'Heavy cream', 'Cheddar', 'Parmesan', 'Lemons', 'Onions', 'Garlic', 'Yogurt'];
const PRESELECTED = [
  'Basil', 'Oregano', 'Rosemary', 'Bay leaves', 'Cinnamon', 'Cumin', 'Paprika', 'Chili powder',
  'Garlic powder', 'Red pepper flakes', 'Kosher salt', 'Black pepper',
  'All-purpose flour', 'Sugar', 'Olive oil', 'Eggs', 'Butter', 'Onions', 'Garlic',
];
const BAKING_STAPLES = new Set(['all-purpose flour', 'sugar', 'brown sugar', 'baking soda', 'baking powder', 'rolled oats']);
const PRODUCE_FRIDGE = new Set(['onions', 'garlic', 'lemons']);
const notIdCharRx = /[^\p{L}\p{N}]+/gu;
const inList = (xs: readonly string[], lower: string): boolean => xs.some((it) => kotlinLowercase(it) === lower);

const AISLE_TO_PANTRY: Record<AisleCategory, PantryCategory> = {
  PRODUCE: 'PRODUCE', DAIRY_EGGS: 'FRIDGE', MEAT_SEAFOOD: 'FRIDGE', BAKING: 'BAKING', SPICES: 'SPICES', FROZEN: 'FREEZER',
  CANNED_JARRED: 'PANTRY', PASTA_GRAINS: 'PANTRY', CONDIMENTS: 'PANTRY', SNACKS: 'PANTRY', BEVERAGES: 'PANTRY',
  BAKERY: 'PANTRY', OTHER: 'OTHER',
};


/** The exact starter-list matches (Herbs, Spices, Basics, Blends, staples, fridge basics); null when not one. */
function starterCategory(lower: string): PantryCategory | null {
  const rack = RACK.find((r) => inList(r.common, lower)) ?? RACK.find((r) => inList(rackExtras(r), lower));
  if (rack !== undefined) return rack.category;
  if (inList(STAPLES, lower)) return BAKING_STAPLES.has(lower) ? 'BAKING' : 'PANTRY';
  if (inList(FRIDGE, lower)) return PRODUCE_FRIDGE.has(lower) ? 'PRODUCE' : 'FRIDGE';
  return null;
}

// Seasoning-type words. A name with one of these is a seasoning whatever food it names ("Chicken bouillon powder").
const SEASONING_WORDS = new Set(['seasoning', 'seasonings', 'rub', 'spice', 'spices', 'blend', 'powder', 'bouillon', 'granules', 'salt']);
// A name with no seasoning word that is still one: "McCormick Grill Mates Montreal Chicken" is a jar of seasoning, not
// chicken. Montreal (the steak / chicken blend) and the seasoning brands that sell little else.
const SEASONING_NAMES = new Set(['montreal', 'mccormick', 'lawry\'s', 'lawrys', 'badia']);
// Only with the right company: "flakes" and "dried" need a herb or spice named too ("dried basil", not "dried mango"
// or "corn flakes"); "ground" is a spice unless it is meat or coffee; "pepper" is one unless it is the fresh vegetable.
const WITH_A_SPICE_WORDS = new Set(['dried', 'flakes']);
const NOT_GROUND_SPICE = new Set(['beef', 'turkey', 'pork', 'chicken', 'meat', 'lamb', 'veal', 'bison', 'sausage', 'coffee', 'almonds', 'almond']);
const FRESH_PEPPER_BEFORE = new Set([
  'bell', 'sweet', 'green', 'red', 'yellow', 'orange', 'banana', 'jalapeno', 'jalapeño', 'serrano', 'poblano', 'habanero',
  'anaheim', 'chile', 'chili', 'hot', 'mini', 'stuffed',
]);
// "Roasted red peppers", "pepper sauce": a pepper that is not the fresh vegetable.
const NOT_FRESH_PEPPER = new Set(['roasted', 'jarred', 'crushed', 'flakes', 'dried', 'ground', 'powder', 'sauce', 'jelly', 'jack', 'pickled', 'stuffed']);
// Foods that carry a seasoning word without being one ("baking powder", "salt & vinegar chips", "coffee blend").
const NOT_A_SEASONING = new Set([
  'dr', 'chips', 'crackers', 'pretzels', 'popcorn', 'nuts', 'peanuts', 'almonds', 'cashews', 'butter', 'cheese', 'cocoa',
  'protein', 'baking', 'milk', 'pudding', 'gelatin', 'coffee', 'tea', 'juice', 'smoothie', 'oil', 'cake', 'cookies', 'bread',
]);
const wordsOf = (lower: string): string[] => lower.split(/[^\p{L}\p{N}']+/u).filter((w) => w !== '');
/** The rack section whose name appears whole inside words ("dried basil" -> herbs); null when none does. */
const rackNamed = (words: readonly string[]): RackSection | null => {
  const text = ` ${words.join(' ')} `;
  return RACK.find((r) => rackAllNames(r).some((n) => text.includes(` ${wordsOf(kotlinLowercase(n)).join(' ')} `))) ?? null;
};

/** Spices, herbs or (extracts) Basics when the name carries a seasoning-type word as a whole word; else null. */
function seasoningCategory(lower: string): PantryCategory | null {
  const words = wordsOf(lower);
  if (words.some((w) => NOT_A_SEASONING.has(w))) return null;
  if (words.includes('extract')) return 'BASICS'; // the starter's Basics hold Vanilla and Almond extract
  // Fresh peppers are produce ("bell peppers", "jalapeño peppers"), whatever the aisle guess says.
  if (words.some((w, i) => (w === 'pepper' || w === 'peppers') && FRESH_PEPPER_BEFORE.has(words[i - 1] ?? '')) && !words.some((w) => NOT_FRESH_PEPPER.has(w))) return 'PRODUCE';
  const named = rackNamed(words);
  if (words.some((w) => SEASONING_NAMES.has(w))) return named?.category === 'HERBS' ? 'HERBS' : 'SPICES';
  const at = (i: number): string => words[i] ?? '';
  if (words.some((w) => SEASONING_WORDS.has(w))) return named?.category === 'HERBS' ? 'HERBS' : 'SPICES';
  if (words.some((w) => WITH_A_SPICE_WORDS.has(w)) && named !== null) return named.category;
  if (words.some((w, i) => w === 'ground' && !NOT_GROUND_SPICE.has(at(i + 1)))) return named?.category ?? 'SPICES';
  // "black pepper", "lemon pepper", "cayenne pepper"; not "bell pepper", "pepper jack" ("peppers" is not "pepper").
  if (words.some((w, i) => w === 'pepper' && !FRESH_PEPPER_BEFORE.has(at(i - 1)) && at(i + 1) !== 'jack')) return 'SPICES';
  return null;
}

// Bug hunt 2026-12-03 (#22): common things the grocery aisle guess files under the wrong shelf (or none) for a pantry:
// what is kept cold, and dry goods it calls Other. Whole words or phrases; checked after the starter lists and the
// seasoning words, before the aisle guess. "Butter", "Milk" and the like were already right (the starter's Fridge list
// and the dairy aisle); the Add dialog just never asked (it does now: pantryAddCategory).
const SHELF_PHRASES: readonly (readonly [string, PantryCategory])[] = [
  ['half and half', 'FRIDGE'], ['half & half', 'FRIDGE'], ['orange juice', 'FRIDGE'], ['coffee creamer', 'FRIDGE'],
  ['pie crust', 'FRIDGE'], ['pizza dough', 'FRIDGE'], ['deli meat', 'FRIDGE'], ['lunch meat', 'FRIDGE'],
  ['mac and cheese', 'PANTRY'], ['macaroni and cheese', 'PANTRY'],
];
const SHELF_WORDS = new Map<string, PantryCategory>([
  ...['margarine', 'tofu', 'tempeh', 'hummus', 'kimchi', 'creamer', 'kefir', 'guacamole', 'tortellini', 'ravioli'].map((w) => [w, 'FRIDGE'] as const),
  ...['ghee', 'cereal', 'granola', 'pickles', 'olives', 'capers', 'crackers', 'pretzels', 'quinoa', 'couscous', 'lentils',
    'chickpeas', 'molasses', 'nutella'].map((w) => [w, 'PANTRY'] as const),
  ...['popsicles', 'waffles'].map((w) => [w, 'FREEZER'] as const),
]);

/** The shelf the name's own words say (SHELF_PHRASES first, then the last word of SHELF_WORDS found); else null. */
function shelfCategory(lower: string): PantryCategory | null {
  const words = wordsOf(lower);
  const text = ` ${words.join(' ')} `;
  const phrase = SHELF_PHRASES.find(([p]) => text.includes(` ${wordsOf(p).join(' ')} `));
  if (phrase !== undefined) return phrase[1];
  // The last such word names the thing ("cheese tortellini" is tortellini).
  for (let i = words.length - 1; i >= 0; i--) {
    const c = SHELF_WORDS.get(words[i]!);
    if (c !== undefined) return c;
  }
  return null;
}

export const STARTER_ID_PREFIX = 'starter-';

export const SpiceStarter = {
  herbs: HERBS, spices: SPICES, basics: BASICS, blends: BLENDS, staples: STAPLES, fridge: FRIDGE,
  preselected: PRESELECTED,
  rackSections: RACK,

  /** Variant row for base ("Paprika", "Pepper", "Chili"), case-insensitive; empty when there is none. */
  variantsOf: (base: string): readonly string[] =>
    RACK.flatMap((r) => r.variants).find((v) => eqIgnoreCase(v.base, kotlinTrim(base)))?.options ?? [],

  /** Every name the starter can offer, common and extra, on all three steps. */
  allNames: (): string[] => [...new Set([...RACK.flatMap(rackAllNames), ...STAPLES, ...FRIDGE])],

  /**
   * Which pantry shelf a name goes on. Todd (2026-12-01): "McCormick Montreal Chicken seasoning got put in Fridge but
   * should be a spice". The starter lists decide first; then a seasoning-type word ("seasoning", "powder", "bouillon",
   * "extract", ...) beats the food word beside it; only then the grocery aisle guess.
   */
  categoryOf(name: string): PantryCategory {
    const lower = kotlinLowercase(kotlinTrim(name));
    return starterCategory(lower) ?? seasoningCategory(lower) ?? shelfCategory(lower) ?? AISLE_TO_PANTRY[AisleCategorizer.categorize(name)];
  },

  /**
   * The shelf only when the name says it plainly (the starter lists, or a seasoning-type word), else null. Clean up
   * pantry (pantryCleanUp.ts) moves a seasoning off a cold or fresh shelf on this ("Montreal Chicken Seasoning" in Fridge).
   */
  confidentCategoryOf(name: string): PantryCategory | null {
    const lower = kotlinLowercase(kotlinTrim(name));
    return starterCategory(lower) ?? seasoningCategory(lower);
  },

  /**
   * The answer categoryOf gave before 2026-12-01 (starter lists, then the aisle guess alone). "Fix categories" proposes
   * a move only for an item still where this put it, so a shelf the person chose by hand is never touched.
   */
  legacyCategoryOf(name: string): PantryCategory {
    const lower = kotlinLowercase(kotlinTrim(name));
    return starterCategory(lower) ?? AISLE_TO_PANTRY[AisleCategorizer.categorize(name)];
  },

  /** `starter-` + the normalised name, so two phones picking the same starter write the same document. */
  starterId: (name: string): string =>
    STARTER_ID_PREFIX + trimChars(kotlinLowercase(kotlinTrim(name)).replace(notIdCharRx, '-'), '-'),

  toPantryItems(names: Iterable<string>, now: number): PantryItem[] {
    const seen = new Set<string>();
    const out: PantryItem[] = [];
    for (const raw of names) {
      const name = kotlinTrim(raw);
      if (name === '') continue;
      const id = SpiceStarter.starterId(name);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(pantryItem(id, name, { category: SpiceStarter.categoryOf(name), level: 'FULL', updatedAt: now }));
    }
    return out;
  },
};
