// Clean up pantry (Todd 2026-12-02: "can you clean up my pantry and split out brand into the field"): brands and sizes
// out of names, the right shelf, the same thing listed twice merged, one preview with ticks, idempotent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { splitProduct } from '../../src/grocery/barcode';
import { pantryItem, type PantryItem } from '../../src/model/models';
import { brandMatchKey, isGenericRemainder, KNOWN_BRANDS, knownBrandNamed, splitBrandFromName } from '../../src/pantry/brand';
import {
  applyPantryCleanUp,
  cleanedPantryItem,
  pantryCleanUpCount,
  pantryCleanUpEditKey,
  pantryCleanUpMergeKey,
  pantryCleanUpWrites,
  PantryCleanUpWords,
  planPantryCleanUp,
  undoPantryCleanUp,
} from '../../src/pantry/pantryCleanUp';
import { nodeSql } from '../data/nodeSql';

type Case = [[string, string | null, string | null], { name: string; brand: string | null; quantity: string | null } | null];
const CASES = JSON.parse(readFileSync(join(__dirname, 'pantryCleanUp.cases.json'), 'utf8')) as { names: Case[] };

const fresh = () => DataContainer.inMemory(nodeSql(), nodeSql());

describe('the brand in the name', () => {
  test('every shared case (also checked by the website)', () => {
    for (const [[name, brand, quantity], want] of CASES.names) {
      expect([name, brand, quantity, splitBrandFromName(name, brand, quantity)]).toEqual([name, brand, quantity, want]);
    }
  });

  test('running the split on its own result changes nothing', () => {
    for (const [, want] of CASES.names) {
      if (want === null) continue;
      expect([want, splitBrandFromName(want.name, want.brand, want.quantity)]).toEqual([want, null]);
    }
  });

  test('never an empty name; only known brands', () => {
    for (const b of KNOWN_BRANDS) {
      const s = splitBrandFromName(b, null, null);
      expect([b, s === null || s.name.trim() !== '']).toEqual([b, true]);
    }
    expect(splitBrandFromName('Hacendado Tomate Frito', null, null)).toBeNull();
    expect(splitBrandFromName('Organic Spinach', null, null)).toBeNull();
  });

  test('V8 Original: the generic-word rule is the scanner\'s', () => {
    expect(isGenericRemainder('Original')).toBe(true);
    expect(splitProduct('V8 Original', 'V8')).toEqual({ name: 'V8 Original', brand: 'V8' });
    expect(splitBrandFromName('V8 Original', 'V8', null)).toBeNull();
  });

  test('brands meet whatever the spelling; the list\'s spelling is kept', () => {
    expect(brandMatchKey("Lawry's")).toBe(brandMatchKey('LAWRYS'));
    expect(brandMatchKey('Arm & Hammer')).toBe(brandMatchKey('arm and hammer'));
    expect(brandMatchKey('Jell-O')).toBe(brandMatchKey('Jello'));
    expect(knownBrandNamed('penzey’s')).toBe('Penzeys');
    expect(knownBrandNamed('kirkland signature')).toBe('Kirkland Signature');
    expect(knownBrandNamed('Hacendado')).toBeNull();
  });

  test('the brands Todd named are all known', () => {
    for (const b of [
      'McCormick', "Lawry's", 'Kirkland Signature', 'Great Value', "Hunt's", "Bush's", 'Swanson', 'King Arthur', 'Morton',
      'Simply Organic', 'Spice Islands', 'Badia', 'Frontier', 'Penzeys', 'Goya', 'Kraft', 'Heinz', 'Del Monte', "Campbell's",
      'Progresso', 'Kroger', 'Private Selection', "Member's Mark", '365', 'Whole Foods', "Trader Joe's", "Bob's Red Mill",
      'Gold Medal', 'Domino', 'C&H', 'Argo', 'Clabber Girl', 'Arm & Hammer',
    ]) expect([b, knownBrandNamed(b)]).toEqual([b, b]);
  });
});

const item = (id: string, name: string, f: Partial<Omit<PantryItem, 'id' | 'name'>> = {}): PantryItem => pantryItem(id, name, { updatedAt: 1, ...f });

describe('the right shelf', () => {
  test('"McCormick Montreal Chicken Seasoning" in Fridge goes to Spices, named "Montreal Chicken Seasoning"', () => {
    const e = cleanedPantryItem(item('1', 'McCormick Montreal Chicken Seasoning', { category: 'FRIDGE' }))!;
    expect(e).toMatchObject({ name: 'Montreal Chicken Seasoning', brand: 'McCormick', category: 'SPICES' });
  });

  test('a shelf picked by hand stays', () => {
    // Nothing guesses Baking for cumin: the person put it there.
    expect(cleanedPantryItem(item('1', 'McCormick Ground Cumin', { category: 'BAKING' }))).toMatchObject({ name: 'Ground Cumin', category: 'BAKING' });
    expect(cleanedPantryItem(item('2', 'Ground Cumin', { category: 'BAKING' }))).toBeNull();
    // Not plainly a seasoning: a hand-picked Fridge stays.
    expect(cleanedPantryItem(item('3', 'Great Value Tortillas', { category: 'FRIDGE' }))).toMatchObject({ name: 'Tortillas', category: 'FRIDGE' });
  });

  test('a seasoning on a cold or fresh shelf goes to the rack', () => {
    expect(cleanedPantryItem(item('1', 'Ground Cumin', { category: 'FREEZER' }))).toMatchObject({ category: 'SPICES' });
    expect(cleanedPantryItem(item('2', 'Montreal Chicken Seasoning', { category: 'FRIDGE', brand: 'McCormick' }))).toMatchObject({ category: 'SPICES' });
  });

  test('the brand says what the jar is: "McCormick Garlic" stays in Spices', () => {
    const e = cleanedPantryItem(item('1', 'McCormick Garlic', { category: 'SPICES' }))!;
    expect(e).toMatchObject({ name: 'Garlic', brand: 'McCormick', category: 'SPICES' });
    expect(cleanedPantryItem(e)).toBeNull();
  });

  test('an item already right is left alone', () => {
    expect(cleanedPantryItem(item('1', 'Ground Cumin', { category: 'SPICES', brand: 'McCormick' }))).toBeNull();
  });

  test('the shelf follows the cleaned-up name', () => {
    // The old guess put the branded name on the shelf its brand word suggested; the cleaned name goes to Spices.
    const e = cleanedPantryItem(item('1', 'Kirkland Signature Pepper', { category: 'OTHER' }));
    expect(e).toMatchObject({ name: 'Pepper', brand: 'Kirkland Signature', category: 'SPICES' });
  });
});

describe('the plan', () => {
  const pantry = (): PantryItem[] => [
    item('a', 'McCormick Ground Cumin', { category: 'SPICES', fraction: 1.0 }),
    item('b', 'Ground cumin', { category: 'SPICES', level: 'LOW', fraction: 0.2 }),
    item('c', 'McCormick Montreal Chicken Seasoning', { category: 'FRIDGE' }),
    item('d', "Hunt's Diced Tomatoes 14.5 oz", { category: 'PANTRY', count: 2, level: 'FULL' }),
    item('e', 'Salt', { category: 'BASICS' }),
  ];

  test('edits A-Z, then the merges of the pantry as it would be', () => {
    const plan = planPantryCleanUp(pantry());
    expect(plan.edits.map((e) => PantryCleanUpWords.editLine(e))).toEqual([
      "Hunt's Diced Tomatoes 14.5 oz → Diced Tomatoes",
      'McCormick Ground Cumin → Ground Cumin',
      'McCormick Montreal Chicken Seasoning → Montreal Chicken Seasoning',
    ]);
    expect(plan.edits.map((e) => PantryCleanUpWords.editDetail(e))).toEqual([
      "Brand: Hunt's · Size: 14.5 oz",
      'Brand: McCormick',
      'Brand: McCormick · Fridge → Spices',
    ]);
    expect(plan.merges.map(PantryCleanUpWords.mergeLine)).toEqual(['Ground Cumin ×2 → one item with 2 containers']);
    expect(pantryCleanUpCount(plan, new Set())).toBe(4);
  });

  test('unticking a rename drops the merge it made; unticking a merge keeps the rename', () => {
    const plan = planPantryCleanUp(pantry());
    const cumin = plan.edits.find((e) => e.before.id === 'a')!;
    const off = new Set([pantryCleanUpEditKey(cumin)]);
    expect(planPantryCleanUp(pantry(), off).merges).toEqual([]);
    const merge = plan.merges[0]!;
    const writes = pantryCleanUpWrites(plan, new Set([pantryCleanUpMergeKey(merge)]));
    expect(writes.map((w) => [w.before.id, w.after?.name ?? null])).toEqual([
      ['d', 'Diced Tomatoes'],
      ['a', 'Ground Cumin'],
      ['c', 'Montreal Chicken Seasoning'],
    ]);
  });

  test('an edited row that is then merged keeps its original as "before"', () => {
    const plan = planPantryCleanUp(pantry());
    const writes = pantryCleanUpWrites(plan, new Set());
    const a = writes.find((w) => w.before.id === 'a')!;
    const b = writes.find((w) => w.before.id === 'b')!;
    expect(a.before.name).toBe('McCormick Ground Cumin');
    expect([a.after, b.after].filter((x) => x === null)).toHaveLength(1);
    const kept = (a.after ?? b.after)!;
    expect(kept).toMatchObject({ brand: 'McCormick', category: 'SPICES' });
    expect(kept.containers).toEqual([1.0, 0.2]);
  });

  test('an empty or tidy pantry has nothing to do', () => {
    expect(planPantryCleanUp([])).toEqual({ edits: [], merges: [] });
    expect(planPantryCleanUp([item('1', 'Ground Cumin', { category: 'SPICES', brand: 'McCormick' })])).toEqual({ edits: [], merges: [] });
  });
});

describe('on the phone', () => {
  const seed = (data: DataContainer): void =>
    data.pantry.upsert([
      pantryItem('a', 'McCormick Ground Cumin', { category: 'SPICES' }),
      pantryItem('b', 'Ground cumin', { category: 'SPICES', level: 'LOW', fraction: 0.2 }),
      pantryItem('c', 'McCormick Montreal Chicken Seasoning', { category: 'FRIDGE' }),
      pantryItem('d', "Lawry's Seasoned Salt 8 oz", { category: 'SPICES', note: 'top shelf' }),
      pantryItem('e', 'Pepper', { category: 'SPICES' }),
      pantryItem('f', 'V8 Original', { category: 'FRIDGE', brand: 'V8' }),
    ]);

  test('applies through the pantry, syncs every changed field, and the second run changes nothing', () => {
    const data = fresh();
    seed(data);
    const r = data.tidy.cleanUpPantry(planPantryCleanUp(data.pantry.all()), new Set());
    expect(r).toMatchObject({ edited: 3, merged: 1, stale: false });
    expect(r.batchId).not.toBeNull();
    const now = data.pantry.all();
    expect(now.map((p) => [p.name, p.brand, p.quantity, p.category, p.note]).sort()).toEqual(
      [
        ['Ground Cumin', 'McCormick', null, 'SPICES', null],
        ['Montreal Chicken Seasoning', 'McCormick', null, 'SPICES', null],
        ['Seasoned Salt', "Lawry's", '8 oz', 'SPICES', 'top shelf'],
        ['Pepper', null, null, 'SPICES', null],
        ['V8 Original', 'V8', null, 'FRIDGE', null],
      ].sort(),
    );
    // Idempotent: nothing left to do.
    expect(planPantryCleanUp(now)).toEqual({ edits: [], merges: [] });
    expect(data.tidy.cleanUpPantry(planPantryCleanUp(now), new Set())).toMatchObject({ edited: 0, merged: 0, batchId: null });
  });

  test('the writes go through the sync outbox (per-field stamps)', () => {
    const data = fresh();
    data.pantry.upsert([pantryItem('a', 'McCormick Ground Cumin', { category: 'SPICES' })]);
    const before = data.pantry.all()[0]!;
    const writes: PantryItem[] = [];
    const spy = { all: () => data.pantry.all(), upsert: (l: readonly PantryItem[]) => { writes.push(...l); data.pantry.upsert(l); }, delete: (id: string) => data.pantry.delete(id) };
    applyPantryCleanUp(spy, planPantryCleanUp([before]), new Set());
    expect(writes.map((p) => [p.id, p.name, p.brand])).toEqual([['a', 'Ground Cumin', 'McCormick']]);
  });

  test('Undo (Tidy\'s batch) puts every row back', () => {
    const data = fresh();
    seed(data);
    const before = data.pantry.all().map((p) => [p.id, p.name, p.brand, p.category] as const).sort();
    const r = data.tidy.cleanUpPantry(planPantryCleanUp(data.pantry.all()), new Set());
    data.tidy.undo(r.batchId!);
    expect(data.pantry.all().map((p) => [p.id, p.name, p.brand, p.category] as const).sort()).toEqual(before);
  });

  test('the family pantry: the same apply, and its own Undo', () => {
    const data = fresh();
    seed(data);
    const r = applyPantryCleanUp(data.pantry, planPantryCleanUp(data.pantry.all()), new Set());
    expect(undoPantryCleanUp(data.pantry, r.changes)).toBe(r.changes.length);
    expect(data.pantry.all().map((p) => p.name).sort()).toEqual(
      ['Ground cumin', "Lawry's Seasoned Salt 8 oz", 'McCormick Ground Cumin', 'McCormick Montreal Chicken Seasoning', 'Pepper', 'V8 Original'],
    );
  });

  test('a row that changed since the preview: nothing is written', () => {
    const data = fresh();
    seed(data);
    const plan = planPantryCleanUp(data.pantry.all());
    const c = data.pantry.all().find((p) => p.id === 'c')!;
    data.pantry.upsert([{ ...c, note: 'changed on another phone' }]);
    const r = data.tidy.cleanUpPantry(plan, new Set());
    expect(r.stale).toBe(true);
    expect(data.pantry.all().find((p) => p.id === 'a')!.name).toBe('McCormick Ground Cumin');
  });

  test('unticked changes are not written', () => {
    const data = fresh();
    seed(data);
    const plan = planPantryCleanUp(data.pantry.all());
    const off = new Set(plan.edits.filter((e) => e.before.id !== 'd').map(pantryCleanUpEditKey));
    data.tidy.cleanUpPantry(planPantryCleanUp(data.pantry.all(), off), off);
    expect(data.pantry.all().map((p) => p.name).sort()).toEqual(
      ['Ground cumin', 'McCormick Ground Cumin', 'McCormick Montreal Chicken Seasoning', 'Pepper', 'Seasoned Salt', 'V8 Original'],
    );
  });
});
