// Twin of coquina_flutter test/services/sync/family_route_sync_test.dart, plus the takeover case: a phone that was in a
// family keeps its tables known as the family's after the update (files/family_state.json, as Flutter wrote it).
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { FamilyRoute, FamilyStashes, FamilyTables } from '../../src/data/familyRoute';
import { SyncCollections, SyncMappers } from '../../src/data/syncOutboxWriter';
import { kx } from '../../src/kotlin/jsonElement';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { planEntry } from '../../src/model/plan';
import { recipe } from '../../src/model/models';
import { CloudSyncGate } from '../../src/sync/cloudSyncGate';
import { StampedDocs } from '../../src/sync/fieldMerge';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { SettingsStore } from '../../src/settings/settingsStore';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from './fakeSyncRemote';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
const plan = (id: string, title: string, day: number) => {
  const f = new Map(SyncMappers.planFields(planEntry(id, day, 'NOTE', title)));
  f.set('isDeleted', kx.bool(false));
  return StampedDocs.stamped(f, 5000);
};

test('family paths for the plan and the list only', () => {
  expect(SyncCollections.pathFor('PLAN', 'ann', 'f1')).toBe('families/f1/plan');
  expect(SyncCollections.pathFor('GROCERY', 'ann', 'f1')).toBe('families/f1/grocery');
  expect(SyncCollections.pathFor('RECIPES', 'ann', 'f1')).toBe('users/ann/recipes');
  expect(SyncCollections.pathFor('PLAN', 'ann', null)).toBe('users/ann/plan');
  expect(SyncCollections.fromPath('families/f1/plan')).toBe('PLAN');
  expect(SyncCollections.fromPath('families/f1/recipes')).toBeNull();
  expect(SyncCollections.familyOf('families/f1/grocery')).toBe('f1');
  expect(SyncCollections.uidOf('families/f1/grocery')).toBeNull();
});

test('the gate opens sync for an entitled family without a pack of your own, and keeps "personal" off', async () => {
  const auth = new FakeAuthService();
  auth.setUser(authUser('ann', null, 'Ann', null));
  const gate = new CloudSyncGate(auth, SettingsStore.inMemory(), async () => false);
  gate.start();
  await settle();
  expect(gate.effectiveUid.value).toBeNull();
  expect(gate.needsPack.value).toBe(true);
  gate.setFamilySyncs(true);
  expect(gate.effectiveUid.value).toBe('ann');
  expect(gate.personalAllowed.value).toBe(false);
  gate.setFamilySyncs(false);
  expect(gate.effectiveUid.value).toBeNull();
  gate.dispose();
});

test("routed to a family: pulls and pushes go to the family, own plan docs stay out, own recipes need a pack", async () => {
  const auth = new FakeAuthService();
  auth.setUser(authUser('ann', null, 'Ann', null));
  const c = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => 6000, auth });
  const remote = new FakeSyncRemote();
  const sync = new FirestoreSyncService(c.db, c.settings, auth, {
    clock: () => 6000,
    remote: () => remote,
    scheduler: { schedule: () => {}, cancel: () => {} },
    syncUser: new MutableStateFlow<string | null>('ann'),
    family: c.familyRoute.active,
    personal: new MutableStateFlow(false), // no pack of her own
  });
  c.familyRoute.route('ann', 'f1');
  await settle();
  remote.docs.set('families/f1/plan', new Map([['p1', plan('p1', 'Tacos', 10)]]));
  remote.docs.set('users/ann/plan', new Map([['own', plan('own', 'My own', 11)]]));
  expect(await sync.pullAll()).toBe(true);
  expect(c.plan.range(0, 100).map((e) => e.title)).toEqual(['Tacos']);

  c.plan.upsert(planEntry('p2', 12, 'NOTE', 'Pizza'));
  const soup = c.recipes.save(recipe('', 'Soup'));
  await sync.drainOnce();
  expect(remote.doc('families/f1/plan', 'p2')).not.toBeNull();
  expect(remote.doc('users/ann/plan', 'p2')).toBeNull();
  expect(remote.doc('users/ann/recipes', soup.id)).toBeNull();

  // She leaves: a write still queued for the family has nowhere to go and is dropped, not sent.
  c.plan.upsert(planEntry('p3', 13, 'NOTE', 'Late edit'));
  c.familyRoute.route('ann', null);
  await settle();
  await sync.drainOnce();
  expect(remote.doc('families/f1/plan', 'p3')).toBeNull();
  expect(c.db.syncOutbox.countForDoc('families/f1/plan', 'p3')).toBe(0);
  sync.dispose();
});

test("after the update a family phone is still routed: Flutter's family_state.json is read before anything syncs", () => {
  const dir = mkdtempSync(join(tmpdir(), 'coquina-family-')).replace(/\\/g, '/');
  try {
    mkdirSync(`${dir}/files`, { recursive: true });
    const stash = { plan: [{ id: 'mine', f: '{"title":"Mine"}', d: false, p: true, u: 7 }], grocery: [] };
    writeFileSync(`${dir}/files/family_state.json`, JSON.stringify({ uid: 'ann', familyId: 'f1', stashes: { ann: stash } }));
    const { container } = DataContainer.open(nodeSql(), nodeSql(), nodeFiles, { filesDir: `${dir}/files` });
    expect(container.familyRoute.active.value).toBe('f1');
    expect(container.familyRoute.uid).toBe('ann');
    expect(container.familyRoute.stashOf('ann')!.plan[0]).toEqual({ id: 'mine', fieldsJson: '{"title":"Mine"}', deleted: false, pending: true, updatedAt: 7 });
    // A broken file routes nothing.
    writeFileSync(`${dir}/files/family_state.json`, '{nope');
    const broken = new FamilyRoute(nodeFiles, FamilyRoute.fileIn(`${dir}/files`));
    broken.load();
    expect(broken.active.value).toBeNull();
    // Written back in the same shape.
    const r = new FamilyRoute(nodeFiles, FamilyRoute.fileIn(`${dir}/files`));
    r.route('bob', 'f2', { stash: FamilyStashes.fromJson(stash) });
    const again = new FamilyRoute(nodeFiles, FamilyRoute.fileIn(`${dir}/files`));
    again.load();
    expect([again.active.value, again.uid, again.stashOf('bob')!.plan.length]).toEqual(['f2', 'bob', 1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('family tables move the plan and list aside and back without queueing anything', () => {
  const auth = new FakeAuthService();
  const c = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => 6000, auth });
  c.plan.upsert(planEntry('p1', 10, 'NOTE', 'Mine'));
  const tables = new FamilyTables(c.db);
  const stash = tables.snapshot();
  expect(stash.plan.map((r) => r.id)).toEqual(['p1']);
  expect(FamilyStashes.isEmpty(stash)).toBe(false);
  tables.clear();
  expect(c.plan.range(0, 100)).toEqual([]);
  tables.restore(stash);
  expect(c.plan.range(0, 100).map((e) => e.title)).toEqual(['Mine']);
  expect(c.db.syncOutbox.count()).toBe(0);
});

test("her own plan showing while she stays in the family (2026-12-02): a write queued for the family waits for its plan, then goes", async () => {
  const auth = new FakeAuthService();
  auth.setUser(authUser('ann', null, 'Ann', null));
  const c = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => 6000, auth });
  const remote = new FakeSyncRemote();
  const member = new MutableStateFlow<string | null>('f1');
  const sync = new FirestoreSyncService(c.db, c.settings, auth, {
    clock: () => 6000,
    remote: () => remote,
    scheduler: { schedule: () => {}, cancel: () => {} },
    syncUser: new MutableStateFlow<string | null>('ann'),
    family: c.familyRoute.active,
    memberFamily: member,
    personal: new MutableStateFlow(false),
  });
  c.familyRoute.route('ann', 'f1');
  await settle();
  // Offline edit of the family plan, then the place switcher shows her own plan before it was sent.
  c.plan.upsert(planEntry('p3', 13, 'NOTE', 'Pizza'));
  c.familyRoute.route('ann', null);
  await settle();
  await sync.drainOnce();
  expect(remote.doc('families/f1/plan', 'p3')).toBeNull();
  expect(c.db.syncOutbox.countForDoc('families/f1/plan', 'p3')).toBe(1);
  // Family again: it goes.
  c.familyRoute.route('ann', 'f1');
  await settle();
  await sync.drainOnce();
  expect(remote.doc('families/f1/plan', 'p3')).not.toBeNull();
  expect(c.db.syncOutbox.countForDoc('families/f1/plan', 'p3')).toBe(0);
  // Out of the family for real: a queued write is dropped as before.
  c.plan.upsert(planEntry('p4', 14, 'NOTE', 'Late'));
  member.value = null;
  c.familyRoute.route('ann', null);
  await settle();
  await sync.drainOnce();
  expect(c.db.syncOutbox.countForDoc('families/f1/plan', 'p4')).toBe(0);
  sync.dispose();
});
