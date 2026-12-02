// Photo sizes (Todd, 2026-12-02: ready for 500,000 users, where photo downloads are the biggest Firebase cost). The
// server writes two WebP thumbnails next to every backed-up recipe, cook and family/friend box photo (coquina
// firebase/functions/lib/photoThumbs.js, a Storage trigger), and every screen asks for the smallest one that looks right:
//
//   small  (384 px, ~15 KB)   grids, tiles, list rows
//   medium (768 px, ~45 KB)   the recipe page, Rate's big card
//   original (<=1600 px, ~150 KB JPEG)  zoom, export, backup zip, cookbook PDF, copies into another box
//
// A thumbnail that does not exist yet (just uploaded, or from before the trigger and not backfilled) falls back to the
// original, and a size already kept on the device is never fetched again in a smaller one. Shared by the phone app and
// the website (web/src/photo_sizes.js is its twin: keep the names and numbers in step with both).
//
// Why 384 and not 256: the phone's two-column grid tile is about 540 px wide on a 3x screen and the website's cards
// 420-600 px on a 2x screen; 256 px would be stretched about 2x there. 384 costs about 6 KB more a photo.
import { PhotoRefs } from './photoBackup';

export type PhotoSize = 'small' | 'medium' | 'original';
export type ThumbSize = Exclude<PhotoSize, 'original'>;

/** Longest side in pixels of each thumbnail (never enlarged), as the server makes them. */
export const PHOTO_THUMB_PX: Readonly<Record<ThumbSize, number>> = Object.freeze({ small: 384, medium: 768 });
/** The largest an uploaded original can be (the app's encoder; the website's upload uses the same). */
export const PHOTO_ORIGINAL_PX = 1600;
/** Smallest first. */
export const PHOTO_SIZES: readonly PhotoSize[] = ['small', 'medium', 'original'];

/** Where a photo is shown. */
export type PhotoUse = 'grid' | 'tile' | 'row' | 'rate' | 'page' | 'zoom' | 'export';

/**
 * The size each place asks for. Rate's card is medium, not small: it fills most of the screen (about 1,000 px wide on
 * a phone), where 384 px would look blurry; it is still a third of the original's bytes.
 */
export const PHOTO_SIZE_FOR_USE: Readonly<Record<PhotoUse, PhotoSize>> = Object.freeze({
  grid: 'small', tile: 'small', row: 'small', rate: 'medium', page: 'medium', zoom: 'original', export: 'original',
});

export const photoSizeForUse = (use: PhotoUse): PhotoSize => PHOTO_SIZE_FOR_USE[use];

/** How far a picture may be stretched before the next size up is worth its bytes. */
const STRETCH = 1.5;

/** The smallest size that fills [px] device pixels (a stretch up to 1.5x is fine), else the original. */
export function photoSizeForPixels(px: number): PhotoSize {
  if (!(px > 0)) return 'small';
  for (const s of ['small', 'medium'] as const) if (px <= PHOTO_THUMB_PX[s] * STRETCH) return s;
  return 'original';
}

/** The sizes that will do for [size], best first: that size, then the larger ones (a larger one kept on the device is
 * shown rather than downloading a smaller one). */
export function photoSizesFrom(size: PhotoSize): PhotoSize[] {
  return PHOTO_SIZES.slice(PHOTO_SIZES.indexOf(size));
}

/** The sizes smaller than [size], largest first: what may stand in for it while it loads (the recipe page shows the
 * list's small thumbnail at once, if it is already on the device, until its medium one is ready). */
export function photoSizesBelow(size: PhotoSize): PhotoSize[] {
  return PHOTO_SIZES.slice(0, PHOTO_SIZES.indexOf(size)).reverse();
}

const ORIGINAL = /^((?:users\/[A-Za-z0-9_-]{1,128}\/(?:recipes|cooks)\/[A-Za-z0-9_-]{1,128})|(?:families\/[A-Za-z0-9_-]{1,128}\/familyBox\/[0-9a-f]{24}))\/([0-9a-f]{32})\.jpg$/;
const THUMB = /\/[0-9a-f]{32}_(?:384|768)\.webp$/;

/** The Storage path of [size] of a backed-up photo (users/... recipe or cook, or families/.../familyBox/...): the
 * original path itself for 'original', `<folder>/<hash>_<px>.webp` for a thumbnail; null for anything else. */
export function photoPathFor(original: string | null | undefined, size: PhotoSize): string | null {
  if (original == null) return null;
  const m = ORIGINAL.exec(original);
  if (m === null) return null;
  if (size === 'original') return original;
  return `${m[1]}/${m[2]}_${PHOTO_THUMB_PX[size]}.webp`;
}

export const isThumbPath = (p: string | null | undefined): boolean => p != null && THUMB.test(p);

/** A backed-up photo of one's own (a PhotoRefs path) at [size], or null. */
export const photoRefFor = (ref: string | null | undefined, size: PhotoSize): string | null =>
  PhotoRefs.parse(ref) === null ? null : photoPathFor(ref, size);

/**
 * A `srcset` for the website from the addresses it has ({small, medium, original}): "<url> 384w, <url> 768w, <url>
 * 1600w". Missing ones are left out; null when none is there.
 */
export function photoSrcset(urls: Partial<Record<PhotoSize, string | null>>): string | null {
  const parts: string[] = [];
  for (const s of PHOTO_SIZES) {
    const u = urls[s];
    if (typeof u === 'string' && u !== '') parts.push(`${u} ${s === 'original' ? PHOTO_ORIGINAL_PX : PHOTO_THUMB_PX[s]}w`);
  }
  return parts.length ? parts.join(', ') : null;
}

/** The website's `sizes` for each place (CSS pixels): the cards are 210-300 px in a grid, the recipe page's photo 380. */
export const PHOTO_SIZES_ATTR: Readonly<Record<'grid' | 'page', string>> = Object.freeze({
  grid: '(max-width: 520px) 50vw, 300px',
  page: '(max-width: 760px) 100vw, 380px',
});

/** What every upload is made into before it leaves the device (the app's encoder, and the website's): a fresh JPEG of
 * at most 1600 px, aiming for 150 KB, never over 400 KB; storage.rules refuse anything but image/jpeg up to 512 KB. */
export const PHOTO_UPLOAD = Object.freeze({
  sides: Object.freeze([1600, 1280, 1024, 800]),
  qualities: Object.freeze([0.82, 0.74, 0.66, 0.58]),
  targetBytes: 150 * 1024,
  maxBytes: 400 * 1024,
  ruleMaxBytes: 512 * 1024,
  contentType: 'image/jpeg',
  cacheControl: 'private, max-age=31536000, immutable',
});

/** JPEG or WebP bytes (what a photo or a thumbnail is); anything else is not shown. */
export function isPhotoImage(b: Uint8Array): boolean {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return true;
  // RIFF....WEBP
  return b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
}
