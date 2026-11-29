// Second part of the twin of coquina_flutter test/domain/pantry/pantry_parity_test.dart: the parts that need only name matching,
// marks, canMake and SpiceStarter. PantryMatcher, PantryDraw, probablyLow and drains come with their port.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { pantryItem, pantryItemToString, recipe, type PantryCategory, type PantryItem, type PantryLevel } from '../../src/model/models';
import { DEFAULT_RATES, PantryDraw, PantryMatcher, ratesToString, useDrained, useNowOut, type PantryDrawRates } from '../../src/pantry/draw';
import { amount, type MeasureUnit } from '../../src/model/units';
import { kotlinDoubleToString } from '../../src/kotlin/numbers';
import { ingredient } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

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


// ------------------------------------------------------------------------------------------------ PantryMatcher / PantryDraw


const dd = (v: number | null): string | null => (v === null ? null : kotlinDoubleToString(v));
const items: PantryItem[] = (input['items'] as unknown[][]).map((a) =>
  pantryItem((a[0] as string).toLowerCase(), a[0] as string, { category: a[1] as PantryCategory }),
);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const hand = (input['hand'] as unknown[][]).map((a) =>
  ingredient(a[0] as string, {
    amount: a[1] === null ? null : amount(num(a[1])!, num(a[2])),
    unit: (a[3] as MeasureUnit | null) ?? null,
    unitText: (a[4] as string | null) ?? null,
    name: a[5] as string,
  }),
);
const factors = (input['factors'] as unknown[]).map((f) => num(f)!);
const useToString = (u: { before: PantryItem; after: PantryItem }): string =>
  `PantryUse(before=${pantryItemToString(u.before)}, after=${pantryItemToString(u.after)})`;
const rates = (name: string | null): PantryDrawRates => {
  switch (name) {
    case null:
      return DEFAULT_RATES;
    case 'fast':
      return { ...DEFAULT_RATES, spicePerTsp: 0.2, staplePerTsp: 0.05 };
    case 'cats':
      return { ...DEFAULT_RATES, drainedCategories: new Set<PantryCategory>(['FRIDGE', 'BAKING']) };
    case 'cap':
      return { ...DEFAULT_RATES, capPerMake: 0.9, minKnown: 0.0, minUnknown: 0.5 };
    default:
      throw new Error(name);
  }
};

describe('pantry parity with Kotlin (matcher and draw-down)', () => {
  test('names: PantryMatcher.tokens and drains', () => {
    const bad: string[] = [];
    const rows = data['names'] as unknown[][];
    for (const r of rows) {
      const s = r[0] as string;
      const got = [PantryMatcher.tokens(s).join(' '), b(PantryDraw.drains(pantryItem('x', s))), b(PantryDraw.drains(pantryItem('x', s, { category: 'PANTRY' })))];
      const want = [r[4], String(r[7]), String(r[8])];
      for (let i = 0; i < got.length; i++) if (got[i] !== want[i]) bad.push(`${JSON.stringify(s)} field ${i}: TS ${got[i]}, Kotlin ${want[i]}`);
    }
    report('names (matcher)', bad, rows.length);
  });

  test('PantryMatcher.score, every pair', () => {
    const pantryNames = strs(data['pantryNames']);
    const ingNames = strs(data['ingredientNames']);
    const want = new Map<number, number>((data['scores'] as number[][]).map((s) => [s[0]! * ingNames.length + s[1]!, s[2]!]));
    const bad: string[] = [];
    for (let p = 0; p < pantryNames.length; p++) {
      for (let i = 0; i < ingNames.length; i++) {
        const got = PantryMatcher.score(pantryNames[p]!, ingNames[i]!);
        const w = want.get(p * ingNames.length + i) ?? null;
        if (got !== w) bad.push(`${JSON.stringify(pantryNames[p])} vs ${JSON.stringify(ingNames[i])}: TS ${got}, Kotlin ${w}`);
      }
    }
    report('scores', bad, pantryNames.length * ingNames.length);
  });

  test('bestFor, itemsFor, probablyLow, drains per pantry', () => {
    const ingNames = strs(data['ingredientNames']);
    const all = data['pantryRows'] as Record<string, unknown>[];
    const bad: string[] = [];
    pantries.forEach((pantry, k) => {
      const rows = all[k]!['rows'] as unknown[][];
      const idx = (x: PantryItem | null): string | null => (x === null ? null : String(pantry.indexOf(x)));
      ingNames.forEach((n, i) => {
        const got = [idx(PantryMatcher.bestFor(n, pantry)), PantryMatcher.itemsFor(n, pantry).map((x) => idx(x))];
        const want = [rows[i]![2] === null ? null : String(rows[i]![2]), strs(rows[i]![3])];
        if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`pantry ${k} ${JSON.stringify(n)}: TS ${JSON.stringify(got)}, Kotlin ${JSON.stringify(want)}`);
      });
      if (JSON.stringify(PantryDraw.probablyLow(pantry).map((x) => idx(x))) !== JSON.stringify(strs(all[k]!['probablyLow']))) bad.push(`pantry ${k} probablyLow`);
      if (pantry.map((it) => b(PantryDraw.drains(it))).join('') !== all[k]!['drains']) bad.push(`pantry ${k} drains`);
    });
    report('pantryRows (matcher)', bad, pantries.length * ingNames.length);
  });

  test('teaspoons, amountFor, isFreshFor', () => {
    const ings = [...strs(input['lines']).map((l) => IngredientParser.parse(l)), ...hand];
    const rows = data['amounts'] as unknown[];
    expect(rows.length).toBe(ings.length);
    const bad: string[] = [];
    ings.forEach((ing, k) => {
      const got = JSON.stringify([
        dd(PantryDraw.teaspoons(ing, 1.0, DEFAULT_RATES)),
        items.map((it) => dd(PantryDraw.amountFor(it, ing))),
        items.map((it) => b(PantryDraw.isFreshFor(it, ing))).join(''),
      ]);
      if (got !== JSON.stringify(rows[k])) bad.push(`${ing.raw}: TS ${got}, Kotlin ${JSON.stringify(rows[k])}`);
    });
    report('amounts', bad, rows.length);
  });

  test('teaspoons and amountFor with odd factors', () => {
    const rows = data['handFactors'] as unknown[];
    const bad: string[] = [];
    hand.forEach((ing, k) => {
      const got = JSON.stringify(factors.map((f) => [dd(PantryDraw.teaspoons(ing, f, DEFAULT_RATES)), ...items.map((it) => dd(PantryDraw.amountFor(it, ing, f)))]));
      if (got !== JSON.stringify(rows[k])) bad.push(`${ing.raw}: TS ${got}, Kotlin ${JSON.stringify(rows[k])}`);
    });
    report('handFactors', bad, rows.length);
  });

  test('rates toString', () => {
    expect([null, 'fast', 'cats', 'cap'].map((r) => ratesToString(rates(r)))).toEqual(strs(data['rates']));
  });

  test('draw and drawDown', () => {
    const specs = input['draws'] as Record<string, unknown>[];
    const rows = data['draws'] as unknown[];
    expect(rows.length).toBe(specs.length);
    const bad: string[] = [];
    specs.forEach((s, k) => {
      const lines = strs(s['lines']);
      if (lines.some((l) => IngredientParser.changedFromKotlin(l))) return;
      const r = recipe('r', 'R', { ingredients: lines.map((l) => IngredientParser.parse(l)) });
      const pantry = pantries[s['pantry'] as number]!;
      const f = num(s['factor'])!;
      const uses = PantryDraw.draw(r, pantry, 1700000000123, f, rates((s['rates'] as string | null) ?? null));
      const got = JSON.stringify({
        uses: uses.map(useToString),
        flags: uses.map((it) => b(useDrained(it)) + b(useNowOut(it))).join(''),
        drawDown: PantryDraw.drawDown(r, pantry, 42, f).map(pantryItemToString),
      });
      if (got !== JSON.stringify(rows[k])) bad.push(`draw ${k}: TS ${got}\nKotlin ${JSON.stringify(rows[k])}`);
    });
    report('draws', bad, rows.length);
  });
});