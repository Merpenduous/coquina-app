// Twin of coquina_flutter test/domain/bounded_cache_test.dart (the cache half of Kotlin
// PantrySpeedTest.rememberedNames_areBounded, plus the access-ordered LinkedHashMap behaviour BoundedCache.kt relies
// on), and the account-deletion fake.
import { expect, test } from 'vitest';
import { AccountDeletionResults, FakeAccountDeletion } from '../../src/misc/accountDeletion';
import { BoundedCache } from '../../src/misc/boundedCache';

test('rememberedNamesAreBounded', () => {
  const cache = new BoundedCache<string>(10, 5);
  for (let i = 0; i < 100; i++) cache.get(`k${i}`, (it) => it);
  expect(cache.size).toBe(10);
  cache.get('much too long', () => 'v');
  expect(cache.size).toBe(10);
  expect(cache.get('k99', () => 'worked out again')).toBe('k99');
});

test('a hit is not worked out again; a miss and a too-long key are, every time', () => {
  const cache = new BoundedCache<string>(4, 3);
  let calls = 0;
  const up = (s: string): string => {
    calls++;
    return s.toUpperCase();
  };
  expect(cache.get('ab', up)).toBe('AB');
  expect(cache.get('ab', up)).toBe('AB');
  expect(calls).toBe(1);
  expect(cache.computeCount).toBe(1);
  expect(cache.get('abcd', up)).toBe('ABCD');
  expect(cache.get('abcd', up)).toBe('ABCD');
  expect(calls).toBe(3);
  expect(cache.computeCount).toBe(3);
  expect(cache.size).toBe(1);
  expect(cache.lookup('abcd')).toBeUndefined();
});

test('evicts the least recently USED entry, and reading an entry counts as using it', () => {
  const cache = new BoundedCache<number>(3);
  cache.get('a', () => 1);
  cache.get('b', () => 2);
  cache.get('c', () => 3);
  expect(cache.lookup('a')).toBe(1);
  cache.get('d', () => 4);
  expect(cache.size).toBe(3);
  expect(cache.lookup('b')).toBeUndefined();
  expect([cache.lookup('a'), cache.lookup('c'), cache.lookup('d')]).toEqual([1, 3, 4]);
});

test('storing a key that is already there replaces its value, moves it last and evicts nothing', () => {
  const cache = new BoundedCache<number>(2);
  cache.store('a', 1);
  cache.store('b', 2);
  cache.store('a', 10);
  expect(cache.size).toBe(2);
  cache.store('c', 3);
  expect(cache.lookup('b')).toBeUndefined();
  expect(cache.lookup('a')).toBe(10);
  expect(cache.lookup('c')).toBe(3);
  expect(cache.computeCount).toBe(4);
});

test('max 0 keeps nothing; clear empties it but keeps the count', () => {
  const none = new BoundedCache<number>(0);
  expect(none.get('a', () => 1)).toBe(1);
  expect(none.size).toBe(0);
  const cache = new BoundedCache<number>(5);
  cache.get('a', () => 1);
  cache.get('b', () => 2);
  cache.clear();
  expect(cache.size).toBe(0);
  expect(cache.lookup('a')).toBeUndefined();
  expect(cache.computeCount).toBe(2);
});

test('a remembered falsy value is a hit', () => {
  const cache = new BoundedCache<number>(3);
  let calls = 0;
  cache.get('z', () => (calls++, 0));
  cache.get('z', () => (calls++, 0));
  expect(calls).toBe(1);
});

test('stays bounded and fast over many distinct keys', () => {
  const cache = new BoundedCache<string>(8192);
  const t0 = performance.now();
  for (let i = 0; i < 200000; i++) {
    cache.get(`thing ${i}`, (s) => s);
    cache.get(`thing ${Math.floor(i / 2)}`, (s) => s);
  }
  expect(cache.size).toBe(8192);
  expect(performance.now() - t0).toBeLessThan(10000);
});

test('FakeAccountDeletion answers its result and counts calls', async () => {
  const fake = new FakeAccountDeletion();
  expect(await fake.deleteCloudAccount()).toEqual({ kind: 'Deleted' });
  fake.result = AccountDeletionResults.failed('x');
  expect(AccountDeletionResults.toString(await fake.deleteCloudAccount())).toBe('Failed(message=x)');
  expect(fake.calls).toBe(2);
});
