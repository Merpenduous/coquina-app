// Plan quick add (Todd, 2026-12-02): double-tap a day, type, pick.
import { expect, test } from 'vitest';
import { MEAL_SLOTS } from '../../src/model/plan';
import { QUICK_ADD_SLOTS, QuickAdd, type QuickAddRecipe } from '../../src/plan/quickAdd';

const box: QuickAddRecipe[] = [
  { id: 'a', title: 'Spaghetti Carbonara', from: 'mine' },
  { id: 'b', title: 'Baked spaghetti', from: 'mine' },
  { id: 'c', title: 'Grilled Cheese', from: 'mine' },
  { id: 'f1', title: 'Spaghetti Carbonara', from: 'family' },
  { id: 'f2', title: 'Crème brûlée', from: 'family' },
  { id: 'x', title: '   ', from: 'mine' },
];

test('the first row is always Add "<typed text>"; recipes whose name has every word follow, starts-with first', () => {
  const rows = QuickAdd.rows('  spaghetti ', box);
  expect(rows[0]).toEqual({ kind: 'name', title: 'spaghetti' });
  expect(rows.slice(1).map((r) => (r.kind === 'recipe' ? `${r.recipe.id}` : '?'))).toEqual(['a', 'f1', 'b']);
  expect(QuickAdd.rows('cheese grilled', box).map((r) => (r.kind === 'recipe' ? r.recipe.id : r.title))).toEqual(['cheese grilled', 'c']);
  // Accents and case don't matter.
  expect(QuickAdd.rows('creme', box).map((r) => (r.kind === 'recipe' ? r.recipe.id : 'name'))).toEqual(['name', 'f2']);
  // Nothing matches: still the name row.
  expect(QuickAdd.rows('tacos', box)).toEqual([{ kind: 'name', title: 'tacos' }]);
});

// Todd (2026-12-08): "a placeholder checkbox for just typing the name of a recipe and not having to add anything else".
test('Just the name: only the Add "<name>" row, even for a name a recipe has; nothing typed, no rows', () => {
  expect(QuickAdd.nameOnlyRows('  spaghetti   carbonara ')).toEqual([{ kind: 'name', title: 'spaghetti carbonara' }]);
  expect(QuickAdd.nameOnlyRows('')).toEqual([]);
  expect(QuickAdd.nameOnlyRows('   ')).toEqual([]);
  const e = QuickAdd.nameEntry(20424, 'Spaghetti Carbonara', 'LUNCH');
  expect([e.kind, e.title, e.recipeId, e.course]).toEqual(['NOTE', 'Spaghetti Carbonara', null, 'LUNCH']);
});

test('nothing typed: every recipe A-Z, no name row; the list is capped', () => {
  expect(QuickAdd.rows('', box).map((r) => (r.kind === 'recipe' ? r.recipe.id : 'name'))).toEqual(['b', 'f2', 'c', 'a', 'f1']);
  expect(QuickAdd.rows('', box, 2)).toHaveLength(2);
});

test('the meal: the one tapped, else Dinner', () => {
  expect(QuickAdd.slotFor(null)).toBe('DINNER');
  expect(QuickAdd.slotFor('BREAKFAST')).toBe('BREAKFAST');
  // Bug hunt 2026-12-03 (#24): Snack is a chip too, as on Add to a day.
  expect(QuickAdd.slotFor('SNACK')).toBe('SNACK');
});

test('the meal chips are Add to a day\'s: Breakfast, Lunch, Dinner, Snack', () => {
  expect(QUICK_ADD_SLOTS).toEqual(MEAL_SLOTS);
  expect(QUICK_ADD_SLOTS).toEqual(['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK']);
});

test('the entries: a name-only meal, and a recipe', () => {
  const n = QuickAdd.nameEntry(20000, '  grilled   cheese ', 'LUNCH');
  expect([n.kind, n.title, n.recipeId, n.course, n.epochDay]).toEqual(['NOTE', 'grilled cheese', null, 'LUNCH', 20000]);
  const r = QuickAdd.recipeEntry(20001, { id: 'f1', title: 'Spaghetti Carbonara' }, 'DINNER');
  expect([r.kind, r.title, r.recipeId, r.course]).toEqual(['RECIPE', 'Spaghetti Carbonara', 'f1', 'DINNER']);
  expect(QuickAdd.addLabel(' spaghetti ', 'Tuesday')).toBe('Add "spaghetti" to Tuesday');
});
