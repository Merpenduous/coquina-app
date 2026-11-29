// The DAOs over a fresh version-6 recipe.db (in memory): round trips, Room's @Upsert, soft deletes, enum checks,
// watchers and transactions. Mirrors the DAO calls of coquina_flutter test/data/migration_test.dart
// (roomOpensAMigratedDatabaseAndTheNewDaosWork, migrate5To6AddsPhotoBackupAndKeepsCooks).
import { afterEach, expect, test } from 'vitest';
import {
  cookLogEntity,
  mealTrainEntity,
  mealTrainSlotEntity,
  pantryEntity,
  planEntity,
  RecipeDatabase,
  recipeEntity,
  syncOutboxEntity,
  type MealTrainEntity,
} from '../../src/data/recipeDatabase';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { nodeSql } from './nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function fresh(): RecipeDatabase {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  return new RecipeDatabase(sql);
}

test('recipes: upsert writes every column, soft delete hides the row, observe follows writes', () => {
  const db = fresh();
  const r = recipeEntity({ id: 'r1', boxId: 'my-box', title: 'Soup', searchText: 'soup ', favorite: false, json: '{}', createdAt: 1, updatedAt: 2, remoteId: 'x' });
  db.recipes.upsert(r);
  expect(db.recipes.get('r1')).toEqual(r);
  db.recipes.upsert({ ...r, remoteId: null, favorite: true, updatedAt: 3 });
  expect(db.recipes.get('r1')).toEqual({ ...r, remoteId: null, favorite: true, updatedAt: 3 });
  const seen: number[] = [];
  const sub = db.recipes.observeAll((rows) => seen.push(rows.length));
  db.recipes.upsertAll([{ ...r, id: 'r2' }, { ...r, id: 'r3' }]);
  db.recipes.softDelete('r1', 9);
  sub.close();
  db.recipes.softDelete('r2', 9);
  expect(seen).toEqual([1, 3, 2]); // one emission per transaction
  expect(db.recipes.count()).toBe(1);
  expect(db.recipes.get('r1')).toBeNull();
  expect(db.recipes.deletedIds().sort()).toEqual(['r1', 'r2']);
  db.recipes.setJson('r1', '{"photoRef":"users/u/x"}');
  expect(db.recipes.deletedWithPhotoRef()).toEqual(['{"photoRef":"users/u/x"}']);
});

test('pantry and plan: enums by Kotlin name, fraction default, unknown names throw', () => {
  const db = fresh();
  db.pantry.upsertAll([pantryEntity({ id: 'p1', name: 'salt', category: 'SPICES', level: 'LOW', note: null, usesSinceRestock: 0, updatedAt: 1 })]);
  expect(db.pantry.all()[0]!.fraction).toBe(0.33);
  db.plan.upsertAll([planEntity({ id: 'e1', epochDay: 20000, kind: 'RECIPE', title: 'Soup', recipeId: 'r1', servings: 2, note: null, makesExtra: false, updatedAt: 1 })]);
  expect(db.plan.range(19999, 20001)[0]!.course).toBeNull();
  db.sql.exec("UPDATE plan SET kind = 'BOGUS'");
  expect(() => db.plan.range(0, 30000)).toThrow(/unknown value: BOGUS/);
});

test('cook log and photo notes', () => {
  const db = fresh();
  db.cookLog.upsert(cookLogEntity({ id: 'c1', recipeId: 'r1', cookedAt: 5, rating: null, note: null, photo: 'file:///x.jpg' }));
  db.cookLog.upsert(cookLogEntity({ id: 'c2', recipeId: 'r1', cookedAt: 7, rating: 4, note: 'ok', photo: null }));
  expect(db.cookLog.lastCooked()).toEqual([{ recipeId: 'r1', cookedAt: 7 }]);
  expect(db.cookLog.withPhotos().map((c) => c.id)).toEqual(['c1']);
  db.cookLog.move(['c1'], 'r1', 'r2');
  expect(db.cookLog.idsFor('r2')).toEqual(['c1']);
  db.cookLog.setPhotoRef('c1', 'ref');
  db.cookLog.dropRefWithPhoto('c1', 'ref');
  expect(db.cookLog.get('c1')!.photoRef).toBeNull();
  const note = { key: 'k', uid: 'u', kind: 'DELETE', at: 1 };
  db.photoNotes.addIfNew(note);
  db.photoNotes.addIfNew({ ...note, at: 2 });
  expect(db.photoNotes.of('u')).toEqual([note]);
  db.photoNotes.put({ ...note, at: 3 });
  expect(db.photoNotes.of('u')).toEqual([{ ...note, at: 3 }]);
});

test('meal trains, slots and the outbox (roomOpensAMigratedDatabaseAndTheNewDaosWork)', () => {
  const db = fresh();
  const train: MealTrainEntity = mealTrainEntity({
    id: 't1', groupId: 'g1', organizerUid: 'u1', recipientName: 'The Parkers', address: null, dropoffWindow: '5-6 pm', householdSize: 4,
    allergies: 'nuts', notes: null, startEpochDay: 20000, endEpochDay: 20013, daysNeededMask: 21, giftCardOk: true, createdAt: 1, updatedAt: 1,
  });
  db.mealTrains.upsert(train);
  db.mealTrains.upsertSlots([
    mealTrainSlotEntity({ id: 's2', trainId: 't1', epochDay: 20002, volunteerUid: null, volunteerName: null, dishTitle: null, recipeId: null, takeout: false, note: null, updatedAt: 1 }),
    mealTrainSlotEntity({ id: 's1', trainId: 't1', epochDay: 20000, volunteerUid: 'u2', volunteerName: 'Sam', dishTitle: 'Lasagna', recipeId: null, takeout: false, note: null, updatedAt: 1 }),
  ]);
  expect(db.mealTrains.forGroup('g1').map((t) => t.id)).toEqual(['t1']);
  expect(db.mealTrains.get('t1')).toEqual(train);
  expect(db.mealTrains.slots('t1').map((s) => s.id)).toEqual(['s1', 's2']);
  db.mealTrains.softDeleteSlot('s2', 9);
  expect(db.mealTrains.slots('t1').map((s) => s.id)).toEqual(['s1']);
  expect(db.mealTrains.pendingSlots()).toHaveLength(2);
  db.mealTrains.markSlotSynced('s1', 1);
  expect(db.mealTrains.pendingSlots().map((s) => s.id)).toEqual(['s2']);

  const out = db.syncOutbox;
  const a = out.enqueue(syncOutboxEntity({ collection: 'users/u1/recipes', docId: 'r1', fieldsJson: '{}', createdAt: 1 }));
  out.enqueue(syncOutboxEntity({ collection: 'users/u1/recipes', docId: 'r2', fieldsJson: '{}', createdAt: 2 }));
  const counts: number[] = [];
  const sub = out.observeCount((n) => counts.push(n));
  out.markAttempt(a);
  expect(out.next(1)[0]!.attempts).toBe(1);
  out.delete([a]);
  expect(out.next(10).map((e) => e.docId)).toEqual(['r2']);
  out.clear();
  sub.close();
  expect(out.count()).toBe(0);
  expect(counts).toEqual([2, 2, 1, 0]);
});

test('outbox ownership queries', () => {
  const db = fresh();
  const out = db.syncOutbox;
  out.enqueue(syncOutboxEntity({ collection: 'users/u1/recipes', docId: 'r1', fieldsJson: '{}', createdAt: 1 }));
  out.enqueue(syncOutboxEntity({ collection: 'users/u2/recipes', docId: 'r2', fieldsJson: '{}', createdAt: 1 }));
  out.enqueue(syncOutboxEntity({ collection: 'groups/g/mealTrains', docId: 't1', fieldsJson: '{}', createdAt: 1 }));
  out.enqueue(syncOutboxEntity({ collection: 'groups/g/mealTrains', docId: 't2', fieldsJson: '{}', createdAt: 1, writerUid: 'u2' }));
  expect(out.countFor('u1')).toBe(2);
  expect(out.othersQueued('u1')).toEqual([{ collection: 'users/u2/recipes', docId: 'r2' }]);
  out.tagUntagged('u1');
  expect(out.next(10).map((e) => e.writerUid)).toEqual([null, null, 'u1', 'u2']);
  out.deleteUserPathsExcept('u1');
  expect(out.next(10).map((e) => e.docId)).toEqual(['r1', 't1', 't2']);

  db.recipes.upsert(recipeEntity({ id: 'r9', boxId: 'b', title: 't', searchText: 't', favorite: false, json: '{}', createdAt: 1, updatedAt: 1 }));
  out.markOwned([{ tableName: 'recipes', docId: 'r9', uid: 'u2' }, { tableName: 'recipes!', docId: 'r8', uid: 'u1' }]);
  db.cookLog.upsert(cookLogEntity({ id: 'c1', recipeId: 'r9', cookedAt: 1, rating: null, note: null, photo: null }));
  out.leaveCooksToOthers('u1');
  expect(db.cookLog.get('c1')!.ownerUid).toBe('u2');
  expect(out.ownedByOthers('recipes', 'u1')).toEqual(['r9']);
  expect(out.isOwned('recipes', 'r9')).toBe(1);
  out.forgetNeverSent('u1');
  expect(out.isOwned('recipes!', 'r8')).toBe(0);
  out.deleteRecipesOwnedByOthers('u1');
  expect(db.recipes.get('r9')).toBeNull();
  out.forgetOwnersExcept('u1');
  expect(out.othersRows('recipes', 'u1')).toEqual([]);
});

test('a failed transaction rolls back and tells no watcher', () => {
  const db = fresh();
  const seen: number[] = [];
  db.recipes.observeAll((rows) => seen.push(rows.length));
  const r = recipeEntity({ id: 'r1', boxId: 'b', title: 't', searchText: 't', favorite: false, json: '{}', createdAt: 1, updatedAt: 1 });
  expect(() =>
    db.transaction(() => {
      db.recipes.upsert(r);
      throw new Error('stop');
    }),
  ).toThrow('stop');
  expect(db.recipes.count()).toBe(0);
  expect(seen).toEqual([0]);
});
