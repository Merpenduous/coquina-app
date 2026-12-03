// Twin of coquina_flutter test/services/sync/fake_sync_remote.dart (Kotlin FakeSyncRemote.kt): an in-memory
// "Firestore" with the same per-field LWW push as FirestoreFieldSync, `_m` stamps on the sync collections, and
// listeners that hear later writes (and, with deliverInitial, their first snapshot).
import { SyncCollections } from '../../src/data/syncOutboxWriter';
import { FieldMerge, StampedDocs, type StampedDoc } from '../../src/sync/fieldMerge';
import type { ListenHandle, PushHooks, RemoteDoc, SyncRemote } from '../../src/sync/syncSupport';
import { Tombstones } from '../../src/sync/tombstones';

interface Listener {
  onDocs: (d: RemoteDoc[]) => void;
  onError: (e: unknown) => void;
  onReady: () => void;
  since: number | null;
  onServerSnapshot?: (m: number | null) => void;
}

export class Offline extends Error {
  constructor() {
    super('offline');
  }
}
/** Stands in for Firestore PERMISSION_DENIED (rules not deployed yet). */
export class Denied extends Error {
  constructor() {
    super('PERMISSION_DENIED');
  }
}
/** Stands in for INVALID_ARGUMENT (a document the server will never accept). */
export class Invalid extends Error {
  constructor() {
    super('INVALID_ARGUMENT');
  }
}

const stampsModified = (path: string): boolean => SyncCollections.fromPath(path) !== null;

export class FakeSyncRemote implements SyncRemote {
  readonly docs = new Map<string, Map<string, StampedDoc>>();
  failWith: unknown = null;
  readonly failDoc = new Map<string, unknown>();
  serverUnreachable = false;
  notifyOnPush = false;
  deliverInitial = false;
  pushes = 0;
  reads = 0;
  serverMicros = 1700000000000000;
  readonly modified = new Map<string, Map<string, number>>();
  readonly pushedIds: string[] = [];
  readonly listens: [string, number | null][] = [];
  private readonly listeners = new Map<string, Listener[]>();

  doc(path: string, id: string): StampedDoc | null {
    return this.docs.get(path)?.get(id) ?? null;
  }

  modifiedOf(path: string, id: string): number | null {
    return this.modified.get(path)?.get(id) ?? null;
  }

  private stamp(path: string, id: string): void {
    this.serverMicros += 1000;
    if (!this.modified.has(path)) this.modified.set(path, new Map());
    this.modified.get(path)!.set(id, this.serverMicros);
  }

  private put(path: string, id: string, d: StampedDoc): void {
    if (!this.docs.has(path)) this.docs.set(path, new Map());
    this.docs.get(path)!.set(id, d);
  }

  private matches(l: Listener, path: string, id: string): boolean {
    if (l.since === null) return true;
    const m = this.modifiedOf(path, id);
    return m !== null && m > l.since;
  }

  private maxModified(path: string, since: number | null): number | null {
    let max: number | null = null;
    for (const m of this.modified.get(path)?.values() ?? []) {
      if (since !== null && m <= since) continue;
      if (max === null || m > max) max = m;
    }
    return max;
  }

  private remoteDoc(path: string, id: string): RemoteDoc {
    return { id, doc: this.docs.get(path)!.get(id)!, modifiedMicros: this.modifiedOf(path, id) };
  }

  /** Another phone writes straight to the server (and listeners hear about it). stampsM false = an older app. */
  remoteWrite(path: string, id: string, change: StampedDoc, stampsM = true): void {
    this.put(path, id, FieldMerge.merge(this.doc(path, id) ?? StampedDocs.empty, change));
    if (stampsM && stampsModified(path)) this.stamp(path, id);
    this.notify(path, id);
  }

  private notify(path: string, id: string): void {
    for (const l of [...(this.listeners.get(path) ?? [])]) {
      if (!this.matches(l, path, id)) continue;
      this.reads++;
      l.onDocs([this.remoteDoc(path, id)]);
      l.onReady();
      l.onServerSnapshot?.(this.maxModified(path, l.since));
    }
  }

  async push(collectionPath: string, docId: string, local: StampedDoc, hooks?: PushHooks): Promise<StampedDoc> {
    if (this.failWith !== null) throw this.failWith;
    if (this.failDoc.has(docId)) throw this.failDoc.get(docId);
    this.pushes++;
    this.pushedIds.push(docId);
    const before = this.doc(collectionPath, docId) ?? StampedDocs.empty;
    // The same as firestoreRemote.push: a result that ends deleted keeps no content.
    const { merged, write } = Tombstones.forPush(collectionPath, before, local);
    this.put(collectionPath, docId, merged);
    if (!StampedDocs.isEmpty(write)) {
      hooks?.onWrite?.(this.modifiedOf(collectionPath, docId));
      if (stampsModified(collectionPath)) this.stamp(collectionPath, docId);
      if (this.notifyOnPush) this.notify(collectionPath, docId);
    }
    return merged;
  }

  async fetch(collectionPath: string): Promise<RemoteDoc[]> {
    if (this.failWith !== null) throw this.failWith;
    const out = [...(this.docs.get(collectionPath)?.keys() ?? [])].map((id) => this.remoteDoc(collectionPath, id));
    this.reads += out.length === 0 ? 1 : out.length;
    return out;
  }

  async fetchFromServer(collectionPath: string): Promise<RemoteDoc[]> {
    if (this.serverUnreachable) throw new Offline();
    return this.fetch(collectionPath);
  }

  listen(
    collectionPath: string,
    o: { onDocs: (docs: RemoteDoc[]) => void; onError: (error: unknown) => void; onReady?: () => void; sinceMicros?: number | null; onServerSnapshot?: (m: number | null) => void },
  ): ListenHandle {
    const l: Listener = { onDocs: o.onDocs, onError: o.onError, onReady: o.onReady ?? (() => {}), since: o.sinceMicros ?? null, onServerSnapshot: o.onServerSnapshot };
    this.listens.push([collectionPath, l.since]);
    if (!this.listeners.has(collectionPath)) this.listeners.set(collectionPath, []);
    this.listeners.get(collectionPath)!.push(l);
    if (this.deliverInitial) {
      const first = [...(this.docs.get(collectionPath)?.keys() ?? [])].filter((id) => this.matches(l, collectionPath, id)).map((id) => this.remoteDoc(collectionPath, id));
      this.reads += first.length === 0 ? 1 : first.length;
      if (first.length > 0) l.onDocs(first);
      l.onReady();
      l.onServerSnapshot?.(this.maxModified(collectionPath, l.since));
    }
    return {
      close: () => {
        const ls = this.listeners.get(collectionPath);
        if (ls !== undefined) ls.splice(ls.indexOf(l) >>> 0, ls.includes(l) ? 1 : 0);
      },
    };
  }

  /** The server's copy of a document as a listener would get it now (to deliver later, as a stale copy). */
  copyOf(path: string, id: string): RemoteDoc {
    return this.remoteDoc(path, id);
  }

  /** Delivers docs to path's listeners as they are (a stale copy, a cached one), whatever the server holds now. */
  deliver(path: string, docs: RemoteDoc[]): void {
    for (const l of [...(this.listeners.get(path) ?? [])]) l.onDocs(docs);
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((n, l) => n + l.length, 0);
  }

  breakListener(path: string, e: unknown): void {
    for (const l of [...(this.listeners.get(path) ?? [])]) l.onError(e);
  }

  isTransient = (e: unknown): boolean => e instanceof Offline;
  isPermissionDenied = (e: unknown): boolean => e instanceof Denied;
  isNonTransient = (e: unknown): boolean => e instanceof Denied || e instanceof Invalid;
}
