// Port of more of coquina_flutter lib/domain/pantry/pantry.dart and pantry_index.dart: pantry marks, canMake and the
// SpiceStarter first-run lists. The draw-down (PantryDraw), probablyLow (needs PantryDraw.drains) and PantryMatcher
// come next.
import { AisleCategorizer } from '../grocery/merger';
import { kotlinIsBlank, kotlinLowercase, kotlinTrim, trimChars } from '../kotlin/strings';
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

  categoryOf(name: string): PantryCategory {
    const lower = kotlinLowercase(kotlinTrim(name));
    const rack = RACK.find((r) => inList(r.common, lower)) ?? RACK.find((r) => inList(rackExtras(r), lower));
    if (rack !== undefined) return rack.category;
    if (inList(STAPLES, lower)) return BAKING_STAPLES.has(lower) ? 'BAKING' : 'PANTRY';
    if (inList(FRIDGE, lower)) return PRODUCE_FRIDGE.has(lower) ? 'PRODUCE' : 'FRIDGE';
    return AISLE_TO_PANTRY[AisleCategorizer.categorize(name)];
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
