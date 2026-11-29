// Twin of coquina_flutter test/domain/recipe_photos_test.dart. The fixture recipe_photos_kotlin.json holds what the
// real RecipePhotos.kt answered for 41 photo strings on JDK 21 / Windows, so fileOf is compared with os 'windows'.
// The phone's file system is a fake: RecipePhotos.fileOk answers from a set of paths.
// RECIPE_PHOTOS_PARITY_FILE points the sweep at another file from the same harness (the tamper check).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { photoFilePath } from '../../src/photo/photoPath';
import { RecipePhotos } from '../../src/tidy/duplicates';

const REAL = '/data/user/0/app/files/recipe-photos/photo.jpg';
const EMPTY = '/data/user/0/app/files/recipe-photos/empty.jpg';
const DIR = '/data/user/0/app/files/recipe-photos';
const files = new Map<string, number>([[REAL, 1], [EMPTY, 0]]);
const original = RecipePhotos.fileOk;
beforeAll(() => {
  RecipePhotos.fileOk = (p) => (files.get(p) ?? 0) > 0;
});
afterAll(() => {
  RecipePhotos.fileOk = original;
});

test('photosMissingFileIsNoPhoto', () => {
  expect(RecipePhotos.usable('/data/user/0/app/files/recipe-photos/gone.jpg')).toBeNull();
  expect(RecipePhotos.usable('file:///data/gone.jpg')).toBeNull();
  expect(RecipePhotos.usable(null)).toBeNull();
  expect(RecipePhotos.usable(REAL)).toBe(REAL);
  expect(RecipePhotos.isWorkingLocal(`file:${REAL}`)).toBe(true);
  expect(RecipePhotos.isWorkingLocal(`file://${REAL}`)).toBe(true);
  for (const it of ['https://a.com/x.jpg', 'android.resource://p/drawable/x']) {
    expect(RecipePhotos.usable(it)).toBe(it);
    expect(RecipePhotos.isLocal(it)).toBe(false);
  }
});

test('photosAfterSync', () => {
  const dead = '/other/phone.jpg';
  expect(RecipePhotos.afterSync(REAL, dead)).toBe(REAL);
  expect(RecipePhotos.afterSync(REAL, null)).toBe(REAL);
  expect(RecipePhotos.afterSync(REAL, 'https://a/x.jpg')).toBe(REAL);
  expect(RecipePhotos.afterSync('https://a/x.jpg', dead)).toBe('https://a/x.jpg');
  expect(RecipePhotos.afterSync('https://a/x.jpg', 'https://a/y.jpg')).toBe('https://a/y.jpg');
  expect(RecipePhotos.afterSync('https://a/x.jpg', null)).toBeNull();
  expect(RecipePhotos.afterSync(dead, 'https://a/x.jpg')).toBe('https://a/x.jpg');
});

test('matches the Kotlin RecipePhotos.kt: isLocal everywhere, fileOf paths on Windows', () => {
  const file = process.env.RECIPE_PHOTOS_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'photo', 'recipe_photos_kotlin.json');
  const kotlin = JSON.parse(readFileSync(file, 'utf8')) as { photos: { photo: string; isLocal: boolean; file: string | null }[] };
  expect(kotlin.photos).toHaveLength(41);
  const problems: string[] = [];
  for (const row of kotlin.photos) {
    if (RecipePhotos.isLocal(row.photo) !== row.isLocal) problems.push(`isLocal(${JSON.stringify(row.photo)}): Kotlin ${row.isLocal}`);
    const path = photoFilePath(row.photo, 'windows');
    if (path !== row.file) problems.push(`fileOf(${JSON.stringify(row.photo)}) = ${JSON.stringify(path)}: Kotlin ${JSON.stringify(row.file)}`);
    // Unix (the phone) agrees on whether there is a file at all.
    if ((photoFilePath(row.photo) === null) !== (row.file === null)) problems.push(`unix fileOf(${JSON.stringify(row.photo)})`);
  }
  expect(problems).toEqual([]);
});

describe('isLocal', () => {
  test('a path, a file or content uri and a drive letter are local, after Kotlin trim', () => {
    for (const p of ['/x.jpg', 'file:/x.jpg', 'FILE:///x.jpg', 'content://m/1', 'Content:x', 'C:\\x.jpg', 'c:/x.jpg', ' \t/x.jpg']) {
      expect(RecipePhotos.isLocal(p), p).toBe(true);
    }
    for (const p of [null, '', '   ', 'https://a/x.jpg', 'x.jpg', 'C:x.jpg', '1:/x', 'C:\\x\ny', '\u0085/x.jpg']) {
      expect(RecipePhotos.isLocal(p), JSON.stringify(p)).toBe(false);
    }
  });
});

describe('fileOf and isMissing', () => {
  test('content uris are trusted and have no file', () => {
    expect(RecipePhotos.fileOf('content://media/1')).toBeNull();
    expect(RecipePhotos.isMissing('content://media/1')).toBe(false);
    expect(RecipePhotos.usable('content://media/1')).toBe('content://media/1');
    expect(RecipePhotos.isWorkingLocal('content://media/1')).toBe(true);
  });

  test('a file uri is parsed like java.net.URI + File(URI)', () => {
    expect(RecipePhotos.fileOf('file://host/x.jpg')).toBeNull(); // authority
    expect(RecipePhotos.fileOf('file:///x.jpg?q')).toBeNull(); // query
    expect(RecipePhotos.fileOf('file:///x.jpg#f')).toBeNull(); // fragment
    expect(RecipePhotos.fileOf('file:x.jpg')).toBeNull(); // opaque
    expect(RecipePhotos.fileOf('file:///a b.jpg')).toBeNull(); // illegal character
    expect(RecipePhotos.fileOf('file:///a%2.jpg')).toBeNull(); // bad escape
    expect(RecipePhotos.fileOf('f\u0131le:/x.jpg')).toBeNull(); // ignore-case let it in, URI refuses the scheme
    expect(RecipePhotos.isMissing('file://host/x.jpg')).toBe(true);
    expect(RecipePhotos.fileOf('file:///data/a%20b.jpg')).toBe('/data/a b.jpg');
    expect(RecipePhotos.fileOf('file:/data/%E2%82%AC.jpg')).toBe('/data/€.jpg');
    expect(photoFilePath('file:///data/a%20b.jpg', 'windows')).toBe('\\data\\a b.jpg');
  });

  test('a real file works by path, by uri and with a trailing slash; an empty file or a folder does not', () => {
    expect(RecipePhotos.isMissing(REAL)).toBe(false);
    expect(RecipePhotos.isMissing(`file://${REAL}`)).toBe(false);
    expect(RecipePhotos.isMissing(`  ${REAL}/`)).toBe(false); // java.io.File drops the trailing slash
    expect(RecipePhotos.isMissing(EMPTY)).toBe(true);
    expect(RecipePhotos.usable(EMPTY)).toBeNull();
    expect(RecipePhotos.isMissing(DIR)).toBe(true);
    expect(RecipePhotos.isMissing('https://a/x.jpg')).toBe(false);
    expect(RecipePhotos.isMissing(null)).toBe(false);
  });

  test('usable keeps the photo string exactly and refuses blanks', () => {
    const padded = `  ${REAL}  `;
    expect(RecipePhotos.usable(padded)).toBe(padded);
    expect(RecipePhotos.usable('   ')).toBeNull();
    expect(RecipePhotos.usable('')).toBeNull();
  });
});
