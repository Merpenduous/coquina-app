// Twin of coquina_flutter test/domain/units/units_parity_test.dart: units_parity.json was recorded from the compiled
// Kotlin Units.kt (kotlin-stdlib 2.4.21, JDK 21). Doubles are Kotlin `Double.toString()` text; "!" means Kotlin threw.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { KotlinUnitParity } from '../../src/units/units';

// Recorded from the Kotlin app before 2026-12-02, when Metric started weighing dry goods and a counted thing scaled to
// one or less took the singular (bug hunt items 25 and 26; their own tests are test/units/kitchenUnits.test.ts). Every
// other rule is still checked against Kotlin, row by row.
beforeAll(() => {
  KotlinUnitParity.on = true;
});
afterAll(() => {
  KotlinUnitParity.on = false;
});
import { kotlinDoubleEquals, kotlinDoubleToString, kotlinToLongOrNull } from '../../src/kotlin/numbers';
import { amount, displayFull, ingredient, isMeasureUnit, type UnitSystem } from '../../src/model/units';
import { Fractions, FreeUnits, IngredientFormatter, Scaler, UnitConverter } from '../../src/units/units';

const path = process.env.UNITS_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'units', 'units_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown[][]>;

const d = (s: unknown): number | null => (s === null || s === undefined ? null : Number(String(s).replace('Infinity', 'Infinity')));
const guard = (f: () => string): string => {
  try {
    return f();
  } catch {
    return '!';
  }
};

function check(key: string, mismatch: (row: unknown[]) => string | null): void {
  const rows = data[key]!;
  expect(rows.length).toBeGreaterThan(0);
  const bad: string[] = [];
  for (const row of rows) {
    const m = mismatch(row);
    if (m !== null) bad.push(m);
  }
  expect(bad.slice(0, 30), `${key}: ${bad.length} of ${rows.length} differ from Kotlin`).toEqual([]);
}

describe('units parity with Kotlin', () => {
  test('format, roundFriendly and decimal', () => {
    check('format', (r) => {
      const v = d(r[0])!;
      const format = Fractions.format(v);
      const friendly = Fractions.roundFriendly(v);
      const decimal = guard(() => Fractions.decimal(v));
      const decimal3 = guard(() => Fractions.decimal(v, 3));
      if (format === r[1] && kotlinDoubleEquals(friendly, d(r[2])) && decimal === r[3] && decimal3 === r[4]) return null;
      return `${r[0]}: Kotlin ${JSON.stringify(r.slice(1))}, TS [${format}, ${kotlinDoubleToString(friendly)}, ${decimal}, ${decimal3}]`;
    });
  });

  test('Fractions.parse', () => {
    check('parse', (r) => {
      const got = Fractions.parse(r[0] as string);
      return kotlinDoubleEquals(got, d(r[1])) ? null : `${JSON.stringify(r[0])}: Kotlin ${r[1]}, TS ${got}`;
    });
  });

  test('kotlinToLongOrNull', () => {
    check('toLongOrNull', (r) => {
      const got = kotlinToLongOrNull(r[0] as string);
      const s = got === null ? null : got.toString();
      return s === r[1] ? null : `${JSON.stringify(r[0])}: Kotlin ${r[1]}, TS ${s}`;
    });
  });

  test('UnitConverter.parseUnit', () => {
    check('parseUnit', (r) => {
      const got = UnitConverter.parseUnit(r[0] as string);
      return got === r[1] ? null : `${JSON.stringify(r[0])}: Kotlin ${r[1]}, TS ${got}`;
    });
  });

  test('FreeUnits', () => {
    check('freeUnits', (r) => {
      const w = r[0] as string;
      const got = [FreeUnits.isFreeUnit(w), FreeUnits.singular(w), FreeUnits.inflect(w, false), FreeUnits.inflect(w, true)];
      const want = r.slice(1);
      return JSON.stringify(got) === JSON.stringify(want) ? null : `${JSON.stringify(w)}: Kotlin ${JSON.stringify(want)}, TS ${JSON.stringify(got)}`;
    });
  });

  test('UnitConverter.convert', () => {
    check('convert', (r) => {
      const unit = r[2] as string;
      if (!isMeasureUnit(unit)) return `bad unit ${unit}`;
      let got: ReturnType<typeof UnitConverter.convert> | null;
      try {
        got = UnitConverter.convert(amount(d(r[0])!, d(r[1])), unit, r[3] as UnitSystem);
      } catch {
        got = null;
      }
      const want = r[4];
      if (want === '!') return got === null ? null : `${JSON.stringify(r)}: Kotlin threw`;
      if (got === null) return `${JSON.stringify(r)}: TS threw`;
      const w = want as unknown[];
      const ok = kotlinDoubleEquals(got[0].min, d(w[0])) && kotlinDoubleEquals(got[0].max, d(w[1])) && got[1] === w[2];
      return ok ? null : `${JSON.stringify(r)}: TS ${kotlinDoubleToString(got[0].min)} ${got[0].max} ${got[1]}`;
    });
  });

  test('Scaler.factor', () => {
    check('factor', (r) => {
      const got = Scaler.factor(r[0] as number | null, r[1] as number);
      return kotlinDoubleEquals(got, d(r[2])) ? null : `${JSON.stringify(r)}: TS ${kotlinDoubleToString(got)}`;
    });
  });

  test('IngredientFormatter.display', () => {
    check('display', (r) => {
      const min = d(r[0]);
      const unit = r[2] as string | null;
      const ing = ingredient('x', {
        amount: min === null ? null : amount(min, d(r[1])),
        unit: unit === null ? null : isMeasureUnit(unit) ? unit : null,
        unitText: r[3] as string | null,
        name: r[4] as string,
        note: r[5] as string | null,
      });
      let got: ReturnType<typeof IngredientFormatter.display> | null;
      try {
        got = IngredientFormatter.display(ing, d(r[6])!, r[7] as UnitSystem);
      } catch {
        got = null;
      }
      const want = r[8];
      if (want === '!') return got === null ? null : `${JSON.stringify(r)}: Kotlin threw`;
      if (got === null) return `${JSON.stringify(r)}: TS threw`;
      const w = want as string[];
      const ok = got.amountText === w[0] && got.rest === w[1] && displayFull(got) === w[2];
      return ok ? null : `${JSON.stringify(r)}: TS [${got.amountText}, ${got.rest}, ${displayFull(got)}]`;
    });
  });
});
