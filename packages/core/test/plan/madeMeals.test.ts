// Todd (2026-12-08): "lock recipes from getting moved in the meal plan if you mark them as 'I made this'. Give the
// option to add to another day though." And: plan a meal's leftovers from the meal itself.
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { cookLog, PlanRepository, RecipeRepository } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import { LocalDate } from '../../src/kotlin/time';
import { planEntry, type PlanEntry } from '../../src/model/plan';
import { MadeMeals } from '../../src/plan/madeMeals';
import { nodeSql } from '../data/nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function phone() {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  let t = 1000;
  const clock = () => ++t;
  const outbox = new SyncOutboxWriter(db, () => null, clock);
  return { db, plan: new PlanRepository(db, clock, outbox), recipes: new RecipeRepository(db, clock, outbox) };
}

// 20424 = Tuesday, Dec 2 2025.
const TUE = 20424;
/** [hour] o'clock on [epochDay], in the zone the tests run in (the phone's own). */
const at = (epochDay: number, hour: number, minute = 0): number => {
  const d = LocalDate.ofEpochDay(epochDay);
  return new Date(d.year, d.month - 1, d.dayOfMonth, hour, minute).getTime();
};
const soup: PlanEntry = planEntry('e1', TUE, 'RECIPE', 'Chicken soup', { recipeId: 'r1', servings: 6, note: 'double the carrots', makesExtra: true, course: 'DINNER' });

test("a cook's day is the phone's calendar day, from midnight to just before the next", () => {
  expect(MadeMeals.dayOf(at(TUE, 0))).toBe(TUE);
  expect(MadeMeals.dayOf(at(TUE, 23, 59))).toBe(TUE);
  expect(MadeMeals.dayOf(at(TUE + 1, 0))).toBe(TUE + 1);
  expect(MadeMeals.startOf(TUE)).toBe(at(TUE, 0));
  expect(MadeMeals.dayOf(MadeMeals.startOf(TUE) - 1)).toBe(TUE - 1);
});

test('made: a cook of the recipe on the meal\'s own day; not another day, not another recipe, never a meal by name or leftovers', () => {
  const byName = planEntry('n1', TUE, 'NOTE', 'Chicken soup', { course: 'LUNCH' });
  const left = planEntry('l1', TUE, 'LEFTOVERS', 'Leftover Chicken soup', { recipeId: 'r1', course: 'LUNCH' });
  const wed = { ...soup, id: 'e2', epochDay: TUE + 1 };
  const other = planEntry('e3', TUE, 'RECIPE', 'Tacos', { recipeId: 'r3', course: 'LUNCH' });
  const made = MadeMeals.madeIds([soup, byName, left, wed, other], [{ recipeId: 'r1', cookedAt: at(TUE, 19) }]);
  expect([...made]).toEqual(['e1']);
  expect(MadeMeals.madeIds([soup], [])).toEqual(new Set());
  expect(MadeMeals.madeIds([soup], [{ recipeId: 'r1', cookedAt: at(TUE - 1, 19) }])).toEqual(new Set());
});

test('lighter on the Plan: a made meal on a past day; not today\'s, not one not made', () => {
  const made = new Set(['e1', 'e2']);
  expect(MadeMeals.isFaded({ id: 'e1', epochDay: TUE - 1 }, made, TUE)).toBe(true);
  expect(MadeMeals.isFaded({ id: 'e2', epochDay: TUE }, made, TUE)).toBe(false);
  expect(MadeMeals.isFaded({ id: 'e3', epochDay: TUE - 3 }, made, TUE)).toBe(false);
});

test('I made this locks the meal: Move refuses it, the menu offers Add to another day, which plans it again', () => {
  const c = phone();
  c.plan.upsert(soup);
  expect(c.plan.isMade(c.plan.range(TUE, TUE)[0]!)).toBe(false);
  c.recipes.logCook(cookLog('', 'r1', at(TUE, 18, 30)));
  const stored = c.plan.range(TUE, TUE)[0]!;
  expect(c.plan.isMade(stored)).toBe(true);
  // Move refuses: nothing changes.
  expect(c.plan.move('e1', TUE + 2, 'LUNCH')).toBeNull();
  expect(c.plan.range(TUE, TUE)).toEqual([soup]);
  expect(c.plan.range(TUE + 2, TUE + 2)).toEqual([]);
  // Add to another day: a new meal, the same in every other way; the made one stays.
  const again = c.plan.planAgain('e1', TUE + 2, 'LUNCH')!;
  expect(again.id).not.toBe('e1');
  expect(again).toEqual({ ...soup, id: again.id, epochDay: TUE + 2, course: 'LUNCH' });
  expect(c.plan.range(TUE, TUE)).toEqual([soup]);
  expect(c.plan.range(TUE + 2, TUE + 2)).toEqual([again]);
  // The new one isn't made (no cook on Thursday), so it can move.
  expect(c.plan.isMade(again)).toBe(false);
  expect(c.plan.move(again.id, TUE + 3, 'DINNER')).toEqual(again);
  // Undo of Add (the Plan's Undo line) takes only the new meal, and not once it was changed.
  const twice = c.plan.planAgain('e1', TUE + 4, 'DINNER')!;
  expect(c.plan.removeIfUnchanged([twice])).toBe(1);
  expect(c.plan.range(TUE + 4, TUE + 4)).toEqual([]);
  expect(c.plan.removeIfUnchanged([again])).toBe(0); // moved since
  expect(c.plan.planAgain('missing', TUE, 'DINNER')).toBeNull();
});

test('a meal made on another day than planned is not locked; moved onto the day it was made, it is', () => {
  const c = phone();
  c.plan.upsert(soup);
  c.recipes.logCook(cookLog('', 'r1', at(TUE - 1, 19)));
  expect(c.plan.isMade(c.plan.range(TUE, TUE)[0]!)).toBe(false);
  expect(c.plan.move('e1', TUE - 1, 'DINNER')).toEqual(soup);
  const moved = c.plan.range(TUE - 1, TUE - 1)[0]!;
  expect(c.plan.isMade(moved)).toBe(true);
  expect(c.plan.move('e1', TUE, 'DINNER')).toBeNull();
});

test('observeMade: the week\'s made meals, again when a cook is logged or the plan changes', () => {
  const c = phone();
  c.plan.upsert(soup);
  c.plan.upsert(planEntry('e5', TUE + 1, 'RECIPE', 'Tacos', { recipeId: 'r5', course: 'DINNER' }));
  const seen: string[][] = [];
  const sub = c.plan.observeMade(TUE - 1, TUE + 5, (ids) => seen.push([...ids].sort()));
  c.recipes.logCook(cookLog('', 'r1', at(TUE, 20)));
  c.recipes.logCook(cookLog('', 'r9', at(TUE, 20))); // not planned: no change, no new value
  c.recipes.logCook(cookLog('', 'r5', at(TUE + 1, 12)));
  c.plan.remove('e5');
  sub.close();
  c.recipes.logCook(cookLog('', 'r1', at(TUE + 2, 20)));
  expect(seen).toEqual([[], ['e1'], ['e1', 'e5'], ['e1']]);
});

test('Leftovers on another day: "Leftover <title>", the same recipe, on the day and meal picked; the meal itself stays', () => {
  const c = phone();
  c.plan.upsert(soup);
  const left = c.plan.planLeftovers('e1', TUE + 1, 'LUNCH')!;
  expect(left).toEqual(planEntry(left.id, TUE + 1, 'LEFTOVERS', 'Leftover Chicken soup', { recipeId: 'r1', course: 'LUNCH' }));
  expect(c.plan.range(TUE, TUE)).toEqual([soup]);
  expect(c.plan.range(TUE + 1, TUE + 1)).toEqual([left]);
  // Leftovers of leftovers keep the title; a meal by name has leftovers too.
  expect(c.plan.planLeftovers(left.id, TUE + 2, 'LUNCH')!.title).toBe('Leftover Chicken soup');
  c.plan.upsert(planEntry('n1', TUE, 'NOTE', 'Pizza night', { course: 'DINNER' }));
  const pizza = c.plan.planLeftovers('n1', TUE + 1, 'DINNER')!;
  expect([pizza.kind, pizza.title, pizza.recipeId]).toEqual(['LEFTOVERS', 'Leftover Pizza night', null]);
  // A made meal's leftovers can be planned too, and are never made themselves.
  c.recipes.logCook(cookLog('', 'r1', at(TUE, 19)));
  const after = c.plan.planLeftovers('e1', TUE + 3, 'DINNER')!;
  expect(c.plan.isMade(after)).toBe(false);
  expect(c.plan.planLeftovers('missing', TUE, 'DINNER')).toBeNull();
});
