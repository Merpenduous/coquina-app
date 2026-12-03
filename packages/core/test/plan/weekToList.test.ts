// Bug hunt 2026-12-02 (phase 1, item 5): "Add this week to the list" after Add to a day's "Also add to grocery list"
// counted the recipe twice (Milk, 2 cups for a recipe that needs 1), and said nothing.
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { GroceryRepository } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { GroceryLists } from '../../src/grocery/merger';
import { recipe, type Recipe } from '../../src/model/models';
import { planEntry, type PlanEntry } from '../../src/model/plan';
import { IngredientParser } from '../../src/parse/parsing';
import { planListSource, recipeListSource, WeekToList } from '../../src/plan/weekToList';
import { nodeSql } from '../data/nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function grocery(): GroceryRepository {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  let t = 1000;
  return new GroceryRepository(new RecipeDatabase(sql), () => ++t);
}

const pancakes: Recipe = recipe('r1', 'Test Pancakes', { servings: 4, ingredients: ['1 cup milk', '2 eggs', '1 cup flour'].map((l) => IngredientParser.parse(l)) });
const soup: Recipe = recipe('r2', 'Soup', { ingredients: ['2 carrots'].map((l) => IngredientParser.parse(l)) });
const byId = new Map([pancakes, soup].map((r) => [r.id, r] as const));

/** The Plan tab's button: what it adds, and what it says. */
function addWeek(g: GroceryRepository, entries: readonly PlanEntry[]): string | null {
  const before = g.all();
  const todo = WeekToList.toAdd(before, entries);
  for (const e of todo) g.addRecipeOnce(byId.get(e.recipeId!)!, 1, planListSource(e.id));
  return WeekToList.message(entries.filter((e) => e.recipeId !== null).length, WeekToList.changedLines(before, g.all()));
}
const milk = (g: GroceryRepository) => g.all().find((it) => it.key === 'milk')!;

test('a recipe added with "Also add to grocery list" is not added again by Add this week to the list', () => {
  const g = grocery();
  const e = planEntry('e1', 20000, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  g.addRecipeOnce(pancakes, 1, recipeListSource('r1')); // Add to a day, "Also add to grocery list" on
  expect(addWeek(g, [e])).toBe('Already on your list.');
  expect(GroceryLists.display(milk(g), 'US')).toContain('1 cup');
  expect(addWeek(g, [e])).toBe('Already on your list.'); // tapped again: still once
});

test('the button adds each planned meal once and says how many lines it added', () => {
  const g = grocery();
  const week = [
    planEntry('e1', 20000, 'RECIPE', pancakes.title, { recipeId: 'r1' }),
    planEntry('e2', 20001, 'RECIPE', soup.title, { recipeId: 'r2' }),
    planEntry('e3', 20002, 'NOTE', 'Leftovers'),
  ];
  expect(addWeek(g, week)).toBe('Added 4 items to your list.');
  expect(addWeek(g, week)).toBe('Already on your list.');
  expect(addWeek(g, [week[2]!])).toBeNull(); // nothing planned from a recipe: no message
});

test('the same recipe twice in a week: "Also add" covered one of them; the other is added', () => {
  const g = grocery();
  const week = [planEntry('e1', 20000, 'RECIPE', 'P', { recipeId: 'r1' }), planEntry('e2', 20003, 'RECIPE', 'P', { recipeId: 'r1' })];
  g.addRecipeOnce(pancakes, 1, recipeListSource('r1'));
  expect(WeekToList.toAdd(g.all(), week).map((e) => e.id)).toEqual(['e2']);
  expect(addWeek(g, week)).toBe('Added 3 items to your list.'); // milk, eggs and flour each merged to twice
  expect(GroceryLists.display(milk(g), 'US')).toContain('2 cups');
});

test('a recipe bought already (checked off) does not cover this week', () => {
  const g = grocery();
  g.addRecipeOnce(pancakes, 1, recipeListSource('r1'));
  g.replaceAll(g.all().map((it) => ({ ...it, checked: true })));
  expect(WeekToList.toAdd(g.all(), [planEntry('e1', 20000, 'RECIPE', 'P', { recipeId: 'r1' })]).map((e) => e.id)).toEqual(['e1']);
});
