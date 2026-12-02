// Port of coquina_flutter lib/domain/pantry/pantry_package.dart: Todd's barcode pantry (1.0.40+). A scanned product's
// exact package size lives at the start of the pantry item's note ("500 g pack"), so no recipe.db column is needed and
// older apps just show the note. Cooking then takes exactly what a recipe used.
import { MEASURE_UNITS, type Amount, type Ingredient, type MeasureUnit, type UnitSystem } from '../model/units';
import { Fractions, UnitConverter } from '../units/units';

const noteRx = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z][a-zA-Z .]*?)\s+pack\b/i;
const typedRx = /^\s*(\d+(?:[.,]\d+)?)\s*([a-zA-Z][a-zA-Z .]*?)\s*(?:pack)?\s*$/i;
const leadRx = /^\s*[·,;-]?\s*/;

export class PantryPackage {
  constructor(
    /** How much a full package holds, in `unit` (weight or volume only). */
    readonly amount: number,
    readonly unit: MeasureUnit,
  ) {}

  static of(amount: number, unit: MeasureUnit | null): PantryPackage | null {
    if (unit === null) return null;
    const kind = MEASURE_UNITS[unit].kind;
    if (kind !== 'WEIGHT' && kind !== 'VOLUME') return null;
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return new PantryPackage(amount, unit);
  }

  /** Open Food Facts' product_quantity + product_quantity_unit; anything else is null, never a guess. */
  static fromOpenFoodFacts(quantity: unknown, unit: unknown): PantryPackage | null {
    const q = typeof quantity === 'number' ? quantity : typeof quantity === 'string' ? Number.parseFloat(quantity.trim()) : NaN;
    if (!Number.isFinite(q) || q <= 0 || typeof unit !== 'string') return null;
    const u = unit.trim().toLowerCase();
    if (u === 'cl') return new PantryPackage(q * 10, 'ML');
    return PantryPackage.of(q, UnitConverter.parseUnit(u));
  }

  /** The package size at the start of a note ("500 g pack", "1.5 l pack · use by Thu"), or null. */
  static inNote(note: string | null): PantryPackage | null {
    if (note === null) return null;
    const m = noteRx.exec(note);
    if (m === null) return null;
    return PantryPackage.of(Number(m[1]!), UnitConverter.parseUnit(m[2]!));
  }

  /**
   * An item's package size (Todd 2026-12-01, "have a field for quantity"): its `quantity` ("8 oz"), else (an item the
   * one-time move hasn't reached, or one an older phone wrote) the size at the start of its note.
   */
  static ofItem(p: { readonly quantity: string | null; readonly note: string | null }): PantryPackage | null {
    return (p.quantity === null ? null : PantryPackage.typed(p.quantity)) ?? PantryPackage.inNote(p.note);
  }

  /** The size as the `quantity` field holds it ("8 oz", "1.7 oz", "2 lb"). */
  get quantity(): string {
    return this.amountText;
  }

  /** What a person typed in the Package size box ("500 g", "1,5 l", "16 oz"), or null. */
  static typed(text: string): PantryPackage | null {
    const m = typedRx.exec(text);
    if (m === null) return null;
    const q = Number(m[1]!.replace(',', '.'));
    const u = m[2]!.trim().toLowerCase();
    if (!Number.isFinite(q)) return null;
    if (u === 'cl') return PantryPackage.of(q * 10, 'ML');
    return PantryPackage.of(q, UnitConverter.parseUnit(u));
  }

  /** The note without a package size at its start (null when nothing else is left). */
  static noteWithout(note: string | null): string | null {
    if (note === null) return null;
    if (PantryPackage.inNote(note) === null) return note;
    const rest = note.replace(noteRx, '').replace(leadRx, '').trim();
    return rest === '' ? null : rest;
  }

  /**
   * Todd (2026-12-01): "when scanning to pantry, use the imperial or metric setting to convert". The same size in the
   * person's units: weight stays weight and volume stays volume (no densities). US: oz under a pound, else lb; fl oz
   * under a gallon, else gallons. Metric: g / kg, ml / l. Rounded to what a label would print. Same system: unchanged.
   */
  inSystem(system: UnitSystem): PantryPackage {
    const us = system === 'US';
    if (MEASURE_UNITS[this.unit].us === us) return this;
    const base = this.amount * UnitConverter.baseFactor(this.unit);
    const weight = MEASURE_UNITS[this.unit].kind === 'WEIGHT';
    const unit: MeasureUnit = us
      ? weight ? (base < 453.59 ? 'OZ' : 'LB') : base < 3785 ? 'FL_OZ' : 'GALLON'
      : weight ? (base >= 1000 ? 'KG' : 'G') : base >= 1000 ? 'L' : 'ML';
    const raw = base / UnitConverter.baseFactor(unit);
    const amount = unit === 'G' || unit === 'ML' ? Math.round(raw) : Math.round(raw * 10) / 10 || Math.round(raw * 100) / 100;
    return PantryPackage.of(amount, unit) ?? this;
  }

  /** "500 g". */
  get amountText(): string {
    return `${Fractions.decimal(this.amount)} ${UnitConverter.label(this.unit, this.amount > 1)}`;
  }

  /** "500 g pack". */
  get label(): string {
    return `${this.amountText} pack`;
  }

  /** The note with this size first (an older size is replaced; the rest is kept). */
  noteWith(note: string | null): string {
    const rest = (note ?? '').replace(noteRx, '').replace(leadRx, '').trim();
    return rest === '' ? this.label : `${this.label} · ${rest}`;
  }

  /** How much of a full package the ingredient takes (scaled): 0.25 = a quarter. Null when not exactly comparable. */
  shareUsedBy(ing: Ingredient, factor = 1.0): number | null {
    const a: Amount | null = ing.amount;
    const u = ing.unit;
    if (a === null || u === null || MEASURE_UNITS[u].kind !== MEASURE_UNITS[this.unit].kind) return null;
    const f = Number.isFinite(factor) && factor > 0 ? factor : 1.0;
    const qty = ((a.min + (a.max ?? a.min)) / 2.0) * f;
    if (!Number.isFinite(qty) || qty <= 0) return null;
    return (qty * UnitConverter.baseFactor(u)) / (this.amount * UnitConverter.baseFactor(this.unit));
  }
}
