// Twin of the repository cases in coquina_flutter test/services/tidy/tidy_core_test.dart (Kotlin TidyCoreTest):
// applying, undo, the stale guards and one account's undo list. The sync halves of those tests (only changed fields
// go out, a merged copy's delete reaches the server) are covered by the outbox and sync suites.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { cookLog } from '../../src/data/repositories';
import { TidyRepository } from '../../src/data/tidyRepository';
import { TidyStore, undoBatch } from '../../src/data/tidyStore';
import { GroceryLists } from '../../src/grocery/merger';
import { copyRecipe, groceryItem, pantryItem, recipe, type Recipe } from '../../src/model/models';
import { planEntry } from '../../src/model/plan';
import { step } from '../../src/model/units';
import { withFraction } from '../../src/pantry/draw';
import { IngredientParser } from '../../src/parse/parsing';
import { cleanedText } from '../../src/tidy/cleanUp';
import { organizeSuggestion } from '../../src/tidy/organize';
import { PantryTidy } from '../../src/tidy/pantryTidy';
import { nodeFiles } from './nodeFiles';
import { nodeSql } from './nodeSql';

let now = 1000;
let auth: FakeAuthService;
let c: DataContainer;
const dirs: string[] = [];

beforeEach(() => {
  now = 1000;
  auth = new FakeAuthService();
  c = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => now++, auth });
});
afterEach(() => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const save = (title: string, lines: string[]): Recipe =>
  c.recipes.save(recipe('', title, { ingredients: lines.map((l) => IngredientParser.parse(l)), steps: [step('Mix it.')] }));

test('organize applies, undoes and skips stale', () => {
  const a = save('Chili', ['1 lb beef']);
  const b = save('Cake', ['2 eggs']);
  // Another phone (or screen) tagged b after the review was made.
  c.recipes.update(b.id, (it) => copyRecipe(it, { tags: ['Sweet'] }));
  const s = (r: Recipe) => [r, organizeSuggestion(r.id, ['DINNER'], ['Beef'], 'Texan')] as const;
  const r = c.tidy.applyOrganize([s(a), s(b)], false);
  expect(r.changed).toBe(1);
  expect(r.stale).toEqual(['Cake']);
  expect(c.recipes.get(a.id)!.tags).toEqual(['Beef', 'Texan']);
  expect(c.recipes.get(b.id)!.tags).toEqual(['Sweet']);
  // Tags edited since: Undo leaves those and still puts the course back.
  c.recipes.update(a.id, (it) => copyRecipe(it, { tags: [...it.tags, 'Mine'] }));
  const u = c.tidy.undo(r.batchId!);
  expect(u.leftAlone).toBe(1);
  expect(c.recipes.get(a.id)!.tags).toEqual(['Beef', 'Texan', 'Mine']);
  expect(c.recipes.get(a.id)!.courses).toEqual([]);
  expect(c.tidy.undoable()).toEqual([]);
});

test('clean up: the original comes back, and a removed recipe is never written', () => {
  const a = save('chili', ['1 lb beef']);
  const r = c.tidy.applyCleanUp([[a, cleanedText('Chili', ['1 lb beef'], ['Mix it.'], [])]]);
  expect(c.recipes.get(a.id)!.title).toBe('Chili');
  c.tidy.undo(r.batchId!);
  expect(c.recipes.get(a.id)!.title).toBe('chili');
  c.recipes.delete(a.id);
  expect(c.tidy.applyCleanUp([[a, cleanedText('X', ['1 lb beef'], ['Mix it.'], [])]]).stale).toEqual(['chili']);
  expect(c.recipes.get(a.id)).toBeNull();
});

test('a stale recipe is not even touched', () => {
  const a = save('Chili', ['1 lb beef']);
  const edited = c.recipes.update(a.id, (it) => copyRecipe(it, { title: 'Edited' }))!;
  c.tidy.applyCleanUp([[a, cleanedText('New', ['1 lb beef'], ['Mix it.'], [])]]);
  expect(c.recipes.get(a.id)).toEqual(edited);
});

test('the store survives on disk and belongs to one account', () => {
  const d = mkdtempSync(join(tmpdir(), 'coquina-tidy-')).replace(/\\/g, '/');
  dirs.push(d);
  const file = `${d}/tidy.json`;
  const batch = undoBatch('b1', 'PANTRY', 'x', 1, { uid: 'u1', removed: [recipe('r', 'R')] });
  new TidyStore(nodeFiles, file).update((it) => ({ ...it, batches: [batch], notDuplicates: ['a|b'] }));
  const again = new TidyStore(nodeFiles, file);
  expect(again.load().batches).toEqual([batch]);
  expect(again.load().notDuplicates).toEqual(['a|b']);
  const repo = new TidyRepository(c.db, c.recipes, c.pantry, c.plan, c.grocery, again, () => 1, () => 'someone-else');
  expect(repo.undoable()).toEqual([]);
  expect(repo.undo('b1')).toEqual({ restored: 0, leftAlone: 0 });
  expect(c.recipes.get('r')).toBeNull();
});

test('merge repoints everything and undoes', () => {
  auth.setUser(authUser('u1', null, 'Cook', null));
  const keep = save('Chili', ['1 lb beef', '1 onion']);
  const other = save('Chili', ['1 lb beef']);
  c.plan.upsert(planEntry('p1', 100, 'RECIPE', 'Chili', { recipeId: other.id }));
  c.plan.upsert(planEntry('p2', 101, 'RECIPE', 'Soup', { recipeId: 'else' }));
  c.recipes.logCook(cookLog('l1', other.id, 5, { rating: 4, note: 'good' }));
  c.grocery.addItems([groceryItem('g1', 'beef', 'Beef', { sources: [GroceryLists.recipeSource(other.id), 'plan:p1'] })]);
  const k = c.recipes.get(keep.id)!;
  const o = c.recipes.get(other.id)!;

  const r = c.tidy.mergeDuplicates(k, [o]);
  expect(r.changed).toBe(1);
  expect(c.recipes.get(other.id)).toBeNull();
  const merged = c.recipes.get(keep.id)!;
  expect(merged.rating).toBe(4);
  expect(merged.cookedCount).toBe(1);
  expect(c.plan.range(100, 100).map((it) => it.recipeId)).toEqual([keep.id]);
  expect(c.plan.range(101, 101).map((it) => it.recipeId)).toEqual(['else']);
  expect(c.db.cookLog.idsFor(keep.id)).toEqual(['l1']);
  expect(c.grocery.all().map((it) => it.sources)).toEqual([[GroceryLists.recipeSource(keep.id), 'plan:p1']]);

  const u = c.tidy.undo(r.batchId!);
  expect(u.leftAlone).toBe(0);
  expect({ ...c.recipes.get(other.id)!, updatedAt: 0 }).toEqual({ ...o, updatedAt: 0 });
  expect({ ...c.recipes.get(keep.id)!, updatedAt: 0 }).toEqual({ ...k, updatedAt: 0 });
  expect(c.plan.range(100, 100).map((it) => it.recipeId)).toEqual([other.id]);
  expect(c.db.cookLog.idsFor(other.id)).toEqual(['l1']);
  expect(c.grocery.all().map((it) => it.sources)).toEqual([[GroceryLists.recipeSource(other.id), 'plan:p1']]);
});

test('merge refuses when a copy changed meanwhile', () => {
  const keep = save('Chili', ['1 lb beef']);
  const other = save('Chili', ['1 lb beef']);
  c.recipes.setRating(other.id, 5);
  const r = c.tidy.mergeDuplicates(keep, [other]);
  expect(r.changed).toBe(0);
  expect(r.stale).toEqual(['Chili']);
  expect(c.recipes.get(other.id)).not.toBeNull();
  c.tidy.markNotDuplicates([keep, other]);
  expect(c.tidy.notDuplicates().size).toBe(1);
});

test('pantry: merge, undo and stale', () => {
  const a = withFraction(pantryItem('a', 'Egg', { category: 'FRIDGE' }), 0.2);
  const b = withFraction(pantryItem('b', 'eggs', { category: 'FRIDGE' }), 0.9);
  c.pantry.upsert([a, b]);
  const review = PantryTidy.merges(c.pantry.all());
  const r = c.tidy.mergePantry(review);
  expect(r.changed).toBe(1);
  // Todd (2026-12-01): one item with a container per row.
  expect(c.pantry.all().map((it) => [...(it.containers ?? [])].sort())).toEqual([[0.2, 0.9]]);
  expect(c.tidy.undo(r.batchId!).leftAlone).toBe(0);
  expect(Object.fromEntries(c.pantry.all().map((it) => [it.id, it.fraction]))).toEqual({ a: 0.2, b: 0.9 });
  // Someone used an egg since the review: nothing is merged.
  c.pantry.setLevel(c.pantry.all().find((it) => it.id === 'a')!, 'OUT');
  expect(c.tidy.mergePantry(review).changed).toBe(0);
  expect(c.pantry.all().length).toBe(2);
});

test('apply stays undoable as one batch', () => {
  const all = [1, 2, 3, 4, 5].map((i) => save(`R${i}`, ['1 egg']));
  c.tidy.applyOrganize(all.map((it) => [it, organizeSuggestion(it.id, ['DINNER'], ['Quick'], '')] as const), false);
  for (const it of all) expect(c.recipes.get(it.id)!.tags).toEqual(['Quick']);
  const batch = c.tidy.undoable();
  expect(batch.length).toBe(1);
  expect(batch[0]!.recipes.length).toBe(5);
  expect(c.tidy.undo(batch[0]!.id)).toEqual({ restored: 5, leftAlone: 0 });
  for (const it of all) expect(c.recipes.get(it.id)!.tags).toEqual([]);
});

test('undo of a cut-short batch puts back what was written and leaves the rest', () => {
  const a = save('A', ['1 egg']);
  const b = save('B', ['1 egg']);
  const x = save('X', ['1 egg']);
  c.recipes.update(a.id, (it) => copyRecipe(it, { tags: ['T'] }));
  const changes = [a, b].map((it) => ({ before: it, after: copyRecipe(it, { tags: ['T'] }) }));
  c.tidyStore.update((it) => ({ ...it, batches: [undoBatch('cut', 'ORGANIZE', 'x', 1, { recipes: changes, removed: [x] })] }));
  expect(c.tidy.undo('cut').leftAlone).toBe(0);
  for (const it of [a, b]) expect(c.recipes.get(it.id)!.tags).toEqual([]);
  expect(c.recipes.get(x.id)).not.toBeNull();
});

test('dismiss drops this account\'s batches only, and changes nothing in the box', () => {
  c.tidyStore.update((it) => ({
    ...it,
    batches: [undoBatch('mine', 'PANTRY', 'x', 1), undoBatch('theirs', 'PANTRY', 'x', 1, { uid: 'u9' })],
  }));
  c.tidy.dismiss();
  expect(c.tidyStore.load().batches.map((it) => it.id)).toEqual(['theirs']);
});
