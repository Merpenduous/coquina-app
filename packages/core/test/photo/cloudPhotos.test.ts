// Twin of coquina_flutter test/services/photos/cloud_photos_test.dart (Kotlin CloudPhotosTest): one download per photo,
// failures that wait instead of looping, only one's own well-formed refs and real pictures, the cache cap, Storage error
// meanings, and tiles that go away.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { CloudPhotos, FetchTicket, photoStoreMeaningOf } from '../../src/photo/cloudPhotos';
import { FakePhotoStore, PhotoRefs, PhotoStoreResults, type PhotoStore, type PhotoStoreResult } from '../../src/photo/photoBackup';
import { nodeFiles } from '../data/nodeFiles';

let tmp: string;
let store: FakePhotoStore;
let now = 1000000;
let uid: string | null = 'ann';
const jpeg = Uint8Array.from([0xff, 0xd8, ...new Array<number>(98).fill(0)]);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'coquina-cloudphotos-')).replace(/\\/g, '/');
  store = new FakePhotoStore();
  now = 1000000;
  uid = 'ann';
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Content-hashed like PhotoBackup.hashOf: the first 16 bytes of SHA-256, hex. */
const hashOf = (s: string): string => createHash('sha256').update(s).digest('hex').substring(0, 32);
const ref = (id: string, owner = 'ann'): string => PhotoRefs.of(owner, 'RECIPE', id, hashOf(id))!;
const photos = (max = 1000000, s: () => PhotoStore = () => store, dir = `${tmp}/c`) => new CloudPhotos(nodeFiles, dir, s, () => uid, { clock: () => now, maxBytes: max });
const put = (id: string): string => {
  const r = ref(id);
  store.objects.set(r, jpeg);
  return r;
};

test('downloaded once, even asked for at once and after a restart', async () => {
  const r = put('a');
  const ph = photos();
  const got = await Promise.all(Array.from({ length: 20 }, () => ph.fetch(r)));
  expect(got.every((f) => f !== null && Buffer.from(readFileSync(f)).equals(Buffer.from(jpeg)))).toBe(true);
  expect(store.gets.length).toBe(1);
  expect(await photos().fetch(r)).not.toBeNull();
  expect(photos().cached(r)).not.toBeNull();
  expect(store.gets.length).toBe(1);
});

test('failures wait, never loop', async () => {
  const ph = photos();
  for (let i = 0; i < 50; i++) expect(await ph.fetch(ref('missing'))).toBeNull();
  expect(store.gets.length).toBe(1);
  store.failWith = PhotoStoreResults.tryLater;
  for (let i = 0; i < 20; i++) await ph.fetch(put(`r${i}`));
  expect(store.gets.length).toBe(2);
  now += 16000;
  for (let i = 0; i < 20; i++) await ph.fetch(ref(`r${i}`));
  expect(store.gets.length).toBe(3);
  store.failWith = PhotoStoreResults.notAvailable;
  now += 120000;
  for (let i = 0; i < 20; i++) await ph.fetch(ref(`r${i}`));
  expect(store.gets.length).toBe(4);
  store.failWith = null;
  now += 11 * 60000;
  expect(await ph.fetch(ref('r3'))).not.toBeNull();
});

test("only one's own, well-formed references, and only pictures", async () => {
  const ph = photos();
  const bobs = ref('b', 'bob');
  store.objects.set(bobs, jpeg);
  for (const bad of [bobs, '../x', 'users/ann/recipes/a/x.jpg', 'https://example.com/a.jpg', 'gs://b/users/ann', '']) expect(await ph.fetch(bad)).toBeNull();
  uid = null;
  expect(await ph.fetch(put('a'))).toBeNull();
  expect(store.gets.length).toBe(0);
  uid = 'ann';
  const html = ref('h');
  store.objects.set(html, new TextEncoder().encode('<html>'));
  for (let i = 0; i < 3; i++) expect(await ph.fetch(html)).toBeNull();
  expect(store.gets.length).toBe(1);
});

test('the cache stays under its cap, the oldest shown goes first, and clears', async () => {
  const ph = photos(1000);
  for (let i = 0; i < 10; i++) {
    now += 2000;
    await ph.fetch(put(`r${i}`));
  }
  now += 2000;
  expect(ph.cached(ref('r0'))).not.toBeNull(); // shown again
  now += 2000;
  await ph.fetch(put('r10'));
  const dir = `${tmp}/c`;
  expect(readdirSync(dir).reduce((s, f) => s + statSync(join(dir, f)).size, 0)).toBeLessThanOrEqual(1000);
  expect(ph.cached(ref('r0'))).not.toBeNull();
  expect(ph.cached(ref('r1'))).toBeNull();
  expect(ph.cached(ref('r10'))).not.toBeNull();
  ph.clear();
  expect(ph.cached(ref('r0'))).toBeNull();
});

test('cache files are named as Kotlin named them', () => {
  const r = ref('a');
  const f = photos().fileOf(PhotoRefs.parse(r)!.hash, r)!;
  expect(f.startsWith(`${tmp}/c/${hashOf('a')}-`)).toBe(true);
  expect(f).toMatch(/-[0-9a-f]{1,8}\.jpg$/);
});

test('Storage errors mean what they should', () => {
  expect(photoStoreMeaningOf('object-not-found', 404, false)).toBe('NotFound');
  expect(photoStoreMeaningOf('storage/object-not-found', 404, true)).toBe('NotAvailable');
  expect(photoStoreMeaningOf('bucket-not-found', 404, false)).toBe('NotAvailable');
  expect(photoStoreMeaningOf('unauthorized', 403, false)).toBe('NotAvailable');
  expect(photoStoreMeaningOf('unknown', 412, false)).toBe('NotAvailable');
  expect(photoStoreMeaningOf('unknown', 0, false)).toBe('TryLater');
  expect(photoStoreMeaningOf('retry-limit-exceeded', 0, false)).toBe('TryLater');
  expect(photoStoreMeaningOf('unauthenticated', 401, false)).toBe('TryLater');
  expect(photoStoreMeaningOf('quota-exceeded', 429, false)).toBe('TryLater');
});

test('a download that started is kept even if the tile goes away, and one that had not is dropped', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const slow: PhotoStore = {
    put: (r, j) => store.put(r, j),
    get: async (r, m): Promise<PhotoStoreResult<Uint8Array>> => {
      await gate;
      return store.get(r, m);
    },
    delete: (r) => store.delete(r),
  };
  const ph = new CloudPhotos(nodeFiles, `${tmp}/c`, () => slow, () => uid, { clock: () => now });
  const refs = Array.from({ length: 5 }, (_, i) => put(`r${i}`));
  const tiles: FetchTicket[] = [];
  for (const r of refs) {
    const t = new FetchTicket();
    tiles.push(t);
    void ph.fetch(r, t);
    await wait(10);
  }
  for (const t of tiles) t.cancel();
  const again = ph.fetch(refs[0]!); // scrolled back while it is still coming: the same download
  await wait(10);
  open();
  expect(await again).not.toBeNull();
  for (let i = 0; i < 100 && refs.slice(0, 3).some((r) => ph.cached(r) === null); i++) await wait(5);
  expect(new Set(store.gets)).toEqual(new Set(refs.slice(0, 3)));
  expect(store.gets.length).toBe(3);
  for (const r of refs.slice(3)) expect(await ph.fetch(r)).not.toBeNull(); // the lanes are free again
});

test('what cannot be kept is not downloaded over and over, and leaves nothing behind', async () => {
  const blocked = `${tmp}/file`;
  writeFileSync(blocked, 'x'); // a file where the folder should be
  const ph = photos(1000000, () => store, blocked);
  for (let i = 0; i < 10; i++) expect(await ph.fetch(put('a'))).toBeNull();
  expect(await ph.fetch(put('b'))).toBeNull();
  expect(store.gets.length).toBe(1);
  now += 11 * 60000;
  expect(await ph.fetch(ref('a'))).toBeNull();
  expect(store.gets.length).toBe(2);
  expect(readdirSync(tmp).length).toBe(1);
});

// ------------------------------------------------------------------ sizes (2026-12-02, photos ready for scale)

const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, ...new Array<number>(40).fill(1)]);
const thumbOf = (r: string, px: 384 | 768): string => r.replace(/\.jpg$/, `_${px}.webp`);

test('a grid asks for the small thumbnail only: no original downloaded; kept apart and found again', async () => {
  const r = put('a');
  store.objects.set(thumbOf(r, 384), webp);
  const ph = photos();
  const f = await ph.fetch(r, undefined, 'small');
  expect(f).toMatch(/_384\.webp$/);
  expect(Buffer.from(readFileSync(f!)).equals(Buffer.from(webp))).toBe(true);
  expect(store.gets).toEqual([thumbOf(r, 384)]);
  expect(photos().cached(r, 'small')).toBe(f);
  expect(photos().cached(r)).toBeNull(); // the original is not here: export still downloads it
  expect(await photos().fetch(r, undefined, 'small')).toBe(f);
  expect(store.gets.length).toBe(1);
});

test('a larger size already here is shown, never a download of a smaller one', async () => {
  const r = put('a');
  store.objects.set(thumbOf(r, 384), webp);
  store.objects.set(thumbOf(r, 768), webp);
  const ph = photos();
  const orig = await ph.fetch(r); // the backup zip took the original
  expect(await ph.fetch(r, undefined, 'small')).toBe(orig);
  expect(await ph.fetch(r, undefined, 'medium')).toBe(orig);
  expect(store.gets).toEqual([r]);
  const ph2 = photos(1000000, () => store, `${tmp}/d`);
  const medium = await ph2.fetch(r, undefined, 'medium');
  expect(await ph2.fetch(r, undefined, 'small')).toBe(medium);
  expect(ph2.cached(r, 'medium')).toBe(medium);
  expect(ph2.cached(r, 'original')).toBeNull();
});

test('the recipe page: the small thumbnail a list fetched stands in for the medium one, with no download for it', async () => {
  const r = put('a');
  store.objects.set(thumbOf(r, 384), webp);
  store.objects.set(thumbOf(r, 768), webp);
  const ph = photos();
  expect(ph.cachedSmaller(r, 'medium')).toBeNull(); // nothing here yet: nothing early, and nothing fetched for it
  expect(store.gets).toEqual([]);
  const small = await ph.fetch(r, undefined, 'small'); // the grid
  expect(ph.cached(r, 'medium')).toBeNull(); // the page still downloads its medium one
  expect(ph.cachedSmaller(r, 'medium')).toBe(small); // and shows the small one meanwhile
  expect(ph.cachedSmaller(r, 'small')).toBeNull();
  const medium = await ph.fetch(r, undefined, 'medium');
  expect(ph.cachedSmaller(r, 'original')).toBe(medium); // the largest smaller one
  expect(ph.cachedSmaller('not a ref', 'medium')).toBeNull();
  expect(store.gets).toEqual([thumbOf(r, 384), thumbOf(r, 768)]);
});

test('no thumbnail yet: the original at once, kept, and shown for every size after', async () => {
  const r = put('a');
  const ph = photos();
  const f = await ph.fetch(r, undefined, 'small');
  expect(f).toMatch(/\.jpg$/);
  expect(store.gets).toEqual([thumbOf(r, 384), r]);
  expect(await ph.fetch(r, undefined, 'medium')).toBe(f);
  expect(await ph.fetch(r, undefined, 'small')).toBe(f);
  expect(store.gets.length).toBe(2);
});

test('Storage refusing thumbnails (rules from before) never blocks the originals, and stops asking for a while', async () => {
  const refused: PhotoStore = {
    put: (r, j) => store.put(r, j),
    get: async (r, m) => (r.endsWith('.webp') ? (store.gets.push(r), PhotoStoreResults.notAvailable) : store.get(r, m)),
    delete: (r) => store.delete(r),
  };
  const ph = photos(1000000, () => refused);
  const a = put('a');
  const b = put('b');
  expect(await ph.fetch(a, undefined, 'small')).toMatch(/\.jpg$/);
  expect(await ph.fetch(b, undefined, 'small')).toMatch(/\.jpg$/);
  expect(store.gets).toEqual([thumbOf(a, 384), a, b]); // the second never asked for a thumbnail
  now += 11 * 60000;
  const c = put('c');
  await ph.fetch(c, undefined, 'small');
  expect(store.gets.slice(3)).toEqual([thumbOf(c, 384), c]);
});

test('offline while asking for a thumbnail: nothing, and it waits like any download', async () => {
  const r = put('a');
  const ph = photos();
  store.failWith = PhotoStoreResults.tryLater;
  expect(await ph.fetch(r, undefined, 'small')).toBeNull();
  expect(await ph.fetch(r, undefined, 'small')).toBeNull();
  expect(store.gets.length).toBe(1);
});

test("a thumbnail that is not a picture falls back to the original; only one's own", async () => {
  const r = put('a');
  store.objects.set(thumbOf(r, 384), new TextEncoder().encode('<html>'));
  expect(await photos().fetch(r, undefined, 'small')).toMatch(/\.jpg$/);
  const bobs = ref('b', 'bob');
  store.objects.set(thumbOf(bobs, 384), webp);
  expect(await photos().fetch(bobs, undefined, 'small')).toBeNull();
  expect(store.gets.includes(thumbOf(bobs, 384))).toBe(false);
});

test('many tiles asking for the same small one share one download', async () => {
  const r = put('a');
  store.objects.set(thumbOf(r, 384), webp);
  const ph = photos();
  const got = await Promise.all(Array.from({ length: 10 }, () => ph.fetch(r, new FetchTicket(), 'small')));
  expect(new Set(got).size).toBe(1);
  expect(store.gets.length).toBe(1);
});
