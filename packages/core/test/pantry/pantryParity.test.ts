// Part twin of coquina_flutter test/domain/pantry/pantry_parity_test.dart: the parts that need only name matching,
// marks, canMake and SpiceStarter. PantryMatcher, PantryDraw, probablyLow and drains come with their port.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { pantryItem, pantryItemToString, recipe, type PantryCategory, type PantryItem, type PantryLevel } from '../../src/model/models';
import { IngredientParser } from '../../src/parse/parsing';
import { MarkingPantryIndex, PantryLogic, rackExtras, rackToString, SpiceStarter } from '../../src/pantry/logic';
import { PantryNames } from '../../src/pantry/names';

const path = process.env.PANTRY_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'pantry', 'pantry_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const input = data['input'] as Record<string, unknown>;
const strs = (v: unknown): string[] => (v as unknown[]).map((e) => String(e));
const b = (x: boolean): string => (x ? '1' : '0');

const pantries: PantryItem[][] = (input['pantries'] as Record<string, unknown>[][]).map((p) =>
  p.map((o) =>
    pantryItem(o['id'] as string, o['name'] as string, {
      category: o['category'] as PantryCategory,
      level: o['level'] as PantryLevel,
      usesSinceRestock: o['uses'] as number,
      ...(o['fraction'] === null || o['fraction'] === undefined ? {} : { fraction: Number(o['fraction']) }),
    }),
  ),
);

function report(what: string, bad: string[], total: number): void {
  expect(total).toBeGreaterThan(0);
  expect(bad.slice(0, 20), `${what}: ${bad.length} of ${total} differ from Kotlin`).toEqual([]);
}

describe('pantry parity with Kotlin (names, marks, canMake, starter)', () => {
  test('names: isAssumed, nameOf, starterId, categoryOf', () => {
    const bad: string[] = [];
    const rows = data['names'] as unknown[][];
    for (const r of rows) {
      const s = r[0] as string;
      const n = PantryNames.nameOf(s);
      const got = [PantryNames.isAssumed(s) ? 1 : 0, n.words.join(' '), [...n.compounds].sort((x, y) => x - y).join(','), SpiceStarter.starterId(s), SpiceStarter.legacyCategoryOf(s)];
      const want = [r[1], r[2], (r[3] as unknown[]).join(','), r[5], r[6]];
      for (let i = 0; i < got.length; i++) if (got[i] !== want[i]) bad.push(`${JSON.stringify(s)} field ${i}: TS ${JSON.stringify(got[i])}, Kotlin ${JSON.stringify(want[i])}`);
    }
    report('names', bad, rows.length);
  });

  test('matches, every pair', () => {
    const pantryNames = strs(data['pantryNames']);
    const ingNames = strs(data['ingredientNames']);
    const matrix = strs(data['matches']);
    expect(matrix.length).toBe(pantryNames.length);
    const bad: string[] = [];
    for (let p = 0; p < pantryNames.length; p++) {
      for (let i = 0; i < ingNames.length; i++) {
        if (b(PantryNames.matches(pantryNames[p]!, ingNames[i]!)) !== matrix[p]![i]) {
          bad.push(`${JSON.stringify(pantryNames[p])} vs ${JSON.stringify(ingNames[i])}: Kotlin ${matrix[p]![i]}`);
        }
      }
    }
    report('matches', bad, pantryNames.length * ingNames.length);
  });

  test('marks and matching per pantry', () => {
    const ingNames = strs(data['ingredientNames']);
    const rowsByPantry = data['pantryRows'] as Record<string, unknown>[];
    const bad: string[] = [];
    let total = 0;
    pantries.forEach((pantry, k) => {
      const index = new MarkingPantryIndex(pantry);
      const rows = rowsByPantry[k]!['rows'] as unknown[][];
      ingNames.forEach((n, i) => {
        total++;
        const got = [index.mark(n), index.matching(n).map((x) => String(pantry.indexOf(x)))];
        const want = [rows[i]![0], strs(rows[i]![1])];
        if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`pantry ${k} ${JSON.stringify(n)}: TS ${JSON.stringify(got)}, Kotlin ${JSON.stringify(want)}`);
      });
      if (index.comparisons !== rowsByPantry[k]!['comparisons']) bad.push(`pantry ${k} comparisons: TS ${index.comparisons}, Kotlin ${rowsByPantry[k]!['comparisons']}`);
      const toStrings = rowsByPantry[k]!['toStrings'];
      if (JSON.stringify(pantry.map(pantryItemToString)) !== JSON.stringify(toStrings)) bad.push(`pantry ${k} toStrings`);
    });
    report('pantryRows', bad, total);
  });

  test('canMake', () => {
    const specs = input['canMake'] as Record<string, unknown>[];
    const rows = data['canMake'] as unknown[];
    const bad: string[] = [];
    specs.forEach((spec, k) => {
      const recipes = (spec['recipes'] as unknown[]).map((lines, j) =>
        recipe(`r${j}`, `R${j}`, { ingredients: strs(lines).map((l) => IngredientParser.parse(l)) }),
      );
      const got = PantryLogic.canMake(recipes, pantries[spec['pantry'] as number]!, spec['allow'] as number).map((r) => r.id);
      if (JSON.stringify(got) !== JSON.stringify(rows[k])) bad.push(`canMake ${k}`);
    });
    report('canMake', bad, specs.length);
  });

  test('starter lists, variants and toPantryItems', () => {
    expect(SpiceStarter.rackSections.map(rackToString)).toEqual(strs(data['rack']));
    expect(SpiceStarter.rackSections.map(rackExtras)).toEqual(data['extras']);
    expect(SpiceStarter.allNames()).toEqual(strs(data['allNames']));
    expect([...SpiceStarter.preselected]).toEqual(strs(data['preselected']));
    for (const v of data['variants'] as unknown[][]) expect([...SpiceStarter.variantsOf(v[0] as string)], JSON.stringify(v[0])).toEqual(strs(v[1]));
    const names = (data['names'] as unknown[][]).slice(0, 400).map((r) => r[0] as string);
    // The categories are not compared: since 2026-12-01 (Todd: "put things in the right category") the guesser puts fresh
    // peppers in Produce and "dried basil" in Herbs where Kotlin said Spices. Everything else about each item still is.
    const noCategory = (x: string): string => x.replace(/category=[A-Z]+, /, '');
    expect(SpiceStarter.toPantryItems(names, 77).map(pantryItemToString).map(noCategory)).toEqual(strs(data['toPantryItems']).map(noCategory));
  });
});
