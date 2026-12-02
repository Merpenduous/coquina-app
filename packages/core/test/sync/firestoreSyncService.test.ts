// Twin of coquina_flutter test/services/sync/firestore_sync_service_test.dart (Kotlin FirestoreSyncServiceTest.kt, 15
// tests): outbox enqueue (repository hooks) and drain/apply against FakeSyncRemote, plus a few extras (delta cursors,
// account switching, parking).
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser, SyncStatuses, type SyncStatus } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { LocalSyncStore } from '../../src/data/localSyncStore';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { kx, type KxLiteral } from '../../src/kotlin/jsonElement';
import { groceryItem, pantryItem, recipe as mkRecipe, copyRecipe, withCount, type Recipe } from '../../src/model/models';
import { planEntry } from '../../src/model/plan';
import { StampedDocs, type StampedDoc } from '../../src/sync/fieldMerge';
import { FirestoreSyncService, syncStatusOf, WAITING_FOR_RULES } from '../../src/sync/firestoreSyncService';
import { nodeSql } from '../data/nodeSql';
import { Denied, FakeSyncRemote, Invalid, Offline } from './fakeSyncRemote';

const user = authUser('u1', 'cook@example.com', 'Cook', null);
const recipes = 'users/u1/recipes';
let now: number;
let scheduled: number;
let c: DataContainer;
let auth: FakeAuthService;
let fake: FakeSyncRemote;
let sync: FirestoreSyncService;
const open: { close(): void }[] = [];

beforeEach(() => {
  now = 1000;
  scheduled = 0;
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  auth = new FakeAuthService();
  c = DataContainer.inMemory(sql, scratch, { clock: () => now, auth });
  fake = new FakeSyncRemote();
  sync = new FirestoreSyncService(c.db, c.settings, auth, {
    clock: () => now,
    remote: () => fake,
    scheduler: { schedule: () => scheduled++, cancel: () => {} },
    observeAuth: false,
  });
});
afterEach(() => {
  sync.dispose();
  open.splice(0).forEach((d) => d.close());
});

async function signIn(): Promise<void> {
  auth.setUser(user);
  await sync.onUserChanged(user.uid);
}
const recipe = (title: string): Recipe => mkRecipe('', title);
const content = (d: StampedDoc | null, f: string): string => (d!.fields.get(f) as KxLiteral).content;
const stamped = (fields: Record<string, ReturnType<typeof kx.str> | ReturnType<typeof kx.long>>, at: number): StampedDoc => StampedDocs.stamped(fields, at);
const status = (): SyncStatus => sync.status.value;

test('signedOutWritesQueueNothing', () => {
  c.recipes.save(recipe('Soup'));
  expect(c.db.syncOutbox.count()).toBe(0);
  expect(syncStatusOf(null, 0, false, null)).toEqual(SyncStatuses.signedOut);
});

test('editsQueueOnlyChangedFields', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  now = 2000;
  c.recipes.toggleFavorite(saved.id);
  const rows = c.db.syncOutbox.next(10);
  expect(rows).toHaveLength(2);
  expect(rows[0]!.collection).toBe(recipes);
  expect(new Set(LocalSyncStore.parseFields(rows[1]!.fieldsJson).keys())).toEqual(new Set(['favorite', 'updatedAt']));
  expect(rows[1]!.createdAt).toBe(2000);
});

test('deleteQueuesTombstone', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  now = 3000;
  c.recipes.delete(saved.id);
  const last = c.db.syncOutbox.next(10).at(-1)!;
  expect(last.fieldsJson).toBe('{"isDeleted":true}');
  expect(await sync.drainOnce()).toBe(true);
  expect(StampedDocs.isDeleted(fake.doc(recipes, saved.id)!)).toBe(true);
});

test('drainPushesAndEmptiesOutbox', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  c.pantry.upsert([pantryItem('p1', 'Salt')]);
  c.plan.upsert(planEntry('pl1', 20000, 'NOTE', 'Out'));
  c.grocery.addItems([groceryItem('g1', 'egg', 'Eggs')]);
  expect(await sync.drainOnce()).toBe(true);
  expect(c.db.syncOutbox.count()).toBe(0);
  expect(content(fake.doc(recipes, saved.id), 'title')).toBe('Soup');
  expect(StampedDocs.tsOf(fake.doc(recipes, saved.id)!, 'title')).toBe(1000);
  expect(fake.doc('users/u1/pantry', 'p1')).not.toBeNull();
  expect(fake.doc('users/u1/plan', 'pl1')).not.toBeNull();
  expect(kx.equals(fake.doc('users/u1/grocery', 'g1')!.fields.get(SyncMappers.SORT_ORDER), kx.long(0))).toBe(true);
  expect(kx.toString(fake.doc('users/u1/pantry', 'p1')!.fields.get('fraction')!)).toBe('1.0');
  expect(new LocalSyncStore(c.db).row('RECIPES', saved.id)!.pendingSync).toBe(false);
  expect(c.settings.lastSyncAt.value).toBe(1000);
});

test('firstSignInUploadsExistingLocalData', async () => {
  const a = c.recipes.save(recipe('Before sign-in'));
  c.pantry.upsert([pantryItem('p1', 'Salt')]);
  expect(c.db.syncOutbox.count()).toBe(0);
  await signIn();
  expect(c.db.syncOutbox.count()).toBe(2);
  expect(scheduled).toBeGreaterThan(0);
  expect(await sync.drainOnce()).toBe(true);
  expect(content(fake.doc(recipes, a.id), 'title')).toBe('Before sign-in');
  expect(fake.doc('users/u1/pantry', 'p1')).not.toBeNull();
  // Nothing is uploaded twice: rows are synced now.
  expect(sync.enqueueUnsynced()).toBe(0);
});

test('concurrentEditsToDifferentFieldsBothSurvive', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  expect(await sync.drainOnce()).toBe(true);
  // Other phone changes the notes at t=5000 ...
  fake.remoteWrite(recipes, saved.id, stamped({ notes: kx.str('Add basil') }, 5000));
  // ... while this phone (offline) renames it at t=6000.
  now = 6000;
  c.recipes.update(saved.id, (it) => copyRecipe(it, { title: 'Tomato soup' }));
  expect(await sync.drainOnce()).toBe(true);
  const local = c.recipes.get(saved.id)!;
  expect(local.title).toBe('Tomato soup');
  expect(local.notes).toBe('Add basil');
  const server = fake.doc(recipes, saved.id)!;
  expect(content(server, 'title')).toBe('Tomato soup');
  expect(content(server, 'notes')).toBe('Add basil');
});

test('remoteChangeAppliesButNewerQueuedLocalFieldWins', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  expect(await sync.drainOnce()).toBe(true);
  now = 9000;
  c.recipes.update(saved.id, (it) => copyRecipe(it, { title: 'Local title' })); // queued, not pushed
  sync.applyRemote(recipes, saved.id, stamped({ title: kx.str('Remote title'), notes: kx.str('Remote notes') }, 8000));
  const local = c.recipes.get(saved.id)!;
  expect(local.title).toBe('Local title');
  expect(local.notes).toBe('Remote notes');
  expect(new LocalSyncStore(c.db).row('RECIPES', saved.id)!.pendingSync).toBe(true);
});

test('remoteNewerFieldReplacesLocal', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  expect(await sync.drainOnce()).toBe(true);
  sync.applyRemote(recipes, saved.id, stamped({ title: kx.str('Better soup') }, 5000));
  expect(c.recipes.get(saved.id)!.title).toBe('Better soup');
  expect(c.db.syncOutbox.count()).toBe(0); // applying remote never queues an echo
});

test('remoteDeleteHidesAndRemoteNewRecipeAppears', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  expect(await sync.drainOnce()).toBe(true);
  sync.applyRemote(recipes, saved.id, StampedDocs.deleted(5000));
  expect(c.recipes.get(saved.id)).toBeNull();
  sync.applyRemote(recipes, 'fromOtherPhone', stamped({ title: kx.str('Chili'), updatedAt: kx.long(5000) }, 5000));
  expect(c.recipes.get('fromOtherPhone')!.title).toBe('Chili');
  // A document that is incomplete for the model is skipped, not crashed on.
  sync.applyRemote(recipes, 'junk', stamped({ rating: kx.str('x') }, 5000));
  expect(c.recipes.get('junk')).toBeNull();
});

test('listenersDeliverWhileForegroundOnly', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  expect(await sync.drainOnce()).toBe(true);
  sync.start();
  expect(fake.listenerCount()).toBe(4);
  fake.remoteWrite(recipes, saved.id, stamped({ title: kx.str('Live') }, 7000));
  expect(c.recipes.get(saved.id)!.title).toBe('Live');
  sync.stop();
  expect(fake.listenerCount()).toBe(0);
});

test('pushFailureKeepsOutboxAndReportsOffline', async () => {
  await signIn();
  c.recipes.save(recipe('Soup'));
  fake.failWith = new Offline();
  expect(await sync.drainOnce()).toBe(false);
  expect(c.db.syncOutbox.count()).toBe(1);
  // Offline is not the document's fault: no attempt is counted towards giving up on it.
  expect(c.db.syncOutbox.next(1)[0]!.attempts).toBe(0);
  expect(status()).toEqual(SyncStatuses.offline);
  fake.failWith = null;
  expect(await sync.drainOnce()).toBe(true);
  expect(status()).toEqual(SyncStatuses.idle);
});

test('permissionDeniedSaysWaitingForServerRulesAndKeepsTheOutbox', async () => {
  await signIn();
  c.recipes.save(recipe('Soup'));
  fake.failWith = new Denied();
  expect(await sync.drainOnce()).toBe(false);
  expect(await sync.pullAll()).toBe(false);
  expect(c.db.syncOutbox.count()).toBe(1);
  expect(status()).toEqual(SyncStatuses.error(WAITING_FOR_RULES));
  fake.failWith = null;
  expect(await sync.drainOnce()).toBe(true);
  expect(status()).toEqual(SyncStatuses.idle);
});

test('signOutKeepsTheAccountsQueuedWritesAndRows', async () => {
  await signIn();
  const saved = c.recipes.save(recipe('Soup'));
  auth.setUser(null);
  await sync.onUserChanged(null);
  expect(c.db.syncOutbox.count()).toBe(1);
  expect(status()).toEqual(SyncStatuses.signedOut);
  expect(c.recipes.get(saved.id)!.title).toBe('Soup');
  // Signing back in pushes it (queued once, not twice).
  await signIn();
  expect(c.db.syncOutbox.count()).toBe(1);
  expect(await sync.drainOnce()).toBe(true);
  expect(content(fake.doc(recipes, saved.id), 'title')).toBe('Soup');
});

test('otherCollectionsArePushedButNotAppliedLocally', async () => {
  await signIn();
  c.syncOutbox.enqueue('groups/g1/mealTrains', 't1', new Map([['recipientName', kx.str('Sam')]]), 4000);
  expect(await sync.drainOnce()).toBe(true);
  expect(content(fake.doc('groups/g1/mealTrains', 't1'), 'recipientName')).toBe('Sam');
});

test('statusMapping', () => {
  const p = { transient: false, message: 'nope', source: 'push' as const };
  expect(syncStatusOf('u', 0, false, null)).toEqual(SyncStatuses.idle);
  expect(syncStatusOf('u', 3, false, null)).toEqual(SyncStatuses.pending(3));
  expect(syncStatusOf('u', 3, true, null)).toEqual(SyncStatuses.syncing);
  expect(syncStatusOf('u', 3, false, p)).toEqual(SyncStatuses.error('nope'));
  expect(syncStatusOf('u', 3, false, { ...p, transient: true })).toEqual(SyncStatuses.offline);
  expect(syncStatusOf('u', 0, false, p)).toEqual(SyncStatuses.idle); // a push problem is stale once nothing is left
});

// ---------------------------------------------------------------------------------------------- extras

test('another account signing in clears the first one\'s synced rows but parks its unsent writes', async () => {
  await signIn();
  const synced = c.recipes.save(recipe('Synced'));
  expect(await sync.drainOnce()).toBe(true);
  const unsent = c.recipes.save(recipe('Unsent'));
  const other = authUser('u2', null, null, null);
  auth.setUser(other);
  await sync.onUserChanged('u2');
  expect(c.recipes.get(synced.id)).toBeNull(); // u1's synced row went
  expect(c.db.syncOutbox.next(10).some((e) => e.docId === unsent.id && e.collection === recipes)).toBe(true); // parked for u1
  expect(await sync.drainOnce()).toBe(true);
  expect(fake.doc('users/u2/recipes', unsent.id)).toBeNull(); // never uploaded into u2
  expect(c.settings.syncOwnerUid()).toBe('u2');
});

test('a document the server refuses is parked, then dropped after MAX_ATTEMPTS, and the rest go through', async () => {
  await signIn();
  const bad = c.recipes.save(recipe('Bad'));
  const good = c.recipes.save(recipe('Good'));
  fake.failDoc.set(bad.id, new Invalid());
  for (let i = 0; i < 5; i++) await sync.drainOnce();
  expect(fake.doc(recipes, good.id)).not.toBeNull();
  expect(c.db.syncOutbox.next(10).filter((e) => e.docId === bad.id)).toHaveLength(0);
});

test('delta sync: a full read moves the cursor, the next listener reads only what changed', async () => {
  fake.deliverInitial = true;
  await signIn();
  c.recipes.save(recipe('Soup'));
  expect(await sync.drainOnce()).toBe(true);
  sync.start();
  expect(fake.listens.every(([, since]) => since === null)).toBe(true);
  const cursor = sync.cursors.of(recipes);
  expect(cursor?.full).toBe(1000);
  expect(cursor?.m).toBe(fake.modifiedOf(recipes, c.recipes.all()[0]!.id));
  sync.stop();
  sync.start();
  expect(fake.listens.at(-4)![1]).toBe(cursor!.m! - 1);
  expect(JSON.parse(c.settings.syncCursors()!)[recipes]).toEqual({ m: cursor!.m, full: 1000 });
});

test('pullBeforeSeeding reads the account from the server; offline answers false', async () => {
  fake.remoteWrite(recipes, 'r9', stamped({ title: kx.str('From the cloud'), updatedAt: kx.long(5) }, 5));
  auth.setUser(user);
  expect(await sync.pullBeforeSeeding('u1')).toBe(true);
  expect(c.recipes.get('r9')!.title).toBe('From the cloud');
  fake.serverUnreachable = true;
  expect(await sync.pullBeforeSeeding('u1')).toBe(false);
});

test('pushing a saved recipe re-runs no recipe watcher (sync bookkeeping is quiet)', async () => {
  await signIn();
  const saved = c.recipes.saveAll([recipe('Soup'), recipe('Stew')]);
  void saved;
  let runs = 0;
  const sub = c.recipes.observe(() => runs++);
  runs = 0;
  await sync.drainOnce();
  expect(c.db.syncOutbox.count()).toBe(0);
  expect(runs).toBe(0);
  // Unsynced again only after a real edit, which does tell the screens.
  c.recipes.toggleFavorite(c.recipes.all()[0]!.id);
  expect(runs).toBe(1);
  sub.close();
});

test('countedPantryItemSurvivesAnOlderPhone', async () => {
  // Todd's counted items (2026-11-30): an older phone knows nothing of `count`. It only ever sends the fields it
  // changed, so a rename there keeps the count; when it changes the level, the level wins and the count follows.
  await signIn();
  c.pantry.upsert([withCount(pantryItem('beans', 'Black beans', { category: 'PANTRY' }), 3)]);
  expect(await sync.drainOnce()).toBe(true);
  expect(kx.toString(fake.doc('users/u1/pantry', 'beans')!.fields.get('count')!)).toBe('3');
  sync.start();
  fake.remoteWrite('users/u1/pantry', 'beans', stamped({ name: kx.str('Black beans, canned'), updatedAt: kx.long(5000) }, 5000));
  expect(c.pantry.all()[0]).toMatchObject({ name: 'Black beans, canned', count: 3, level: 'FULL' });
  expect(kx.toString(fake.doc('users/u1/pantry', 'beans')!.fields.get('count')!)).toBe('3');
  fake.remoteWrite('users/u1/pantry', 'beans', StampedDocs.stamped({ level: kx.str('OUT'), fraction: kx.double(0) }, 6000));
  expect(c.pantry.all()[0]).toMatchObject({ count: 0, level: 'OUT' });
  sync.stop();
});

test('pantryContainersSurviveAnOlderPhone', async () => {
  // Todd (2026-12-01): "two containers of pepper". `containers` goes up with its level and fraction (one stamp); an
  // older phone only sends what it changed: a rename keeps the containers, and a bar it used comes off the one in use.
  await signIn();
  c.pantry.upsert([pantryItem('pepper', 'Black pepper', { category: 'SPICES', level: 'HALF', fraction: 0.4 })]);
  expect(await sync.drainOnce()).toBe(true);
  c.pantry.addContainer(c.pantry.all()[0]!);
  expect(await sync.drainOnce()).toBe(true);
  const doc = fake.doc('users/u1/pantry', 'pepper')!;
  expect(kx.toString(doc.fields.get('containers')!)).toBe('[0.4,1.0]');
  expect(kx.toString(doc.fields.get('level')!)).toBe('"FULL"');
  // level and fraction carry the same stamp as containers
  expect(doc.ts.get('level')).toBe(doc.ts.get('containers'));
  expect(doc.ts.get('fraction')).toBe(doc.ts.get('containers'));
  sync.start();
  fake.remoteWrite('users/u1/pantry', 'pepper', stamped({ name: kx.str('Pepper'), updatedAt: kx.long(9e12) }, 9e12));
  expect(c.pantry.all()[0]).toMatchObject({ name: 'Pepper', containers: [0.4, 1], level: 'FULL' });
  // An older phone taps once: its gauge showed full (5 bars of 7), now 4.
  fake.remoteWrite('users/u1/pantry', 'pepper', StampedDocs.stamped({ level: kx.str('FULL'), fraction: kx.double(0.8) }, 9e12 + 1));
  expect(c.pantry.all()[0]).toMatchObject({ containers: [0.2, 1], level: 'FULL' });
  // An older phone marks it out: all used up.
  fake.remoteWrite('users/u1/pantry', 'pepper', StampedDocs.stamped({ level: kx.str('OUT'), fraction: kx.double(0) }, 9e12 + 2));
  expect(c.pantry.all()[0]).toMatchObject({ containers: null, level: 'OUT' });
  sync.stop();
});

test('aPantryDocWithoutContainersReadsAsBefore', async () => {
  await signIn();
  sync.start();
  fake.remoteWrite('users/u1/pantry', 'salt', stamped({ name: kx.str('Salt'), level: kx.str('HALF'), updatedAt: kx.long(5000) }, 5000));
  expect(c.pantry.all()[0]).toMatchObject({ name: 'Salt', level: 'HALF', containers: null, count: null });
  sync.stop();
});

test('brandFieldSyncsAndOldDocsWithoutItStillRead', async () => {
  // Todd (2026-12-01): "Store it properly". `brand` is an ordinary optional field with its own stamp. A doc an older
  // phone or the website wrote has none: it reads as no brand; an older phone's rename keeps the brand; clearing it
  // sends null; a brand from another phone lands in pantry_brands. Grocery items carry it in their JSON.
  await signIn();
  c.pantry.upsert([pantryItem('salt', 'Seasoned salt', { category: 'SPICES', note: 'top shelf', brand: "Lawry's", quantity: '8 oz' })]);
  c.grocery.addItemsForUndo([groceryItem('g1', 'seasoned salt', 'Seasoned salt', { brand: "Lawry's", note: 'the big one' })]);
  expect(await sync.drainOnce()).toBe(true);
  expect(kx.toString(fake.doc('users/u1/pantry', 'salt')!.fields.get('quantity')!)).toBe('"8 oz"');
  expect(kx.toString(fake.doc('users/u1/grocery', 'g1')!.fields.get('note')!)).toBe('"the big one"');
  expect(kx.toString(fake.doc('users/u1/pantry', 'salt')!.fields.get('brand')!)).toBe('"Lawry\'s"');
  expect(kx.toString(fake.doc('users/u1/grocery', 'g1')!.fields.get('brand')!)).toBe('"Lawry\'s"');
  sync.start();
  // an old doc (no brand field at all)
  fake.remoteWrite('users/u1/pantry', 'cumin', stamped({ name: kx.str('Cumin'), updatedAt: kx.long(5000) }, 5000));
  expect(c.pantry.all().find((p) => p.id === 'cumin')).toMatchObject({ name: 'Cumin', brand: null });
  // an older phone renames: the brand stays
  fake.remoteWrite('users/u1/pantry', 'salt', stamped({ name: kx.str('Seasoning salt'), updatedAt: kx.long(6000) }, 6000));
  expect(c.pantry.all().find((p) => p.id === 'salt')).toMatchObject({ name: 'Seasoning salt', brand: "Lawry's", quantity: '8 oz', note: 'top shelf' });
  // another phone sets a brand
  fake.remoteWrite('users/u1/pantry', 'cumin', stamped({ brand: kx.str('McCormick') }, 7000));
  expect(c.pantry.all().find((p) => p.id === 'cumin')!.brand).toBe('McCormick');
  expect(c.db.pantry.brandOf('cumin')).toBe('McCormick');
  sync.stop();
  // clearing it here sends null
  now = 8000;
  c.pantry.upsert([{ ...c.pantry.all().find((p) => p.id === 'salt')!, brand: null }]);
  expect(await sync.drainOnce()).toBe(true);
  expect(fake.doc('users/u1/pantry', 'salt')!.fields.has('brand') ? kx.toString(fake.doc('users/u1/pantry', 'salt')!.fields.get('brand')!) : 'null').toBe('null');
  expect(c.db.pantry.brandOf('salt')).toBeNull();
});
