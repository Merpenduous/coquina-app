// Twins of coquina_flutter test/features/pantry/can_make_test.dart (missingLine, the ready / almost split),
// test/features/library/fable_pass_test.dart (pantryDuplicateOf) and the PantryController behaviour its screen tests
// lean on: grouping, search, probably low, edit with the package size, the latest-wins "You can make".
import { describe, expect, test } from 'vitest';
import { ingredient } from '../../src/model/units';
import { barsFraction, levelOfFraction, pantryBars, pantryItem, recipe, type PantryLevel } from '../../src/model/models';
import { PantryPackage } from '../../src/pantry/package';
import {
  CanMakeRunner,
  editedPantryItem,
  missingGroceryItems,
  missingLine,
  newPantryItem,
  PANTRY_AMOUNTS,
  pantryAmountLabel,
  pantryBarsGlyphs,
  pantryGroceryItem,
  pantryView,
  proposedCategoryMoves,
  FixCategoriesWords,
  WhatCanIMakeRunner,
} from '../../src/pantry/pantryScreen';
import { SpiceStarter } from '../../src/pantry/logic';
import { pantryDuplicateOf } from '../../src/grocery/groceryList';

test('the missing line reads naturally', () => {
  expect(missingLine(['Butter'])).toBe('Need butter');
  expect(missingLine(['Cumin', 'Lime'])).toBe('Need cumin and lime');
  expect(missingLine(['a', 'b', 'c'])).toBe('Need a, b and c');
  expect(missingLine([])).toBe('');
});

test('pantryDuplicateOf: same thing in the same category, fresh kept apart, the edited item ignored', () => {
  const p = [pantryItem('a', 'Ginger', { category: 'SPICES' }), pantryItem('b', 'Smoked paprika', { category: 'SPICES' })];
  expect(pantryDuplicateOf(p, 'ginger', 'SPICES')?.id).toBe('a');
  expect(pantryDuplicateOf(p, 'Ginger', 'PRODUCE')).toBeNull();
  expect(pantryDuplicateOf(p, 'Paprika (smoked)', 'SPICES')?.id).toBe('b');
  expect(pantryDuplicateOf(p, 'Sweet paprika', 'SPICES')).toBeNull();
  expect(pantryDuplicateOf(p, 'Ginger', 'SPICES', 'a')).toBeNull();
  expect(pantryDuplicateOf(p, '  ', 'SPICES')).toBeNull();
});

describe('pantryView', () => {
  const pantry = [
    pantryItem('1', 'paprika', { category: 'SPICES' }),
    pantryItem('2', 'Basil', { category: 'HERBS' }),
    pantryItem('3', 'Cumin', { category: 'SPICES' }),
    pantryItem('4', 'Eggs', { category: 'FRIDGE', usesSinceRestock: 4 }),
    pantryItem('5', 'Milk', { category: 'FRIDGE', level: 'LOW', usesSinceRestock: 5 }),
  ];
  test('groups in category order, each sorted by lower-cased name', () => {
    const v = pantryView(pantry, '');
    expect(v.groups.map(([c, l]) => [c, l.map((p) => p.name)])).toEqual([
      ['HERBS', ['Basil']],
      ['SPICES', ['Cumin', 'paprika']],
      ['FRIDGE', ['Eggs', 'Milk']],
    ]);
    expect(v.isEmpty).toBe(false);
  });
  test('search filters by a lower-cased contains, trimmed', () => {
    expect(pantryView(pantry, '  PAP ').groups).toEqual([['SPICES', [pantry[0]]]]);
    expect(pantryView(pantry, 'zzz').groups).toEqual([]);
  });
  test('probably low: used 3+ times since restock and still 2-3 bars', () => {
    expect(pantryView(pantry, '').probablyLow.map((p) => p.name)).toEqual(['Eggs']);
  });
  test('empty', () => expect(pantryView([], '').isEmpty).toBe(true));
});

describe('add and edit', () => {
  test('a new item: trimmed, package first in the note; blank is nothing', () => {
    const it = newPantryItem('  Rice ', 'PANTRY', 3, PantryPackage.typed('2 lb'));
    expect(it).toMatchObject({ name: 'Rice', category: 'PANTRY', level: 'HALF', fraction: 0.6 });
    expect(it!.note).toBe(PantryPackage.typed('2 lb')!.label);
    expect(newPantryItem('  ', 'OTHER', 5, null)).toBeNull();
  });
  test('rename / move keeps level, note and use count; nothing changed is null', () => {
    const cur = pantryItem('x', 'Flour', { category: 'OTHER', level: 'LOW', note: 'top shelf', usesSinceRestock: 2 });
    expect(editedPantryItem(cur, 'Flour ', 'OTHER', null)).toBeNull();
    const e = editedPantryItem(cur, 'Bread flour', 'BAKING', null)!;
    expect(e).toMatchObject({ id: 'x', name: 'Bread flour', category: 'BAKING', level: 'LOW', note: 'top shelf', usesSinceRestock: 2 });
  });
  test('the package size goes in, changes and comes out of the note; the rest of the note stays', () => {
    const cur = pantryItem('x', 'Flour', { note: 'top shelf' });
    const kg = PantryPackage.typed('1 kg')!;
    const withPack = editedPantryItem(cur, 'Flour', 'OTHER', kg)!;
    expect(PantryPackage.inNote(withPack.note)?.amount).toBe(1);
    expect(withPack.note).toContain('top shelf');
    const off = editedPantryItem(withPack, 'Flour', 'OTHER', null)!;
    expect(PantryPackage.inNote(off.note)).toBeNull();
    expect(off.note).toContain('top shelf');
    expect(editedPantryItem(withPack, 'Flour', 'OTHER', PantryPackage.typed('1 kg'))).toBeNull();
  });
  test('grocery lines are manual', () => {
    expect(pantryGroceryItem(pantryItem('m', 'Milk'))).toMatchObject({ name: 'Milk', manual: true });
    const lines = missingGroceryItems({ recipe: recipe('r', 'R'), missing: ['Butter', 'Lime'], low: [] });
    expect(lines.map((l) => [l.name, l.manual])).toEqual([
      ['Butter', true],
      ['Lime', true],
    ]);
  });
});

describe('the latest-wins runners', () => {
  const pancakes = recipe('p', 'Pancakes', { ingredients: [ingredient('Flour'), ingredient('Eggs'), ingredient('Milk')] });
  const crepes = recipe('c', 'Crepes', { ingredients: [ingredient('Flour'), ingredient('Eggs'), ingredient('Butter')] });
  const pantry = [pantryItem('1', 'Flour'), pantryItem('2', 'Eggs'), pantryItem('3', 'Milk', { level: 'LOW' })];

  test('canMake: a newer pantry drops the older answer; the same names and levels start nothing', () => {
    const queued: (() => void)[] = [];
    const seen: string[][] = [];
    const r = new CanMakeRunner((m) => seen.push(m.map((x) => x.title)), (f) => queued.push(f));
    const box = [pancakes, crepes];
    r.update(box, pantry);
    r.update(box, [...pantry, pantryItem('4', 'Butter')]);
    expect(queued).toHaveLength(2);
    queued.forEach((f) => f());
    expect(seen).toEqual([['Pancakes', 'Crepes']]);
    r.update(box, [...pantry, { ...pantryItem('4', 'Butter'), note: 'a note changes nothing' }]);
    expect(queued).toHaveLength(2);
    r.update(box, []);
    expect(seen.at(-1)).toEqual([]);
  });

  test('what can I make: ready first, then one or two short', () => {
    const queued: (() => void)[] = [];
    let got: { ready: string[]; almost: string[] } | null = null;
    const r = new WhatCanIMakeRunner((m) => {
      got = { ready: m.filter((x) => x.missing.length === 0).map((x) => x.recipe.title), almost: m.filter((x) => x.missing.length > 0).map((x) => x.recipe.title) };
    }, (f) => queued.push(f));
    r.update([crepes, pancakes], pantry);
    queued.forEach((f) => f());
    expect(got).toEqual({ ready: ['Pancakes'], almost: ['Crepes'] });
  });
});

describe('five-bar gauge', () => {
  test('old 3-step values read proportionally; a draw shows as bars; out is 0 and nothing else is', () => {
    expect(['FULL', 'HALF', 'LOW', 'OUT'].map((level) => pantryBars(pantryItem('x', 'x', { level: level as PantryLevel })))).toEqual([5, 3, 2, 0]);
    expect(pantryBars(pantryItem('x', 'x', { level: 'FULL', fraction: 0.75 }))).toBe(4);
    expect(pantryBars(pantryItem('x', 'x', { level: 'LOW', fraction: 0.01 }))).toBe(1);
    // A level an older phone changed without the fraction: the level wins.
    expect(pantryBars(pantryItem('x', 'x', { level: 'LOW', fraction: 1.0 }))).toBe(2);
    expect(pantryBars(pantryItem('x', 'x', { level: 'OUT', fraction: 0.5 }))).toBe(0);
  });
  test('bars to amount and back, and the level each lands in', () => {
    for (const [bars] of PANTRY_AMOUNTS) {
      const f = barsFraction(bars);
      expect(pantryBars({ level: levelOfFraction(f), fraction: f })).toBe(bars);
    }
    expect([5, 4, 3, 2, 1, 0].map((b) => levelOfFraction(barsFraction(b)))).toEqual(['FULL', 'FULL', 'HALF', 'HALF', 'LOW', 'OUT']);
    expect(pantryBarsGlyphs(3)).toBe('▮▮▮▯▯');
    expect(pantryAmountLabel(0)).toBe('Out');
  });
});

// Todd (2026-12-01): "McCormick Montreal Chicken seasoning got put in Fridge but should be a spice".
describe('categoryOf: a seasoning word beats the food word', () => {
  const cases: [string, string][] = [
    ['McCormick Montreal Chicken Seasoning', 'SPICES'],
    ['McCormick Grill Mates Montreal Chicken', 'SPICES'],
    ['Chicken rub', 'SPICES'],
    ['Montreal Chicken Seasoning', 'SPICES'],
    ['Chicken bouillon powder', 'SPICES'],
    ['Onion powder', 'SPICES'],
    ['Seasoned Salt', 'SPICES'],
    ['Garlic salt', 'SPICES'],
    ['Lemon pepper', 'SPICES'],
    ['Cayenne pepper', 'SPICES'],
    ['Ground cumin', 'SPICES'],
    ['Taco seasoning', 'SPICES'],
    ['BBQ rub', 'SPICES'],
    ['Dried basil', 'HERBS'],
    ['Crushed red pepper flakes', 'SPICES'],
    ['Vanilla extract', 'BASICS'],
    ['Lemon extract', 'BASICS'],
    ['Ground beef', 'FRIDGE'],
    ['Ground turkey', 'FRIDGE'],
    ['Chicken breasts', 'FRIDGE'],
    ['Bell peppers', 'PRODUCE'],
    ['Bell pepper', 'PRODUCE'],
    ['Jalapeño peppers', 'PRODUCE'],
    ['Baking powder', 'BAKING'],
    ['Cocoa powder', 'PANTRY'],
    ['Dried mango', 'PANTRY'],
    ['Corn flakes', 'PANTRY'],
    ['Pepper jack cheese', 'FRIDGE'],
    ['Salt and vinegar chips', 'PANTRY'],
    ['Kosher salt', 'BASICS'],
    ['Black pepper', 'BASICS'],
  ];
  test.each(cases)('%s -> %s', (name, want) => {
    // categories the aisle guess gives (cocoa, mango, corn flakes, chips) are checked as today's answer, not invented here
    const got = SpiceStarter.categoryOf(name);
    if (want === 'PANTRY') expect(got).toBe(SpiceStarter.legacyCategoryOf(name));
    else expect(got).toBe(want);
  });
  test('Red pepper flakes stays what it was', () => {
    expect(SpiceStarter.categoryOf('Red pepper flakes')).toBe(SpiceStarter.legacyCategoryOf('Red pepper flakes'));
    expect(SpiceStarter.categoryOf('Red pepper flakes')).toBe('SPICES');
  });
  test('the old guess is kept for Fix categories', () => {
    expect(SpiceStarter.legacyCategoryOf('Chicken bouillon powder')).toBe('FRIDGE');
    expect(SpiceStarter.legacyCategoryOf('Grill Mates Montreal Chicken')).toBe('FRIDGE');
  });
});

describe('Fix categories', () => {
  const at = (name: string, category: Parameters<typeof pantryItem>[2] extends infer O ? (O extends { category?: infer C } ? C : never) : never) =>
    pantryItem(`id-${name}`, name, { category });
  test('proposes only auto-placed items the guesser now sees differently', () => {
    const auto = at('Chicken bouillon powder', 'FRIDGE'); // the old guess put it here
    const byHand = at('Onion powder', 'PANTRY'); // not where the old guess put it: the person chose
    const fine = at('Ground beef', 'FRIDGE');
    const right = at('Seasoned Salt', 'SPICES');
    const moves = proposedCategoryMoves([auto, byHand, fine, right]);
    expect(moves.map((m) => [m.item.name, m.from, m.to])).toEqual([['Chicken bouillon powder', 'FRIDGE', 'SPICES']]);
  });
  test('nothing to move', () => {
    expect(proposedCategoryMoves([])).toEqual([]);
    expect(FixCategoriesWords.none).toBe('Everything looks right.');
  });
  test('words', () => {
    const [m] = proposedCategoryMoves([at('Montreal Chicken', 'FRIDGE')]);
    expect(FixCategoriesWords.line(m!)).toBe('Montreal Chicken: Fridge \u2192 Spices');
    expect(FixCategoriesWords.title(1)).toBe('Move 1 item?');
    expect(FixCategoriesWords.title(3)).toBe('Move 3 items?');
  });
});
