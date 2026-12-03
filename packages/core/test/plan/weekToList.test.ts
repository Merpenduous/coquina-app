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

// Bug hunt 2026-12-03 (verify p2, new issue 1): Test Pancakes on the list from Thursday Dec 3 (this week); added to
// Tuesday Dec 8 (next week) with "Also add to grocery list" said "Its ingredients are already on your list." and added
// nothing, and Add this week to the list for the week of Dec 7 said "Already on your list.": the check went by recipe.
// Now it goes by planned meal (plan:<entry id>).
const DEC3 = 20790;
const DEC8 = DEC3 + 5;

/** Add to a day with "Also add to grocery list" on (AddToDay.tsx): true when it added. */
function addToDay(g: GroceryRepository, entry: PlanEntry, plan: readonly PlanEntry[]): boolean {
  if (WeekToList.onList(g.all(), entry, plan)) return false;
  return g.addRecipeOnce(byId.get(entry.recipeId!)!, 1, planListSource(entry.id));
}

test('the same recipe a week later: Add to a day adds its groceries again, merged into what is still to buy', () => {
  const g = grocery();
  const thu = planEntry('thu', DEC3, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  const tue = planEntry('tue', DEC8, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  expect(addToDay(g, thu, [thu])).toBe(true);
  expect(GroceryLists.display(milk(g), 'US')).toContain('1 cup');
  expect(addToDay(g, tue, [thu, tue])).toBe(true);
  expect(GroceryLists.display(milk(g), 'US')).toContain('2 cups'); // one line, the two amounts added up
  expect(g.all().filter((it) => it.key === 'milk')).toHaveLength(1);
  // The same meal again (a second tap, or the sheet opened again on that meal): nothing more.
  expect(addToDay(g, tue, [thu, tue])).toBe(false);
  expect(GroceryLists.display(milk(g), 'US')).toContain('2 cups');
});

test('Add this week to the list: next week adds the recipe again; the same week again stays put', () => {
  const g = grocery();
  const thu = planEntry('thu', DEC3, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  const tue = planEntry('tue', DEC8, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  const plan = [thu, tue];
  expect(addToDay(g, thu, plan)).toBe(true);
  expect(addWeekAround(g, [thu], plan)).toBe('Already on your list.'); // this week: its one meal is on the list
  expect(addWeekAround(g, [tue], plan)).toBe('Added 3 items to your list.'); // next week: milk, eggs, flour merged in
  expect(GroceryLists.display(milk(g), 'US')).toContain('2 cups');
  expect(addWeekAround(g, [tue], plan)).toBe('Already on your list.'); // tapped again
  expect(addWeekAround(g, [thu], plan)).toBe('Already on your list.');
});

test('milk bought already: next week starts a new line to buy', () => {
  const g = grocery();
  const thu = planEntry('thu', DEC3, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  const tue = planEntry('tue', DEC8, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  addToDay(g, thu, [thu]);
  g.replaceAll(g.all().map((it) => ({ ...it, checked: true })));
  expect(addWeekAround(g, [tue], [thu, tue])).toBe('Added 3 items to your list.');
  const milks = g.all().filter((it) => it.key === 'milk');
  expect(milks.map((it) => it.checked).sort()).toEqual([false, true]);
  expect(addWeekAround(g, [thu], [thu, tue])).toBe('Already on your list.'); // bought counts as added for that meal
});

test('a list from before: its recipe:<id> tag stands for one meal, the earliest without a tag of its own', () => {
  const g = grocery();
  const thu = planEntry('thu', DEC3, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  const tue = planEntry('tue', DEC8, 'RECIPE', pancakes.title, { recipeId: 'r1' });
  g.addRecipeOnce(pancakes, 1, recipeListSource('r1')); // Add to a day on Thursday, as the app did on Dec 2
  // The reported case: Tuesday next week (Add to a day, or Add this week for the week of Dec 7) adds.
  expect(WeekToList.onList(g.all(), tue, [thu, tue])).toBe(false);
  expect(WeekToList.onList(g.all(), thu, [thu, tue])).toBe(true);
  expect(addWeekAround(g, [tue], [thu, tue])).toBe('Added 3 items to your list.');
  expect(addWeekAround(g, [thu], [thu, tue])).toBe('Already on your list.');
  expect(GroceryLists.display(milk(g), 'US')).toContain('2 cups');
  // Thursday's meal taken off the plan: the lines still to buy cover the next one, so nothing is added twice.
  const g2 = grocery();
  g2.addRecipeOnce(pancakes, 1, recipeListSource('r1'));
  expect(WeekToList.onList(g2.all(), tue, [tue])).toBe(true);
});

test('the plan read around today: four weeks back to six ahead, and the days asked about', () => {
  expect(WeekToList.aroundDays(DEC3)).toEqual([DEC3 - 28, DEC3 + 42]);
  expect(WeekToList.aroundDays(DEC3, DEC3 + 70, DEC3 + 76)).toEqual([DEC3 - 28, DEC3 + 76]);
  expect(WeekToList.aroundDays(DEC3, DEC3 - 60, DEC3 - 54)).toEqual([DEC3 - 60, DEC3 + 42]);
});

/** The Plan tab's button with the plan around the week (TabScreens.tsx addAll). */
function addWeekAround(g: GroceryRepository, week: readonly PlanEntry[], plan: readonly PlanEntry[]): string | null {
  const before = g.all();
  for (const e of WeekToList.toAdd(before, week, plan)) g.addRecipeOnce(byId.get(e.recipeId!)!, 1, planListSource(e.id));
  return WeekToList.message(week.filter((e) => e.recipeId !== null).length, WeekToList.changedLines(before, g.all()));
}
