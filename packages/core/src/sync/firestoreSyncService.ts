// Port of coquina_flutter lib/services/sync/firestore_sync_service.dart (Kotlin FirestoreSyncService.kt): offline-first
// sync of the four per-user collections (`users/{uid}/recipes|pantry|plan|grocery/{id}`) to Firestore, rule for rule:
//
// - The database stays the single source of truth. Screens never read Firestore.
// - Writes: repositories queue changed fields in sync_outbox (SyncOutboxWriter); a SyncScheduler drains it with
//   drainOnce while someone is signed in.
// - Merge: last-write-wins per field (FieldMerge), each document carrying `_ts {field: millis}`.
// - Reads: snapshot listeners while the app is in the foreground (start/stop) and signed in, applied through the same
//   merge (queued local writes still win where they are newer), 50 documents per local transaction.
// - First sign-in (and any sign-in after signed-out edits) uploads every row with pendingSync = 1 whole.
// - Accounts: every outbox row belongs to one uid and is pushed only while that uid is signed in; sync_owned records
//   who each synced row belongs to; a different account signing in clears the previous account's synced rows. Another
//   account's queued `users/{A}/...` writes are parked, never deleted, and pushed when A signs in again.
// - Delta sync (1.0.36): pushes stamp `_m` and each listener reads only documents with `_m` past that collection's
//   cursor, with a full read when there is no cursor, every 30 days (SyncCursors.FULL_EVERY), and on Sync now.
// - Deletes keep no content (2026-12-02): a push that leaves a document deleted clears it (sync/tombstones.ts); a push
//   that revives one sends this phone's whole row back; a collection unread for 90 days is re-read whole, dropping
//   what the server purged, before anything is pushed to it (reconcile).
// - Sync clock (SY-1, sync/syncClock.ts): every document read feeds the clock: its `_m` (the server's time) tells the
//   clock how far off this phone's clock is, its latest `_ts` is remembered per document (sync_seen) so the next local
//   edit of it is stamped after it, and nearby stamps move the clock forward (HLC receive).
//
// Differences from Dart: the database is synchronous here, so applying a remote document is one synchronous
// transaction (Dart's apply lock is the JavaScript event loop); pushes and reads are the only awaits.
import { Mutex } from '../cooktogether/progressWriter';
import { RecipeRepository } from '../data/repositories';
import { LocalSyncStore } from '../data/localSyncStore';
import type { RecipeDatabase, SyncOutboxEntity, SyncOwnedEntity } from '../data/recipeDatabase';
import { SYNC_OWNED_NEVER_SENT } from '../data/recipeDatabase';
import { SYNC_COLLECTIONS, SyncCollections, SyncMappers, SyncOutboxWriter, type Clock, type SyncCollection } from '../data/syncOutboxWriter';
import type { AuthService, SyncService, SyncStatus } from '../cloud/cloudContracts';
import { SyncStatuses } from '../cloud/cloudContracts';
import { kx, KxNull, type JsonElement } from '../kotlin/jsonElement';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { SettingsStore } from '../settings/settingsStore';
import { FieldMerge, StampedDocs, type StampedDoc } from './fieldMerge';
import { LocalPhotoMemory, NoSyncScheduler, SyncCursors, type ListenHandle, type PushHooks, type RemoteDoc, type SyncRemote, type SyncScheduler } from './syncSupport';
import { SyncSeen } from '../data/syncSeen';
import { SyncClockLimits, type SyncClock } from './syncClock';

export type SyncProblemSource = 'push' | 'pull' | 'listen';
export interface SyncProblem {
  readonly transient: boolean;
  readonly message: string;
  readonly source: SyncProblemSource;
}

/** Shown in Settings while the server refuses sync. Changes stay queued on the phone. */
export const WAITING_FOR_RULES = 'Waiting for server rules. Your changes are saved on this phone and will sync.';

const BATCH = 200;
/** Small enough that a tap never waits long for its turn to write. */
const APPLY_BATCH = 50;
/** Refusals of one queued document before its writes are dropped. */
export const MAX_ATTEMPTS = 5;
export const SEED_PULL_TIMEOUT_MS = 8000;

/** A push problem is stale once nothing is left to push. */
export function syncStatusOf(uid: string | null, pending: number, syncing: boolean, problem: SyncProblem | null): SyncStatus {
  const p = problem !== null && problem.source === 'push' && pending === 0 ? null : problem;
  if (uid === null) return SyncStatuses.signedOut;
  if (syncing) return SyncStatuses.syncing;
  if (p !== null && p.transient) return SyncStatuses.offline;
  if (p !== null) return SyncStatuses.error(p.message);
  if (pending > 0) return SyncStatuses.pending(pending);
  return SyncStatuses.idle;
}

const fieldsWithout = (m: ReadonlyMap<string, JsonElement>, key: string): Map<string, JsonElement> => new Map([...m].filter(([k]) => k !== key));

export class FirestoreSyncService implements SyncService {
  private readonly store: LocalSyncStore;
  private readonly outbox: SyncOutboxWriter;
  private readonly uid = new MutableStateFlow<string | null>(null);
  private readonly statusFlow = new MutableStateFlow<SyncStatus>(SyncStatuses.signedOut, SyncStatuses.equals);
  readonly status: StateFlow<SyncStatus> = this.statusFlow.asStateFlow();
  /** Delta sync: how far each collection has been read into this database. */
  readonly cursors: SyncCursors;
  private syncing = false;
  private problemValue: SyncProblem | null = null;
  private drainable = 0;
  private countSub: { close(): void } | null = null;
  private readonly userLock = new Mutex();
  private readonly drainLock = new Mutex();
  private listeners: ListenHandle[] = [];
  private listenGen = 0;
  private listeningFor: string | null = null;
  /** "path/doc" -> the latest change of the newest server copy applied. */
  private readonly newest = new Map<string, number>();
  /** For each synced table, the path whose documents it holds (the personal or the family's), as last routed. */
  private readonly tablePaths = new Map<SyncCollection, string>();
  private foreground = false;
  private signedInHook: ((uid: string) => Promise<void>) | null = null;
  private syncSucceededHook: ((uid: string) => Promise<void>) | null = null;
  private readonly subs: { close(): void }[] = [];
  private remoteCache: SyncRemote | null | undefined = undefined;
  private readonly clock: Clock;
  private readonly scheduler: SyncScheduler;
  private readonly photoMemory: LocalPhotoMemory;
  private readonly syncClock: SyncClock | null;
  private readonly seen: SyncSeen;
  /** "path/doc" -> this phone's own write in flight: the wall time it was sent, the stamps it carried and the `_m` of
   * the server copy it replaced (its write token), until its echo is read back, which bounds the clock's offset from
   * above. The echo is a server copy (not the cache) holding those stamps or newer AND an `_m` past the replaced one:
   * the stamps alone don't tell, since a re-upload carries stamps the server already had (bug hunt p4, 2026-12-03). */
  private readonly ownWrites = new Map<string, { sent: number; ts: ReadonlyMap<string, number>; prior: number | null | undefined }>();

  constructor(
    private readonly db: RecipeDatabase,
    private readonly settings: SettingsStore,
    private readonly auth: AuthService,
    private readonly o: {
      clock?: Clock;
      remote?: () => SyncRemote | null;
      scheduler?: SyncScheduler;
      observeAuth?: boolean;
      photoMemory?: LocalPhotoMemory;
      /** Todd's change (1.0.27): the account allowed to sync (CloudSyncGate), else the signed-in uid. */
      syncUser?: StateFlow<string | null>;
      /** Family (2026-11-27): the family whose plan and list the tables hold, or null. */
      family?: StateFlow<string | null>;
      /** The family the person is in and that shares its plan and list (FamilyService), whichever plan the tables hold:
       * while the person's own plan shows (FamilyService.planSide 'me', 2026-12-02) writes queued for that family's plan
       * and list wait for it to show again instead of being dropped as a family left behind. */
      memberFamily?: StateFlow<string | null>;
      /** Whether the person's OWN collections sync (their pack). */
      personal?: StateFlow<boolean>;
      /** SY-1: the app's sync clock (DataContainer.syncClock), fed with what the server says. */
      syncClock?: SyncClock;
    } = {},
  ) {
    this.clock = o.clock ?? (() => Date.now());
    this.syncClock = o.syncClock ?? null;
    this.seen = new SyncSeen(db);
    this.scheduler = o.scheduler ?? NoSyncScheduler;
    this.photoMemory = o.photoMemory ?? new LocalPhotoMemory(null, null);
    this.store = new LocalSyncStore(db);
    this.outbox = new SyncOutboxWriter(db, () => this.uid.value, this.clock);
    this.cursors = new SyncCursors(settings);
    this.subs.push(this.uid.subscribe((u) => this.followCount(u)));
    if (o.observeAuth ?? true) {
      let first = true;
      let last: string | null = null;
      const onUid = (u: string | null): void => {
        if (!first && u === last) return;
        first = false;
        last = u;
        void this.onUserChanged(u);
      };
      if (o.syncUser !== undefined) this.subs.push(o.syncUser.subscribe(onUid));
      else this.subs.push(auth.signedInUser.subscribe((u) => onUid(u?.uid ?? null)));
    }
    let skipFamily = true;
    if (o.family !== undefined) this.subs.push(o.family.subscribe(() => (skipFamily ? (skipFamily = false) : this.routeChanged())));
    let skipPersonal = true;
    if (o.personal !== undefined) this.subs.push(o.personal.subscribe(() => (skipPersonal ? (skipPersonal = false) : this.routeChanged())));
  }

  /** Kotlin `by lazy`: created on first use, null when there is no Firebase here. */
  private get remote(): SyncRemote | null {
    if (this.remoteCache === undefined) {
      try {
        this.remoteCache = this.o.remote?.() ?? null;
      } catch {
        this.remoteCache = null;
      }
    }
    return this.remoteCache;
  }

  private get familyId(): string | null {
    return this.o.family?.value ?? null;
  }

  private get personalOn(): boolean {
    return this.o.personal?.value ?? true;
  }

  /** The signed-in uid as sync sees it (tests and the photo backup). */
  get currentUid(): string | null {
    return this.uid.value;
  }

  /** The collections to sync for u and where each lives now. */
  private routes(u: string): [SyncCollection, string][] {
    const fid = this.familyId;
    const out: [SyncCollection, string][] = [];
    for (const c of SYNC_COLLECTIONS) {
      if (fid !== null && SyncCollections.familyShared(c)) out.push([c, SyncCollections.familyPath(c, fid)]);
      else if (this.personalOn) out.push([c, SyncCollections.path(c, u)]);
    }
    return out;
  }

  /** Notes which path each table now follows. A table that changes hands (personal <-> a family) holds other documents
   * than its new path's cursor describes, so both cursors go and the new path is read whole. A path that only stops and
   * starts again (the pack check at every app start turns own sync off, then on) keeps its cursor: the table still
   * holds that path's documents, and forgetting it cost a read of the whole box at every cold start. */
  private noteRoutes(u: string): void {
    for (const [c, path] of this.routes(u)) {
      const before = this.tablePaths.get(c);
      if (before !== undefined && before !== path) {
        this.cursors.forget(before);
        this.cursors.forget(path);
      }
      this.tablePaths.set(c, path);
    }
  }

  private routeChanged(): void {
    this.detachListeners();
    this.newest.clear();
    const u0 = this.uid.value;
    if (u0 !== null) this.noteRoutes(u0);
    if (this.uid.value === null) return;
    try {
      this.enqueueUnsynced();
    } catch {
      // retried at the next sign-in or Sync now
    }
    if (this.foreground) this.attachListeners();
    this.scheduler.schedule();
  }

  private set problem(p: SyncProblem | null) {
    this.problemValue = p;
    this.publish();
  }

  private get problem(): SyncProblem | null {
    return this.problemValue;
  }

  private publish(): void {
    this.statusFlow.value = syncStatusOf(this.uid.value, this.drainable, this.syncing, this.problemValue);
  }

  /** Kotlin drainableCount: queued rows the signed-in uid can push, followed per uid. */
  private followCount(u: string | null): void {
    this.countSub?.close();
    this.countSub = null;
    this.drainable = 0;
    this.publish();
    if (u === null) return;
    this.countSub = this.db.syncOutbox.observeCountFor(u, (count) => {
      if (this.uid.value !== u) return;
      this.drainable = count;
      this.publish();
      if ((this.o.observeAuth ?? true) && count > 0 && this.uid.value !== null) this.scheduler.schedule();
    });
  }

  /** Stops following auth and the outbox count. */
  dispose(): void {
    this.detachListeners();
    for (const s of this.subs.splice(0)) s.close();
    this.countSub?.close();
  }

  /** Runs after every sign-in, once that account's local data is in place. Set while signed in: runs at once. */
  setSignedInHook(hook: ((uid: string) => Promise<void>) | null): void {
    this.signedInHook = hook;
    const u = this.uid.value;
    if (u !== null && hook !== null) void this.runHook(hook, u);
  }

  /** Runs after every pull or push that reached the server and left nothing queued for the signed-in account. */
  setSyncSucceededHook(hook: ((uid: string) => Promise<void>) | null): void {
    this.syncSucceededHook = hook;
  }

  private async syncSucceeded(u: string): Promise<void> {
    const hook = this.syncSucceededHook;
    if (hook === null || this.uid.value !== u) return;
    try {
      if (this.db.syncOutbox.countFor(u) > 0) return;
      await hook(u);
    } catch {
      // tried again after the next successful sync
    }
  }

  private async runHook(hook: (uid: string) => Promise<void>, u: string): Promise<void> {
    try {
      await hook(u);
    } catch {
      // Kotlin logs "sign-in hook failed".
    }
  }

  /** Sign-in / sign-out bookkeeping. Public for tests (with observeAuth = false). */
  onUserChanged(newUid: string | null): Promise<void> {
    return this.userLock.withLock(async () => {
      const old = this.uid.value;
      if (newUid === old) return;
      if (newUid === null || this.remote === null) {
        this.detachListeners();
        this.uid.value = null;
        this.problem = null;
        // The account's own queued writes wait for its next sign-in. Untagged group writes were its writes.
        if (old !== null) this.db.syncOutbox.tagUntagged(old);
        return;
      }
      if (old !== null) {
        this.detachListeners();
        this.db.syncOutbox.tagUntagged(old);
      }
      this.newest.clear();
      this.tablePaths.clear();
      this.cursors.load();
      this.switchLocalDataTo(newUid);
      this.uid.value = newUid;
      this.problem = null;
      this.enqueueUnsynced();
      const hook = this.signedInHook;
      if (hook !== null) await this.runHook(hook, newUid);
      if (this.foreground) this.attachListeners();
      this.scheduler.schedule();
    });
  }

  /** Makes the phone's synced data newUid's (Kotlin switchLocalDataTo). */
  private switchLocalDataTo(newUid: string): void {
    const out = this.db.syncOutbox;
    const neverSent: SyncOwnedEntity[] = [];
    for (const q of out.othersQueued(newUid)) {
      const c = SyncCollections.fromPath(q.collection);
      const u = SyncCollections.uidOf(q.collection);
      if (c === null || u === null || out.isOwned(SyncCollections.table(c), q.docId) > 0) continue;
      neverSent.push({ tableName: SyncCollections.table(c) + SYNC_OWNED_NEVER_SENT, docId: q.docId, uid: u });
    }
    out.markOwned(neverSent);
    // Other accounts' queued writes stay parked for them, addressed to users/{A}/..., so nothing sends them into B.
    let owner: string | null;
    try {
      owner = this.settings.syncOwnerUid();
    } catch {
      owner = null;
    }
    this.db.transaction(() => {
      // Photo files stay on this phone and are not in the cloud: remember whose they are before the rows go.
      const photos: [string, string, string | null][] = [];
      for (const o of out.othersRows('recipes', newUid)) {
        const row = this.store.row('RECIPES', o.docId);
        photos.push([o.uid, o.docId, row === null || row.deleted ? null : SyncMappers.photoOf(row.fields)]);
      }
      this.photoMemory.remember(photos);
      out.leaveCooksToOthers(newUid);
      out.deleteRecipesOwnedByOthers(newUid);
      this.db.recipeTidy.dropOrphans();
      out.deletePantryOwnedByOthers(newUid);
      out.deletePlanOwnedByOthers(newUid);
      out.deleteGroceryOwnedByOthers(newUid);
      out.forgetOwnersExcept(newUid);
      out.forgetNeverSent(newUid);
      out.claimCooks(newUid);
    });
    if (owner !== newUid) {
      // Delta sync: the database no longer holds what the cursors describe (another account's rows just went).
      this.cursors.forgetAll();
      try {
        this.settings.setSyncOwnerUid(newUid);
      } catch {
        // Kotlin runCatching.
      }
    }
  }

  /** Uploads local rows changed while nobody was signed in: every row with pendingSync = 1 that has nothing queued
   * yet, whole (every field, defaults included, minus photoRef, plus isDeleted), stamped with its own updatedAt. */
  enqueueUnsynced(): number {
    const u = this.uid.value;
    if (u === null) return 0;
    let n = 0;
    for (const [c, path] of this.routes(u)) {
      const queued = this.store.outboxDocIds(path);
      const table = SyncCollections.table(c);
      const foreign = new Set([...this.db.syncOutbox.ownedByOthers(table, u), ...this.db.syncOutbox.ownedByOthers(table + SYNC_OWNED_NEVER_SENT, u)]);
      for (const [id, row] of this.store.pendingRows(c)) {
        if (queued.has(id) || foreign.has(id)) continue;
        const fields = fieldsWithout(row.fields, SyncMappers.PHOTO_REF);
        fields.set(FieldMerge.deleted, kx.bool(row.deleted));
        this.outbox.enqueue(path, id, fields, row.updatedAt);
        n++;
      }
    }
    return n;
  }

  start(): void {
    this.foreground = true;
    if (this.uid.value !== null) this.attachListeners();
  }

  stop(): void {
    this.foreground = false;
    this.detachListeners();
  }

  /** Settings "Sync now": re-offers rows whose writes were given up on, pushes, pulls, and re-attaches listeners. */
  async syncNow(): Promise<boolean> {
    this.enqueueUnsynced();
    const pushed = await this.drainOnce();
    const pulled = await this.pullAll();
    if (pulled && this.foreground) this.attachListeners();
    return pulled && pushed;
  }

  /** Pushes everything this account has queued, oldest first, each document in its own per-field LWW transaction,
   * then applies the merged result locally. True when nothing is left for this account (or nobody is signed in). */
  async drainOnce(): Promise<boolean> {
    let pushedFor: string | null = null;
    const ok = await this.drainLock.withLock(async () => {
      const u = this.uid.value;
      if (u === null) return true;
      const r = this.remote;
      if (r === null) return false;
      if (this.db.syncOutbox.countFor(u) === 0) {
        this.clearProblem('push');
        return true;
      }
      // A collection not read whole for a long time may hold documents the server has purged since (deleted long
      // ago): read it whole first, or a queued write could bring one back (privacy, 2026-12-02). Offline or refused:
      // the writes wait.
      for (const [, path] of this.routes(u)) if (!(await this.ensureFresh(path, u))) return false;
      this.syncing = true;
      this.publish();
      let parkedAny = false;
      try {
        const parked = new Set<string>();
        let after = 0;
        for (;;) {
          const rows = this.db.syncOutbox.nextAfter(after, BATCH);
          if (rows.length === 0) break;
          after = rows[rows.length - 1]!.id;
          const groups = new Map<string, { collection: string; docId: string; rows: SyncOutboxEntity[] }>();
          for (const row of rows) {
            const key = `${row.collection}\u0000${row.docId}`;
            const g = groups.get(key);
            if (g === undefined) groups.set(key, { collection: row.collection, docId: row.docId, rows: [row] });
            else g.rows.push(row);
          }
          for (const [key, { collection, docId, rows: group }] of groups) {
            const owner = SyncCollections.uidOf(collection);
            // Another account's writes are parked until it signs in again.
            if (owner !== null && owner !== u) continue;
            // Family: only the family's plan and list sync for someone without a pack of their own.
            if (owner !== null && !this.personalOn) {
              parked.add(key);
              continue;
            }
            // Writes for a family this phone no longer routes (left it) can't go anywhere.
            const fam = SyncCollections.familyOf(collection);
            if (fam !== null && fam !== this.familyId) {
              if (fam === (this.o.memberFamily?.value ?? null)) continue;
              this.db.syncOutbox.delete(group.filter((e) => e.writerUid === null || e.writerUid === u).map((e) => e.id));
              continue;
            }
            const mine = owner !== null ? group : group.filter((e) => e.writerUid === null || e.writerUid === u);
            if (mine.length === 0 || parked.has(key)) continue;
            // Writes queued by 0.2.10 or older may still carry a photo path of this phone.
            const local = FieldMerge.coalesce(mine.map((e) => [SyncMappers.withoutLocalPhoto(collection, LocalSyncStore.parseFields(e.fieldsJson)), e.createdAt] as const));
            const ids = mine.map((e) => e.id);
            if (StampedDocs.isEmpty(local)) {
              this.db.syncOutbox.delete(ids);
              continue;
            }
            const table = SyncCollections.fromPath(collection);
            const rowBefore = table === null ? null : this.store.row(table, docId);
            let merged: StampedDoc;
            const flight = `${collection}/${docId}`;
            const sent = this.syncClock?.wallNow() ?? null;
            try {
              const hooks = (pushed: StampedDoc): PushHooks => ({
                onWrite: (priorModifiedMicros?: number | null) => {
                  if (sent === null) return;
                  // An echo later than the clock's window is not used anyway: forget writes never read back.
                  for (const [k, w] of this.ownWrites) if (sent - w.sent > SyncClockLimits.ECHO_WINDOW_MS) this.ownWrites.delete(k);
                  this.ownWrites.set(flight, { sent, ts: pushed.ts, prior: priorModifiedMicros });
                },
              });
              merged = await r.push(collection, docId, local, hooks(local));
              // The push revived a document someone deleted (an edit newer than the delete). The delete cleared its
              // content on the server, so the rest of it comes from this phone's row (privacy, 2026-12-02). It goes at
              // the revive's own stamp (the edit's, already made by the sync clock): no new stamp is needed, and equal
              // stamps carry equal values for the fields the edit touched.
              const at = rowBefore !== null && !rowBefore.deleted ? FirestoreSyncService.revivedAt(local, merged) : null;
              if (at !== null) {
                const whole = StampedDocs.stamped(SyncMappers.withoutLocalPhoto(collection, fieldsWithout(rowBefore!.fields, SyncMappers.PHOTO_REF)), at);
                merged = await r.push(collection, docId, whole, hooks(whole));
              }
            } catch (e) {
              this.ownWrites.delete(flight);
              this.problem = this.problemFor(r, e, 'push');
              if (!r.isNonTransient(e)) return false; // will retry
              parked.add(key);
              parkedAny = true;
              this.park(mine);
              continue;
            }
            this.db.syncOutbox.delete(ids);
            this.applyRemote(collection, docId, merged);
            this.settleMealTrainRow(collection, docId, mine);
          }
        }
        if (!parkedAny) {
          this.problem = null;
          this.settings.setLastSyncAt(this.clock());
          pushedFor = u;
        }
        return !parkedAny;
      } finally {
        this.syncing = false;
        this.publish();
      }
    });
    if (pushedFor !== null) await this.syncSucceeded(pushedFor);
    return ok;
  }

  private park(rows: readonly SyncOutboxEntity[]): void {
    const drop = rows.filter((e) => e.attempts + 1 >= MAX_ATTEMPTS);
    for (const e of rows) if (e.attempts + 1 < MAX_ATTEMPTS) this.db.syncOutbox.markAttempt(e.id);
    if (drop.length === 0) return;
    this.db.syncOutbox.delete(drop.map((e) => e.id));
    // The row is offered again whole, but never with its photoRef: photo backup has to send that one again.
    for (const row of drop) {
      const refEl = LocalSyncStore.parseFields(row.fieldsJson).get(SyncMappers.PHOTO_REF);
      const ref = refEl !== undefined && !(refEl instanceof KxNull) && 'isString' in refEl ? kx.contentOrNull(refEl) : null;
      if (ref === null) continue;
      if (SyncCollections.fromPath(row.collection) === 'RECIPES') new RecipeRepository(this.db, this.clock).photoRefNotSent(row.docId, ref);
      else if (row.collection.endsWith('/cooks')) this.db.cookLog.dropRefWithPhoto(row.docId, ref);
    }
  }

  /** A pushed meal train / slot with nothing else queued is synced: it is not re-queued at the next sign-in. */
  private settleMealTrainRow(collection: string, docId: string, pushed: readonly SyncOutboxEntity[]): void {
    const parts = collection.split('/');
    if (parts.length < 3 || parts[0] !== 'groups' || parts[2] !== 'mealTrains') return;
    if (this.db.syncOutbox.countForDoc(collection, docId) > 0) return;
    const upTo = Math.max(...pushed.map((e) => e.createdAt));
    if (parts.length === 3) this.db.mealTrains.markTrainSynced(docId, upTo);
    else if (parts.length === 5 && parts[4] === 'slots') this.db.mealTrains.markSlotSynced(docId, upTo);
  }

  /** One full read of the user's collections. serverOnly = fail when offline instead of answering from the cache. */
  async pullAll(serverOnly = false): Promise<boolean> {
    const u = this.uid.value;
    if (u === null) return true;
    const r = this.remote;
    if (r === null) return false;
    try {
      for (const [, path] of this.routes(u)) {
        const docs = serverOnly ? await r.fetchFromServer(path) : await r.fetch(path);
        const failed = this.applyAll(path, docs);
        if (failed !== null) throw failed;
      }
      this.clearProblem('pull');
      // Only a server read proves the account reached the cloud (a plain fetch may answer from the cache offline).
      if (serverOnly) await this.syncSucceeded(u);
      return true;
    } catch (e) {
      this.problem = this.problemFor(r, e, 'pull');
      return false;
    }
  }

  /** Brings in the account's data as the server has it now, for forUid only; false = couldn't (offline, switched). */
  async pullFresh(forUid: string): Promise<boolean> {
    return this.uid.value === forUid && this.remote !== null && (await this.pullAll(true)) && this.uid.value === forUid;
  }

  /** Another of the account's own collections (photo backup's cook docs); null = not readable now. */
  async fetchOwn(forUid: string, segment: string): Promise<RemoteDoc[] | null> {
    const r = this.remote;
    if (r === null || this.uid.value !== forUid) return null;
    try {
      return await r.fetchFromServer(`users/${forUid}/${segment}`);
    } catch {
      return null;
    }
  }

  /** First run while signed in: makes forUid the synced account and reads its data from the server. False = couldn't
   * tell (offline, refused, timed out, Firebase unavailable). */
  async pullBeforeSeeding(forUid: string, timeoutMs = SEED_PULL_TIMEOUT_MS): Promise<boolean> {
    if (this.remote === null) return false;
    await this.onUserChanged(forUid);
    if (this.uid.value !== forUid) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), timeoutMs)));
    try {
      return await Promise.race([this.pullAll(true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Merges a server document into the database: per field the newer of the server value and anything still queued
   * locally. Only the synced collections are applied. */
  applyRemote(collectionPath: string, docId: string, remoteDoc: StampedDoc): void {
    this.db.transaction(() => this.applyInTransaction(collectionPath, docId, remoteDoc));
  }

  /** applyRemote for a whole snapshot, APPLY_BATCH documents to a transaction. A batch that fails is applied one
   * document at a time; the first failure is returned. */
  private applyAll(collectionPath: string, docs: readonly RemoteDoc[]): unknown {
    this.feedClock(collectionPath, docs);
    let failed: unknown = null;
    for (let i = 0; i < docs.length; i += APPLY_BATCH) {
      const batch = docs.slice(i, i + APPLY_BATCH);
      try {
        this.db.transaction(() => {
          for (const d of batch) this.applyInTransaction(collectionPath, d.id, d.doc);
        });
      } catch {
        for (const d of batch) {
          try {
            this.applyRemote(collectionPath, d.id, d.doc);
          } catch (e) {
            failed ??= e;
          }
        }
      }
    }
    return failed;
  }

  /** SY-1: each document's `_m` is the server's time at its last write. Read now, it says this phone's clock is at least
   * that far on; this phone's own write read back also says at most how far (see SyncClock). */
  private feedClock(collectionPath: string, docs: readonly RemoteDoc[]): void {
    const clock = this.syncClock;
    if (clock === null) return;
    const received = clock.wallNow();
    for (const d of docs) {
      // A copy from the phone's cache says nothing about the server's time now.
      if (d.modifiedMicros === null || d.fromCache === true) continue;
      const m = d.modifiedMicros / 1000;
      const key = `${collectionPath}/${d.id}`;
      const own = this.ownWrites.get(key);
      if (own !== undefined && FirestoreSyncService.isEcho(own, d)) {
        this.ownWrites.delete(key);
        clock.sawOwnWrite(m, own.sent, received);
      } else {
        clock.sawServerTime(m, received);
      }
    }
  }

  /** True when d is the server's copy written by this phone's write own: written after the copy that write replaced
   * (its `_m` is later: Firestore's commit times only move forward per document) and holding its stamps or newer. A
   * copy from before the write (a listener's first snapshot, a pull that crossed the write) is not, even when its
   * stamps are the same: a re-upload of an old row or a tombstone clear sends stamps the server already has. With no
   * token (a remote that doesn't report the replaced `_m`) nothing is taken as an echo. */
  private static isEcho(own: { ts: ReadonlyMap<string, number>; prior: number | null | undefined }, d: RemoteDoc): boolean {
    if (own.prior === undefined || d.modifiedMicros === null) return false;
    if (own.prior !== null && d.modifiedMicros <= own.prior) return false;
    return [...own.ts].every(([f, t]) => StampedDocs.tsOf(d.doc, f) >= t);
  }

  /** Read, merge and write as one step: a local edit can't land between the read and the write. */
  private applyInTransaction(collectionPath: string, docId: string, remoteDoc: StampedDoc): void {
    const c = SyncCollections.fromPath(collectionPath);
    if (c === null) return;
    let owner = SyncCollections.uidOf(collectionPath);
    // The tables hold ONE copy of the plan and the list: the routed family's, or the person's own.
    const fam = SyncCollections.familyOf(collectionPath);
    if (fam !== null) {
      if (fam !== this.familyId) return;
      owner = this.uid.value;
    } else if (SyncCollections.familyShared(c) && this.familyId !== null) {
      return; // the person's own copy, waiting in the stash while the tables hold the family's
    }
    if (owner === null) return;
    // A copy read earlier can come up after a newer one: a document's latest change only ever moves forward.
    const change = StampedDocs.lastChange(remoteDoc);
    // SY-1: the next local edit of this document is stamped after this (sync_seen), and the clock hears of it.
    this.seen.note(collectionPath, docId, change);
    this.syncClock?.observe(change);
    const key = `${collectionPath}/${docId}`;
    if (change < (this.newest.get(key) ?? 0)) return;
    this.newest.set(key, change);
    const pending = this.store.outboxFor(collectionPath, docId);
    let merged = FieldMerge.merge(remoteDoc, FieldMerge.coalesce(pending));
    const local = this.store.row(c, docId);
    // This phone's queued edit is newer than someone's delete, so the document lives on; the delete cleared its content
    // on the server, so this phone's row is the content: it stays here and is queued to go back up (privacy, 2026-12-02).
    if (local !== null && !local.deleted && pending.length > 0 && StampedDocs.isDeleted(remoteDoc) && !StampedDocs.isDeleted(merged)) {
      const at = StampedDocs.tsOf(merged, FieldMerge.deleted);
      const whole = SyncMappers.withoutLocalPhoto(collectionPath, fieldsWithout(local.fields, SyncMappers.PHOTO_REF));
      this.outbox.enqueue(collectionPath, docId, whole, at);
      merged = FieldMerge.merge(merged, StampedDocs.stamped(whole, at));
      pending.push([whole, at]);
    }
    const plain = fieldsWithout(FieldMerge.applyTo(local?.fields ?? new Map(), merged).content, FieldMerge.deleted);
    let overlaid: ReadonlyMap<string, JsonElement> = plain;
    if (c === 'RECIPES') {
      let here: ReadonlyMap<string, JsonElement> | null;
      if (local === null) {
        const remembered = this.photoMemory.recall(owner, docId);
        here = remembered === null ? null : new Map([['photo', kx.str(remembered)]]);
      } else {
        here = local.fields;
      }
      overlaid = SyncMappers.keepPhoto(here, plain);
    }
    const normalized = SyncMappers.normalize(c, docId, overlaid);
    if (normalized === null) return; // incomplete / foreign data
    const deleted = StampedDocs.isDeleted(merged);
    if (local !== null && local.deleted === deleted && SyncMappers.alreadyHere(local.fields, normalized)) {
      if (pending.length === 0 && local.pendingSync) this.store.markSynced(c, docId);
      this.markOwned(c, docId, owner);
      return;
    }
    if (local === null && deleted) return; // never seen here and already deleted: nothing to show
    const localAt = local?.updatedAt ?? 0;
    const lastChange = StampedDocs.lastChange(merged);
    const updatedAt = localAt > lastChange ? localAt : lastChange;
    if (this.store.write(c, docId, normalized, { deleted, updatedAt, pendingSync: pending.length > 0 })) this.markOwned(c, docId, owner);
  }

  /** When pushing local revived a deleted document, the stamp it was revived at (FieldMerge's revive stamps isDeleted
   * false with the newest edit, which is local's newest), else null. local never carries isDeleted itself here. */
  static revivedAt(local: StampedDoc, merged: StampedDoc): number | null {
    if (local.fields.has(FieldMerge.deleted) || StampedDocs.isDeleted(merged) || !merged.fields.has(FieldMerge.deleted)) return null;
    const at = StampedDocs.tsOf(merged, FieldMerge.deleted);
    return at === StampedDocs.lastChange(local) ? at : null;
  }

  /** Is path's table due a re-read before anything is pushed? Only when its last whole read is known and older than
   * SyncCursors.RECONCILE_AFTER: the server hard-deletes tombstones PURGE_AFTER_DAYS (180) after the delete, so a phone
   * that read the collection whole within 90 days has seen every tombstone the server could have purged since. */
  isStale(path: string): boolean {
    if (SyncCollections.fromPath(path) === null) return false;
    const full = this.cursors.of(path)?.full ?? null;
    return full !== null && this.clock() - full >= SyncCursors.RECONCILE_AFTER;
  }

  private readonly reconciling = new Map<string, Promise<boolean>>();

  /** True when path is fresh enough to push to (see isStale), re-reading it whole first when it is not. */
  ensureFresh(path: string, u: string): Promise<boolean> {
    if (!this.isStale(path)) return Promise.resolve(true);
    const running = this.reconciling.get(path);
    if (running !== undefined) return running;
    const p = this.reconcile(path, u).finally(() => this.reconciling.delete(path));
    this.reconciling.set(path, p);
    return p;
  }

  /** Reads path whole from the server and applies it. A row this phone had synced (sync_owned) that the server no
   * longer has was deleted long ago and purged: it is marked deleted here, and anything queued for it is dropped, so it
   * can't come back. Rows never sent (not owned) are new and stay. False = couldn't read now. */
  private async reconcile(path: string, u: string): Promise<boolean> {
    const c = SyncCollections.fromPath(path);
    const r = this.remote;
    if (c === null || r === null) return false;
    const startedAt = this.clock();
    let docs: RemoteDoc[];
    try {
      docs = await r.fetchFromServer(path);
    } catch (e) {
      this.problem = this.problemFor(r, e, 'pull');
      return false;
    }
    if (this.uid.value !== u || this.tablePaths.get(c) !== undefined && this.tablePaths.get(c) !== path) return false;
    if (this.applyAll(path, docs) !== null) return false;
    const there = new Set(docs.map((d) => d.id));
    this.db.transaction(() => {
      for (const [id, row] of this.store.allRows(c)) {
        if (there.has(id) || row.deleted || this.db.syncOutbox.isOwned(SyncCollections.table(c), id) === 0) continue;
        this.outbox.dropQueued(path, id);
        this.store.write(c, id, row.fields, { deleted: true, updatedAt: row.updatedAt, pendingSync: false });
      }
    });
    let max: number | null = null;
    for (const d of docs) if (d.modifiedMicros !== null && (max === null || d.modifiedMicros > max)) max = d.modifiedMicros;
    this.cursors.advance(path, max, startedAt);
    return true;
  }

  private markOwned(c: SyncCollection, docId: string, owner: string): void {
    this.db.syncOutbox.markOwned([{ tableName: SyncCollections.table(c), docId, uid: owner }]);
  }

  private attachListeners(): void {
    const u = this.uid.value;
    if (u === null) return;
    const r = this.remote;
    if (r === null) return;
    const key = `${u}|${this.familyId ?? ''}|${this.personalOn}`;
    if (this.listeningFor === key && this.listeners.length > 0) return;
    this.closeAll();
    this.listeningFor = key;
    this.noteRoutes(u);
    const gen = this.listenGen;
    for (const [, path] of this.routes(u)) {
      // Long unread (see isStale): also read it whole once to drop what the server has purged meanwhile.
      if (this.isStale(path)) void this.ensureFresh(path, u);
      const plan = this.cursors.plan(path, this.clock());
      const startedAt = this.clock();
      let failedSinceLastServer = false;
      let fullApplied = false;
      // One failed apply stops this listener moving the cursor at all (a later success must not skip past it).
      let failedOnce = false;
      this.listeners.push(
        r.listen(path, {
          sinceMicros: plan.sinceMicros,
          onDocs: (docs) => {
            if (this.applyAll(path, docs) !== null) failedSinceLastServer = true;
          },
          onServerSnapshot: (maxModified) => {
            if (failedSinceLastServer) failedOnce = true;
            failedSinceLastServer = false;
            if (failedOnce || gen !== this.listenGen || this.uid.value !== u) return;
            // The first server snapshot of a full read holds every document: the daily check is done.
            const markFull = plan.sinceMicros === null && !fullApplied;
            fullApplied = true;
            this.cursors.advance(path, maxModified, markFull ? startedAt : null);
          },
          onError: (e) => {
            this.problem = this.problemFor(r, e, 'listen');
            // A listener that reported an error is dead: drop them all so the next start()/syncNow re-attaches.
            this.detachListeners();
          },
          onReady: () => {
            this.clearProblem('listen');
            // A snapshot from the server (not the cache alone) is a successful sync too.
            void this.syncSucceeded(u);
          },
        }),
      );
    }
  }

  private closeAll(): void {
    this.listenGen++;
    for (const l of this.listeners.splice(0)) {
      try {
        l.close();
      } catch {
        // Kotlin runCatching.
      }
    }
  }

  private detachListeners(): void {
    this.closeAll();
    this.listeningFor = null;
  }

  /** Clears the current problem when a later success of `by` proves it stale (reads never clear a push refusal). */
  private clearProblem(by: SyncProblemSource): void {
    const p = this.problem;
    if (p === null) return;
    if (by === 'push' || p.source !== 'push') this.problem = null;
  }

  /** Local data wipe: stops listeners and the scheduled drain, then runs block holding the drain lock. */
  haltForWipe<T>(block: () => T | Promise<T>): Promise<T> {
    this.foreground = false;
    this.detachListeners();
    this.scheduler.cancel();
    this.cursors.forgetAll();
    return this.drainLock.withLock(() => {
      this.newest.clear();
      this.ownWrites.clear();
      return block();
    });
  }

  /** Until firestore.rules allow it every read/write is PERMISSION_DENIED: say so calmly instead of "error". */
  private problemFor(r: SyncRemote, e: unknown, source: SyncProblemSource): SyncProblem {
    return r.isPermissionDenied(e) ? { transient: false, message: WAITING_FOR_RULES, source } : { transient: r.isTransient(e), message: "Couldn't sync yet", source };
  }
}
