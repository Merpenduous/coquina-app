// inflateRaw and crc32 against Node's zlib (the same zlib java.util.zip uses): data, exact bytes used, and refusals.
import { crc32 as zlibCrc32, deflateRawSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { crc32, inflateRaw, InflateError } from '../../src/kotlin/inflate';
import { KotlinRandom } from '../../src/kotlin/random';

const rnd = KotlinRandom.of(7);
const sample = (n: number, alphabet: number): Uint8Array => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = rnd.nextInt(alphabet);
  return b;
};

test('inflates what zlib deflates, at every level, and reports the exact bytes used', () => {
  const inputs = [new Uint8Array(0), new TextEncoder().encode('Hello, hello, hello soup!'), sample(70_000, 4), sample(5000, 256), new Uint8Array(200_000).fill(65)];
  for (const data of inputs) {
    for (const level of [0, 1, 6, 9]) {
      const z = new Uint8Array(deflateRawSync(data, { level }));
      // Trailing bytes after the stream (the next zip header) are not read.
      const padded = new Uint8Array(z.length + 7);
      padded.set(z);
      padded.set([0x50, 0x4b, 0x03, 0x04, 1, 2, 3], z.length);
      const r = inflateRaw(padded);
      expect(r.data).toEqual(data);
      expect(r.consumed).toBe(z.length);
    }
  }
});

test('reports output as it grows, so a limit can stop it', () => {
  const z = new Uint8Array(deflateRawSync(new Uint8Array(1_000_000).fill(0)));
  let total = 0;
  expect(() =>
    inflateRaw(z, 0, z.length, (n) => {
      total += n;
      if (total > 10_000) throw new Error('too large');
    }),
  ).toThrow('too large');
  expect(total).toBeLessThan(20_000);
});

test('refuses truncated and broken streams', () => {
  const z = new Uint8Array(deflateRawSync(sample(3000, 256)));
  expect(() => inflateRaw(z, 0, z.length - 5)).toThrow(InflateError);
  expect(() => inflateRaw(new Uint8Array([0x07]))).toThrow(InflateError); // block type 3
});

test('crc32 matches zlib', () => {
  for (const d of [new Uint8Array(0), sample(1, 256), sample(10_000, 256)]) expect(crc32(d)).toBe(zlibCrc32(d) >>> 0);
});
