// Twin of coquina_flutter test/importer/file/importer_file_parity_test.dart: parity with the real Kotlin file importer.
// fixtures/importer-file/importer_file_parity.json holds inputs and what Kotlin (JDK 21) made of them. This first part
// checks the building blocks (Txt, ImageSniff, gzip, charsets); the RecipeFileImporter outcomes come with the importer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ImageSniff } from '../../src/importer/file/photos';
import { Txt } from '../../src/importer/file/safeText';
import { ByteArrayInputStream, GZIPInputStream, JavaCharset, readAllBytes } from '../../src/importer/file/javaIo';

const parity = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'importer-file', 'importer_file_parity.json'), 'utf8')) as Record<string, unknown>;
const b64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

test('Txt helpers', () => {
  let n = 0;
  for (const c of parity['txt'] as Record<string, unknown>[]) {
    const t = c['input'] as string;
    // The harness wrote its JSON as UTF-8, which turned the lone surrogates of two inputs into '?'.
    if (t.includes('?')) continue;
    expect(Txt.line(t, 100), `line ${t}`).toBe(c['line']);
    expect(Txt.line(t, 5), `line5 ${t}`).toBe(c['line5']);
    expect(Txt.lines(t, 1000), `lines ${t}`).toEqual(c['lines']);
    expect(Txt.strip(t), `strip ${t}`).toBe(c['strip']);
    expect(Txt.cut(t, 4), `cut4 ${t}`).toBe(c['cut4']);
    n++;
  }
  expect(n).toBeGreaterThan(15);
  for (const c of parity['links'] as Record<string, unknown>[]) expect(Txt.link(c['input'] as string), String(c['input'])).toBe(c['link']);
  for (const c of parity['numbers'] as Record<string, unknown>[]) expect(Txt.number(c['input'] as string), String(c['input'])).toBe(c['number']);
});

test('ImageSniff', () => {
  for (const c of parity['images'] as Record<string, unknown>[]) {
    const b = b64(c['input'] as string);
    expect(ImageSniff.isImage(b), String(c['input'])).toBe(c['isImage']);
    expect(ImageSniff.acceptable(b, 50000000), String(c['input'])).toBe(c['acceptable']);
  }
});

test('gzip as GZIPInputStream reads it', () => {
  const got = readAllBytes(new GZIPInputStream(new ByteArrayInputStream(b64(parity['gzipHello'] as string))));
  expect(new TextDecoder().decode(got)).toBe('hello');
});

test('single-byte charsets decode as Java does', () => {
  const tables = parity['charsetTables'] as Record<string, unknown>;
  let n = 0;
  for (const [name, v] of Object.entries(tables)) {
    if (typeof v !== 'object' || v === null) {
      if (v === 'none') expect(JavaCharset.singleByte(name.replace(/^forName:/, '')), name).toBeNull();
      continue;
    }
    const t = v as { canonical: string; chars: number[] };
    const cs = JavaCharset.singleByte(name.replace(/^forName:/, ''))!;
    const all = new Uint8Array(256).map((_, i) => i);
    expect([...cs.decode(all)].map((c) => c.charCodeAt(0)), name).toEqual(t.chars);
    n++;
  }
  expect(n).toBe(22);
});
