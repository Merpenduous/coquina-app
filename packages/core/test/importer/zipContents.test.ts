// Twin of coquina_flutter test/importer/recipekeeper/zip_contents_test.dart, plus the limits and unsafe names.
import { expect, test } from 'vitest';
import { ZipContents, ZipRejected } from '../../src/importer/recipekeeper/zipContents';
import { javaZip, plainZip } from './zipFixture';

const reason = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof ZipRejected ? e.reason : `other: ${String(e)}`;
  }
};
const text = (b: Uint8Array | null): string | null => (b === null ? null : new TextDecoder().decode(b));

test('reads a zip with data descriptors (ZipOutputStream) and one with sizes in the header', () => {
  const z1 = ZipContents.read(javaZip({ 'a.txt': 'hello', 'dir/': '' }));
  expect(z1.names).toEqual(new Set(['a.txt']));
  expect(text(z1.bytes('A.TXT'))).toBe('hello');
  for (const stored of [true, false]) {
    const z2 = ZipContents.read(plainZip({ 'x/y.txt': 'stored?', 'z.bin': new Uint8Array(1000).fill(7) }, stored));
    expect(z2.names).toEqual(new Set(['x/y.txt', 'z.bin']));
    expect(z2.resolve('./X/Y.txt')).toBe('x/y.txt');
    expect(z2.totalBytes).toBe(7 + 1000);
  }
});

test('a damaged entry refuses the whole zip, as ZipInputStream does', () => {
  const bytes = javaZip({ 'a.txt': 'hello hello hello' });
  const broken = Uint8Array.from(bytes);
  let desc = -1;
  for (let i = 0; i + 4 <= broken.length; i++) {
    if ((broken[i]! | (broken[i + 1]! << 8) | (broken[i + 2]! << 16) | (broken[i + 3]! << 24)) >>> 0 === 0x08074b50) {
      desc = i;
      break;
    }
  }
  broken[desc + 4]! ^= 0xff;
  expect(reason(() => ZipContents.read(broken))).toBe('NOT_A_ZIP');
  // A stored entry with a wrong CRC, too.
  const plain = Uint8Array.from(plainZip({ 'a.txt': 'hi' }, true));
  plain[14]! ^= 0xff;
  expect(reason(() => ZipContents.read(plain))).toBe('NOT_A_ZIP');
});

test('nothing but a central directory, or junk, is not a zip', () => {
  expect(reason(() => ZipContents.read(new TextEncoder().encode('PK not really')))).toBe('NOT_A_ZIP');
  expect(reason(() => ZipContents.read(javaZip({ 'only/': '' })))).toBe('NOT_A_ZIP');
});

test('limits and unsafe names refuse the zip', () => {
  expect(reason(() => ZipContents.read(javaZip({ 'big.bin': new Uint8Array(2_000_000) }), { maxTotalBytes: 1_000_000 }))).toBe('TOO_LARGE');
  expect(reason(() => ZipContents.read(javaZip({ a: 'a', b: 'b', c: 'c' }), { maxEntries: 2 }))).toBe('TOO_MANY_ENTRIES');
  for (const bad of ['../evil.txt', '/etc/passwd', 'C:\\x.txt', 'a/../../b']) expect(reason(() => ZipContents.read(javaZip({ [bad]: 'x' })))).toBe('UNSAFE_PATH');
  expect(ZipContents.safeName('B: my soup.html')).toBe('B: my soup.html');
  expect(ZipContents.safeName('a\\b\\.\\c.txt')).toBe('a/b/c.txt');
  expect(ZipContents.normalise(' ./images/x.jpg ')).toBe('images/x.jpg');
});

test('the first of two same names wins, and lookup falls back to any case', () => {
  const z = ZipContents.read(javaZip({ 'Images/A.jpg': 'one', 'images/a.JPG': 'two' }));
  expect(text(z.bytes('Images/A.jpg'))).toBe('one');
  expect(text(z.bytes('IMAGES/A.JPG'))).toBe('two'); // the last name with that lower case
});
