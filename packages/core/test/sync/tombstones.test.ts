// Deletes keep no content (privacy review PR-1, 2026-12-02): sync/tombstones.ts and what FirestoreSyncService does
// around it: the push clears a document that ends deleted, an installed build still applies such a delete, an offline
// phone's later edit revives the document with that phone's whole row, an older edit can't bring content back, and a
// phone unread for 90 days re-reads before it pushes so a purged document can't come back.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { LocalSyncStore } from '../../src/data/localSyncStore';
import { kx, KxNull, type JsonElement, type KxLiteral } from '../../src/kotlin/jsonElement';
import { groceryItem, pantryItem, recipe as mkRecipe, copyRecipe, ingredientFromJson, type Recipe } from '../../src/model/models';
import { planEntry } from '../../src/model/plan';
import { FieldMerge, StampedDocs, type StampedDoc } from '../../src/sync/fieldMerge';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { SyncCursors } from '../../src/sync/syncSupport';
import { TOMBSTONE_SPECS, Tombstones } from '../../src/sync/tombstones';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from './fakeSyncRemote';

const user = authUser('u1', 'cook@example.com', 'Cook', null);
const recipes = 'users/u1/recipes';
const DAY = 24 * 60 * 60 * 1000;
let now: number;
let c: DataContainer;
let auth: FakeAuthService;
let fake: FakeSyncRemote;
let sync: FirestoreSyncService;
const open: { close(): void }[] = [];

beforeEach(() => {
  now = 1_700_000_000_000;
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  auth = new FakeAuthService();
  c = DataContainer.inMemory(sql, scratch, { clock: () => now, auth });
  fake = new FakeSyncRemote();
  sync = new FirestoreSyncService(c.db, c.settings, auth, { clock: () => now, remote: () => fake, scheduler: { schedule: () => {}, cancel: () => {} }, observeAuth: false });
});
afterEach(() => {
  sync.dispose();
  open.splice(0).forEach((d) => d.close());
});

async function signIn(): Promise<void> {
  auth.setUser(user);
  await sync.onUserChanged(user.uid);
}
const text = (d: StampedDoc | null, f: string): string | null => {
  const e = d?.fields.get(f);
  return e === undefined || e instanceof KxNull ? null : (e as KxLiteral).content;
};
const isNull = (d: StampedDoc | null, f: string): boolean => d!.fields.get(f) instanceof KxNull;
const soup = (): Recipe =>
  copyRecipe(mkRecipe('', 'Grandma soup'), { ingredients: [ingredientFromJson({ raw: '1 onion' })], notes: 'Secret: a bay leaf', photoRef: 'users/u1/recipes/x/0123456789abcdef0123456789abcdef.jpg' });
/** Another phone's delete, through the same push as every phone (the fake runs Tombstones.forPush). */
const otherPhoneDeletes = (path: string, id: string, at: number): Promise<StampedDoc> => fake.push(path, id, StampedDocs.deleted(at));

// ------------------------------------------------------------------------------------------------ the shape

test('specFor: the per-person sync collections and the family plan, list and pantry; never a group recipe', () => {
  expect(Tombstones.specFor('users/u1/recipes')).toBe(TOMBSTONE_SPECS.recipes);
  expect(Tombstones.specFor('users/u1/grocery')).toBe(TOMBSTONE_SPECS.grocery);
  expect(Tombstones.specFor('families/f1/plan')).toBe(TOMBSTONE_SPECS.plan);
  expect(Tombstones.specFor('families/f1/pantry')).toBe(TOMBSTONE_SPECS.pantry);
  expect(Tombstones.specFor('groups/g1/recipes')).toBeNull();
  expect(Tombstones.specFor('groups/g1/mealTrains')).toBeNull();
  expect(Tombstones.specFor('users/u1/cooks')).toBeNull();
});

test('scrub: content cleared at the delete stamp, required fields blank, photoRef kept; a live doc untouched', () => {
  const doc = FieldMerge.merge(
    StampedDocs.stamped({ title: kx.str('Soup'), notes: kx.str('x'), photoRef: kx.str('p'), servings: kx.long(4) }, 100),
    StampedDocs.deleted(200),
  );
  const s = Tombstones.scrub(doc, TOMBSTONE_SPECS.recipes);
  expect(text(s, 'title')).toBe('');
  expect(isNull(s, 'notes') && isNull(s, 'servings')).toBe(true);
  expect(text(s, 'photoRef')).toBe('p');
  expect(StampedDocs.tsOf(s, 'notes')).toBe(200);
  expect(StampedDocs.tsOf(s, 'photoRef')).toBe(100);
  expect(StampedDocs.isDeleted(s)).toBe(true);
  // the clear never revives: merging it again changes nothing
  expect(StampedDocs.equals(FieldMerge.merge(s, s), s)).toBe(true);
  const live = StampedDocs.stamped({ title: kx.str('Soup') }, 100);
  expect(Tombstones.scrub(live, TOMBSTONE_SPECS.recipes)).toBe(live);
  // plan keeps its day and kind
  const plan = Tombstones.scrub(FieldMerge.merge(StampedDocs.stamped({ epochDay: kx.long(20000), kind: kx.str('RECIPE'), title: kx.str('Tacos') }, 1), StampedDocs.deleted(2)), TOMBSTONE_SPECS.plan);
  expect([text(plan, 'epochDay'), text(plan, 'kind'), text(plan, 'title')]).toEqual(['20000', 'RECIPE', '']);
});

test('forPush: an older edit can\'t bring content back into a cleared tombstone; a newer one revives', () => {
  const server = Tombstones.forPush(recipes, StampedDocs.stamped({ title: kx.str('Soup'), notes: kx.str('x') }, 100), StampedDocs.deleted(200)).merged;
  const older = Tombstones.forPush(recipes, server, StampedDocs.stamped({ notes: kx.str('older edit') }, 150));
  expect(StampedDocs.isDeleted(older.merged)).toBe(true);
  expect(isNull(older.merged, 'notes')).toBe(true);
  expect(StampedDocs.isEmpty(older.write)).toBe(true);
  const newer = Tombstones.forPush(recipes, server, StampedDocs.stamped({ notes: kx.str('newer edit') }, 300));
  expect(StampedDocs.isDeleted(newer.merged)).toBe(false);
  expect(text(newer.merged, 'notes')).toBe('newer edit');
});

// ------------------------------------------------------------------------------------------------ the phone

test('a delete leaves nothing of the recipe on the server (photoRef stays for the photo sweep)', async () => {
  await signIn();
  const saved = c.recipes.save(soup());
  expect(await sync.drainOnce()).toBe(true);
  // photo backup writes photoRef on its own (never part of a whole-row upload)
  fake.remoteWrite(recipes, saved.id, StampedDocs.stamped({ photoRef: kx.str('users/u1/recipes/x/0123456789abcdef0123456789abcdef.jpg') }, now + 1));
  now += 1000;
  c.recipes.delete(saved.id);
  expect(await sync.drainOnce()).toBe(true);
  const d = fake.doc(recipes, saved.id)!;
  expect(StampedDocs.isDeleted(d)).toBe(true);
  expect(text(d, 'title')).toBe('');
  for (const f of ['ingredients', 'notes', 'description', 'steps', 'tags']) expect(isNull(d, f), f).toBe(true);
  expect(text(d, 'photoRef')).toBe('users/u1/recipes/x/0123456789abcdef0123456789abcdef.jpg');
  for (const [k, t] of d.ts) if (k !== 'photoRef') expect(t, k).toBeLessThanOrEqual(StampedDocs.tsOf(d, 'isDeleted'));
  // the deleted row here still knows its photo, so the 30-day sweep can remove the backed-up copy
  expect(c.db.recipes.deletedWithPhotoRef()).toHaveLength(1);
});

test('every synced collection: the delete clears it, and the phone still applies a cleared delete from another phone', async () => {
  await signIn();
  const r = c.recipes.save(soup());
  c.pantry.upsert([pantryItem('p1', 'Saffron', { note: 'From Spain' })]);
  c.plan.upsert(planEntry('e1', 20000, 'RECIPE', 'Birthday dinner', { note: 'Surprise' }));
  c.grocery.addItems([groceryItem('g1', 'ring', 'Ring box')]);
  expect(await sync.drainOnce()).toBe(true);
  now += 1000;
  for (const [path, id] of [[recipes, r.id], ['users/u1/pantry', 'p1'], ['users/u1/plan', 'e1'], ['users/u1/grocery', 'g1']] as const) {
    const d = await otherPhoneDeletes(path, id, now);
    expect(StampedDocs.isDeleted(d)).toBe(true);
    const names = [...d.fields].filter(([k, v]) => k !== 'isDeleted' && !(v instanceof KxNull) && !(v as KxLiteral).content?.toString().match(/^$/));
    // nothing but the structural fields keeps a value
    expect(names.map(([k]) => k).filter((k) => !['photoRef', 'epochDay', 'kind'].includes(k)), path).toEqual([]);
    // what an installed build does with it: the same apply path (normalize needs title / name / key)
    sync.applyRemote(path, id, d);
  }
  expect(c.recipes.get(r.id)).toBeNull();
  expect(c.pantry.all().map((p) => p.id)).not.toContain('p1');
  expect(c.plan.range(19990, 20010).map((e) => e.id)).not.toContain('e1');
  expect(c.grocery.all().map((g) => g.id)).not.toContain('g1');
  const store = new LocalSyncStore(c.db);
  expect(store.row('RECIPES', r.id)!.deleted).toBe(true);
  expect(store.row('PLAN', 'e1')!.deleted).toBe(true);
});

test('offline phone edits a recipe someone deleted meanwhile (push first): it comes back whole, with the edit', async () => {
  await signIn();
  const saved = c.recipes.save(soup());
  expect(await sync.drainOnce()).toBe(true);
  // another phone deletes it; this phone, offline, edits the notes a minute later
  now += 1000;
  await otherPhoneDeletes(recipes, saved.id, now);
  now += 60_000;
  c.recipes.update(saved.id, (r) => copyRecipe(r, { notes: 'Edited offline' }));
  expect(await sync.drainOnce()).toBe(true);
  const d = fake.doc(recipes, saved.id)!;
  expect(StampedDocs.isDeleted(d)).toBe(false);
  expect(text(d, 'title')).toBe('Grandma soup');
  expect(text(d, 'notes')).toBe('Edited offline');
  expect(kx.toString(d.fields.get('ingredients')!)).toContain('1 onion');
  const here = c.recipes.get(saved.id)!;
  expect([here.title, here.notes, here.ingredients.length]).toEqual(['Grandma soup', 'Edited offline', 1]);
});

test('offline phone edits a deleted recipe (the delete arrives first): the row stays whole here and goes back up whole', async () => {
  await signIn();
  const saved = c.recipes.save(soup());
  expect(await sync.drainOnce()).toBe(true);
  now += 1000;
  const tomb = await otherPhoneDeletes(recipes, saved.id, now);
  now += 60_000;
  c.recipes.update(saved.id, (r) => copyRecipe(r, { notes: 'Edited offline' }));
  sync.applyRemote(recipes, saved.id, tomb); // the listener hears the delete before the drain runs
  const here = c.recipes.get(saved.id)!;
  expect([here.title, here.notes, here.ingredients.length]).toEqual(['Grandma soup', 'Edited offline', 1]);
  expect(await sync.drainOnce()).toBe(true);
  const d = fake.doc(recipes, saved.id)!;
  expect([StampedDocs.isDeleted(d), text(d, 'title'), text(d, 'notes')]).toEqual([false, 'Grandma soup', 'Edited offline']);
});

test('an edit made BEFORE the delete (a phone that was offline) loses, and can\'t put content back', async () => {
  await signIn();
  const saved = c.recipes.save(soup());
  expect(await sync.drainOnce()).toBe(true);
  now += 1000;
  c.recipes.update(saved.id, (r) => copyRecipe(r, { notes: 'Old offline edit' }));
  now += 60_000;
  await otherPhoneDeletes(recipes, saved.id, now); // later than the edit
  expect(await sync.drainOnce()).toBe(true);
  const d = fake.doc(recipes, saved.id)!;
  expect(StampedDocs.isDeleted(d)).toBe(true);
  expect(isNull(d, 'notes')).toBe(true);
  expect(c.recipes.get(saved.id)).toBeNull();
});

// ------------------------------------------------------------------------------------------------ after the purge

async function syncedThenAway(days: number): Promise<{ old: string }> {
  await signIn();
  const old = c.recipes.save(soup()).id;
  expect(await sync.drainOnce()).toBe(true);
  sync.cursors.advance(recipes, fake.modifiedOf(recipes, old), now); // a whole read, then the phone goes quiet
  // someone deletes it, and the server purges the tombstone months later
  now += 1000;
  await otherPhoneDeletes(recipes, old, now);
  fake.docs.get(recipes)!.delete(old);
  now += days * DAY;
  return { old };
}

test('a phone back after the purge horizon re-reads first: the purged recipe is dropped here and its edit never goes up', async () => {
  const { old } = await syncedThenAway(120);
  expect(sync.isStale(recipes)).toBe(true);
  c.recipes.update(old, (r) => copyRecipe(r, { notes: 'Edited after months away' }));
  const brandNew = c.recipes.save(mkRecipe('', 'New while away')).id;
  const reads = fake.reads;
  expect(await sync.drainOnce()).toBe(true);
  expect(fake.reads).toBeGreaterThan(reads);
  expect(fake.doc(recipes, old)).toBeNull(); // not resurrected
  expect(c.recipes.get(old)).toBeNull();
  expect(new LocalSyncStore(c.db).row('RECIPES', old)!.deleted).toBe(true);
  expect(text(fake.doc(recipes, brandNew), 'title')).toBe('New while away'); // never synced = new: it goes up
  expect(sync.isStale(recipes)).toBe(false);
  expect(c.db.syncOutbox.count()).toBe(0);
});

test('offline when it comes back: nothing is pushed until the re-read works', async () => {
  const { old } = await syncedThenAway(120);
  c.recipes.update(old, (r) => copyRecipe(r, { notes: 'x' }));
  fake.serverUnreachable = true;
  expect(await sync.drainOnce()).toBe(false);
  expect(fake.doc(recipes, old)).toBeNull();
  expect(c.db.syncOutbox.count()).toBeGreaterThan(0);
});

test('read whole within 90 days: no extra read before a push', async () => {
  await signIn();
  const id = c.recipes.save(soup()).id;
  expect(await sync.drainOnce()).toBe(true);
  sync.cursors.advance(recipes, fake.modifiedOf(recipes, id), now);
  now += 89 * DAY;
  expect(sync.isStale(recipes)).toBe(false);
  c.recipes.update(id, (r) => copyRecipe(r, { notes: 'y' }));
  const reads = fake.reads;
  expect(await sync.drainOnce()).toBe(true);
  expect(fake.reads).toBe(reads);
  expect(SyncCursors.RECONCILE_AFTER).toBe(90 * DAY);
  expect(SyncCursors.RECONCILE_AFTER * 2).toBeLessThanOrEqual(180 * DAY); // the server's PURGE_AFTER_DAYS
  expect(SyncCursors.FULL_EVERY).toBeLessThan(SyncCursors.RECONCILE_AFTER);
});

test('the field value types are still what installed builds expect', () => {
  const blanks: JsonElement[] = Object.values(TOMBSTONE_SPECS).flatMap((s) => Object.values(s.blank));
  for (const b of blanks) expect(kx.toString(b)).toBe('""');
});
