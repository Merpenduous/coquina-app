// Port of coquina_flutter lib/services/photos/cloud_photos.dart (Kotlin core/photos/CloudPhotos.kt): backed-up photos
// that are not on this phone, fetched only when a screen shows one and kept in the cache folder (maxBytes, the least
// recently shown goes first). A photo is downloaded once; a failed one waits before it is asked for again, so scrolling
// past it never loops. Only the signed-in person's own photos are ever asked for. File names match Kotlin's
// (`<hash>-<Integer.toHexString(ref.hashCode())>.jpg`), so a Kotlin- or Flutter-era cache in cacheDir/cloud-photos is used
// as it is.
//
// A tile that goes away cancels its FetchTicket: the fetch answers null at once, and when its turn for a download lane
// comes it gives the lane back without downloading (unless another, live tile asked for the same photo meanwhile).
// Where the platform cannot set a file's time (expo-file-system), "least recently shown" is "least recently downloaded".
import type { FilePort } from '../data/filePort';
import { newId } from '../grocery/merger';
import { javaStringHash } from '../kotlin/strings';
import { PhotoRefs, type PhotoStore } from './photoBackup';

/** A tile's interest in a photo; cancel when it goes away. */
export class FetchTicket {
  private done = false;
  private readonly waiters: (() => void)[] = [];
  get cancelled(): boolean {
    return this.done;
  }
  cancel(): void {
    if (this.done) return;
    this.done = true;
    for (const w of this.waiters.splice(0)) w();
  }
  /** Resolves when cancelled. */
  gone(): Promise<void> {
    return this.done ? Promise.resolve() : new Promise((r) => this.waiters.push(r));
  }
}

/** kotlinx `Semaphore(n)`. */
class Lanes {
  private readonly waiting: (() => void)[] = [];
  constructor(private free: number) {}
  acquire(): Promise<void> {
    if (this.free > 0) {
      this.free--;
      return Promise.resolve();
    }
    return new Promise((r) => this.waiting.push(r));
  }
  release(): void {
    const next = this.waiting.shift();
    if (next !== undefined) next();
    else this.free++;
  }
}

interface Download {
  readonly done: Promise<string | null>;
  resolve: (path: string | null) => void;
  liveAskers: number;
}

const GONE_WAIT = 6 * 60 * 60 * 1000;
const RETRY_WAIT = 60 * 1000;
const OFFLINE_WAIT = 15 * 1000;
const REFUSED_WAIT = 10 * 60 * 1000;
/** How often a photo on screen is marked as shown again: enough for a trim that keeps the 200 MB most recently seen. */
const TOUCH_EVERY = 10 * 60 * 1000;

export class CloudPhotos {
  static readonly dirName = 'cloud-photos';
  /** The same limit as storage.rules. */
  static readonly maxPhotoBytes = 512 * 1024;

  private readonly running = new Map<string, Download>();
  private readonly lanes = new Lanes(3);
  private readonly notBefore = new Map<string, number>();
  private allNotBefore = 0;
  private size = -1;
  /** When cached() last marked each file as shown. */
  private readonly touched = new Map<string, number>();

  /** dir = the cache folder (cacheDir/cloud-photos); null keeps nothing. */
  constructor(
    private readonly files: FilePort,
    private readonly dir: string | null,
    private readonly store: () => PhotoStore | null,
    private readonly uid: () => string | null,
    private readonly o: { clock?: () => number; maxBytes?: number } = {},
  ) {}

  private now(): number {
    return (this.o.clock ?? (() => Date.now()))();
  }
  private get maxBytes(): number {
    return this.o.maxBytes ?? 200 * 1024 * 1024;
  }

  /** The cache file of ref: `<hash>-<Integer.toHexString(ref.hashCode())>.jpg`. */
  fileOf(hash: string, ref: string): string | null {
    if (this.dir === null) return null;
    return `${this.dir}/${hash}-${(javaStringHash(ref) >>> 0).toString(16)}.jpg`;
  }

  /** The photo's file path if it is already here. */
  cached(ref: string): string | null {
    const parsed = PhotoRefs.parse(ref);
    if (parsed === null) return null;
    const f = this.fileOf(parsed.hash, ref);
    if (f === null) return null;
    try {
      if (!this.files.exists(f) || (this.files.size?.(f) ?? 1) <= 0) return null;
    } catch {
      return this.existsQuietly(f) ? f : null;
    }
    // Every tile asks on every render: mark it as shown (for the oldest-first trim) at most once in TOUCH_EVERY, not
    // with a file write each time (each one a synchronous call on the JavaScript thread, which also runs the taps).
    const now = this.now();
    if (now - (this.touched.get(f) ?? Number.NEGATIVE_INFINITY) >= TOUCH_EVERY) {
      this.touched.set(f, now);
      try {
        this.files.touch?.(f, now);
      } catch {
        // the file is still there
      }
    }
    return f;
  }

  private existsQuietly(f: string): boolean {
    try {
      return this.files.exists(f);
    } catch {
      return false;
    }
  }

  /** The photo, downloaded if need be; null = show the letter tile. */
  async fetch(ref: string, ticket?: FetchTicket): Promise<string | null> {
    const parsed = PhotoRefs.parse(ref);
    if (parsed === null) return null;
    const target = this.fileOf(parsed.hash, ref);
    if (target === null) return null;
    const here = this.cached(ref);
    if (here !== null) return here;
    if (!this.mayAsk(ref, parsed.uid)) return null;
    const live = ticket === undefined || !ticket.cancelled;
    let d = this.running.get(ref);
    if (d === undefined) {
      let resolve!: (p: string | null) => void;
      const done = new Promise<string | null>((r) => (resolve = r));
      const mine: Download = { done, resolve, liveAskers: 0 };
      d = mine;
      this.running.set(ref, mine);
      if (live) {
        mine.liveAskers++;
        void ticket?.gone().then(() => mine.liveAskers--);
      }
      void this.start(ref, parsed.uid, target, mine);
    } else if (live) {
      const joined = d;
      joined.liveAskers++;
      void ticket?.gone().then(() => joined.liveAskers--);
    }
    if (ticket === undefined) return d.done;
    return Promise.race([d.done, ticket.gone().then(() => null)]);
  }

  private async start(ref: string, owner: string, target: string, d: Download): Promise<void> {
    await this.lanes.acquire(); // still given up when every tile went away before its turn
    if (d.liveAskers <= 0) {
      this.lanes.release();
      this.running.delete(ref);
      return d.resolve(null);
    }
    let result: string | null;
    try {
      result = await this.download(ref, owner, target);
    } catch {
      result = null;
    } finally {
      this.running.delete(ref);
      this.lanes.release();
    }
    d.resolve(result);
  }

  private async download(ref: string, owner: string, target: string): Promise<string | null> {
    const here = this.cached(ref); // another screen fetched it meanwhile
    if (here !== null) return here;
    if (!this.mayAsk(ref, owner)) return null;
    const store = this.store();
    if (store === null) return null;
    const r = await store.get(ref, CloudPhotos.maxPhotoBytes);
    switch (r.kind) {
      case 'Ok': {
        if (this.uid() !== owner) return null;
        if (!isJpeg(r.value)) {
          this.notBefore.set(ref, this.now() + GONE_WAIT);
          return null;
        }
        const kept = this.keep(target, r.value);
        if (kept === null) {
          // A full disk: downloading it (or the next one) again can't help yet.
          this.notBefore.set(ref, this.now() + REFUSED_WAIT);
          this.allNotBefore = this.now() + RETRY_WAIT;
        }
        return kept;
      }
      case 'NotFound':
        this.notBefore.set(ref, this.now() + GONE_WAIT);
        return null;
      case 'NotAvailable':
        this.allNotBefore = this.now() + REFUSED_WAIT;
        return null;
      case 'TryLater':
        this.notBefore.set(ref, this.now() + RETRY_WAIT);
        this.allNotBefore = this.now() + OFFLINE_WAIT;
        return null;
    }
  }

  private mayAsk(ref: string, owner: string): boolean {
    const now = this.now();
    return this.uid() === owner && now >= this.allNotBefore && now >= (this.notBefore.get(ref) ?? 0);
  }

  private keep(target: string, bytes: Uint8Array): string | null {
    const dir = this.dir!;
    const tmp = `${dir}/${newId()}.tmp`;
    try {
      this.files.mkdirs(dir);
      this.files.write(tmp, bytes);
      this.files.touch?.(tmp, this.now());
      this.files.rename(tmp, target);
    } catch {
      try {
        if (this.files.exists(tmp)) this.files.delete(tmp);
      } catch {
        // nothing more
      }
      return null;
    }
    const names = (): string[] => this.files.list(dir).map((n) => `${dir}/${n}`);
    const length = (f: string): number => {
      try {
        return this.files.size?.(f) ?? 0;
      } catch {
        return 0;
      }
    };
    this.size = this.size < 0 ? names().reduce((s, f) => s + length(f), 0) : this.size + bytes.length;
    if (this.size > this.maxBytes) {
      const modified = (f: string): number => {
        try {
          return this.files.modified?.(f) ?? 0;
        } catch {
          return 0;
        }
      };
      const byAge = names()
        .map((f, i) => [f, modified(f), i] as const)
        .sort((a, b) => a[1] - b[1] || a[2] - b[2])
        .map((x) => x[0]);
      for (const old of byAge) {
        if (this.size <= Math.trunc((this.maxBytes * 9) / 10)) break;
        if (old === target) continue;
        const n = length(old);
        try {
          this.files.delete(old);
          this.size -= n;
        } catch {
          // Kotlin delete() returned false
        }
      }
    }
    return target;
  }

  /** "Delete data on this phone". */
  clear(): void {
    if (this.dir !== null && this.files.exists(this.dir)) this.files.delete(this.dir);
    this.size = -1;
    this.notBefore.clear();
    this.touched.clear();
  }
}

const isJpeg = (b: Uint8Array): boolean => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;

/** Flutter FirebasePhotoStore.meaningOf: a Storage error code (and the server's HTTP status, 0 when unknown) as what it
 * means for the photos. Codes only: messages can name paths. */
export function photoStoreMeaningOf(code: string | null, http: number, writing: boolean): 'NotFound' | 'NotAvailable' | 'TryLater' {
  switch (code === null ? null : code.replace(/^storage\//, '')) {
    // Uploading to a bucket that does not exist also answers "object not found".
    case 'object-not-found':
      return writing ? 'NotAvailable' : 'NotFound';
    case 'bucket-not-found':
    case 'project-not-found':
    case 'unauthorized':
      return 'NotAvailable';
    case 'quota-exceeded':
      return http === 402 ? 'NotAvailable' : 'TryLater';
    // 402 billing off, 403 refused, 412 the bucket is not linked to Firebase.
    case 'unknown':
      return [402, 403, 404, 412].includes(http) ? 'NotAvailable' : 'TryLater';
    default:
      return 'TryLater';
  }
}
