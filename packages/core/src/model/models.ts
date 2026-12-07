// Port of the record types of coquina_flutter lib/domain/model/models.dart (Kotlin Models.kt): Recipe, PantryItem,
// PlanEntry, GroceryItem, CookLog and their enums. Plain readonly objects plus a factory per type that fills in the
// Kotlin defaults, and `toKotlinString` functions that print exactly what Kotlin's data-class toString prints (the
// parity fixtures compare those strings).
//
// JSON: `xxxToJson(v, encodeDefaults)` is Room's form when false (a key equal to its Kotlin default is left out) and
// sync's full field map when true. `xxxFromJson` follows kotlinx with ignoreUnknownKeys: missing keys take their
// default; a wrong type, an unknown enum name or a null in a non-null field throws SerializationError.
import { KDouble } from '../kotlin/json';
import { javaMathRound, coerceIn, kotlinDoubleEquals, kotlinDoubleToString, kotlinToString } from '../kotlin/numbers';
import { kotlinEqualsIgnoreCase, kotlinTrim } from '../kotlin/strings';
import {
  amount as mkAmount,
  ingredient as mkIngredient,
  isMeasureUnit,
  step as mkStep,
  type Amount,
  type Ingredient,
  type MeasureUnit,
  type Step,
} from './units';
import { bool, boolLike, dbl, enumOf, int, int32, list, long, nul, obj, opt, req, SerializationError, str, type Json } from '../kotlin/kxDecode';

export { SerializationError };

export const MY_BOX = 'my-box';

// ------------------------------------------------------------------------------------------------ Kotlin toString

/** Kotlin `toString()` of one value inside a data class or list. */
export function kt(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return kotlinDoubleToString(v);
  if (typeof v === 'string' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  if (Array.isArray(v)) return `[${v.map(kt).join(', ')}]`;
  return String(v);
}

/** Kotlin Int/Long toString (no ".0"). */
const ktInt = (v: number | null | undefined): string => (v === null || v === undefined ? 'null' : String(v));

export const amountToString = (a: Amount | null): string =>
  a === null ? 'null' : `Amount(min=${kotlinDoubleToString(a.min)}, max=${kotlinToString(a.max)})`;

// ------------------------------------------------------------------------------------------------ enums

export type Course = 'BREAKFAST' | 'LUNCH' | 'DINNER' | 'SNACKS';
export const COURSES: readonly Course[] = ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACKS'];
export type MealSlot = 'BREAKFAST' | 'LUNCH' | 'DINNER' | 'SNACK';
export type PlanKind = 'RECIPE' | 'LEFTOVERS' | 'NOTE';
export type PantryLevel = 'FULL' | 'HALF' | 'LOW' | 'OUT';
export const PANTRY_LEVELS: readonly PantryLevel[] = ['FULL', 'HALF', 'LOW', 'OUT'];
export type PantryCategory = 'HERBS' | 'SPICES' | 'BASICS' | 'BAKING' | 'PANTRY' | 'FRIDGE' | 'FREEZER' | 'PRODUCE' | 'OTHER';
export type AisleCategory =
  | 'PRODUCE' | 'BAKERY' | 'MEAT_SEAFOOD' | 'DAIRY_EGGS' | 'BAKING' | 'SPICES' | 'CANNED_JARRED' | 'PASTA_GRAINS'
  | 'CONDIMENTS' | 'SNACKS' | 'FROZEN' | 'BEVERAGES' | 'OTHER';

/** Kotlin AisleCategory, in declaration (store walk) order, with its label. */
export const AISLE_LABELS: Readonly<Record<AisleCategory, string>> = {
  PRODUCE: 'Produce',
  BAKERY: 'Bakery',
  MEAT_SEAFOOD: 'Meat & seafood',
  DAIRY_EGGS: 'Dairy & eggs',
  BAKING: 'Baking',
  SPICES: 'Spices',
  CANNED_JARRED: 'Canned & jarred',
  PASTA_GRAINS: 'Pasta, rice & grains',
  CONDIMENTS: 'Oils & condiments',
  SNACKS: 'Snacks',
  FROZEN: 'Frozen',
  BEVERAGES: 'Beverages',
  OTHER: 'Other',
};
export const AISLE_CATEGORIES = Object.keys(AISLE_LABELS) as AisleCategory[];

/** Grocery aisles in walking order for a typical store, with their labels. */
export const AISLES: readonly (readonly [AisleCategory, string])[] = [
  ['PRODUCE', 'Produce'], ['BAKERY', 'Bakery'], ['MEAT_SEAFOOD', 'Meat & seafood'], ['DAIRY_EGGS', 'Dairy & eggs'],
  ['BAKING', 'Baking'], ['SPICES', 'Spices'], ['CANNED_JARRED', 'Canned & jarred'], ['PASTA_GRAINS', 'Pasta, rice & grains'],
  ['CONDIMENTS', 'Oils & condiments'], ['SNACKS', 'Snacks'], ['FROZEN', 'Frozen'], ['BEVERAGES', 'Beverages'], ['OTHER', 'Other'],
];
const AISLE_WIRES = new Set(AISLES.map(([w]) => w));
const PANTRY_CATEGORIES = new Set<PantryCategory>(['HERBS', 'SPICES', 'BASICS', 'BAKING', 'PANTRY', 'FRIDGE', 'FREEZER', 'PRODUCE', 'OTHER']);

/** The fraction a pantry bucket stands for when only the name is known: the top of the bucket. */
export const topFraction = (level: PantryLevel): number =>
  level === 'FULL' ? 1.0 : level === 'HALF' ? 0.66 : level === 'LOW' ? 0.33 : 0.0;

export function levelOfFraction(fraction: number): PantryLevel {
  if (fraction > 2.0 / 3.0) return 'FULL';
  if (fraction > 1.0 / 3.0) return 'HALF';
  if (fraction > 0.0) return 'LOW';
  return 'OUT';
}

/**
 * The pantry gauge has five bars (three, one per level, until 2026-11-30). The bars come from the amount left
 * (fraction), so nothing new is stored: level stays FULL / HALF / LOW / OUT for older phones, the website and the
 * "at home" checks, and an item saved on the old scale reads proportionally: Full 1.0 = 5, Half 0.66 = 3, Low 0.33 = 2,
 * Out = 0. Setting bars stores fifths: 5-4 bars are Full, 3-2 Half, 1 Low, 0 Out.
 */
export const PANTRY_BARS = 5;

/** Bars lit for an item: 0 only when it is out, otherwise at least 1. A fraction outside its level's bucket loses. */
export function pantryBars(p: { readonly level: PantryLevel; readonly fraction: number }): number {
  if (p.level === 'OUT') return 0;
  const f = clampFraction(p.fraction);
  const amount = levelOfFraction(f) === p.level ? f : topFraction(p.level);
  return Math.min(PANTRY_BARS, Math.max(1, Math.round(amount * PANTRY_BARS)));
}

/** The amount a number of bars stands for: 5 = 1.0, 4 = 0.8 ... 0 = 0.0 (out). */
export const barsFraction = (bars: number): number =>
  clampFraction(Math.min(PANTRY_BARS, Math.max(0, Math.round(bars))) / PANTRY_BARS);

/** 0.0..1.0, rounded to 3 places so repeated draws leave no float noise in synced docs. */
export function clampFraction(value: number): number {
  if (Number.isNaN(value)) return 1.0;
  return Number(javaMathRound(coerceIn(value, 0.0, 1.0) * 1000.0)) / 1000.0;
}

// ------------------------------------------------------------------------------------------------ records

export interface PantryItem {
  readonly id: string;
  readonly name: string;
  readonly category: PantryCategory;
  readonly level: PantryLevel;
  readonly note: string | null;
  readonly usesSinceRestock: number;
  readonly updatedAt: number;
  /** How much is left, 0.0..1.0; `level` wins when the two disagree (an old phone changed it). */
  readonly fraction: number;
  /**
   * Todd's change (2026-11-30, "if I have 3 cans of beans, is that three bars?"): how many there are, for things that
   * are counted (cans, boxes, bottles); null = the five bars. Synced as an optional `count` field that older phones
   * ignore; level and fraction follow it (see withCount), and `level` wins when the two disagree.
   */
  readonly count: number | null;
  /**
   * Todd (2026-12-01): "add something that allows for multiple copies of something, with bars for each item. (say I
   * have two containers of pepper, etc)". The amount left in each container, 0.0..1.0 (fifths when set by bars), for a
   * bars item with two or more; null = one container, which is everything before 2026-12-01. level and fraction then
   * hold the overall amount (pantry/containers.ts), so older phones, the website and every "do I have it" check read
   * it right. Synced as an optional `containers` field that older phones ignore; on the phone it lives in its own
   * table, pantry_containers. Never set by hand: see withContainers.
   */
  readonly containers: readonly number[] | null;
  /**
   * Todd (2026-12-01): "do you have the brand name as a field being tracked?" -> "Store it properly". The brand
   * ("Lawry's"), or null when unknown. Before 2026-12-01 the scanner folded it into the note ("8 oz pack · Lawry's");
   * pantry/brand.ts moves it out once per phone. Synced as an optional `brand` field that older phones ignore; on the
   * phone it lives in its own table, pantry_brands (as pantry_counts). Never part of "is it the same thing": names only.
   */
  readonly brand: string | null;
  /**
   * Todd (2026-12-01): "have a field for quantity and another for note". The size of one package / container as written
   * ("8 oz", "1.7 oz", "2 lb"), or null. Before 2026-12-01 it sat at the start of the note ("8 oz pack · ..."); pantry/
   * brand.ts moves it out once. Read as a PantryPackage through PantryPackage.ofItem. Not how many: that is `count`.
   * Synced as an optional `quantity` field; on the phone in pantry_details with the brand. `note` is the person's own words.
   */
  readonly quantity: string | null;
}

export function pantryItem(id: string, name: string, f: Partial<Omit<PantryItem, 'id' | 'name'>> = {}): PantryItem {
  const level = f.level ?? 'FULL';
  return {
    id, name,
    category: f.category ?? 'OTHER',
    level,
    note: f.note ?? null,
    usesSinceRestock: f.usesSinceRestock ?? 0,
    updatedAt: f.updatedAt ?? 0,
    fraction: f.fraction ?? topFraction(level),
    count: f.count ?? null,
    containers: f.containers ?? null,
    brand: f.brand ?? null,
    quantity: f.quantity ?? null,
  };
}

/** The level a count stands for: none is Out, the last one is Low (so the list nudges), two or more are Full. */
export const levelOfCount = (count: number): PantryLevel => (count <= 0 ? 'OUT' : count === 1 ? 'LOW' : 'FULL');

/** The most a count goes to (a typo, not a pantry). */
export const MAX_COUNT = 999;

/** A count that fits: a whole number, 0..MAX_COUNT. */
export const clampCount = (n: number): number => (Number.isFinite(n) ? Math.min(MAX_COUNT, Math.max(0, Math.round(n))) : 0);

/** Sets how many there are; level and fraction follow, so older phones and the "at home" checks read it right. */
export function withCount(p: PantryItem, n: number): PantryItem {
  const count = clampCount(n);
  const level = levelOfCount(count);
  return { ...p, count, level, fraction: topFraction(level), containers: null };
}

/** "Count it": one if there is any, none if it is out; several containers (2026-12-01) count one each. */
export const toCounted = (p: PantryItem): PantryItem =>
  p.count !== null ? p : withCount(p, p.level === 'OUT' ? 0 : p.containers !== null && p.containers.length > 1 ? p.containers.length : 1);

/** "Use bars": back to the five bars, a full container if there were any; two or more cans become that many full
 * containers (Todd 2026-12-01, "two containers of pepper"), at most 20 (MAX_CONTAINERS in pantry/containers.ts). */
export function toBars(p: PantryItem): PantryItem {
  if (p.count === null) return p;
  if (p.count >= 2) return { ...p, count: null, level: 'FULL', fraction: 1.0, containers: Array.from({ length: Math.min(p.count, 20) }, () => 1.0) };
  const level: PantryLevel = p.count > 0 ? 'FULL' : 'OUT';
  return { ...p, count: null, level, fraction: topFraction(level), containers: null };
}

export const pantryItemToString = (p: PantryItem): string =>
  `PantryItem(id=${p.id}, name=${p.name}, category=${p.category}, level=${p.level}, note=${kt(p.note)}, ` +
  `usesSinceRestock=${p.usesSinceRestock}, updatedAt=${p.updatedAt}, fraction=${kotlinDoubleToString(p.fraction)})`;

export interface GroceryItem {
  readonly id: string;
  /** Normalised name used for merging, e.g. "egg" for "eggs" / "large eggs". */
  readonly key: string;
  readonly name: string;
  readonly amount: Amount | null;
  readonly unit: MeasureUnit | null;
  readonly unitText: string | null;
  readonly category: AisleCategory;
  readonly fromRecipes: readonly string[];
  readonly checked: boolean;
  readonly manual: boolean;
  readonly pantryNote: string | null;
  readonly sources: readonly string[];
  /** Todd's change (1.0.8): the store the item shows under; absent = master list only. */
  readonly store: string | null;
  /** Todd (2026-12-01, "Store it properly"): the brand to buy ("Lawry's"), or null. Shown under the name and put in
   * front of the product in shopping searches; never part of the key (merging and pantry matching go by name). */
  readonly brand: string | null;
  /** Todd (2026-12-01, "have a field for quantity and another for note"): the person's own note on the line ("the big
   * one"), or null. How much to buy stays in amount / unit / unitText. Synced as an optional `note` field. */
  readonly note: string | null;
  /** Shopping mode (Todd 2026-12-03, "if someone adds something while you are shopping ... <family member> added X"):
   * the uid of the person whose phone or browser first put the line on a shared (family) list; absent / null = not
   * known (an older app, or the person's own list). Synced as an optional `addedBy` field; never part of the key. */
  readonly addedBy?: string | null;
}

export function groceryItem(id: string, key: string, name: string, f: Partial<Omit<GroceryItem, 'id' | 'key' | 'name'>> = {}): GroceryItem {
  return {
    id, key, name,
    amount: f.amount ?? null,
    unit: f.unit ?? null,
    unitText: f.unitText ?? null,
    category: f.category ?? 'OTHER',
    fromRecipes: f.fromRecipes ?? [],
    checked: f.checked ?? false,
    manual: f.manual ?? false,
    pantryNote: f.pantryNote ?? null,
    sources: f.sources ?? [],
    store: f.store ?? null,
    brand: f.brand ?? null,
    note: f.note ?? null,
    // Only when known, so an item without one stays exactly as it was (equality, JSON, older tests).
    ...(f.addedBy != null ? { addedBy: f.addedBy } : {}),
  };
}

/** Kotlin's data-class string (store, a 1.0.8 field, is left out so it matches Kotlin). */
export const groceryItemToString = (g: GroceryItem): string =>
  `GroceryItem(id=${g.id}, key=${g.key}, name=${g.name}, amount=${amountToString(g.amount)}, ` +
  `unit=${kt(g.unit)}, unitText=${kt(g.unitText)}, category=${g.category}, ` +
  `fromRecipes=${kt(g.fromRecipes)}, checked=${g.checked}, manual=${g.manual}, ` +
  `pantryNote=${kt(g.pantryNote)}, sources=${kt(g.sources)})`;

/** Course labels, in the order chips and stored lists use (Kotlin Course.kt). */
export const COURSE_LABELS: Readonly<Record<Course, string>> = { BREAKFAST: 'Breakfast', LUNCH: 'Lunch', DINNER: 'Dinner', SNACKS: 'Snacks' };

export const CourseLogic = {
  /** Distinct, in declaration order. */
  normalize: (courses: Iterable<Course>): Course[] => {
    const have = new Set(courses);
    return COURSES.filter((c) => have.has(c));
  },
  /** By enum name, ignoring case (Kotlin equals(ignoreCase)) and surrounding whitespace; null for anything else. */
  fromName: (name: string): Course | null => {
    const n = kotlinTrim(name);
    return COURSES.find((c) => kotlinEqualsIgnoreCase(c, n)) ?? null;
  },
};

export interface Recipe {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly photo: string | null;
  readonly photoRef: string | null;
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly totalMinutes: number | null;
  /** Base servings the amounts are written for. */
  readonly servings: number | null;
  readonly yieldText: string | null;
  readonly sourceUrl: string | null;
  readonly sourceName: string | null;
  readonly ingredients: readonly Ingredient[];
  readonly steps: readonly Step[];
  /** Output of the Simplify toggle; `steps` (the original) is never overwritten. */
  readonly simplifiedSteps: readonly Step[] | null;
  readonly tags: readonly string[];
  /** Stored in Course order without repeats; unknown names from a newer app are dropped on read. */
  readonly courses: readonly Course[];
  readonly favorite: boolean;
  readonly rating: number | null;
  readonly notes: string;
  readonly boxId: string;
  readonly cookedCount: number;
  /** Epoch milliseconds (Kotlin Long). */
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Todd's change (1.0.5), not in Kotlin: written only when set. */
  readonly easeRating: number | null;
  /** Todd's change (1.0.39), not in Kotlin: written only when set. */
  readonly protein: string | null;
  /** Todd's change (1.0.29), not in Kotlin: written only when non-zero. */
  readonly makeSecondsTotal: number;
  readonly makeTimedCount: number;
}

export const recipe = (id: string, title: string, f: Partial<Omit<Recipe, 'id' | 'title'>> = {}): Recipe => ({
  id, title,
  description: f.description ?? '',
  photo: f.photo ?? null,
  photoRef: f.photoRef ?? null,
  prepMinutes: f.prepMinutes ?? null,
  cookMinutes: f.cookMinutes ?? null,
  totalMinutes: f.totalMinutes ?? null,
  servings: f.servings ?? null,
  yieldText: f.yieldText ?? null,
  sourceUrl: f.sourceUrl ?? null,
  sourceName: f.sourceName ?? null,
  ingredients: f.ingredients ?? [],
  steps: f.steps ?? [],
  simplifiedSteps: f.simplifiedSteps ?? null,
  tags: f.tags ?? [],
  courses: f.courses ?? [],
  favorite: f.favorite ?? false,
  rating: f.rating ?? null,
  notes: f.notes ?? '',
  boxId: f.boxId ?? MY_BOX,
  cookedCount: f.cookedCount ?? 0,
  createdAt: f.createdAt ?? 0,
  updatedAt: f.updatedAt ?? 0,
  easeRating: f.easeRating ?? null,
  protein: f.protein ?? null,
  makeSecondsTotal: f.makeSecondsTotal ?? 0,
  makeTimedCount: f.makeTimedCount ?? 0,
});

/** Kotlin data-class `copy`: a key present in `f` wins, even when its value is null. */
export const copyRecipe = (r: Recipe, f: Partial<Recipe>): Recipe => ({ ...r, ...f });

const ktStr = (v: string | null): string => (v === null ? 'null' : v);
const ktList = <T>(xs: readonly T[] | null, show: (x: T) => string): string => (xs === null ? 'null' : `[${xs.map(show).join(', ')}]`);

export const ingredientToString = (i: Ingredient): string =>
  `Ingredient(raw=${i.raw}, amount=${amountToString(i.amount)}, unit=${ktStr(i.unit)}, unitText=${ktStr(i.unitText)}, ` +
  `name=${i.name}, note=${ktStr(i.note)}, section=${ktStr(i.section)}` +
  // Todd's fields (2026-12-07): printed only when set, so Kotlin's text is unchanged for every other ingredient.
  `${i.optional === true ? `, optional=true${i.off === true ? ', off=true' : ''}` : ''})`;

export const stepToString = (s: Step): string =>
  `Step(text=${s.text}, section=${ktStr(s.section)}, ingredientRefs=${ktList(s.ingredientRefs, String)}, ` +
  `detail=${ktStr(s.detail)}, highlights=${ktList(s.highlights, String)})`;

/** Kotlin's data-class string; easeRating, protein and the make times (Todd's fields) are left out, as in Kotlin. */
export const recipeToString = (r: Recipe): string =>
  `Recipe(id=${r.id}, title=${r.title}, description=${r.description}, photo=${ktStr(r.photo)}, ` +
  `photoRef=${ktStr(r.photoRef)}, prepMinutes=${ktInt(r.prepMinutes)}, cookMinutes=${ktInt(r.cookMinutes)}, ` +
  `totalMinutes=${ktInt(r.totalMinutes)}, servings=${ktInt(r.servings)}, yieldText=${ktStr(r.yieldText)}, ` +
  `sourceUrl=${ktStr(r.sourceUrl)}, sourceName=${ktStr(r.sourceName)}, ingredients=${ktList(r.ingredients, ingredientToString)}, ` +
  `steps=${ktList(r.steps, stepToString)}, simplifiedSteps=${ktList(r.simplifiedSteps, stepToString)}, ` +
  `tags=${ktList(r.tags, String)}, courses=${ktList(r.courses, String)}, favorite=${r.favorite}, rating=${ktInt(r.rating)}, ` +
  `notes=${r.notes}, boxId=${r.boxId}, cookedCount=${r.cookedCount}, createdAt=${r.createdAt}, updatedAt=${r.updatedAt})`;

const listEquals = <T>(a: readonly T[] | null, b: readonly T[] | null, eq: (x: T, y: T) => boolean): boolean =>
  a === null || b === null ? a === b : a.length === b.length && a.every((x, i) => eq(x, b[i]!));
const same = <T>(x: T, y: T): boolean => x === y;

export const amountEquals = (a: Amount | null, b: Amount | null): boolean =>
  a === null || b === null ? a === b : kotlinDoubleEquals(a.min, b.min) && kotlinDoubleEquals(a.max, b.max);

export const ingredientEquals = (a: Ingredient, b: Ingredient): boolean =>
  a.raw === b.raw && amountEquals(a.amount, b.amount) && a.unit === b.unit && a.unitText === b.unitText &&
  a.name === b.name && a.note === b.note && a.section === b.section &&
  (a.optional === true) === (b.optional === true) && (a.off === true) === (b.off === true);

export const stepEquals = (a: Step, b: Step): boolean =>
  a.text === b.text && a.section === b.section && listEquals(a.ingredientRefs, b.ingredientRefs, same) &&
  a.detail === b.detail && listEquals(a.highlights, b.highlights, same);

export const ingredientsEqual = (a: readonly Ingredient[] | null, b: readonly Ingredient[] | null): boolean => listEquals(a, b, ingredientEquals);
export const stepsEqual = (a: readonly Step[] | null, b: readonly Step[] | null): boolean => listEquals(a, b, stepEquals);
export const stringsEqual = (a: readonly string[] | null, b: readonly string[] | null): boolean => listEquals(a, b, same);

/** Kotlin data-class equals (Todd's extra fields included, as in the Dart port). */
export const recipeEquals = (a: Recipe, b: Recipe): boolean =>
  a.id === b.id && a.title === b.title && a.description === b.description && a.photo === b.photo &&
  a.photoRef === b.photoRef && a.prepMinutes === b.prepMinutes && a.cookMinutes === b.cookMinutes &&
  a.totalMinutes === b.totalMinutes && a.servings === b.servings && a.yieldText === b.yieldText &&
  a.sourceUrl === b.sourceUrl && a.sourceName === b.sourceName && ingredientsEqual(a.ingredients, b.ingredients) &&
  stepsEqual(a.steps, b.steps) && stepsEqual(a.simplifiedSteps, b.simplifiedSteps) && stringsEqual(a.tags, b.tags) &&
  listEquals(a.courses, b.courses, same) && a.favorite === b.favorite && a.rating === b.rating && a.notes === b.notes &&
  a.boxId === b.boxId && a.cookedCount === b.cookedCount && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt &&
  a.easeRating === b.easeRating && a.protein === b.protein && a.makeSecondsTotal === b.makeSecondsTotal &&
  a.makeTimedCount === b.makeTimedCount;

// ------------------------------------------------------------------------------------------------ JSON (kotlinx)

export function amountFromJson(v: unknown, p = 'amount'): Amount {
  const j = obj(v, p);
  return mkAmount(req(j, 'min', dbl), nul(j, 'max', dbl));
}

export function groceryItemFromJson(v: unknown): GroceryItem {
  const j = obj(v, 'item');
  return groceryItem(req(j, 'id', str), req(j, 'key', str), req(j, 'name', str), {
    amount: nul(j, 'amount', amountFromJson),
    unit: nul(j, 'unit', enumOf<MeasureUnit>(isMeasureUnit)),
    unitText: nul(j, 'unitText', str),
    category: opt(j, 'category', enumOf<AisleCategory>((s) => AISLE_WIRES.has(s as AisleCategory)), () => 'OTHER' as const),
    fromRecipes: opt(j, 'fromRecipes', list(str), () => []),
    checked: opt(j, 'checked', bool, () => false),
    manual: opt(j, 'manual', bool, () => false),
    pantryNote: nul(j, 'pantryNote', str),
    sources: opt(j, 'sources', list(str), () => []),
    store: nul(j, 'store', str),
    brand: brandOf(j['brand']),
    note: brandOf(j['note']),
    addedBy: addedByOf(j['addedBy']),
  });
}

/** The synced `addedBy` (Shopping mode, 2026-12-03), read leniently: a non-blank uid, else none. */
export function addedByOf(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' && v.length <= 128 ? v.trim() : null;
}

/** The synced `brand` / `quantity` / grocery `note` (2026-12-01), read leniently: a non-blank string, trimmed; anything
 * else is none, so a bad value never makes the whole item unreadable. */
export function brandOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const b = v.replace(/\s+/g, ' ').trim();
  return b === '' ? null : b;
}

export function groceryItemToJson(g: GroceryItem, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { id: g.id, key: g.key, name: g.name };
  if (d || g.amount !== null) out['amount'] = g.amount === null ? null : amountToJson(g.amount, d);
  if (d || g.unit !== null) out['unit'] = g.unit;
  if (d || g.unitText !== null) out['unitText'] = g.unitText;
  if (d || g.category !== 'OTHER') out['category'] = g.category;
  if (d || g.fromRecipes.length > 0) out['fromRecipes'] = [...g.fromRecipes];
  if (d || g.checked) out['checked'] = g.checked;
  if (d || g.manual) out['manual'] = g.manual;
  if (d || g.pantryNote !== null) out['pantryNote'] = g.pantryNote;
  if (d || g.sources.length > 0) out['sources'] = [...g.sources];
  if (g.store !== null) out['store'] = g.store;
  // Only when set, even with defaults (as store): an item with no brand stays as it was.
  if (g.brand !== null) out['brand'] = g.brand;
  if (g.note !== null) out['note'] = g.note;
  if (g.addedBy != null) out['addedBy'] = g.addedBy;
  return out;
}

export function amountToJson(a: Amount, encodeDefaults = false): Json {
  // Kotlin Doubles: KDouble so kotlinJsonEncode and kx.from print 6.0, not 6.
  const out: Json = { min: new KDouble(a.min) };
  if (encodeDefaults || a.max !== null) out['max'] = a.max === null ? null : new KDouble(a.max);
  return out;
}

export function pantryItemFromJson(v: unknown): PantryItem {
  const j = obj(v, 'pantry');
  const level = opt(j, 'level', enumOf<PantryLevel>((s) => (PANTRY_LEVELS as readonly string[]).includes(s)), () => 'FULL' as const);
  return pantryItem(req(j, 'id', str), req(j, 'name', str), {
    category: opt(j, 'category', enumOf<PantryCategory>((s) => PANTRY_CATEGORIES.has(s as PantryCategory)), () => 'OTHER' as const),
    level,
    note: nul(j, 'note', str),
    usesSinceRestock: opt(j, 'usesSinceRestock', int, () => 0),
    updatedAt: opt(j, 'updatedAt', int, () => 0),
    fraction: opt(j, 'fraction', dbl, () => topFraction(level)),
    count: nul(j, 'count', int),
    containers: containersOf(j['containers']),
    brand: brandOf(j['brand']),
    quantity: brandOf(j['quantity']),
  });
}

/** The synced `containers` (2026-12-01), read leniently: anything but a list of numbers is one container (null), so a
 * bad value never makes the whole item unreadable. */
function containersOf(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out: number[] = [];
  for (const x of v) {
    const n = x instanceof KDouble ? x.value : x;
    if (typeof n !== 'number' || !Number.isFinite(n)) return null;
    out.push(n);
  }
  return out;
}

export function pantryItemToJson(p: PantryItem, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { id: p.id, name: p.name };
  if (d || p.category !== 'OTHER') out['category'] = p.category;
  if (d || p.level !== 'FULL') out['level'] = p.level;
  if (d || p.note !== null) out['note'] = p.note;
  if (d || p.usesSinceRestock !== 0) out['usesSinceRestock'] = p.usesSinceRestock;
  if (d || p.updatedAt !== 0) out['updatedAt'] = p.updatedAt;
  // The serialization plugin compares a Double default with Double.compare, so -0.0 differs from 0.0.
  if (d || !kotlinDoubleEquals(p.fraction, topFraction(p.level))) out['fraction'] = new KDouble(p.fraction);
  // Only when counted, even with defaults: a bars item's document (and the Kotlin-exact JSON) stays as it was.
  if (p.count !== null) out['count'] = p.count;
  // Only with two or more containers (2026-12-01), as count: a one-container item's document stays as it was.
  if (p.containers !== null) out['containers'] = p.containers.map((f) => new KDouble(f));
  // Only when set (2026-12-01), as count: an item with no brand's document stays as it was.
  if (p.brand !== null) out['brand'] = p.brand;
  if (p.quantity !== null) out['quantity'] = p.quantity;
  return out;
}

export function ingredientFromJson(v: unknown, p = 'ingredient'): Ingredient {
  const j = obj(v, p);
  const raw = req(j, 'raw', str);
  return mkIngredient(raw, {
    amount: nul(j, 'amount', amountFromJson),
    unit: nul(j, 'unit', enumOf<MeasureUnit>(isMeasureUnit)),
    unitText: nul(j, 'unitText', str),
    name: opt(j, 'name', str, () => raw),
    note: nul(j, 'note', str),
    section: nul(j, 'section', str),
    ...(opt(j, 'optional', boolLike, () => false) ? { optional: true as const, ...(opt(j, 'off', boolLike, () => false) ? { off: true as const } : {}) } : {}),
  });
}

export function stepFromJson(v: unknown, p = 'step'): Step {
  const j = obj(v, p);
  return mkStep(req(j, 'text', str), {
    section: nul(j, 'section', str),
    ingredientRefs: opt(j, 'ingredientRefs', list(int32), () => []),
    detail: nul(j, 'detail', str),
    highlights: opt(j, 'highlights', list(str), () => []),
  });
}

/** Strict about the shape (an array of strings), lenient about the names (unknown ones are dropped). */
const courseList = (v: unknown, p: string): Course[] =>
  CourseLogic.normalize(
    list(str)(v, p).flatMap((n) => {
      const c = CourseLogic.fromName(n);
      return c === null ? [] : [c];
    }),
  );

export function recipeFromJson(v: unknown, p = 'recipe'): Recipe {
  const j = obj(v, p);
  return recipe(req(j, 'id', str), req(j, 'title', str), {
    description: opt(j, 'description', str, () => ''),
    photo: nul(j, 'photo', str),
    photoRef: nul(j, 'photoRef', str),
    prepMinutes: nul(j, 'prepMinutes', int32),
    cookMinutes: nul(j, 'cookMinutes', int32),
    totalMinutes: nul(j, 'totalMinutes', int32),
    servings: nul(j, 'servings', int32),
    yieldText: nul(j, 'yieldText', str),
    sourceUrl: nul(j, 'sourceUrl', str),
    sourceName: nul(j, 'sourceName', str),
    ingredients: opt(j, 'ingredients', list(ingredientFromJson), () => []),
    steps: opt(j, 'steps', list(stepFromJson), () => []),
    simplifiedSteps: nul(j, 'simplifiedSteps', list(stepFromJson)),
    tags: opt(j, 'tags', list(str), () => []),
    courses: opt(j, 'courses', courseList, () => []),
    favorite: opt(j, 'favorite', boolLike, () => false),
    rating: nul(j, 'rating', int32),
    notes: opt(j, 'notes', str, () => ''),
    boxId: opt(j, 'boxId', str, () => MY_BOX),
    cookedCount: opt(j, 'cookedCount', int32, () => 0),
    createdAt: opt(j, 'createdAt', long, () => 0),
    updatedAt: opt(j, 'updatedAt', long, () => 0),
    easeRating: nul(j, 'easeRating', int32),
    protein: nul(j, 'protein', str),
    makeSecondsTotal: opt(j, 'makeSecondsTotal', long, () => 0),
    makeTimedCount: opt(j, 'makeTimedCount', int32, () => 0),
  });
}

export function ingredientToJson(i: Ingredient, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { raw: i.raw };
  if (d || i.amount !== null) out['amount'] = i.amount === null ? null : amountToJson(i.amount, d);
  if (d || i.unit !== null) out['unit'] = i.unit;
  if (d || i.unitText !== null) out['unitText'] = i.unitText;
  if (d || i.name !== i.raw) out['name'] = i.name;
  if (d || i.note !== null) out['note'] = i.note;
  if (d || i.section !== null) out['section'] = i.section;
  // Todd's fields (2026-12-07): written only when true, either way, so older apps and the website see nothing new.
  if (i.optional === true) {
    out['optional'] = true;
    if (i.off === true) out['off'] = true;
  }
  return out;
}

export function stepToJson(s: Step, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { text: s.text };
  if (d || s.section !== null) out['section'] = s.section;
  if (d || s.ingredientRefs.length > 0) out['ingredientRefs'] = [...s.ingredientRefs];
  if (d || s.detail !== null) out['detail'] = s.detail;
  if (d || s.highlights.length > 0) out['highlights'] = [...s.highlights];
  return out;
}

/** Room's form when encodeDefaults is false (a key equal to its Kotlin default is left out), sync's full field map when
 * true. Todd's fields (easeRating, protein, make times) are written only when set, either way, so older apps and the
 * web app see nothing new. Amounts are JS numbers: pass the result through a Kotlin-aware encoder when the exact
 * kotlinx text matters. */
export function recipeToJson(r: Recipe, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { id: r.id, title: r.title };
  if (d || r.description !== '') out['description'] = r.description;
  if (d || r.photo !== null) out['photo'] = r.photo;
  if (d || r.photoRef !== null) out['photoRef'] = r.photoRef;
  if (d || r.prepMinutes !== null) out['prepMinutes'] = r.prepMinutes;
  if (d || r.cookMinutes !== null) out['cookMinutes'] = r.cookMinutes;
  if (d || r.totalMinutes !== null) out['totalMinutes'] = r.totalMinutes;
  if (d || r.servings !== null) out['servings'] = r.servings;
  if (d || r.yieldText !== null) out['yieldText'] = r.yieldText;
  if (d || r.sourceUrl !== null) out['sourceUrl'] = r.sourceUrl;
  if (d || r.sourceName !== null) out['sourceName'] = r.sourceName;
  if (d || r.ingredients.length > 0) out['ingredients'] = r.ingredients.map((i) => ingredientToJson(i, d));
  if (d || r.steps.length > 0) out['steps'] = r.steps.map((s) => stepToJson(s, d));
  if (d || r.simplifiedSteps !== null) out['simplifiedSteps'] = r.simplifiedSteps === null ? null : r.simplifiedSteps.map((s) => stepToJson(s, d));
  if (d || r.tags.length > 0) out['tags'] = [...r.tags];
  if (d || r.courses.length > 0) out['courses'] = CourseLogic.normalize(r.courses);
  if (d || r.favorite) out['favorite'] = r.favorite;
  if (d || r.rating !== null) out['rating'] = r.rating;
  if (d || r.notes !== '') out['notes'] = r.notes;
  if (d || r.boxId !== MY_BOX) out['boxId'] = r.boxId;
  if (d || r.cookedCount !== 0) out['cookedCount'] = r.cookedCount;
  if (d || r.createdAt !== 0) out['createdAt'] = r.createdAt;
  if (d || r.updatedAt !== 0) out['updatedAt'] = r.updatedAt;
  if (r.easeRating !== null) out['easeRating'] = r.easeRating;
  if (r.protein !== null) out['protein'] = r.protein;
  if (r.makeSecondsTotal !== 0) out['makeSecondsTotal'] = r.makeSecondsTotal;
  if (r.makeTimedCount !== 0) out['makeTimedCount'] = r.makeTimedCount;
  return out;
}

export { ktInt };

/** A recipe box: yours (MY_BOX) or a group's. No defaults, so both JSON forms are the same. */
export interface Box {
  readonly id: string;
  readonly name: string;
  readonly isGroup: boolean;
}
export const box = (id: string, name: string, isGroup: boolean): Box => ({ id, name, isGroup });
export const boxToString = (b: Box): string => `Box(id=${b.id}, name=${b.name}, isGroup=${b.isGroup})`;
export const boxToJson = (b: Box): Json => ({ id: b.id, name: b.name, isGroup: b.isGroup });
export function boxFromJson(v: unknown, p = 'box'): Box {
  const j = obj(v, p);
  return box(req(j, 'id', str), req(j, 'name', str), req(j, 'isGroup', boolLike));
}
