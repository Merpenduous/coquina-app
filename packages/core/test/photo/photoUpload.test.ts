// Twin of the upload cases of coquina_flutter test/services/photos/photo_backup_test.dart (Kotlin PhotoBackupTest),
// against an in-memory Storage (FakePhotoStore) and Firestore (FakeSyncRemote); the encoder is a stub that hands back
// the file's bytes ("bad" = not a picture). The delete sweep's cases are at the end.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser, type AuthUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { SamplePhotos } from '../../src/data/sampleRecipes';
import { DataContainer } from '../../src/data/dataContainer';
import { kx } from '../../src/kotlin/jsonElement';
import { copyRecipe, recipe, type Recipe } from '../../src/model/models';
import { FakePhotoStore, PhotoRefs, PhotoStoreResults, type PhotoRefsKind } from '../../src/photo/photoBackup';
import { PHOTO_GRACE_MS, PHOTO_HOLD_MS, PhotoUpload } from '../../src/photo/photoUpload';
import { StampedDocs } from '../../src/sync/fieldMerge';
import type { RemoteDoc } from '../../src/sync/syncSupport';
import { photoHashOf } from '../../src/photo/sha256';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from '../sync/fakeSyncRemote';

const ann: AuthUser = authUser('ann', null, 'Ann', null);
const bob: AuthUser = authUser('bob', null, 'Bob', null);
const path = 'users/ann/recipes';
let root: string;
let files: string;
let now = 1000000;
let auth: FakeAuthService;
let c: DataContainer;
let remote: FakeSyncRemote;
let sync: FirestoreSyncService;
let store: FakePhotoStore;
let encodes = 0;
let pulls = 0;
let cookDocs: RemoteDoc[] | null = null;
const asked: [boolean, boolean][] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coquina-backup-')).replace(/\\/g, '/');
  files = `${root}/files`;
  mkdirSync(files, { recursive: true });
  now = 1000000;
  encodes = 0;
  pulls = 0;
  cookDocs = null;
  asked.length = 0;
  auth = new FakeAuthService();
  c = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => now, auth });
  c.settings.setPhotoBackupTold(true);
  remote = new FakeSyncRemote();
  store = new FakePhotoStore();
  sync = new FirestoreSyncService(c.db, c.settings, auth, { clock: () => now, remote: () => remote, scheduler: { schedule: () => {}, cancel: () => {} }, observeAuth: false });
});
afterEach(() => {
  sync.dispose();
  rmSync(root, { recursive: true, force: true });
});

const backup = (o: { noStore?: boolean; withCooks?: boolean } = {}): PhotoUpload =>
  new PhotoUpload(
    c.db,
    c.recipes,
    c.settings,
    auth,
    c.syncOutbox,
    nodeFiles,
    files,
    () => (o.noStore === true ? null : store),
    () => now,
    async (p) => {
      encodes++;
      const b = nodeFiles.read(p);
      return b === null || new TextDecoder().decode(b) === 'bad' ? null : b;
    },
    {
      scheduler: { schedule: (any, replace) => void asked.push([any, replace]), cancel: () => {} },
      ...(o.withCooks === true ? { cookDocs: async () => cookDocs } : {}),
      pulled: async (uid) => {
        pulls++;
        return sync.pullFresh(uid);
      },
    },
  );

async function signIn(u: AuthUser = ann): Promise<void> {
  auth.setUser(u);
  await sync.onUserChanged(u.uid);
}
function file(name: string, o: { content?: string; dir?: string } = {}): string {
  const d = `${files}/${o.dir ?? 'recipe-photos'}`;
  mkdirSync(d, { recursive: true });
  const f = `${d}/${name}.jpg`;
  writeFileSync(f, o.content ?? name);
  return f;
}
const OWN = Symbol('own');
const add = (id: string, photo: string | null | typeof OWN = OWN): Recipe => c.recipes.save(recipe(id, `Recipe ${id}`, { photo: photo === OWN ? file(id) : photo }));
const refOf = (id: string, o: { content?: string; kind?: PhotoRefsKind; uid?: string } = {}): string =>
  PhotoRefs.of(o.uid ?? 'ann', o.kind ?? 'RECIPE', id, photoHashOf(new TextEncoder().encode(o.content ?? id)))!;

test('uploads own photos, writes the reference, and syncs it', async () => {
  await signIn();
  add('a');
  const before = c.recipes.get('a')!;
  expect(await backup().runOnce()).toBe('DONE');
  expect([...store.objects.keys()]).toEqual([refOf('a')]);
  expect(c.recipes.get('a')).toEqual(copyRecipe(before, { photoRef: refOf('a') })); // backing up is not an edit
  expect(await sync.drainOnce()).toBe(true);
  const doc = remote.doc(path, 'a')!;
  expect(kx.toString(doc.fields.get('photoRef')!)).toBe(JSON.stringify(refOf('a')));
  expect(doc.fields.has('photo')).toBe(false); // never a path of this phone
});

test('never uploads samples, links, other files or nothing', async () => {
  await signIn();
  add('sample', SamplePhotos.uri('sample_tomato_soup'));
  add('link', 'https://example.com/p.jpg');
  add('none', null);
  add('dead', `${files}/recipe-photos/gone.jpg`);
  add('content', 'content://media/1');
  writeFileSync(`${files}/secret.jpg`, 'x');
  add('outside', `${files}/secret.jpg`);
  add('dots', `${files}/recipe-photos/../secret.jpg`);
  const b = backup();
  await b.runOnce();
  expect(store.puts).toEqual([]);
  expect(b.status.value.total).toBe(0);
});

test('signed out, off or not set up touches nothing', async () => {
  add('a');
  await backup().runOnce();
  await signIn();
  c.settings.setPhotoBackupOn(false);
  const off = backup();
  await off.runOnce();
  expect(off.status.value.state).toBe('OFF');
  c.settings.setPhotoBackupOn(true);
  const none = backup({ noStore: true });
  expect(none.refresh()).toBe(false);
  await none.runOnce();
  expect(none.status.value.state).toBe('NOT_AVAILABLE');
  expect(store.puts).toEqual([]);
  expect(c.recipes.get('a')!.photoRef).toBeNull();
});

test('advanced features off: nothing uploads or runs; back on, the pass goes', async () => {
  add('a');
  await signIn();
  c.settings.setAdvancedFeaturesEnabled(false);
  const b = backup();
  expect(b.refresh()).toBe(false);
  expect(b.status.value.state).toBe('OFF');
  await b.runOnce();
  expect(store.puts).toEqual([]);
  expect(c.recipes.get('a')!.photoRef).toBeNull();
  c.settings.setAdvancedFeaturesEnabled(true);
  expect(b.refresh()).toBe(true);
  await b.runOnce();
  expect(store.puts.length).toBe(1);
  expect(c.recipes.get('a')!.photoRef).not.toBeNull();
});

test('no bucket or rules yet: asks once, then waits hours; the switch asks again', async () => {
  await signIn();
  for (let i = 0; i < 30; i++) add(`r${i}`);
  store.failWith = PhotoStoreResults.notAvailable;
  const b = backup();
  for (let i = 0; i < 5; i++) expect(await b.runOnce()).toBe('DONE');
  expect(store.puts.length).toBe(1);
  expect(b.status.value.state).toBe('NOT_AVAILABLE');
  expect(b.refresh()).toBe(false);
  expect(c.recipes.all().every((it) => it.photoRef === null)).toBe(true);
  store.failWith = null;
  b.setOn(false);
  b.setOn(true);
  expect(asked[asked.length - 1]).toEqual([false, true]);
  await b.runOnce();
  expect(store.objects.size).toBe(30);
});

test('the hold ends by itself', async () => {
  await signIn();
  add('a');
  store.failWith = PhotoStoreResults.notAvailable;
  const b = backup();
  await b.runOnce();
  store.failWith = null;
  now += PHOTO_HOLD_MS + 1;
  expect(b.refresh()).toBe(true);
  await b.runOnce();
  expect(c.recipes.get('a')!.photoRef).not.toBeNull();
});

test('offline: gives up after three in a row and keeps what is done', async () => {
  await signIn();
  for (let i = 0; i < 10; i++) add(`r${i}`);
  store.beforePut = (n) => {
    if (n === 4) store.failWith = PhotoStoreResults.tryLater;
  };
  const b = backup();
  expect(await b.runOnce()).toBe('RETRY');
  expect(store.puts.length).toBe(7);
  expect(c.recipes.all().filter((it) => it.photoRef !== null).length).toBe(4);
  expect([b.status.value.done, b.status.value.total]).toEqual([4, 10]);
  store.failWith = null;
  store.beforePut = null;
  expect(await b.runOnce()).toBe('DONE');
  expect(store.objects.size).toBe(10);
  expect(store.puts.length).toBe(13);
  expect(b.status.value.state).toBe('DONE');
});

test('killed between upload and record: recognised by its hash', async () => {
  await signIn();
  add('a');
  store.objects.set(refOf('a'), new TextEncoder().encode('a'));
  await backup().runOnce();
  expect(store.objects.size).toBe(1);
  expect(c.recipes.get('a')!.photoRef).toBe(refOf('a'));
});

test('long backups run in stretches', async () => {
  await signIn();
  for (let i = 0; i < 5; i++) add(`r${i}`);
  store.beforePut = () => void (now += 10);
  const until = now + 25;
  const b = backup();
  expect(await b.runOnce(until)).toBe('MORE');
  expect(c.recipes.all().filter((it) => it.photoRef !== null).length).toBe(3);
  expect(b.status.value.state).toBe('WAITING');
  expect(await b.runOnce()).toBe('DONE');
  expect(store.puts.length).toBe(5);
});

test('an unreadable file is counted once and never tried again (for a week)', async () => {
  await signIn();
  add('a', file('a', { content: 'bad' }));
  add('b');
  const b = backup();
  await b.runOnce();
  await b.runOnce();
  expect(encodes).toBe(2);
  expect([b.status.value.done, b.status.value.total, b.status.value.unreadable]).toEqual([1, 2, 1]);
  expect(b.status.value.state).toBe('DONE');
  now += 7 * 24 * 60 * 60 * 1000 + 1;
  await b.runOnce();
  expect(encodes).toBe(3);
});

test('switching off midway stops', async () => {
  await signIn();
  for (let i = 0; i < 10; i++) add(`r${i}`);
  store.beforePut = (n) => {
    if (n === 3) c.settings.setPhotoBackupOn(false);
  };
  const b = backup();
  await b.runOnce();
  expect(store.puts.length).toBe(4);
  expect(b.status.value.state).toBe('OFF');
  expect(b.status.value.done).toBe(4);
});

test("an account switch never uploads the other's photos", async () => {
  await signIn();
  add('a');
  await sync.drainOnce();
  // Bob is signed in, but sync has not cleared Ann's rows yet.
  auth.setUser(bob);
  expect(await backup().runOnce()).toBe('RETRY');
  expect(store.puts).toEqual([]);
  await sync.onUserChanged('bob');
  await backup().runOnce();
  expect(store.puts).toEqual([]);
});

test('nothing is uploaded before the person was told; a hold stops uploads', async () => {
  await signIn();
  add('a');
  c.settings.setPhotoBackupTold(false);
  const b = backup();
  expect(b.refresh()).toBe(false);
  expect(b.status.value.ask).toBe(true);
  await b.runOnce();
  expect(store.puts).toEqual([]);
  c.settings.setPhotoBackupTold(true);
  b.hold();
  expect(b.refresh()).toBe(false);
  await b.runOnce();
  expect(store.puts).toEqual([]);
});

test('cook photos are backed up with their cook', async () => {
  await signIn();
  add('a');
  c.db.cookLog.upsert({ id: 'c1', recipeId: 'a', cookedAt: 77, rating: 4, note: 'good', photo: file('c1', { dir: 'cook-photos' }), photoRef: null, ownerUid: 'ann' });
  await backup().runOnce();
  const ref = refOf('c1', { kind: 'COOK' });
  expect(store.objects.has(ref)).toBe(true);
  expect(c.db.cookLog.get('c1')!.photoRef).toBe(ref);
  expect(await sync.drainOnce()).toBe(true);
  const doc = remote.doc('users/ann/cooks', 'c1')!;
  expect(kx.toString(doc.fields.get('photoRef')!)).toBe(JSON.stringify(ref));
  expect(kx.toString(doc.fields.get('note')!)).toBe('"good"');
});

// ---- the delete sweep (twins of the Dart sweep cases) ----------------------------------------------------------------

test('a replaced photo is deleted after the grace time, only when nothing uses it; offline just waits', async () => {
  await signIn();
  add('a');
  const b = backup();
  await b.runOnce();
  const old = refOf('a');
  now++;
  c.recipes.update('a', (it) => copyRecipe(it, { photo: file('a2') }));
  await b.runOnce();
  expect(new Set(store.objects.keys())).toEqual(new Set([old, refOf('a', { content: 'a2' })]));
  // A merged copy still shows it: kept, however old.
  c.recipes.save(recipe('b', 'Merged', { photoRef: old }));
  now += PHOTO_GRACE_MS + 1;
  await b.runOnce();
  expect(store.objects.has(old)).toBe(true);
  expect(store.deletes).toEqual([]);
  now++;
  c.recipes.update('b', (it) => copyRecipe(it, { photoRef: null, photo: 'https://example.com/x.jpg' }));
  now += PHOTO_GRACE_MS + 1;
  store.failWith = PhotoStoreResults.tryLater; // offline
  await b.runOnce();
  expect(store.objects.has(old)).toBe(true);
  store.failWith = null;
  // The clean-up reads the whole box from the server at most once a week: tried again next week.
  await b.runOnce();
  expect(store.objects.has(old)).toBe(true);
  now += 7 * 24 * 60 * 60 * 1000 + 1;
  await b.runOnce();
  expect(new Set(store.objects.keys())).toEqual(new Set([refOf('a', { content: 'a2' })]));
  const n = store.deletes.length;
  await b.runOnce();
  expect(store.deletes.length).toBe(n);
});

test('a deleted recipe loses its photo after the grace time, and Undo uploads it again', async () => {
  await signIn();
  add('a', file('a'));
  const b = backup();
  await b.runOnce();
  const kept = c.recipes.get('a')!;
  c.recipes.delete('a');
  await b.runOnce();
  now += PHOTO_GRACE_MS - 1;
  await b.runOnce();
  expect(store.objects.size).toBe(1);
  now += 2;
  await b.runOnce();
  expect(store.objects.size).toBe(0);
  c.recipes.save(kept); // undone much later: the file is still on this phone
  await b.runOnce();
  expect(new Set(store.objects.keys())).toEqual(new Set([refOf('a')]));
  expect([b.status.value.done, b.status.value.total]).toEqual([1, 1]);
});

test('cooks of a deleted recipe go with it', async () => {
  await signIn();
  add('a');
  c.db.cookLog.upsert({ id: 'c1', recipeId: 'a', cookedAt: 77, rating: 4, note: null, photo: file('c1', { dir: 'cook-photos' }), photoRef: null, ownerUid: 'ann' });
  const b = backup({ withCooks: true });
  await b.runOnce();
  expect(store.objects.size).toBe(2);
  await sync.drainOnce();
  cookDocs = [{ id: 'c1', doc: remote.doc('users/ann/cooks', 'c1')!, modifiedMicros: null }];
  now += 10;
  c.recipes.delete('a');
  await b.runOnce();
  now += PHOTO_GRACE_MS + 1;
  await b.runOnce();
  expect(store.objects.size).toBe(0);
  expect(c.db.cookLog.withPhotos()[0]!.photoRef).toBeNull();
  await sync.drainOnce();
  expect(StampedDocs.isDeleted(remote.doc('users/ann/cooks', 'c1')!)).toBe(true);
});

test('undo stops the clock; deleting again starts it anew', async () => {
  await signIn();
  add('a');
  const b = backup();
  await b.runOnce();
  const kept = c.recipes.get('a')!;
  c.recipes.delete('a');
  b.refresh();
  now += 1000;
  c.recipes.save(kept);
  b.refresh();
  now += PHOTO_GRACE_MS - 2000;
  c.recipes.delete('a');
  b.refresh();
  now += 5000;
  await b.runOnce();
  expect(store.objects.size).toBe(1);
});

test('nothing is deleted before the server was asked, and what it says counts', async () => {
  await signIn();
  add('a');
  const b = backup();
  await b.runOnce();
  await sync.drainOnce();
  now += 10;
  c.recipes.delete('a');
  b.refresh();
  await sync.drainOnce();
  now += PHOTO_GRACE_MS + 1;
  remote.serverUnreachable = true;
  await b.runOnce();
  expect(store.objects.size).toBe(1);
  // Another phone had brought it back.
  remote.serverUnreachable = false;
  remote.remoteWrite(path, 'a', StampedDocs.stamped({ isDeleted: kx.bool(false) }, now));
  await b.runOnce();
  expect(store.objects.size).toBe(1);
  expect(store.deletes).toEqual([]);
  expect(pulls).toBe(2);
});

test('without a pulled answer nothing is ever deleted', async () => {
  await signIn();
  add('a');
  const b = new PhotoUpload(c.db, c.recipes, c.settings, auth, c.syncOutbox, nodeFiles, files, () => store, () => now, async (p) => nodeFiles.read(p));
  await b.runOnce();
  c.recipes.delete('a');
  b.refresh();
  now += PHOTO_GRACE_MS + 1;
  await b.runOnce();
  expect(store.objects.size).toBe(1);
  expect(store.deletes).toEqual([]);
});

test('a delete that keeps failing does not read the whole box again on every pass', async () => {
  await signIn();
  add('a');
  const b = backup();
  await b.runOnce();
  await sync.drainOnce();
  now += 10;
  c.recipes.delete('a');
  b.refresh();
  await sync.drainOnce();
  now += PHOTO_GRACE_MS + 1;
  store.failWith = PhotoStoreResults.tryLater;
  for (let i = 0; i < 10; i++) {
    now += 60 * 1000;
    await b.runOnce();
  }
  expect(pulls).toBe(1);
  store.failWith = null;
  now += 7 * 24 * 60 * 60 * 1000;
  await b.runOnce();
  expect(pulls).toBe(2);
  expect(store.objects.size).toBe(0);
});
