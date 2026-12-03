// Family box photos on the phone (Todd, 2026-12-01: the recipes he imported into the family box showed no photos).
// The photos stay server-only in Storage; the familyBoxPhotos callable hands a member up to 12 at a time. Each one is
// kept in the cache folder (cacheDir/family-photos/<familyId>/<id>.jpg, or <id>.url for a website photo), so it is
// fetched once and a later start downloads nothing it has. Only tiles on screen ask (the grid is virtualized), asks
// made close together share one call, and a photo that failed waits before it is asked for again, so scrolling past
// it never loops.
//
// Sizes (2026-12-02, photos ready for scale; photo/photoSizes.ts): a tile asks for 'small', the recipe page for
// 'medium' (the server's WebP thumbnails, kept as <id>_384.webp / <id>_768.webp), the cookbook for the original
// (familyBox photosOf, not this class). The size asked for or any larger one already here is shown without a call. A
// server from before thumbnails, or a thumbnail not made yet, sends the original, kept as <id>.jpg and then shown for
// every size. The default is the original, so every caller from before is unchanged.
//
// Another box than the one showing (2026-12-03, get today's meals ready; plan/mealPrefetch.ts): fetch and cached take
// the box's id, so a Friend Group recipe planned for today gets its photo while the family box is on show. Asks are
// sent one call per box and size.
//
// The recipe page names its box too (2026-12-03): a Friend Group recipe opened from the Plan tab or by mealtime open,
// while the Recipes tab last showed the family box, looked its photo up in the family box and showed a letter tile. The
// page (apps/mobile FamilyParts.tsx, FamilyPhotoBox in components.tsx) now hands its box's id to cached, cachedSmaller
// and fetch, for the hero, its early smaller copy and any tile on the page.
import type { FilePort } from '../data/filePort';
import { isPhotoImage, photoSizesBelow, photoSizesFrom, PHOTO_THUMB_PX, type PhotoSize } from '../photo/photoSizes';
import { FAMILY_PHOTOS_BATCH, type FamilyBoxRemote, type FamilyPhoto } from './familyBox';

const GATHER_MS = 60;
const NONE_WAIT = 6 * 60 * 60 * 1000;
const RETRY_WAIT = 10 * 60 * 1000;
const ID = /^[0-9a-f]{24}$/;
const FID = /^[A-Za-z0-9_-]{1,128}$/;

interface Ask {
  readonly fid: string;
  /** The caller named the box (it may not be the one showing). */
  readonly pinned: boolean;
  readonly id: string;
  readonly size: PhotoSize;
  readonly resolve: (v: string | null) => void;
}

export class FamilyPhotos {
  static readonly dirName = 'family-photos';
  private readonly running = new Map<string, Promise<string | null>>();
  private readonly notBefore = new Map<string, number>();
  private readonly urls = new Map<string, string | null>();
  private waiting: Ask[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly files: FilePort,
    private readonly dir: string | null,
    private readonly remote: () => FamilyBoxRemote | null,
    private readonly familyId: () => string | null,
    private readonly o: { clock?: () => number; gatherMs?: number } = {},
  ) {}

  private now(): number {
    return (this.o.clock ?? (() => Date.now()))();
  }

  private where(id: string, box?: string): { fid: string; jpg: string; url: string; file: (s: PhotoSize) => string } | null {
    const fid = box ?? this.familyId();
    if (this.dir === null || fid === null || !FID.test(fid) || !ID.test(id)) return null;
    const folder = `${this.dir}/${fid}`;
    const file = (s: PhotoSize): string => (s === 'original' ? `${folder}/${id}.jpg` : `${folder}/${id}_${PHOTO_THUMB_PX[s]}.webp`);
    return { fid, jpg: file('original'), url: `${folder}/${id}.url`, file };
  }

  /** What to show if it is already here: a file path ([size] or larger; default the original), or a website photo's
   * https address; else null. [box]: the box it is in (default: the one showing). */
  cached(id: string, size: PhotoSize = 'original', box?: string): string | null {
    const w = this.where(id, box);
    if (w === null) return null;
    try {
      for (const s of photoSizesFrom(size)) {
        const f = w.file(s);
        if (this.files.exists(f) && (this.files.size?.(f) ?? 1) > 0) return f;
      }
      const k = `${w.fid}/${id}`;
      if (this.urls.has(k)) return this.urls.get(k) ?? null;
      let url: string | null = null;
      if (this.files.exists(w.url)) {
        const b = this.files.read(w.url);
        const s = b === null ? '' : new TextDecoder().decode(b).trim();
        url = /^https:\/\//i.test(s) ? s : null;
      }
      this.urls.set(k, url);
      return url;
    } catch {
      return null;
    }
  }

  /** A smaller thumbnail than [size] already here (the largest one), to show while [size] loads; null when there is
   * none. Never calls the server (a website photo is the same address at every size, so it has none). [box]: the box it
   * is in (default: the one showing). */
  cachedSmaller(id: string, size: PhotoSize, box?: string): string | null {
    const w = this.where(id, box);
    if (w === null) return null;
    try {
      for (const s of photoSizesBelow(size)) {
        const f = w.file(s);
        if (this.files.exists(f) && (this.files.size?.(f) ?? 1) > 0) return f;
      }
    } catch {
      // not readable: nothing to show early
    }
    return null;
  }

  /** The photo at [size] (default: the original), fetched if need be (once); null = show the letter tile. [box]: the
   * box it is in (default: the one showing). */
  fetch(id: string, size: PhotoSize = 'original', box?: string): Promise<string | null> {
    const here = this.cached(id, size, box);
    if (here !== null) return Promise.resolve(here);
    const w = this.where(id, box);
    if (w === null || this.remote()?.fetchPhotos === undefined) return Promise.resolve(null);
    const k = `${w.fid}/${id}`;
    if (this.now() < (this.notBefore.get(k) ?? 0)) return Promise.resolve(null);
    const rk = `${k}|${size}`;
    const going = this.running.get(rk);
    if (going !== undefined) return going;
    const p = new Promise<string | null>((resolve) => {
      this.waiting.push({ fid: w.fid, pinned: box !== undefined, id, size, resolve });
      this.timer ??= setTimeout(() => void this.flush(), this.o.gatherMs ?? GATHER_MS);
    });
    this.running.set(rk, p);
    void p.finally(() => this.running.delete(rk));
    return p;
  }

  private async flush(): Promise<void> {
    this.timer = null;
    const asks = this.waiting;
    this.waiting = [];
    const remote = this.remote();
    // One call per box and size (a grid asks small, the recipe page medium), FAMILY_PHOTOS_BATCH at a time.
    const groups = new Map<string, Ask[]>();
    for (const a of asks) {
      const k = `${a.size}|${a.fid}`;
      groups.set(k, [...(groups.get(k) ?? []), a]);
    }
    for (const list of groups.values()) await this.ask(remote, list[0]!.size, list);
  }

  private async ask(remote: FamilyBoxRemote | null, size: PhotoSize, asks: readonly Ask[]): Promise<void> {
    for (let at = 0; at < asks.length; at += FAMILY_PHOTOS_BATCH) {
      const part = asks.slice(at, at + FAMILY_PHOTOS_BATCH);
      const fid = part[0]!.fid;
      const same = part.filter((a) => a.fid === fid);
      for (const a of part) if (a.fid !== fid) a.resolve(null); // the family changed meanwhile
      let got: Record<string, FamilyPhoto> | null = null;
      try {
        const ids = same.map((a) => a.id);
        got = remote?.fetchPhotos === undefined ? null : await (size === 'original' ? remote.fetchPhotos(fid, ids) : remote.fetchPhotos(fid, ids, size));
      } catch {
        got = null;
      }
      for (const a of same) {
        const k = `${fid}/${a.id}`;
        if (got === null) {
          this.notBefore.set(k, this.now() + RETRY_WAIT);
          a.resolve(null);
          continue;
        }
        const photo = got[a.id];
        const kept = photo === undefined ? null : this.keep(fid, a.id, photo, a.pinned);
        if (kept === null) this.notBefore.set(k, this.now() + (photo === undefined ? NONE_WAIT : RETRY_WAIT));
        a.resolve(kept);
      }
    }
  }

  private keep(fid: string, id: string, photo: FamilyPhoto, pinned: boolean): string | null {
    // The box showing changed meanwhile (asked for the one showing): not kept. A box named by the caller is kept.
    if (!pinned && this.familyId() !== fid) return null;
    const w = this.where(id, fid);
    if (w === null) return null;
    if ('url' in photo) {
      if (!/^https:\/\//i.test(photo.url)) return null;
      this.urls.set(`${fid}/${id}`, photo.url);
      try {
        this.files.mkdirs(`${this.dir}/${fid}`);
        this.files.write(w.url, new TextEncoder().encode(photo.url));
      } catch {
        // shown this time only
      }
      return photo.url;
    }
    // A thumbnail when the server says so (size), else the original JPEG (a server from before, or not made yet).
    const b = photo.jpeg;
    const thumb = photo.size === 'small' || photo.size === 'medium' ? photo.size : null;
    if (thumb === null ? !(b.length > 3 && b[0] === 0xff && b[1] === 0xd8) : !isPhotoImage(b)) return null;
    const target = w.file(thumb ?? 'original');
    const tmp = `${target}.tmp`;
    try {
      this.files.mkdirs(`${this.dir}/${fid}`);
      this.files.write(tmp, b);
      this.files.rename(tmp, target);
      return target;
    } catch {
      try {
        if (this.files.exists(tmp)) this.files.delete(tmp);
      } catch {
        // nothing more
      }
      return null;
    }
  }

  /** Signing out, leaving a family or "Delete data on this phone". */
  clear(): void {
    try {
      if (this.dir !== null && this.files.exists(this.dir)) this.files.delete(this.dir);
    } catch {
      // the cache folder is the system's to clear too
    }
    this.urls.clear();
    this.notBefore.clear();
  }
}
