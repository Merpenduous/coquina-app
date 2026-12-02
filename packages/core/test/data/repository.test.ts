// Twin of coquina_flutter test/data/repository_test.dart (Kotlin RepositoryTest.kt, 11 tests): DAOs + repositories
// against an in-memory version-6 database. Plus the outbox side of a signed-in save, and the RecipeDecoder cache.
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { cookLog, GroceryRepository, PantryRepository, PlanRepository, RecipeDecoder, RecipeRepository, toRecipeEntity } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import { groceryItem, pantryBars, pantryItem, pantryItemFromJson, pantryItemToJson, recipe as mkRecipe, withCount, type Recipe } from '../../src/model/models';
import { planEntry, type PlanEntry } from '../../src/model/plan';
import { amount, ingredient, step } from '../../src/model/units';
import { nodeSql } from './nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function container(uid: string | null = null) {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  let t = 1000;
  const clock = () => ++t;
  const outbox = new SyncOutboxWriter(db, () => uid, clock);
  return {
    db,
    recipes: new RecipeRepository(db, clock, outbox),
    pantry: new PantryRepository(db, clock, outbox),
    plan: new PlanRepository(db, clock, outbox),
    grocery: new GroceryRepository(db, clock, outbox),
  };
}

const recipe = (title: string): Recipe =>
  mkRecipe('', title, { ingredients: [ingredient('2 eggs', { name: 'eggs' })], steps: [step('Crack the eggs.')], tags: ['Breakfast'] });

test('saveAssignsIdAndRoundTripsJson', () => {
  const c = container();
  const saved = c.recipes.save(recipe('Scrambled Eggs'));
  expect(saved.id.trim()).not.toBe('');
  const loaded = c.recipes.get(saved.id);
  expect(loaded?.title).toBe('Scrambled Eggs');
  expect(loaded?.tags).toEqual(['Breakfast']);
  let n = -1;
  c.recipes.observe((rs) => (n = rs.length)).close();
  expect(n).toBe(1);
});

test('softDeleteHidesRecipe', () => {
  const c = container();
  const saved = c.recipes.save(recipe('Toast'));
  c.recipes.delete(saved.id);
  expect(c.recipes.get(saved.id)).toBeNull();
  expect(c.recipes.count()).toBe(0);
});

test('simplifiedStepsNeverOverwriteOriginal', () => {
  const c = container();
  const saved = c.recipes.save(recipe('Omelette'));
  c.recipes.setSimplified(saved.id, [step('Do it all at once.')]);
  const loaded = c.recipes.get(saved.id)!;
  expect(loaded.steps.map((s) => s.text)).toEqual(['Crack the eggs.']);
  expect(loaded.simplifiedSteps?.map((s) => s.text)).toEqual(['Do it all at once.']);
});

test('favoriteAndRating', () => {
  const c = container();
  const saved = c.recipes.save(recipe('Pancakes'));
  c.recipes.toggleFavorite(saved.id);
  c.recipes.setRating(saved.id, 4);
  const loaded = c.recipes.get(saved.id)!;
  expect(loaded.favorite).toBe(true);
  expect(loaded.rating).toBe(4);
});

test('pantryLevelResetsUsesWhenFull', () => {
  const c = container();
  c.pantry.upsert([pantryItem('p1', 'Flour', { category: 'BAKING', level: 'LOW', usesSinceRestock: 4 })]);
  const item = c.pantry.all()[0]!;
  c.pantry.setLevel(item, 'FULL');
  const after = c.pantry.all()[0]!;
  expect(after.level).toBe('FULL');
  expect(after.usesSinceRestock).toBe(0);
});

test('halfLevelRoundTripsThroughRoom', () => {
  const c = container();
  c.pantry.upsert([pantryItem('p2', 'Rice', { category: 'PANTRY', level: 'HALF', usesSinceRestock: 2 })]);
  expect(c.pantry.all().find((it) => it.id === 'p2')!.level).toBe('HALF');
  c.pantry.setLevel(c.pantry.all().find((it) => it.id === 'p2')!, 'OUT');
  const out = c.pantry.all().find((it) => it.id === 'p2')!;
  expect(out.level).toBe('OUT');
  expect(out.usesSinceRestock).toBe(2); // only FULL resets the count
});

test('addRecipeOnceSkipsASourceAlreadyOnTheList', () => {
  const c = container();
  const soup = mkRecipe('r1', 'Soup', { ingredients: [ingredient('2 eggs', { name: 'eggs', amount: amount(2.0) })] });
  expect(c.grocery.addRecipeOnce(soup, 1.0, 'plan:a')).toBe(true);
  expect(c.grocery.addRecipeOnce(soup, 1.0, 'plan:a')).toBe(false);
  expect(c.grocery.all()[0]!.amount!.min).toBeCloseTo(2.0, 9); // not doubled
  // Still counts as added once it is checked off.
  c.grocery.setChecked(c.grocery.all()[0]!.id, true);
  expect(c.grocery.addRecipeOnce(soup, 1.0, 'plan:a')).toBe(false);
  // A different source, or force, adds again.
  expect(c.grocery.addRecipeOnce(soup, 1.0, 'plan:b')).toBe(true);
  expect(c.grocery.addRecipeOnce(soup, 1.0, 'plan:a', true)).toBe(true);
});

test('groceryRemoveAndSetManual', () => {
  const c = container();
  c.grocery.addItems([groceryItem('g1', 'salt', 'Salt'), groceryItem('g2', 'milk', 'Milk')]);
  c.grocery.setManual('g1');
  expect(c.grocery.all().find((it) => it.id === 'g1')!.manual).toBe(true);
  c.grocery.remove('g2');
  expect(c.grocery.all().map((it) => it.id)).toEqual(['g1']);
});

test('planRangeAndCopyWeek', () => {
  const c = container();
  c.plan.upsert(planEntry('', 100, 'NOTE', 'Pizza night'));
  c.plan.copyWeek(98, 105);
  const next = c.plan.range(105, 111);
  expect(next).toHaveLength(1);
  expect(next[0]!.epochDay).toBe(107);
  expect(c.plan.range(98, 104)).toHaveLength(1);
});

/** 0.2.12 fill my week: only empty slots, never a recipe twice in the week; undo leaves changed meals alone. */
test('addWhereFree_andUndo', () => {
  const c = container();
  const e = (id: string, day: number, r: string): PlanEntry => planEntry(id, day, 'RECIPE', r, { recipeId: r, course: 'DINNER' });
  c.plan.upsert(e('mine', 100, 'soup'));
  const saved = c.plan.addWhereFree([e('a', 100, 'stew'), e('b', 101, 'soup'), e('c', 102, 'pie'), e('d', 103, 'pie'), e('e', 104, 'rice')], 100);
  expect(saved.map((it) => it.id)).toEqual(['c', 'e']);
  expect(c.plan.range(100, 100)[0]!.recipeId).toBe('soup');
  c.plan.upsert({ ...saved[1]!, makesExtra: true });
  expect(c.plan.removeIfUnchanged(saved)).toBe(1);
  expect(new Set(c.plan.range(0, 200).map((it) => it.id))).toEqual(new Set(['mine', 'e']));
});

/** Plan my meals (2026-11-30): addWhereFree over a range longer than a week still never repeats a recipe in it. */
test('addWhereFree_overARange', () => {
  const c = container();
  const e = (id: string, day: number, r: string): PlanEntry => planEntry(id, day, 'RECIPE', r, { recipeId: r, course: 'DINNER' });
  c.plan.upsert(e('mine', 110, 'soup'));
  const saved = c.plan.addWhereFree([e('a', 100, 'soup'), e('b', 109, 'stew'), e('c', 111, 'pie')], 100, 113);
  expect(saved.map((it) => it.id)).toEqual(['b', 'c']);
});

test('lastCookedIsTheLatestLog', () => {
  const c = container();
  const r = c.recipes.save(recipe('Eggs'));
  c.recipes.logCook(cookLog('', r.id, 5));
  c.recipes.logCook(cookLog('', r.id, 9));
  expect(c.recipes.lastCooked()).toEqual(new Map([[r.id, 9]]));
  expect(c.recipes.get(r.id)!.cookedCount).toBe(2);
});

test('moveAllCooks: every cook of a recipe moved into a family box follows it to its id there (and back)', () => {
  const c = container();
  const r = c.recipes.save(recipe('Eggs'));
  const other = c.recipes.save(recipe('Toast'));
  c.recipes.logCook(cookLog('', r.id, 5));
  c.recipes.logCook(cookLog('', r.id, 9));
  c.recipes.logCook(cookLog('', other.id, 7));
  c.recipes.moveAllCooks(r.id, 'boxA');
  expect(c.recipes.lastCooked()).toEqual(new Map([['boxA', 9], [other.id, 7]]));
  c.recipes.moveAllCooks('boxA', 'copy1');
  expect(c.recipes.lastCooked().get('copy1')).toBe(9);
  c.recipes.moveAllCooks('nothing', 'x');
  expect(c.recipes.lastCooked().has('x')).toBe(false);
});

// ---------------------------------------------------------------------------------------------- extras

test('a signed-in save queues the row and its changes with one timestamp', () => {
  const c = container('u1');
  const saved = c.recipes.save(recipe('Soup'));
  const first = c.db.syncOutbox.next(10);
  expect(first).toHaveLength(1);
  expect(first[0]!.createdAt).toBe(saved.updatedAt);
  c.recipes.setRating(saved.id, 5);
  const second = c.db.syncOutbox.next(10)[1]!;
  expect(JSON.parse(second.fieldsJson)).toEqual({ rating: 5, updatedAt: c.recipes.get(saved.id)!.updatedAt });
  c.pantry.upsert([pantryItem('p1', 'Salt')]);
  expect(c.db.syncOutbox.next(10)[2]!.fieldsJson).toContain('"fraction":1.0');
  c.grocery.addItems([groceryItem('g1', 'salt', 'Salt')]);
  expect(c.db.syncOutbox.next(10)[3]!.fieldsJson).toContain('"sortOrder":0');
});

test('stars and ease can each go back to no rating, and sync sends the clear as null', () => {
  const c = container('u1');
  const saved = c.recipes.save(recipe('Soup'));
  c.recipes.setRating(saved.id, 4);
  c.recipes.setEase(saved.id, 2);
  expect(c.recipes.get(saved.id)!).toMatchObject({ rating: 4, easeRating: 2 });
  c.recipes.setRating(saved.id, null);
  c.recipes.setEase(saved.id, null);
  expect(c.recipes.get(saved.id)!).toMatchObject({ rating: null, easeRating: null });
  const writes = c.db.syncOutbox.next(10).map((w) => JSON.parse(w.fieldsJson) as Record<string, unknown>);
  expect(writes[3]).toMatchObject({ rating: null });
  expect(writes[4]).toMatchObject({ easeRating: null });
});

test('toRecipeEntity search text, and the decoder reuses unchanged rows', () => {
  const r = mkRecipe('r2', 'Frittata', { ingredients: [ingredient('6 eggs', { name: 'eggs' })], tags: ['Breakfast', 'Quick'] });
  expect(toRecipeEntity(r).searchText).toBe('frittata eggs breakfast quick ');
  const d = new RecipeDecoder(2);
  const rows = [toRecipeEntity(r), toRecipeEntity({ ...r, id: 'r3' })];
  const a = d.decode(rows);
  const b = d.decode(rows);
  expect(b[0]).toBe(a[0]);
  expect(d.decodes).toBe(2);
  d.decode([toRecipeEntity({ ...r, id: 'r4' })]);
  d.decode(rows);
  expect(d.decodes).toBe(5); // r2 had gone (least recently used), and reading it back pushed r3 out
});

test('pantry tap drops one of five bars and wraps; undo of a draw-down puts items back', () => {
  const c = container();
  c.pantry.upsert([pantryItem('p1', 'Salt', { level: 'LOW' })]); // old scale: Low 0.33 reads as 2 bars
  expect(pantryBars(c.pantry.all()[0]!)).toBe(2);
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('LOW');
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('OUT');
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('FULL');
  expect(c.pantry.tap(pantryItem('gone', 'x'))).toBeNull();
});

test('counted items: kept in their own table, + and -, tap uses one, Count it / Use bars', () => {
  const c = container('me');
  c.pantry.upsert([pantryItem('b', 'Black beans', { category: 'PANTRY' })]);
  c.pantry.setCounted(c.pantry.all()[0]!, true);
  expect(c.pantry.all()[0]).toMatchObject({ count: 1, level: 'LOW' });
  c.pantry.setCount(c.pantry.all()[0]!, 3);
  expect(c.pantry.all()[0]).toMatchObject({ count: 3, level: 'FULL', fraction: 1, usesSinceRestock: 0 });
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('FULL');
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('LOW');
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('OUT');
  expect(c.pantry.tap(c.pantry.all()[0]!)).toBe('OUT'); // none left stays none
  expect(c.pantry.all()[0]!.count).toBe(0);
  // Room's pantry table is untouched: the count lives beside it.
  expect(c.db.sql.all('PRAGMA table_info(pantry)').map((r) => r['name'])).not.toContain('count');
  expect(c.db.pantry.countOf('b')).toBe(0);
  // The synced fields carry it; Use bars clears it (a null that wins over the old count).
  const queued = c.db.syncOutbox.nextAfter(0, 100).map((e) => e.fieldsJson).join('\n');
  expect(queued).toContain('"count":3');
  c.pantry.setCounted(c.pantry.all()[0]!, false);
  expect(c.pantry.all()[0]).toMatchObject({ count: null, level: 'OUT' });
  expect(c.db.pantry.countOf('b')).toBeNull();
  expect(c.db.syncOutbox.nextAfter(0, 100).at(-1)!.fieldsJson).toContain('"count":null');
});

test('counted items and older phones: an unknown field to them, and their level change wins', () => {
  // An older phone's document never has count; a counted one reads the same on it apart from the count.
  const can = withCount(pantryItem('b', 'Black beans'), 3);
  const json = pantryItemToJson(can);
  expect(json['count']).toBe(3);
  expect(pantryItemToJson(pantryItem('x', 'Salt'), true)).not.toHaveProperty('count');
  expect(pantryItemFromJson({ id: 'b', name: 'Black beans' }).count).toBeNull();
  // An older phone that only knows levels marks the beans out: count follows.
  const c = container();
  c.pantry.upsert([can]);
  c.pantry.setLevel(c.pantry.all()[0]!, 'OUT');
  expect(c.pantry.all()[0]).toMatchObject({ count: 0, level: 'OUT' });
  c.pantry.setLevel(c.pantry.all()[0]!, 'FULL');
  expect(c.pantry.all()[0]).toMatchObject({ count: 2, level: 'FULL' });
});

test('five bars: a full cycle of taps, the level each stores, and setBars', () => {
  const c = container();
  c.pantry.upsert([pantryItem('p1', 'Cumin', { level: 'FULL', usesSinceRestock: 2 })]);
  const seen: [number, string, number][] = [];
  for (let i = 0; i < 6; i++) {
    c.pantry.tap(c.pantry.all()[0]!);
    const it = c.pantry.all()[0]!;
    seen.push([pantryBars(it), it.level, it.fraction]);
  }
  expect(seen).toEqual([
    [4, 'FULL', 0.8], [3, 'HALF', 0.6], [2, 'HALF', 0.4], [1, 'LOW', 0.2], [0, 'OUT', 0], [5, 'FULL', 1],
  ]);
  expect(c.pantry.all()[0]!.usesSinceRestock).toBe(0); // back to full is a restock
  c.pantry.setBars(c.pantry.all()[0]!, 3);
  expect(c.pantry.all()[0]).toMatchObject({ level: 'HALF', fraction: 0.6 });
  c.pantry.setBars(c.pantry.all()[0]!, 0);
  expect(c.pantry.all()[0]).toMatchObject({ level: 'OUT', fraction: 0 });
});
