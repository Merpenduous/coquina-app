// Port of the unit and ingredient types of coquina_flutter lib/domain/model/models.dart (Kotlin Models.kt). Wire
// names are the Kotlin enum names, as stored in recipe.db and synced to Firestore.
import { kotlinIsBlank } from '../kotlin/strings';

/** A quantity, possibly a range ("2–3"). */
export interface Amount {
  readonly min: number;
  readonly max: number | null;
}

export const amount = (min: number, max: number | null = null): Amount => ({ min, max });
export const isRange = (a: Amount): boolean => a.max !== null && a.max !== a.min;
export const timesAmount = (a: Amount, factor: number): Amount => amount(a.min * factor, a.max === null ? null : a.max * factor);

export type UnitKind = 'VOLUME' | 'WEIGHT' | 'LENGTH';
export type UnitSystem = 'US' | 'METRIC';

export type MeasureUnit =
  | 'TSP' | 'TBSP' | 'CUP' | 'FL_OZ' | 'PINT' | 'QUART' | 'GALLON' | 'ML' | 'L'
  | 'OZ' | 'LB' | 'G' | 'KG' | 'INCH' | 'CM';

export const MEASURE_UNITS: Readonly<Record<MeasureUnit, { readonly kind: UnitKind; readonly us: boolean }>> = {
  TSP: { kind: 'VOLUME', us: true },
  TBSP: { kind: 'VOLUME', us: true },
  CUP: { kind: 'VOLUME', us: true },
  FL_OZ: { kind: 'VOLUME', us: true },
  PINT: { kind: 'VOLUME', us: true },
  QUART: { kind: 'VOLUME', us: true },
  GALLON: { kind: 'VOLUME', us: true },
  ML: { kind: 'VOLUME', us: false },
  L: { kind: 'VOLUME', us: false },
  OZ: { kind: 'WEIGHT', us: true },
  LB: { kind: 'WEIGHT', us: true },
  G: { kind: 'WEIGHT', us: false },
  KG: { kind: 'WEIGHT', us: false },
  INCH: { kind: 'LENGTH', us: true },
  CM: { kind: 'LENGTH', us: false },
};

export const isMeasureUnit = (wire: string): wire is MeasureUnit => Object.hasOwn(MEASURE_UNITS, wire);

export interface Ingredient {
  /** Exactly what the source said, e.g. "1 1/2 cups all-purpose flour, sifted". */
  readonly raw: string;
  readonly amount: Amount | null;
  readonly unit: MeasureUnit | null;
  /** Unit we can't convert ("cloves", "can", "pinch"). Null when `unit` is set or there is none. */
  readonly unitText: string | null;
  /** "all-purpose flour"; defaults to raw, as in Kotlin. */
  readonly name: string;
  readonly note: string | null;
  readonly section: string | null;
  /** Todd's change (2026-12-07), not in Kotlin: in the recipe's Optional section (model/optionalIngredients.ts). Left
   * out (never false) when it is an ordinary ingredient. */
  readonly optional?: true;
  /** Only with optional: switched off, so the grocery list and pantry leave it out. Left out when on. */
  readonly off?: true;
}

export function ingredient(
  raw: string,
  fields: Partial<Omit<Ingredient, 'raw'>> = {},
): Ingredient {
  return {
    raw,
    amount: fields.amount ?? null,
    unit: fields.unit ?? null,
    unitText: fields.unitText ?? null,
    name: fields.name ?? raw,
    note: fields.note ?? null,
    section: fields.section ?? null,
    ...(fields.optional === true ? { optional: true as const, ...(fields.off === true ? { off: true as const } : {}) } : {}),
  };
}

/** A line as shown: "4½ lb" + "ripe tomatoes". */
export interface DisplayIngredient {
  readonly amountText: string;
  readonly rest: string;
}

export const displayFull = (d: DisplayIngredient): string =>
  [d.amountText, d.rest].filter((it) => !kotlinIsBlank(it)).join(' ');

/** A step with the indices of the ingredients it uses. */
export interface Step {
  readonly text: string;
  readonly section: string | null;
  readonly ingredientRefs: readonly number[];
  readonly detail: string | null;
  readonly highlights: readonly string[];
}

export const step = (text: string, fields: Partial<Omit<Step, 'text'>> = {}): Step => ({
  text,
  section: fields.section ?? null,
  ingredientRefs: fields.ingredientRefs ?? [],
  detail: fields.detail ?? null,
  highlights: fields.highlights ?? [],
});
