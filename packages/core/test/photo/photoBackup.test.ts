// Twin of coquina_flutter test/domain/photo_backup_test.dart (PhotoRefs, PhotoStoreResult, PhotoBackupStatus; there is
// no Kotlin test class for PhotoBackup.kt, so these pin the Kotlin code as written), plus the FakePhotoStore.
import { describe, expect, test } from 'vitest';
import { copyRecipe, recipe } from '../../src/model/models';
import {
  FakePhotoStore,
  PHOTO_BACKUP_STATES,
  PHOTO_KIND_SEGMENT,
  photoBackupStateFromWire,
  photoBackupStatus,
  photoBackupStatusToString,
  PhotoRefs,
  photoRefsParsedToString,
  PhotoStoreResults,
} from '../../src/photo/photoBackup';

const HASH = '0123456789abcdef0123456789abcdef';

describe('PhotoRefs.of', () => {
  test('builds the private Storage path for a recipe or a cook', () => {
    expect(PhotoRefs.of('uid_1', 'RECIPE', 'r-1', HASH)).toBe(`users/uid_1/recipes/r-1/${HASH}.jpg`);
    expect(PhotoRefs.of('U', 'COOK', 'log9', HASH)).toBe(`users/U/cooks/log9/${HASH}.jpg`);
    expect(PhotoRefs.of('a'.repeat(128), 'RECIPE', 'b'.repeat(128), HASH)).not.toBeNull();
  });

  test('refuses an id that is not one path segment, and a hash that is not 32 lower-case hex digits', () => {
    for (const bad of ['', 'a/b', 'a b', 'ü', 'a.b', 'a'.repeat(129), 'abc\n']) {
      expect(PhotoRefs.of(bad, 'RECIPE', 'r1', HASH)).toBeNull();
      expect(PhotoRefs.of('u1', 'RECIPE', bad, HASH)).toBeNull();
    }
    expect(PhotoRefs.of('u1', 'RECIPE', 'r1', HASH.toUpperCase())).toBeNull();
    expect(PhotoRefs.of('u1', 'RECIPE', 'r1', HASH.substring(1))).toBeNull();
    expect(PhotoRefs.of('u1', 'RECIPE', 'r1', '0'.repeat(32))).toBe(`users/u1/recipes/r1/${'0'.repeat(32)}.jpg`);
  });
});

describe('PhotoRefs.parse', () => {
  test('reads back what of() builds', () => {
    const ref = PhotoRefs.of('u1', 'COOK', 'c1', HASH)!;
    expect(PhotoRefs.parse(ref)).toEqual({ uid: 'u1', kind: 'COOK', docId: 'c1', hash: HASH });
    expect(PhotoRefs.parse(`users/u1/recipes/r1/${HASH}.jpg`)!.kind).toBe('RECIPE');
  });

  test('is null for anything that is not exactly such a path', () => {
    for (const bad of [
      null,
      '',
      `users/u1/recipes/r1/${HASH}.png`,
      `users/u1/photos/r1/${HASH}.jpg`,
      `/users/u1/recipes/r1/${HASH}.jpg`,
      `users/u1/recipes/r1/${HASH}.jpg\n`,
      `users/u1/recipes/r1/${HASH}.jpg `,
      `https://x/users/u1/recipes/r1/${HASH}.jpg`,
      `users/u1/recipes/r/1/${HASH}.jpg`,
    ]) {
      expect(PhotoRefs.parse(bad), String(bad)).toBeNull();
    }
  });

  test('isOwn needs a uid and a ref of that uid', () => {
    const ref = `users/u1/recipes/r1/${HASH}.jpg`;
    expect(PhotoRefs.isOwn(ref, 'u1')).toBe(true);
    expect(PhotoRefs.isOwn(ref, 'u2')).toBe(false);
    expect(PhotoRefs.isOwn(ref, null)).toBe(false);
    expect(PhotoRefs.isOwn(null, 'u1')).toBe(false);
    expect(PhotoRefs.isOwn('not a ref', 'u1')).toBe(false);
  });
});

test('PhotoRefs.afterSave keeps the backed-up ref unless the photo changed', () => {
  const base = recipe('r1', 'Soup', { photo: '/a.jpg', photoRef: 'users/u/recipes/r1/old.jpg' });
  const c = (f: Parameters<typeof copyRecipe>[1]) => copyRecipe(base, f);
  expect(PhotoRefs.afterSave(base, c({ photoRef: null }))).toBe('users/u/recipes/r1/old.jpg');
  expect(PhotoRefs.afterSave(c({ photoRef: null }), c({ photoRef: 'new' }))).toBe('new');
  expect(PhotoRefs.afterSave(c({ photoRef: null }), c({ photoRef: null }))).toBeNull();
  expect(PhotoRefs.afterSave(base, c({ photo: '/b.jpg', photoRef: 'new' }))).toBe('new');
  expect(PhotoRefs.afterSave(base, c({ photo: '/b.jpg', photoRef: null }))).toBeNull();
  expect(PhotoRefs.afterSave(base, c({ photo: '/b.jpg' }))).toBeNull();
});

test('PhotoRefsKind carries the Kotlin name and the path segment', () => {
  expect(PHOTO_KIND_SEGMENT.RECIPE).toBe('recipes');
  expect(PHOTO_KIND_SEGMENT.COOK).toBe('cooks');
  expect(photoRefsParsedToString({ uid: 'u', kind: 'RECIPE', docId: 'd', hash: 'h' })).toBe('Parsed(uid=u, kind=RECIPE, docId=d, hash=h)');
});

describe('PhotoStoreResult', () => {
  test('a tagged family with Kotlin-style equality and names', () => {
    const bytes = new Uint8Array([1, 2]);
    expect(PhotoStoreResults.equals(PhotoStoreResults.ok(bytes), PhotoStoreResults.ok(bytes))).toBe(true);
    expect(PhotoStoreResults.equals(PhotoStoreResults.ok(bytes), PhotoStoreResults.ok(new Uint8Array([1, 2])))).toBe(false);
    expect(PhotoStoreResults.equals(PhotoStoreResults.okUnit, PhotoStoreResults.ok(undefined))).toBe(true);
    expect(PhotoStoreResults.toString(PhotoStoreResults.notFound)).toBe('NotFound');
    expect(PhotoStoreResults.equals(PhotoStoreResults.tryLater, PhotoStoreResults.notAvailable)).toBe(false);
  });
});

describe('PhotoBackupStatus', () => {
  test('defaults, copy, equality and toString follow the Kotlin data class', () => {
    const s = photoBackupStatus();
    expect(s).toEqual({ state: 'SIGNED_OUT', done: 0, total: 0, unreadable: 0, ask: false });
    expect(photoBackupStatusToString(s)).toBe('PhotoBackupStatus(state=SIGNED_OUT, done=0, total=0, unreadable=0, ask=false)');
    expect({ ...s, state: 'RUNNING', done: 3, total: 9 }).toEqual(photoBackupStatus({ state: 'RUNNING', done: 3, total: 9 }));
  });

  test('PhotoBackupState names', () => {
    expect(PHOTO_BACKUP_STATES).toEqual(['SIGNED_OUT', 'OFF', 'NOT_AVAILABLE', 'WAITING', 'RUNNING', 'DONE']);
    expect(photoBackupStateFromWire('NOT_AVAILABLE')).toBe('NOT_AVAILABLE');
    expect(photoBackupStateFromWire('nope')).toBeNull();
  });
});

test('FakePhotoStore keeps every call and honours failWith and beforePut', async () => {
  const store = new FakePhotoStore();
  const seen: number[] = [];
  store.beforePut = (n) => void seen.push(n);
  const jpeg = new Uint8Array([9]);
  expect(await store.put('a', jpeg)).toEqual({ kind: 'Ok', value: undefined });
  expect(await store.get('a', 10)).toEqual({ kind: 'Ok', value: jpeg });
  expect(await store.get('b', 10)).toEqual({ kind: 'NotFound' });
  expect(await store.delete('a')).toEqual({ kind: 'Ok', value: undefined });
  expect(await store.delete('a')).toEqual({ kind: 'NotFound' });
  store.failWith = PhotoStoreResults.tryLater;
  expect(await store.put('c', jpeg)).toEqual({ kind: 'TryLater' });
  expect(store.objects.has('c')).toBe(false);
  expect([store.puts, store.gets, store.deletes, seen]).toEqual([['a', 'c'], ['a', 'b'], ['a', 'a'], [0, 1]]);
});
