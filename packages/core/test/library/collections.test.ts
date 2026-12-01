import { expect, test } from 'vitest';
import { recipe } from '../../src/model/models';
import { Collections, hostOf } from '../../src/library/collections';

const box = [
  recipe('a', 'Ravioli', { tags: ['Italian/Pasta/Fresh pasta/Ravioli', 'Dinner'], sourceUrl: 'https://www.seriouseats.com/ravioli' }),
  recipe('b', 'Cacio e pepe', { tags: ['italian / pasta'], sourceUrl: 'https://seriouseats.com/cacio', sourceName: 'Nonna Rosa' }),
  recipe('c', 'Sugar cookies', { tags: ['Christmas/Desserts/Cookies'], sourceName: 'Nonna Rosa' }),
  recipe('d', 'Toast', { tags: ['Breakfast'], sourceUrl: 'recipekeeper:123' }),
];

test('paths: a tag with a slash is a collection; tidy forms and labels', () => {
  expect(Collections.parts('Dinner')).toBeNull();
  expect(Collections.parts(' Italian / Pasta/ ')).toEqual(['Italian', 'Pasta']);
  expect(Collections.normalize(' italian /  pasta ')).toBe('italian/pasta');
  expect(Collections.normalize(' / ')).toBeNull();
  expect(Collections.label('Italian/Pasta')).toBe('Italian › Pasta');
  expect(Collections.isIn('Italian/Pasta/Ravioli', 'italian/pasta')).toBe(true);
  expect(Collections.isIn('Italian/Pastry', 'Italian/Pasta')).toBe(false);
});

test('the tree counts a recipe in every level above it, ignoring case', () => {
  const tree = Collections.tree(box);
  expect(tree.count).toBe(3);
  expect(tree.children.map((c) => [c.name, c.count])).toEqual([['Christmas', 1], ['Italian', 2]]);
  const pasta = Collections.find(tree, 'ITALIAN/pasta')!;
  expect(pasta.path).toBe('Italian/Pasta');
  expect(pasta.count).toBe(2);
  expect(pasta.children.map((c) => c.path)).toEqual(['Italian/Pasta/Fresh pasta']);
  expect(Collections.find(tree, 'Nope')).toBeNull();
  expect(Collections.recipesIn(box, 'Italian').map((r) => r.id)).toEqual(['b', 'a']);
});

test('adding, taking out, and renaming a collection with everything inside it', () => {
  expect(Collections.withPath(['Dinner'], ' Weeknight / Fast ')).toEqual(['Dinner', 'Weeknight/Fast']);
  expect(Collections.withPath(['weeknight/fast'], 'Weeknight/Fast')).toEqual(['weeknight/fast']);
  expect(Collections.withoutPath(['Italian/Pasta/Ravioli', 'Italian/Soup', 'Dinner'], 'Italian/Pasta')).toEqual(['Italian/Soup', 'Dinner']);
  expect(Collections.renamed(box, 'Italian/Pasta', 'Pasta')).toEqual([
    { id: 'a', tags: ['Pasta/Fresh pasta/Ravioli', 'Dinner'] },
    { id: 'b', tags: ['Pasta'] },
  ]);
  expect(Collections.renamed(box, 'Italian', ' ')).toEqual([]);
});

test('smart collections by website and source, two or more', () => {
  const s = Collections.smart(box);
  expect(s.websites.map((g) => [g.name, g.recipes.length])).toEqual([['seriouseats.com', 2]]);
  expect(s.sources.map((g) => [g.name, g.recipes.length])).toEqual([['Nonna Rosa', 2]]);
  expect(hostOf('recipekeeper:1')).toBeNull();
  expect(hostOf('https://localhost/x')).toBeNull();
});
