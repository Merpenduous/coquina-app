import { expect, test } from 'vitest';
import { recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { CompareLab, dishKey, FileCollections } from '../../src/library/compareLab';
import { AdvancedFeatures } from '../../src/cloud/advancedFeature';
import { FunctionsAiGateway } from '../../src/ai/functionsAiGateway';

const cookie = (id: string, title: string, extra: string[], temp: string) =>
  recipe(id, title, {
    ingredients: [ingredient('2 cups flour', { name: 'flour' }), ingredient('1 cup butter', { name: 'butter' }), ...extra.map((e) => ingredient(e, { name: e }))],
    steps: [step(`Bake at ${temp} for 10 minutes.`)],
    totalMinutes: 30,
  });

const box = [
  cookie('a', 'The Best Chocolate Chip Cookies', ['chocolate chips'], '350°F'),
  cookie('b', 'chocolate chip cookies II', ['walnuts', 'chocolate chips'], '375 degrees F'),
  cookie('c', 'Easy Chocolate-Chip Cookie', ['sea salt flakes'], '180°C'),
  recipe('d', 'Pancakes'),
  recipe('e', 'Best Recipe'),
];

test('versions of a dish are found by their title words, filler aside', () => {
  expect(dishKey('The Best Chocolate Chip Cookies II')).toBe('chip chocolate cookie');
  expect(dishKey('Easy Recipe')).toBe('');
  const g = CompareLab.groups(box);
  expect(g.map((x) => [x.name, x.recipes.map((r) => r.id)])).toEqual([['chocolate chip cookies II', ['a', 'b', 'c']]]);
});

test('side by side: shared ingredients, the ones only some have, temperatures and times', () => {
  const { shared, columns } = CompareLab.columns(box.slice(0, 3));
  expect(shared).toEqual(['butter', 'flour']);
  expect(columns[1]!.ingredients.filter((i) => !i.sharedByAll).map((i) => i.line)).toEqual(['walnuts', 'chocolate chips']);
  expect(columns.map((c) => c.temperatures)).toEqual([['350°F'], ['375°F'], ['180°C']]);
  expect(columns[0]!.minutes).toBe(30);
});

test('compare request and answer', () => {
  const p = JSON.parse(CompareLab.payload(box.slice(0, 2)));
  expect(p.recipes.map((r: { label: string }) => r.label)).toEqual(['Version 1', 'Version 2']);
  expect(CompareLab.parse(JSON.stringify({ summary: 'Version 2 adds walnuts.', differences: [{ point: 'Nuts', detail: 'Walnuts add crunch.' }, { point: 1 }] }))).toEqual({
    summary: 'Version 2 adds walnuts.',
    differences: [{ point: 'Nuts', detail: 'Walnuts add crunch.' }],
  });
  expect(CompareLab.parse(JSON.stringify({ stub: true, summary: '', differences: [] }))).toBeNull();
  expect(CompareLab.parse('nope')).toBeNull();
});

test('file these for me: unfiled recipes, cost, request and answer', () => {
  const recipes = [recipe('x', 'Soup', { tags: ['Winter'], createdAt: 2 }), recipe('y', 'Stew', { tags: ['Winter/Stews'], createdAt: 1 }), recipe('z', 'Salad', { createdAt: 3 })];
  expect(FileCollections.unfiled(recipes).map((r) => r.id)).toEqual(['x', 'z']);
  expect(FileCollections.existing(recipes)).toEqual(['Winter/Stews']);
  expect(FileCollections.cost(1)).toBe(3);
  expect(FileCollections.cost(41)).toBe(9);
  expect(FileCollections.cost(500)).toBe(15);
  expect(FileCollections.cost(41, 4)).toBe(12); // getQuota costs.filecollections, when the server says 4
  const p = JSON.parse(FileCollections.payload(recipes.slice(0, 1), ['Winter/Stews']));
  expect(p).toEqual({ collections: ['Winter/Stews'], recipes: [{ id: 'x', title: 'Soup', ingredients: [], tags: ['Winter'], source: '' }] });
  expect(FileCollections.parse(JSON.stringify({ recipes: [{ id: 'x', path: ' Winter / Soups ' }, { id: 'q', path: 'A' }, { id: 'z', path: '' }] }), recipes)).toEqual([{ id: 'x', path: 'Winter/Soups' }]);
  expect(FileCollections.parse(JSON.stringify({ stub: true, recipes: [] }), recipes)).toBeNull();
});

test('the new kinds reach the server under its names, behind their switches', () => {
  expect(FunctionsAiGateway.serverKind('FILE_COLLECTIONS')).toBe('filecollections');
  expect(FunctionsAiGateway.serverKind('COMPARE')).toBe('compare');
  expect(AdvancedFeatures.of('FILE_COLLECTIONS')).toBe('organize');
  expect(AdvancedFeatures.of('COMPARE')).toBe('compare');
});
