// Twin of the SyncMappers part of coquina_flutter test/services/sync/sync_wire_parity_test.dart. The fixture was
// recorded by WireProbe.kt from the real compiled Kotlin models (0.2.13, kotlinx 1.13.0): for each of 46 documents
// (recipes, pantry, plan, grocery: valid, legacy, stale, junk), SyncMappers.normalize's output (null = undecodable)
// and the whole-row upload text a new recipe queues. The Firestore value-type checks come with the Firestore sync
// service. SYNC_WIRE_PARITY_FILE points the sweep at another copy (the tamper check).
//
// Accepted deviation: a stamp past 2^53 (recipe-updatedAt-huge, Long.MAX_VALUE) cannot be a JS number, so the model
// decoders refuse it and that document is skipped (Kotlin keeps it). No Coquina writer produces such a time.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncMappers, SyncOutboxWriter, type SyncCollection } from '../../src/data/syncOutboxWriter';
import { kx, KxObject } from '../../src/kotlin/jsonElement';
import { recipeFromJson } from '../../src/model/models';
import { nodeSql } from './nodeSql';

interface Doc {
  name: string;
  kind: 'recipe' | 'pantry' | 'plan' | 'grocery';
  id: string;
  fieldsText: string;
  normalized: string | null;
  newObjectUpload?: string | null;
}

const file = process.env.SYNC_WIRE_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'sync', 'sync_wire_parity.json');
const allDocs = (JSON.parse(readFileSync(file, 'utf8')) as { docs: Doc[] }).docs;
const UNSAFE_LONGS = new Set(['recipe-updatedAt-huge']);
const docs = allDocs.filter((d) => !UNSAFE_LONGS.has(d.name));
const collection = (k: Doc['kind']): SyncCollection => ({ recipe: 'RECIPES', pantry: 'PANTRY', plan: 'PLAN', grocery: 'GROCERY' } as const)[k];
const fieldsOf = (text: string): Map<string, ReturnType<typeof kx.parse>> => new Map((kx.parse(text) as KxObject).content);

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

test('the fixture covers all four collections, decodable and refused documents', () => {
  expect(allDocs).toHaveLength(46);
  expect(docs).toHaveLength(46 - UNSAFE_LONGS.size);
  expect(new Set(docs.map((d) => d.kind))).toEqual(new Set(['recipe', 'pantry', 'plan', 'grocery']));
  expect(docs.filter((d) => d.normalized === null).length).toBeGreaterThanOrEqual(10);
});

test('SyncMappers.normalize equals Kotlin (decode + full field map, key order and number text included)', () => {
  const problems: string[] = [];
  for (const d of docs) {
    const got = SyncMappers.normalize(collection(d.kind), d.id, fieldsOf(d.fieldsText));
    const text = got === null ? null : kx.toString(new KxObject(got));
    if (text !== d.normalized) {
      problems.push(`${d.name}:\n  Kotlin ${d.normalized}\n  TS     ${text}`);
      continue;
    }
    if (got !== null) {
      // Idempotent: a Kotlin-written document read back writes exactly the same fields again.
      const again = SyncMappers.normalize(collection(d.kind), d.id, got)!;
      if (kx.toString(new KxObject(again)) !== d.normalized) problems.push(`${d.name}: not idempotent`);
    }
  }
  expect(problems).toEqual([]);
});

test('the unsafe-long document is refused rather than mangled', () => {
  for (const d of allDocs.filter((x) => UNSAFE_LONGS.has(x.name))) expect(SyncMappers.normalize(collection(d.kind), d.id, fieldsOf(d.fieldsText))).toBeNull();
});

test('a new recipe saved signed in is queued with exactly the Kotlin whole-row text (no photoRef)', () => {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  const outbox = new SyncOutboxWriter(db, () => 'u1', () => 99);
  const uploads = docs.filter((d) => d.newObjectUpload != null);
  expect(uploads.length).toBeGreaterThan(0);
  for (const d of uploads) {
    const m = fieldsOf(d.normalized!);
    m.set('id', kx.str(d.id));
    const r = recipeFromJson(kx.toPlain(new KxObject(m)));
    db.syncOutbox.clear();
    outbox.recipe(null, r, 1);
    const queued = db.syncOutbox.next(1);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.fieldsJson, d.name).toBe(d.newObjectUpload);
    expect(queued[0]!.collection).toBe('users/u1/recipes');
    expect(queued[0]!.writerUid).toBe('u1');
    expect(queued[0]!.createdAt).toBe(1);
  }
});

test('signed out nothing is queued; a change queues only the changed fields; a delete is a tombstone', () => {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  let uid: string | null = null;
  const outbox = new SyncOutboxWriter(db, () => uid, () => 5);
  const r = recipeFromJson({ id: 'r1', title: 'Soup' });
  outbox.recipe(null, r);
  expect(db.syncOutbox.count()).toBe(0);
  uid = 'u1';
  outbox.recipe(r, { ...r, title: 'Stew', rating: null });
  expect(db.syncOutbox.next(5).map((e) => e.fieldsJson)).toEqual(['{"title":"Stew"}']);
  outbox.recipe(r, r);
  expect(db.syncOutbox.count()).toBe(1);
  outbox.deleted('RECIPES', 'r1');
  expect(db.syncOutbox.next(5)[1]).toMatchObject({ collection: 'users/u1/recipes', docId: 'r1', fieldsJson: '{"isDeleted":true}', createdAt: 5 });
  // A row another account made here but never sent waits for that account.
  db.syncOutbox.markOwned([{ tableName: 'pantry!', docId: 'p1', uid: 'u0' }]);
  outbox.deleted('PANTRY', 'p1', 7);
  expect(db.syncOutbox.next(5)[2]).toMatchObject({ collection: 'users/u0/pantry', writerUid: 'u0' });
  // A local photo path is never uploaded.
  outbox.recipe(r, { ...r, photo: '/data/user/0/x.jpg' });
  expect(db.syncOutbox.count()).toBe(3);
  expect(outbox.dropQueued('users/u1/recipes', 'r1')).toBe(2);
});
