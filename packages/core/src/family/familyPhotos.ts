// Family box photos on the phone (Todd, 2026-12-01: the recipes he imported into the family box showed no photos).
// The photos stay server-only in Storage; the familyBoxPhotos callable hands a member up to 12 at a time. Each one is
// kept in the cache folder (cacheDir/family-photos/<familyId>/<id>.jpg, or <id>.url for a website photo), so it is
// fetched once and a later start downloads nothing it has. Only tiles on screen ask (the grid is virtualized), asks
// made close together share one call, and a photo that failed waits before it is asked for again, so scrolling past
// it never loops.
import type { FilePort } from '../data/filePort';
import { FAMILY_PHOTOS_BATCH, type FamilyBoxRemote, type FamilyPhoto } from './familyBox';

const GATHER_MS = 60;
const NONE_WAIT = 6 * 60 * 60 * 1000;
const RETRY_WAIT = 10 * 60 * 1000;
const ID = /^[0-9a-f]{24}$/;
const FID = /^[A-Za-z0-9_-]{1,128}$/;

interface Ask {
  readonly fid: string;
  readonly id: string;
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

  private where(id: string): { fid: string; jpg: string; url: string } | null {
    const fid = this.familyId();
    if (this.dir === null || fid === null || !FID.test(fid) || !ID.test(id)) return null;
    const folder = `${this.dir}/${fid}`;
    return { fid, jpg: `${folder}/${id}.jpg`, url: `${folder}/${id}.url` };
  }

  /** What to show if it is already here: a file path, or a website photo's https address; else null. */
  cached(id: string): string | null {
    const w = this.where(id);
    if (w === null) return null;
    try {
      if (this.files.exists(w.jpg) && (this.files.size?.(w.jpg) ?? 1) > 0) return w.jpg;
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

  /** The photo, fetched if need be (once); null = show the letter tile. */
  fetch(id: string): Promise<string | null> {
    const here = this.cached(id);
    if (here !== null) return Promise.resolve(here);
    const w = this.where(id);
    if (w === null || this.remote()?.fetchPhotos === undefined) return Promise.resolve(null);
    const k = `${w.fid}/${id}`;
    if (this.now() < (this.notBefore.get(k) ?? 0)) return Promise.resolve(null);
    const going = this.running.get(k);
    if (going !== undefined) return going;
    const p = new Promise<string | null>((resolve) => {
      this.waiting.push({ fid: w.fid, id, resolve });
      this.timer ??= setTimeout(() => void this.flush(), this.o.gatherMs ?? GATHER_MS);
    });
    this.running.set(k, p);
    void p.finally(() => this.running.delete(k));
    return p;
  }

  private async flush(): Promise<void> {
    this.timer = null;
    const asks = this.waiting;
    this.waiting = [];
    const remote = this.remote();
    for (let at = 0; at < asks.length; at += FAMILY_PHOTOS_BATCH) {
      const part = asks.slice(at, at + FAMILY_PHOTOS_BATCH);
      const fid = part[0]!.fid;
      const same = part.filter((a) => a.fid === fid);
      for (const a of part) if (a.fid !== fid) a.resolve(null); // the family changed meanwhile
      let got: Record<string, FamilyPhoto> | null = null;
      try {
        got = remote?.fetchPhotos === undefined ? null : await remote.fetchPhotos(fid, same.map((a) => a.id));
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
        const kept = photo === undefined ? null : this.keep(fid, a.id, photo);
        if (kept === null) this.notBefore.set(k, this.now() + (photo === undefined ? NONE_WAIT : RETRY_WAIT));
        a.resolve(kept);
      }
    }
  }

  private keep(fid: string, id: string, photo: FamilyPhoto): string | null {
    if (this.familyId() !== fid) return null;
    const w = this.where(id);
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
    const b = photo.jpeg;
    if (!(b.length > 3 && b[0] === 0xff && b[1] === 0xd8)) return null;
    const tmp = `${w.jpg}.tmp`;
    try {
      this.files.mkdirs(`${this.dir}/${fid}`);
      this.files.write(tmp, b);
      this.files.rename(tmp, w.jpg);
      return w.jpg;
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
