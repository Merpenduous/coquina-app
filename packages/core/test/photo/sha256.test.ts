// sha256 against node:crypto, on empty, short, block-boundary and random inputs.
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { photoHashOf, sha256 } from '../../src/photo/sha256';

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

test('matches node:crypto', () => {
  let seed = 3;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256;
  const lengths = [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 70000];
  for (const n of lengths) {
    const b = Uint8Array.from({ length: n }, rnd);
    expect(hex(sha256(b))).toBe(createHash('sha256').update(b).digest('hex'));
  }
  expect(photoHashOf(new TextEncoder().encode('a'))).toBe(createHash('sha256').update('a').digest('hex').substring(0, 32));
});
