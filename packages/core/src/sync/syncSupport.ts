// The pieces around the sync service: the SyncRemote seam (coquina_flutter services/sync/sync_remote.dart), the
// delta-sync read cursors (sync_cursors.dart), the drain scheduler (sync_scheduler.dart) and LocalPhotoMemory
// (data/local_photo_memory.dart).
import { FileText, type FilePort } from '../data/filePort';
import { kotlinJsonEncode } from '../kotlin/json';
import type { SettingsStore } from '../settings/settingsStore';
import { RecipePhotos } from '../tidy/duplicates';
import type { StampedDoc } from './fieldMerge';

// ---------------------------------------------------------------------------------------------- SyncRemote

/** A document as read from the server. modifiedMicros = its top-level `_m` (delta sync), not part of equality.
 * fromCache = it came from the device's cache (offline, or a listener's first snapshot before the server answered),
 * so it says nothing about the server's time now (the sync clock skips it). */
export interface RemoteDoc {
  readonly id: string;
  readonly doc: StampedDoc;
  readonly modifiedMicros: number | null;
  readonly fromCache?: boolean;
}

export interface PushHooks {
  /** priorModifiedMicros: the `_m` of the server copy the write replaces (null = there was none), the write's token:
   * only a copy with a later `_m` can be this write's echo. */
  readonly onWrite?: (priorModifiedMicros: number | null) => void;
}

export interface ListenHandle {
  close(): void;
}

/** Kotlin `interface SyncRemote`: the server side of sync (Firestore in the app, a fake in tests). */
export interface SyncRemote {
  /** Merges local into collectionPath/docId atomically with per-field last-write-wins and returns the merged doc.
   * hooks.onWrite (optional, SY-1): called when the push decides to write (and so stamps `_m` with the server's time),
   * before the commit, with the `_m` of the copy it read (micros, null = no document); the sync clock then takes that
   * write's echo (a copy with a later `_m`) as evidence of the server's time. */
  push(collectionPath: string, docId: string, local: StampedDoc, hooks?: PushHooks): Promise<StampedDoc>;
  /** Every document in the collection, once (the local cache answers when offline). */
  fetch(collectionPath: string): Promise<RemoteDoc[]>;
  /** Like fetch but from the server only: throws when offline. */
  fetchFromServer(collectionPath: string): Promise<RemoteDoc[]>;
  /** Live changes (added/modified; own unacknowledged writes skipped). After onError the listener is dead. */
  listen(
    collectionPath: string,
    o: {
      onDocs: (docs: RemoteDoc[]) => void;
      onError: (error: unknown) => void;
      onReady?: () => void;
      sinceMicros?: number | null;
      onServerSnapshot?: (maxModifiedMicros: number | null) => void;
    },
  ): ListenHandle;
  /** True when e means "no connection / try later" rather than a real failure. */
  isTransient(e: unknown): boolean;
  /** True when the server refused (PERMISSION_DENIED). */
  isPermissionDenied(e: unknown): boolean;
  /** True when retrying e as-is cannot succeed: the drain parks that one document and carries on. */
  isNonTransient(e: unknown): boolean;
}

// ---------------------------------------------------------------------------------------------- SyncCursors

/** null sinceMicros = a full read. */
export interface SyncReadPlan {
  readonly sinceMicros: number | null;
}

export interface SyncCursor {
  /** The greatest `_m` applied, in microseconds. */
  readonly m: number | null;
  /** When the last full read finished applying, epoch millis. */
  readonly full: number | null;
}

/** Delta sync (1.0.36): how far each collection has been read into this database, kept in settings (sync_cursors). */
export class SyncCursors {
  /** How often a collection is read whole anyway, as a safety net. Every writer stamps `_m` (phones since 1.0.36, the
   * website; nothing on the server writes these collections), so it only catches a document from a very old app.
   * Was one day (Flutter): with 2,500 recipes, 2,500 reads a day for each person, the largest read cost at scale. */
  static readonly FULL_EVERY = 30 * 24 * 60 * 60 * 1000;
  /** Privacy (2026-12-02): the server hard-deletes a tombstone 180 days after the delete (coquina
   * firebase/functions/lib/tombstones.js PURGE_AFTER_DAYS). A collection last read whole longer ago than this is read
   * whole again, dropping rows the server no longer has, before anything is pushed to it (FirestoreSyncService
   * reconcile): half the purge age, so clocks and timing have 90 days of margin. */
  static readonly RECONCILE_AFTER = 90 * 24 * 60 * 60 * 1000;
  static readonly OVERLAP_MICROS = 1;
  private byPath = new Map<string, SyncCursor>();
  private loaded = false;

  constructor(private readonly settings: SettingsStore) {}

  load(): void {
    if (this.loaded) return;
    try {
      this.byPath = SyncCursors.decode(this.settings.syncCursors());
    } catch {
      this.byPath = new Map();
    }
    this.loaded = true;
  }

  of(path: string): SyncCursor | null {
    return this.byPath.get(path) ?? null;
  }

  plan(path: string, nowMillis: number): SyncReadPlan {
    return SyncCursors.planFor(this.loaded ? (this.byPath.get(path) ?? null) : null, nowMillis);
  }

  static planFor(c: SyncCursor | null, nowMillis: number): SyncReadPlan {
    const full = c?.full ?? null;
    if (c === null || full === null || nowMillis - full >= SyncCursors.FULL_EVERY || nowMillis < full) return { sinceMicros: null };
    const m = c.m ?? 0;
    return { sinceMicros: m > SyncCursors.OVERLAP_MICROS ? m - SyncCursors.OVERLAP_MICROS : 0 };
  }

  advance(path: string, maxMicros: number | null, fullAtMillis: number | null = null): void {
    const old = this.byPath.get(path) ?? null;
    if (old === null && fullAtMillis === null) return;
    const oldM = old?.m ?? null;
    const m = maxMicros === null ? oldM : oldM === null || maxMicros > oldM ? maxMicros : oldM;
    const next: SyncCursor = { m, full: fullAtMillis ?? old?.full ?? null };
    if (old !== null && old.m === next.m && old.full === next.full) return;
    this.byPath = new Map(this.byPath).set(path, next);
    this.save();
  }

  /** Forgets one path: its next read is whole. */
  forget(path: string): void {
    if (!this.byPath.has(path)) return;
    const next = new Map(this.byPath);
    next.delete(path);
    this.byPath = next;
    this.save();
  }

  forgetAll(): void {
    this.loaded = true;
    this.byPath = new Map();
    this.save();
  }

  private save(): void {
    try {
      this.settings.setSyncCursors(this.byPath.size === 0 ? null : SyncCursors.encode(this.byPath));
    } catch {
      // the cursors only save reads
    }
  }

  static encode(m: ReadonlyMap<string, SyncCursor>): string {
    const out: Record<string, Record<string, number>> = {};
    for (const [k, c] of m) {
      const j: Record<string, number> = {};
      if (c.m !== null) j['m'] = c.m;
      if (c.full !== null) j['full'] = c.full;
      out[k] = j;
    }
    return JSON.stringify(out);
  }

  static decode(s: string | null): Map<string, SyncCursor> {
    const out = new Map<string, SyncCursor>();
    if (s === null || s === '') return out;
    try {
      const j: unknown = JSON.parse(s);
      if (typeof j !== 'object' || j === null || Array.isArray(j)) return out;
      for (const [k, v] of Object.entries(j as Record<string, unknown>)) {
        if (typeof v !== 'object' || v === null || Array.isArray(v)) continue;
        const o = v as Record<string, unknown>;
        const int = (x: unknown): number | null => (typeof x === 'number' && Number.isInteger(x) ? x : null);
        out.set(k, { m: int(o['m']), full: int(o['full']) });
      }
    } catch {
      return new Map();
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------- SyncScheduler

/** Kotlin `fun interface SyncScheduler`: asks for the outbox to be drained some time soon. */
export interface SyncScheduler {
  schedule(): void;
  /** Drops the pending run (local data wipe). */
  cancel(): void;
}

export const NoSyncScheduler: SyncScheduler = { schedule: () => {}, cancel: () => {} };

/** One pending drain at a time (WorkManager KEEP). A drain answering false is retried after 30 s, 60 s, 120 s ...
 * (capped at 5 h); one answering true resets the backoff. */
export class InProcessSyncScheduler implements SyncScheduler {
  static readonly MAX_BACKOFF_MS = 5 * 60 * 60 * 1000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private failures = 0;

  constructor(private readonly drain: () => Promise<boolean>, private readonly initialBackoffMs = 30_000) {}

  get pending(): boolean {
    return this.timer !== null || this.running;
  }

  schedule(): void {
    if (this.pending) return;
    this.timer = setTimeout(() => void this.run(), 0);
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.failures = 0;
  }

  /** The app came back to the front: a drain waiting out its backoff runs now (one already running is left alone). */
  resume(): void {
    if (this.running) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), 0);
  }

  private async run(): Promise<void> {
    this.timer = null;
    this.running = true;
    let ok: boolean;
    try {
      ok = await this.drain();
    } catch {
      ok = false;
    } finally {
      this.running = false;
    }
    if (ok) {
      this.failures = 0;
      return;
    }
    const ms = Math.min(this.initialBackoffMs * 2 ** Math.min(this.failures, 20), InProcessSyncScheduler.MAX_BACKOFF_MS);
    this.failures++;
    if (this.timer === null) this.timer = setTimeout(() => void this.run(), ms);
  }
}

// ---------------------------------------------------------------------------------------------- LocalPhotoMemory

/** Which photo file of THIS phone belongs to which account's recipe (recipe-photos/by-account.json, a flat JSON object
 * of strings in kotlinx's text). Local photo paths are never uploaded, so without this the photos would not come back
 * with an account that signs in again. path null = memory only. */
export class LocalPhotoMemory {
  private paths: Map<string, string> | null = null;

  constructor(private readonly files: FilePort | null, private readonly path: string | null) {}

  private static key = (uid: string, recipeId: string): string => `${uid}/${recipeId}`;

  private load(): Map<string, string> {
    if (this.paths !== null) return this.paths;
    let read = new Map<string, string>();
    if (this.files !== null && this.path !== null) {
      try {
        const j: unknown = JSON.parse(FileText.read(this.files, this.path) ?? '');
        if (typeof j === 'object' && j !== null && !Array.isArray(j) && Object.values(j).every((v) => typeof v === 'string')) {
          read = new Map(Object.entries(j as Record<string, string>));
        }
      } catch {
        // a missing or unreadable file is an empty memory
      }
    }
    this.paths = read;
    return read;
  }

  /** The photo file still on this phone, or null. */
  recall(uid: string, recipeId: string): string | null {
    const p = this.load().get(LocalPhotoMemory.key(uid, recipeId)) ?? null;
    return p !== null && RecipePhotos.isWorkingLocal(p) ? p : null;
  }

  /** rows = [uid, recipe id, its photo]: each replaces what was remembered for that recipe. */
  remember(rows: readonly (readonly [string, string, string | null])[]): void {
    if (rows.length === 0) return;
    const next = new Map(this.load());
    for (const [uid, id, photo] of rows) {
      if (photo !== null && RecipePhotos.isWorkingLocal(photo)) next.set(LocalPhotoMemory.key(uid, id), photo);
      else next.delete(LocalPhotoMemory.key(uid, id));
    }
    const keep = new Map([...next].filter(([, v]) => RecipePhotos.isWorkingLocal(v)));
    this.paths = keep;
    if (this.files === null || this.path === null) return;
    try {
      FileText.writeAtomic(this.files, this.path, kotlinJsonEncode(Object.fromEntries(keep)));
    } catch {
      // the memory stays in RAM for this process
    }
  }
}
