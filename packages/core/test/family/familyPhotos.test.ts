// Family box photos on the phone (Todd, 2026-12-01): fetched once through familyBoxPhotos, batched, kept in the cache.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FamilyBoxLists, type FamilyBoxRemote, type FamilyPhoto } from '../../src/family/familyBox';
import { FamilyPhotos } from '../../src/family/familyPhotos';
import { nodeFiles } from '../data/nodeFiles';

let tmp = '';
let now = 1_000_000;
let calls: string[][] = [];
let answer: (ids: readonly string[]) => Record<string, FamilyPhoto> = () => ({});
let fail = false;
const fid = 'fam1';
const id = (n: number): string => n.toString(16).padStart(24, '0');
const jpeg = (n: number): Uint8Array => new Uint8Array([0xff, 0xd8, 0xff, n]);
const remote = { fetchPhotos: async (_f: string, ids: readonly string[]) => { calls.push([...ids]); if (fail) throw new Error('offline'); return answer(ids); } } as unknown as FamilyBoxRemote;
const photos = (family: () => string | null = () => fid) => new FamilyPhotos(nodeFiles, `${tmp}/fp`, () => remote, family, { clock: () => now, gatherMs: 1 });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'coquina-famphotos-')).replace(/\\/g, '/');
  calls = [];
  fail = false;
  answer = (ids) => Object.fromEntries(ids.map((x, k) => [x, { jpeg: jpeg(k), hash: 'h' }]));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

test('asks made together share one call of at most 12, and each photo is fetched once', async () => {
  const p = photos();
  const got = await Promise.all(Array.from({ length: 15 }, (_, k) => p.fetch(id(k + 1))));
  expect(calls.map((c) => c.length)).toEqual([12, 3]);
  expect(got.every((g) => g !== null && g.endsWith('.jpg'))).toBe(true);
  // A later start (a new FamilyPhotos over the same folder) reads the cache and calls nobody.
  const again = photos();
  expect(again.cached(id(1))).toBe(got[0]);
  expect(await again.fetch(id(1))).toBe(got[0]);
  expect(calls.length).toBe(2);
});

test('a website photo is kept as its address; a recipe with none, or a failed call, is not asked again at once', async () => {
  answer = (ids) => (ids.includes(id(1)) ? { [id(1)]: { url: 'https://example.com/a.jpg' } } : {});
  const p = photos();
  expect(await p.fetch(id(1))).toBe('https://example.com/a.jpg');
  expect(photos().cached(id(1))).toBe('https://example.com/a.jpg');
  expect(await p.fetch(id(2))).toBeNull();
  expect(await p.fetch(id(2))).toBeNull();
  expect(calls.length).toBe(2);
  fail = true;
  expect(await p.fetch(id(3))).toBeNull();
  expect(await p.fetch(id(3))).toBeNull();
  expect(calls.length).toBe(3);
  now += 11 * 60 * 1000;
  fail = false;
  answer = (ids) => Object.fromEntries(ids.map((x) => [x, { jpeg: jpeg(1), hash: 'h' }]));
  expect(await p.fetch(id(3))).not.toBeNull();
});

test('not a JPEG, not in a family or a bad id: nothing kept, nothing asked; clear empties the cache', async () => {
  answer = (ids) => Object.fromEntries(ids.map((x) => [x, { jpeg: new Uint8Array([1, 2, 3, 4]), hash: 'h' }]));
  const p = photos();
  expect(await p.fetch(id(1))).toBeNull();
  expect(await photos(() => null).fetch(id(2))).toBeNull();
  expect(await p.fetch('../secret')).toBeNull();
  expect(calls.length).toBe(1);
  answer = (ids) => Object.fromEntries(ids.map((x) => [x, { jpeg: jpeg(1), hash: 'h' }]));
  expect(await p.fetch(id(5))).not.toBeNull();
  p.clear();
  expect(p.cached(id(5))).toBeNull();
});

test('a family recipe tile with a photo points at it; others carry none', () => {
  const entry = { i: id(7), t: 'Soup', by: 'u', ph: true };
  const tile = FamilyBoxLists.tileRecipe({ key: id(7), entry, addedByName: 'Todd' } as never);
  expect(FamilyBoxLists.photoIdOf(tile.photoRef)).toBe(id(7));
  expect(FamilyBoxLists.tileRecipe({ key: id(8), entry: { i: id(8), t: 'Tea', by: 'u' }, addedByName: 'Todd' } as never).photoRef).toBeNull();
  expect(FamilyBoxLists.photoIdOf('users/u/recipes/r/' + 'a'.repeat(32) + '.jpg')).toBeNull();
});

// ------------------------------------------------------------------ sizes (2026-12-02, photos ready for scale)

test('a grid asks the server for small thumbnails, kept apart; the recipe page asks medium; a larger one is reused', async () => {
  const sizes: (string | undefined)[] = [];
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);
  const sized = {
    fetchPhotos: async (_f: string, ids: readonly string[], size?: 'small' | 'medium') => {
      calls.push([...ids]);
      sizes.push(size);
      return Object.fromEntries(ids.map((x) => [x, size === undefined ? { jpeg: jpeg(1), hash: 'h' } : { jpeg: webp, hash: 'h', size }]));
    },
  } as unknown as FamilyBoxRemote;
  const p = new FamilyPhotos(nodeFiles, `${tmp}/fp`, () => sized, () => fid, { clock: () => now, gatherMs: 1 });
  const grid = await Promise.all([1, 2, 3].map((k) => p.fetch(id(k), 'small')));
  expect(grid.every((g) => g !== null && g.endsWith('_384.webp'))).toBe(true);
  expect(sizes).toEqual(['small']);
  const page = await p.fetch(id(1), 'medium');
  expect(page).toMatch(/_768\.webp$/);
  expect(sizes).toEqual(['small', 'medium']);
  // The medium one now does for the grid too; the original was never downloaded.
  expect(p.cached(id(1), 'small')).toBe(grid[0]); // its own small one first
  // The recipe page of a photo whose medium one is not here yet shows the grid's small one meanwhile (no call for it).
  expect(p.cachedSmaller(id(2), 'medium')).toBe(grid[1]);
  expect(p.cachedSmaller(id(2), 'small')).toBeNull();
  expect(p.cachedSmaller(id(9), 'medium')).toBeNull();
  expect(p.cachedSmaller(id(1), 'original')).toBe(page);
  expect(calls.length).toBe(2);
  expect(p.cached(id(1), 'original')).toBeNull();
  expect(await p.fetch(id(2), 'medium')).toMatch(/_768\.webp$/);
  expect(calls.length).toBe(3);
  // A screen asking for the original (the default) gets the JPEG.
  expect(await p.fetch(id(3))).toMatch(/\.jpg$/);
  expect(sizes[3]).toBeUndefined();
});

test('a server from before thumbnails sends the original: kept as the JPEG and shown for every size', async () => {
  const p = photos(); // answers {jpeg, hash} without size, whatever was asked
  const f = await p.fetch(id(1), 'small');
  expect(f).toMatch(/\.jpg$/);
  expect(await p.fetch(id(1), 'medium')).toBe(f);
  expect(p.cached(id(1), 'small')).toBe(f);
  expect(calls.length).toBe(1);
});

test('asks for different sizes made together go in separate calls', async () => {
  const sizes: (string | undefined)[] = [];
  const sized = {
    fetchPhotos: async (_f: string, ids: readonly string[], size?: string) => {
      sizes.push(size);
      return Object.fromEntries(ids.map((x) => [x, { jpeg: jpeg(1), hash: 'h' }]));
    },
  } as unknown as FamilyBoxRemote;
  const p = new FamilyPhotos(nodeFiles, `${tmp}/fp`, () => sized, () => fid, { clock: () => now, gatherMs: 1 });
  await Promise.all([p.fetch(id(1), 'small'), p.fetch(id(2), 'medium'), p.fetch(id(3), 'small')]);
  expect(sizes.sort()).toEqual(['medium', 'small']);
});

test("another box than the one showing (get today's meals ready): named, kept under that box, one call per box", async () => {
  const boxes: string[] = [];
  const named = {
    fetchPhotos: async (f: string, ids: readonly string[]) => {
      boxes.push(f);
      return Object.fromEntries(ids.map((x) => [x, { jpeg: jpeg(1), hash: 'h' }]));
    },
  } as unknown as FamilyBoxRemote;
  const p = new FamilyPhotos(nodeFiles, `${tmp}/fp`, () => named, () => fid, { clock: () => now, gatherMs: 1 });
  const [g, f] = await Promise.all([p.fetch(id(1), 'medium', 'group1'), p.fetch(id(2), 'medium')]);
  expect(boxes.sort()).toEqual(['fam1', 'group1']);
  expect(g).toContain('/fp/group1/');
  expect(f).toContain('/fp/fam1/');
  // Shown when that box is on show (or named); not as the family box's.
  expect(p.cached(id(1), 'medium', 'group1')).toBe(g);
  expect(p.cached(id(1), 'medium')).toBeNull();
  expect(new FamilyPhotos(nodeFiles, `${tmp}/fp`, () => named, () => 'group1').cached(id(1), 'medium')).toBe(g);
});

test("a Friend Group recipe's page while the family box shows (Plan tab, mealtime open): its box's photo, never a letter tile", async () => {
  // The family box shows (the Recipes tab's last box). The group box has a photo for this recipe; the family box has
  // none under that id. The page names the group box for the hero (medium), its early copy (smaller) and the tile.
  const asked: string[] = [];
  const two = {
    fetchPhotos: async (f: string, ids: readonly string[], size?: string) => {
      asked.push(`${f}|${size ?? 'original'}`);
      return f === 'group1' ? Object.fromEntries(ids.map((x) => [x, { jpeg: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0]), hash: 'h', size }])) : {};
    },
  } as unknown as FamilyBoxRemote;
  const p = new FamilyPhotos(nodeFiles, `${tmp}/fp`, () => two, () => fid, { clock: () => now, gatherMs: 1 });
  // The tile the group box showed earlier (small) is on the phone, under the group box.
  const small = await p.fetch(id(7), 'small', 'group1');
  expect(small).toContain('/fp/group1/');
  // The page's early copy and its hero: the group box's, while the family box shows.
  expect(p.cachedSmaller(id(7), 'medium', 'group1')).toBe(small);
  const hero = await p.fetch(id(7), 'medium', 'group1');
  expect(hero).toContain('/fp/group1/');
  expect(p.cached(id(7), 'medium', 'group1')).toBe(hero);
  expect(asked).toEqual(['group1|small', 'group1|medium']);
  // Not named (the bug): looked up in the family box, which has no photo for it.
  expect(p.cachedSmaller(id(7), 'medium')).toBeNull();
  expect(p.cached(id(7), 'medium')).toBeNull();
  expect(await p.fetch(id(7), 'medium')).toBeNull();
  expect(asked).toEqual(['group1|small', 'group1|medium', 'fam1|medium']);
});
