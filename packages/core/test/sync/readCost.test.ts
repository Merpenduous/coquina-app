// What sync costs in Firestore reads on a large box (Todd's cost audit, 2026-12-01). FakeSyncRemote counts reads the
// way Firestore bills them: one per document a query or listener returns, and one for a query that returns nothing.
// The box is his own size: 951 recipes, plus a plan, a grocery list and a pantry.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { kx } from '../../src/kotlin/jsonElement';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { StampedDocs } from '../../src/sync/fieldMerge';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { SyncCursors } from '../../src/sync/syncSupport';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from './fakeSyncRemote';

const DAY = 24 * 60 * 60 * 1000;
const user = authUser('u1', 'cook@example.com', 'Cook', null);
const BOX = { recipes: 951, plan: 60, grocery: 80, pantry: 120 };
const TOTAL = BOX.recipes + BOX.plan + BOX.grocery + BOX.pantry;

let now: number;
let c: DataContainer;
let auth: FakeAuthService;
let fake: FakeSyncRemote;
let personal: MutableStateFlow<boolean>;
let family: MutableStateFlow<string | null>;
let sync: FirestoreSyncService;
const open: { close(): void }[] = [];

function seedServer(): void {
  const at = 5;
  for (let i = 0; i < BOX.recipes; i++) {
    fake.remoteWrite('users/u1/recipes', `r${i}`, StampedDocs.stamped({ title: kx.str(`Recipe ${i}`), updatedAt: kx.long(at) }, at));
  }
  for (let i = 0; i < BOX.plan; i++) {
    fake.remoteWrite('users/u1/plan', `p${i}`, StampedDocs.stamped({ recipeId: kx.str(`r${i}`), date: kx.str('2026-12-01'), slot: kx.str('DINNER'), updatedAt: kx.long(at) }, at));
  }
  for (let i = 0; i < BOX.grocery; i++) {
    fake.remoteWrite('users/u1/grocery', `g${i}`, StampedDocs.stamped({ name: kx.str(`Item ${i}`), updatedAt: kx.long(at) }, at));
  }
  for (let i = 0; i < BOX.pantry; i++) {
    fake.remoteWrite('users/u1/pantry', `k${i}`, StampedDocs.stamped({ name: kx.str(`Pantry ${i}`), category: kx.str('PANTRY'), level: kx.str('FULL'), updatedAt: kx.long(at) }, at));
  }
}

/** A cold start of the app: a new sync service over the same database and settings, as App.tsx builds it. The gate
 * starts with "own data syncs" false and turns it on once it has looked at the account (cached or asked). */
function coldStart(): void {
  sync?.dispose();
  personal = new MutableStateFlow(false);
  family = new MutableStateFlow<string | null>(null);
  sync = new FirestoreSyncService(c.db, c.settings, auth, {
    clock: () => now,
    remote: () => fake,
    scheduler: { schedule: () => {}, cancel: () => {} },
    observeAuth: false,
    personal,
    family,
  });
}

async function readsOf(step: () => Promise<void> | void): Promise<number> {
  const before = fake.reads;
  await step();
  return fake.reads - before;
}

beforeEach(async () => {
  now = 10 * DAY;
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  auth = new FakeAuthService();
  c = DataContainer.inMemory(sql, scratch, { clock: () => now, auth });
  fake = new FakeSyncRemote();
  fake.deliverInitial = true;
  seedServer();
  fake.reads = 0;
  coldStart();
  auth.setUser(user);
  await sync.onUserChanged(user.uid);
  personal.value = true;
  sync.start(); // first sign-in on this phone: everything once
});
afterEach(() => {
  sync.dispose();
  open.splice(0).forEach((d) => d.close());
});

test('first sign-in on a phone reads the whole box once', () => {
  expect(c.recipes.all()).toHaveLength(BOX.recipes);
  expect(fake.reads).toBe(TOTAL);
});

test('coming back to the app the same day reads only what changed', async () => {
  sync.stop();
  now += 60 * 60 * 1000;
  fake.remoteWrite('users/u1/recipes', 'r1', StampedDocs.stamped({ title: kx.str('Edited elsewhere'), updatedAt: kx.long(now) }, now));
  const reads = await readsOf(() => sync.start());
  // Each listener asks from 1 microsecond before the newest document it has seen, so that document comes again: one read
  // for each collection, plus r1.
  expect(reads).toBe(5);
  expect(c.recipes.get('r1')!.title).toBe('Edited elsewhere');
});

test('a cold start of the app reads only what changed', async () => {
  sync.stop();
  now += 60 * 60 * 1000;
  coldStart();
  const reads = await readsOf(async () => {
    await sync.onUserChanged(user.uid);
    sync.start();
    personal.value = true;
  });
  expect(reads).toBe(4);
});

test('the next day reads only what changed', async () => {
  sync.stop();
  now += DAY + 1;
  const reads = await readsOf(() => sync.start());
  expect(reads).toBe(4);
});

test('a full check still runs, but only every 30 days', async () => {
  expect(SyncCursors.FULL_EVERY).toBe(30 * DAY);
  sync.stop();
  now += 30 * DAY;
  const reads = await readsOf(() => sync.start());
  expect(reads).toBe(TOTAL);
});

test('a document written without `_m` by an old app arrives with the 30-day check, and nothing is lost', async () => {
  sync.stop();
  fake.remoteWrite('users/u1/recipes', 'old', StampedDocs.stamped({ title: kx.str('From an old phone'), updatedAt: kx.long(now) }, now), false);
  now += DAY + 1;
  sync.start();
  sync.stop();
  now += 30 * DAY;
  sync.start();
  expect(c.recipes.get('old')!.title).toBe('From an old phone');
});

test('the gate turning own sync off and on again keeps the cursors (the tables still hold that data)', async () => {
  sync.stop();
  now += 60 * 60 * 1000;
  personal.value = false;
  personal.value = true;
  const reads = await readsOf(() => sync.start());
  expect(reads).toBe(4);
});

test('joining a family reads the family plan and list whole, and the recipes stay a delta read', async () => {
  for (let i = 0; i < 30; i++) {
    fake.remoteWrite('families/f1/plan', `fp${i}`, StampedDocs.stamped({ recipeId: kx.str('x'), date: kx.str('2026-12-02'), slot: kx.str('DINNER'), updatedAt: kx.long(now) }, now));
    fake.remoteWrite('families/f1/grocery', `fg${i}`, StampedDocs.stamped({ name: kx.str(`F ${i}`), updatedAt: kx.long(now) }, now));
  }
  sync.stop();
  now += 60 * 60 * 1000;
  family.value = 'f1';
  const reads = await readsOf(() => sync.start());
  expect(reads).toBe(60 + 2);
  expect(sync.cursors.of('users/u1/plan')).toBeNull();
  expect(sync.cursors.of('users/u1/recipes')).not.toBeNull();
});
