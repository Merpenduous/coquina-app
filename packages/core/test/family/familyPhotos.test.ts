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
