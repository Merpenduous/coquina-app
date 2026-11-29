// Port of the record types of coquina_flutter lib/domain/model/models.dart (Kotlin Models.kt): Recipe, PantryItem,
// PlanEntry, GroceryItem, CookLog and their enums. Plain readonly objects plus a factory per type that fills in the
// Kotlin defaults, and `toKotlinString` functions that print exactly what Kotlin's data-class toString prints (the
// parity fixtures compare those strings).
//
// JSON: `xxxToJson(v, encodeDefaults)` is Room's form when false (a key equal to its Kotlin default is left out) and
// sync's full field map when true. `xxxFromJson` follows kotlinx with ignoreUnknownKeys: missing keys take their
// default; a wrong type, an unknown enum name or a null in a non-null field throws SerializationError.
import { javaMathRound, coerceIn, kotlinDoubleEquals, kotlinDoubleToString, kotlinToString } from '../kotlin/numbers';
import { amount as mkAmount, isMeasureUnit, type Amount, type Ingredient, type MeasureUnit } from './units';

export const MY_BOX = 'my-box';

export class SerializationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerializationError';
  }
}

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
  };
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
  };
}

/** Kotlin's data-class string (store, a 1.0.8 field, is left out so it matches Kotlin). */
export const groceryItemToString = (g: GroceryItem): string =>
  `GroceryItem(id=${g.id}, key=${g.key}, name=${g.name}, amount=${amountToString(g.amount)}, ` +
  `unit=${kt(g.unit)}, unitText=${kt(g.unitText)}, category=${g.category}, ` +
  `fromRecipes=${kt(g.fromRecipes)}, checked=${g.checked}, manual=${g.manual}, ` +
  `pantryNote=${kt(g.pantryNote)}, sources=${kt(g.sources)})`;

/** The recipe fields the domain has needed so far; the rest of Recipe comes with the sync port. */
export interface Recipe {
  readonly id: string;
  readonly title: string;
  readonly ingredients: readonly Ingredient[];
  readonly courses: readonly Course[];
  readonly servings: number | null;
  readonly tags: readonly string[];
  readonly boxId: string;
}

export const recipe = (id: string, title: string, f: Partial<Omit<Recipe, 'id' | 'title'>> = {}): Recipe => ({
  id, title,
  ingredients: f.ingredients ?? [],
  courses: f.courses ?? [],
  servings: f.servings ?? null,
  tags: f.tags ?? [],
  boxId: f.boxId ?? MY_BOX,
});

// ------------------------------------------------------------------------------------------------ JSON (kotlinx)

type Json = Record<string, unknown>;

function req<T>(json: Json, key: string, decode: (v: unknown, path: string) => T): T {
  if (!(key in json)) throw new SerializationError(`Field '${key}' is required`);
  return decode(json[key], key);
}
function opt<T>(json: Json, key: string, decode: (v: unknown, path: string) => T, dflt: () => T): T {
  return key in json ? decode(json[key], key) : dflt();
}
function nul<T>(json: Json, key: string, decode: (v: unknown, path: string) => T): T | null {
  return !(key in json) || json[key] === null ? null : decode(json[key], key);
}
const str = (v: unknown, p: string): string => {
  if (typeof v !== 'string') throw new SerializationError(`${p}: expected a string`);
  return v;
};
const bool = (v: unknown, p: string): boolean => {
  if (typeof v !== 'boolean') throw new SerializationError(`${p}: expected a boolean`);
  return v;
};
const dbl = (v: unknown, p: string): number => {
  if (typeof v !== 'number') throw new SerializationError(`${p}: expected a number`);
  return v;
};
const int = (v: unknown, p: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new SerializationError(`${p}: expected an integer`);
  return v;
};
const list = <T>(item: (v: unknown, p: string) => T) => (v: unknown, p: string): T[] => {
  if (!Array.isArray(v)) throw new SerializationError(`${p}: expected an array`);
  return v.map((x, i) => item(x, `${p}[${i}]`));
};
const enumOf = <T extends string>(ok: (s: string) => boolean) => (v: unknown, p: string): T => {
  const s = str(v, p);
  if (!ok(s)) throw new SerializationError(`${p}: unknown name ${s}`);
  return s as T;
};
const obj = (v: unknown, p: string): Json => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SerializationError(`${p}: expected an object`);
  return v as Json;
};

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
  });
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
  return out;
}

export function amountToJson(a: Amount, encodeDefaults = false): Json {
  const out: Json = { min: a.min };
  if (encodeDefaults || a.max !== null) out['max'] = a.max;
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
  });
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
  if (d || !kotlinDoubleEquals(p.fraction, topFraction(p.level))) out['fraction'] = p.fraction;
  return out;
}

export { ktInt };
