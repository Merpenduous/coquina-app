// Photo sizes (2026-12-02, photos ready for scale): which size each place asks for, the thumbnail paths (the same as the
// server's functions/lib/photoThumbs.js and the website's web/src/photo_sizes.js), srcset, and the upload limits.
import { expect, test } from 'vitest';
import {
  isPhotoImage, isThumbPath, PHOTO_SIZE_FOR_USE, PHOTO_THUMB_PX, PHOTO_UPLOAD, photoPathFor, photoRefFor, photoSizeForPixels,
  photoSizeForUse, photoSizesBelow, photoSizesFrom, photoSrcset,
} from '../../src/photo/photoSizes';

const H = '0123456789abcdef0123456789abcdef';
const FID = 'fam_1';
const BID = 'a'.repeat(24);

test('the sizes are the server’s: 384 and 768 px', () => {
  expect(PHOTO_THUMB_PX).toEqual({ small: 384, medium: 768 });
});

test('grids, tiles and rows ask small; the recipe page and Rate medium; zoom and export the original', () => {
  expect(photoSizeForUse('grid')).toBe('small');
  expect(photoSizeForUse('tile')).toBe('small');
  expect(photoSizeForUse('row')).toBe('small');
  expect(photoSizeForUse('rate')).toBe('medium');
  expect(photoSizeForUse('page')).toBe('medium');
  expect(photoSizeForUse('zoom')).toBe('original');
  expect(photoSizeForUse('export')).toBe('original');
  expect(Object.keys(PHOTO_SIZE_FOR_USE).sort()).toEqual(['export', 'grid', 'page', 'rate', 'row', 'tile', 'zoom']);
});

test('by pixels: the smallest that fills the space, a 1.5x stretch allowed', () => {
  expect(photoSizeForPixels(132)).toBe('small'); // a 44 pt row icon at 3x
  expect(photoSizeForPixels(540)).toBe('small'); // the phone's grid tile at 3x
  expect(photoSizeForPixels(577)).toBe('medium');
  expect(photoSizeForPixels(1080)).toBe('medium'); // Rate's card, the recipe page at 3x
  expect(photoSizeForPixels(1153)).toBe('original');
  expect(photoSizeForPixels(0)).toBe('small');
  expect(photoSizeForPixels(Number.NaN)).toBe('small');
});

test('what will do for a size: it, then the larger ones', () => {
  expect(photoSizesFrom('small')).toEqual(['small', 'medium', 'original']);
  expect(photoSizesFrom('medium')).toEqual(['medium', 'original']);
  expect(photoSizesFrom('original')).toEqual(['original']);
});

test('what may stand in while a size loads: the smaller ones, largest first', () => {
  expect(photoSizesBelow('small')).toEqual([]);
  expect(photoSizesBelow('medium')).toEqual(['small']);
  expect(photoSizesBelow('original')).toEqual(['medium', 'small']);
});

test('thumbnail paths sit beside the original, for recipe, cook and family box photos only', () => {
  for (const dir of ['users/u1/recipes/r-1_A', 'users/u1/cooks/log1', `families/${FID}/familyBox/${BID}`]) {
    const o = `${dir}/${H}.jpg`;
    expect(photoPathFor(o, 'small')).toBe(`${dir}/${H}_384.webp`);
    expect(photoPathFor(o, 'medium')).toBe(`${dir}/${H}_768.webp`);
    expect(photoPathFor(o, 'original')).toBe(o);
    expect(isThumbPath(photoPathFor(o, 'small'))).toBe(true);
    expect(isThumbPath(o)).toBe(false);
  }
  for (const bad of [`feedbackImages/u1/${'A'.repeat(20)}/1.jpg`, `users/u1/recipes/r1/${H}_384.webp`, 'https://example.com/a.jpg',
    `users/u1/recipes/r1/${H}.png`, `groups/g/recipes/r/${H}.jpg`, '', null, undefined]) {
    expect(photoPathFor(bad, 'small')).toBeNull();
  }
  // photoRefFor: one's own backed-up photo only (a PhotoRefs path), never a family path.
  expect(photoRefFor(`users/u1/recipes/r1/${H}.jpg`, 'medium')).toBe(`users/u1/recipes/r1/${H}_768.webp`);
  expect(photoRefFor(`families/${FID}/familyBox/${BID}/${H}.jpg`, 'small')).toBeNull();
});

test('srcset for the website: width descriptors, missing ones left out', () => {
  expect(photoSrcset({ small: 'https://s', medium: 'https://m', original: 'https://o' })).toBe('https://s 384w, https://m 768w, https://o 1600w');
  expect(photoSrcset({ medium: 'https://m', original: null })).toBe('https://m 768w');
  expect(photoSrcset({})).toBeNull();
});

test('upload limits: a JPEG under storage.rules’ 512 KB, aiming for 150 KB at up to 1600 px', () => {
  expect(PHOTO_UPLOAD.sides[0]).toBe(1600);
  expect(PHOTO_UPLOAD.maxBytes).toBeLessThan(PHOTO_UPLOAD.ruleMaxBytes);
  expect(PHOTO_UPLOAD.ruleMaxBytes).toBe(512 * 1024);
  expect(PHOTO_UPLOAD.contentType).toBe('image/jpeg');
});

test('JPEG and WebP are pictures; anything else is not', () => {
  expect(isPhotoImage(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe(true);
  expect(isPhotoImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0]))).toBe(true);
  expect(isPhotoImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45, 0]))).toBe(false); // RIFF WAVE
  expect(isPhotoImage(new TextEncoder().encode('<html></html>'))).toBe(false);
  expect(isPhotoImage(new Uint8Array([]))).toBe(false);
});
