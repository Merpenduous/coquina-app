// The newest stamp this phone knows for each synced document (SY-1, rule 4 of sync/syncClock.ts): the server copy's
// latest `_ts` applied here (side table `sync_seen`, side migration 7), or a write of this phone still queued for it.
// A local edit of the document is then stamped after it, so an edit made after seeing a value beats that value even
// when it came from a clock running ahead (an old app build).
import type { RecipeDatabase } from './recipeDatabase';
import type { SyncClock } from '../sync/syncClock';

export { SYNC_SEEN_TABLE } from './sideMigrations';

export class SyncSeen {
  constructor(private readonly db: RecipeDatabase) {}

  /** Remembers that path/docId has a stamp ts (kept only when newer). Quiet: no screen shows it. */
  note(path: string, docId: string, ts: number): void {
    if (!Number.isFinite(ts) || ts <= 0) return;
    this.db.writeQuietly(
      'INSERT INTO sync_seen (`path`, docId, ts) VALUES (?, ?, ?) ON CONFLICT(`path`, docId) DO UPDATE SET ts = MAX(ts, excluded.ts)',
      [path, docId, Math.floor(ts)],
    );
  }

  /** The newest stamp known here for path/docId: seen on the server or queued in the outbox. Null = none. */
  floor(path: string, docId: string): number | null {
    const seen = this.db.column('SELECT ts FROM sync_seen WHERE `path` = ? AND docId = ?', [path, docId])[0];
    const queued = this.db.column('SELECT MAX(createdAt) FROM sync_outbox WHERE collection = ? AND docId = ?', [path, docId])[0];
    const a = seen === undefined || seen === null ? null : Number(seen);
    const b = queued === undefined || queued === null ? null : Number(queued);
    return a === null ? b : b === null ? a : Math.max(a, b);
  }

  clear(): void {
    this.db.writeQuietly('DELETE FROM sync_seen');
  }
}

/** What SyncOutboxWriter asks for a fresh local edit's stamp. */
export interface SyncStamper {
  /** The stamp for a local edit of collectionPath/docId made at at (rule 4; a historic at is returned as it is). */
  forEdit(collectionPath: string, docId: string, at: number): number;
}

/** The app's stamper: the clock's rule 4 over this database's sync_seen and outbox. */
export function syncStamper(seen: SyncSeen, clock: SyncClock): SyncStamper {
  return { forEdit: (path, docId, at) => clock.stampFor(at, seen.floor(path, docId)) };
}
