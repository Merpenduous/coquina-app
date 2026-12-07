// Todd (2026-12-06): edit the time a recipe shows you take (Your Avg), and fix one cook's time ("I hit Finish by
// accident"). Each cook on your own recipe keeps its seconds in cook_lab; the average moves with it.
import { afterEach, expect, test } from 'vitest';
import { MakeTime } from '../../src/cooking/makeTime';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { cookLog, RecipeRepository } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import { copyRecipe, recipe } from '../../src/model/models';
import { nodeSql } from '../data/nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function repo() {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  let t = 1000;
  const clock = () => ++t;
  return { db, recipes: new RecipeRepository(db, clock, new SyncOutboxWriter(db, () => null, clock)) };
}

const timed = (total: number, count: number) => copyRecipe(recipe('r', 'Soup'), { makeSecondsTotal: total, makeTimedCount: count });

test('setAverage keeps the cooks behind it, so later cooks blend in at the same weight', () => {
  const r = MakeTime.setAverage(timed(3 * 600, 3), 30);
  expect([r.makeSecondsTotal, r.makeTimedCount]).toEqual([3 * 1800, 3]);
  expect(MakeTime.averageMinutes(r)).toBe(30);
  expect(MakeTime.averageMinutes(MakeTime.add(r, 60 * 60))).toBe(38); // (90 + 60) / 4 = 37.5
});

test('setAverage before any cook counts as one; null or 0 clears it', () => {
  const r = MakeTime.setAverage(timed(0, 0), 45);
  expect([r.makeSecondsTotal, r.makeTimedCount]).toEqual([2700, 1]);
  expect(MakeTime.averageMinutes(MakeTime.setAverage(r, null))).toBeNull();
  expect(MakeTime.averageMinutes(MakeTime.setAverage(r, 0))).toBeNull();
});

test('change swaps one cook, removes it, or adds one; never below zero', () => {
  const r = timed(600 + 3000, 2);
  expect(MakeTime.averageMinutes(MakeTime.change(r, 600, 3000))).toBe(50);
  const gone = MakeTime.change(r, 600, 0);
  expect([gone.makeSecondsTotal, gone.makeTimedCount]).toEqual([3000, 1]);
  const none = MakeTime.change(timed(100, 1), 600, null);
  expect([none.makeSecondsTotal, none.makeTimedCount]).toEqual([0, 0]);
  const added = MakeTime.change(timed(0, 0), 0, 1200);
  expect([added.makeSecondsTotal, added.makeTimedCount]).toEqual([1200, 1]);
});

test('parseMinutes reads a typed number, blank is none', () => {
  expect(MakeTime.parseMinutes(' 45 ')).toBe(45);
  expect(MakeTime.parseMinutes('')).toBeNull();
  expect(MakeTime.parseMinutes('0')).toBeNull();
  expect(MakeTime.parseMinutes('99999')).toBe(720);
});

test('a cook keeps its time; fixing it moves the average', () => {
  const c = repo();
  const r = c.recipes.save(recipe('', 'Bread'));
  const a = c.recipes.logCook(cookLog('', r.id, 5), { makeSeconds: 40 * 60 });
  const b = c.recipes.logCook(cookLog('', r.id, 9), { makeSeconds: 2 * 60 }); // the Finish by accident
  expect(MakeTime.averageMinutes(c.recipes.get(r.id)!)).toBe(21);
  expect(c.recipes.allCooks().find((x) => x.id === b)!.lab!.madeSeconds).toBe(120);
  expect(c.recipes.setCookTime(b, 50 * 60)).toBe(true);
  expect(MakeTime.averageMinutes(c.recipes.get(r.id)!)).toBe(45);
  expect(c.recipes.setCookTime(b, null)).toBe(true); // took out of the average
  const now = c.recipes.get(r.id)!;
  expect([now.makeSecondsTotal, now.makeTimedCount]).toEqual([2400, 1]);
  expect(c.recipes.allCooks().find((x) => x.id === a)!.lab!.madeSeconds).toBe(2400);
});

test('"I made this" logs no time (0), and a time added later joins the average', () => {
  const c = repo();
  const r = c.recipes.save(recipe('', 'Bread'));
  const a = c.recipes.logCook(cookLog('', r.id, 5));
  expect(c.recipes.allCooks()[0]!.lab!.madeSeconds).toBe(0);
  expect(MakeTime.averageMinutes(c.recipes.get(r.id)!)).toBeNull();
  c.recipes.setCookTime(a, 25 * 60);
  expect(MakeTime.averageMinutes(c.recipes.get(r.id)!)).toBe(25);
});

test('a cook with no time known (logged before) is left alone; notes keep the time', () => {
  const c = repo();
  const r = c.recipes.save(recipe('', 'Bread'));
  const a = c.recipes.logCook(cookLog('', r.id, 5), { makeSeconds: 600 });
  c.db.cookLab.put(a, null); // as a cook logged before 2026-12-06
  expect(c.recipes.setCookTime(a, 1200)).toBe(false);
  expect(c.recipes.get(r.id)!.makeSecondsTotal).toBe(600);

  const b = c.recipes.logCook(cookLog('', r.id, 9), { makeSeconds: 900 });
  c.recipes.setCookLab(b, { worked: 'crust', failed: '', changes: '', minutes: null, occasion: '' });
  const lab = c.recipes.allCooks().find((x) => x.id === b)!.lab!;
  expect([lab.worked, lab.madeSeconds]).toEqual(['crust', 900]);
});
