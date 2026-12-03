// Twin of coquina_flutter test/domain/grocery/grocery_parity_test.dart (MeijerSearch comes with its own port).
// grocery_parity.json was recorded from the compiled Kotlin.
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
import { AisleCategorizer, GroceryLists, GroceryMerger } from '../../src/grocery/merger';
import {
  groceryItemFromJson,
  groceryItemToString,
  pantryItem,
  recipe,
  type GroceryItem,
  type PantryLevel,
} from '../../src/model/models';
import { ingredient } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

const path = process.env.GROCERY_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'grocery', 'grocery_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, unknown>[]>;

const isError = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v) && 'error' in v;
const guard = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    return { error: String(e) };
  }
};
const deepEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const items = (v: unknown): GroceryItem[] => (v as unknown[]).map(groceryItemFromJson);
const strs = (xs: readonly GroceryItem[]): string[] => xs.map(groceryItemToString);
const noIds = (xs: readonly GroceryItem[]): string[] => xs.map((it) => groceryItemToString({ ...it, id: '' }));

function checkField(key: string, field: string, actual: (row: Record<string, unknown>) => unknown): void {
  const rows = data[key]!;
  expect(rows.length).toBeGreaterThan(0);
  const bad: string[] = [];
  for (const row of rows) {
    const expected = row[field];
    const got = guard(() => actual(row));
    if (isError(expected) ? isError(got) : !isError(got) && deepEq(expected, got)) continue;
    const input = { ...row };
    delete input[field];
    bad.push(`${key}.${field}(${JSON.stringify(input).slice(0, 400)}): Kotlin ${JSON.stringify(expected)}, TS ${JSON.stringify(got)}`);
  }
  expect(bad.slice(0, 25), `${key}.${field}: ${bad.length} of ${rows.length} differ from Kotlin`).toEqual([]);
}

const s = (row: Record<string, unknown>): string => row['s'] as string;

describe('grocery parity with Kotlin', () => {
  test('GroceryMerger.keyOf and singular', () => {
    checkField('strings', 'keyOf', (r) => GroceryMerger.keyOf(s(r)));
    checkField('strings', 'singular', (r) => GroceryMerger.singular(s(r)));
  });

  test('AisleCategorizer.categorize', () => {
    checkField('strings', 'categorize', (r) => AisleCategorizer.categorize(s(r)));
  });

  test('fromRecipe of a bare name (display name, key, aisle, water skipped)', () => {
    checkField('strings', 'fromName', (r) => {
      const rec = recipe('R', 'R', { ingredients: [ingredient(s(r), { name: s(r) })] });
      return GroceryLists.fromRecipe(rec).map((it) =>
        it.amount === null && it.unit === null && it.unitText === null && it.fromRecipes.length === 1
          ? [it.name, it.key, it.category]
          : `unexpected item ${groceryItemToString(it)}`,
      );
    });
  });

  test('fromRecipe of parsed lines', () => {
    checkField('recipes', 'items', (r) => {
      const ings = (r['lines'] as string[]).map((l) => IngredientParser.parse(l));
      const title = r['title'] as string;
      return noIds(GroceryLists.fromRecipe(recipe(title, title, { ingredients: ings }), r['factor'] as number, r['source'] as string | null));
    });
  });

  test('merge (Todd 1.0.20: a checked incoming row is added as it is)', () => {
    let deviations = 0;
    checkField('merges', 'merged', (r) => {
      const existing = items(r['existing']);
      const incoming = items(r['incoming']);
      const got = strs(GroceryLists.merge(existing, incoming));
      if (deepEq(got, r['merged'])) return got;
      const bought = incoming.filter((it) => it.checked);
      if (bought.length === 0) return got;
      const rest = [...got];
      for (const b of strs(bought)) {
        const i = rest.indexOf(b);
        if (i < 0) return got;
        rest.splice(i, 1);
      }
      const without = strs(GroceryLists.merge(existing, incoming.filter((it) => !it.checked)));
      if (!deepEq(rest, without)) return got;
      deviations++;
      return r['merged'];
    });
    if (process.env.GROCERY_PARITY_FILE === undefined) expect(deviations).toBe(3);
  });

  test('display', () => {
    checkField('displays', 'us', (r) => GroceryLists.display(groceryItemFromJson(r['item'])));
    checkField('displays', 'metric', (r) => GroceryLists.display(groceryItemFromJson(r['item']), 'METRIC'));
  });

  test('shareText', () => {
    checkField('shares', 'us', (r) => GroceryLists.shareText(items(r['items'])));
    checkField('shares', 'metric', (r) => GroceryLists.shareText(items(r['items']), 'METRIC'));
  });

  test('skipPantry', () => {
    const pantry = (r: Record<string, unknown>) =>
      (r['pantry'] as Record<string, unknown>[]).map((p) => pantryItem(p['id'] as string, p['name'] as string, { level: p['level'] as PantryLevel }));
    checkField('skips', 'toBuy', (r) => strs(GroceryLists.skipPantry(items(r['items']), pantry(r))[0]));
    checkField('skips', 'skipped', (r) => strs(GroceryLists.skipPantry(items(r['items']), pantry(r))[1]));
  });
});
