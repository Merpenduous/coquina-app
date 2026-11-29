// Port of coquina_flutter lib/domain/cooktogether/fake_cook_together_remote.dart (Kotlin FakeCookTogetherRemote.kt).
import {
  CookProgresses,
  CookSessions,
  CookTogetherException,
  CookTogetherLimits,
  listedSessions,
  ProgressUpdates,
  type Closeable,
  type CookProgress,
  type CookSession,
  type CookTogetherRemote,
  type ProgressUpdate,
  type SessionRecipe,
} from './cookTogether';

type Entry<F> = [string, F];

/** Removes the first entry equal to [key, cb] (Kotlin's Pair equality in `remove(entry)`). */
function removeEntry<F>(list: Entry<F>[], key: string, cb: F): void {
  const i = list.findIndex(([k, f]) => k === key && f === cb);
  if (i >= 0) list.splice(i, 1);
}

/** In-memory stand-in for the Cook Together Firestore docs, with the same rules as firestore.rules: only the group's
 * owner starts a session, only its host ends it, a cook writes only their own progress while the session is open, and
 * only the host reads everyone's progress. Listeners fire synchronously; a refusal arrives as a rejected promise. */
export class FakeCookTogetherRemote implements CookTogetherRemote {
  now: () => number;
  currentUid: () => string | null;
  isGroupOwner: (groupId: string, uid: string) => boolean;
  isGroupMember: (groupId: string, uid: string) => boolean;

  private readonly sessions = new Map<string, CookSession>(); // key: "groupId/sessionId"
  private readonly progress = new Map<string, Map<string, CookProgress>>();
  private readonly sessionListeners: Entry<(s: CookSession[]) => void>[] = [];
  private readonly oneListeners: Entry<(s: CookSession | null) => void>[] = [];
  private readonly progressListeners: Entry<(p: CookProgress[]) => void>[] = [];
  private nextId = 1;

  /** Every progress write that reached the "server", in order: [uid, the bounded update]. */
  readonly progressWrites: [string, ProgressUpdate][] = [];

  constructor(f: {
    now?: () => number;
    currentUid?: () => string | null;
    isGroupOwner?: (groupId: string, uid: string) => boolean;
    isGroupMember?: (groupId: string, uid: string) => boolean;
  } = {}) {
    this.now = f.now ?? (() => 1700000000000);
    this.currentUid = f.currentUid ?? (() => null);
    this.isGroupOwner = f.isGroupOwner ?? (() => false);
    this.isGroupMember = f.isGroupMember ?? (() => true);
  }

  session(groupId: string, sessionId: string): CookSession | null {
    return this.sessions.get(`${groupId}/${sessionId}`) ?? null;
  }

  allSessions(): CookSession[] {
    return [...this.sessions.values()];
  }

  progressOf(groupId: string, sessionId: string): CookProgress[] {
    return [...(this.progress.get(`${groupId}/${sessionId}`)?.values() ?? [])];
  }

  private me(): string {
    const uid = this.currentUid();
    if (uid === null) throw new CookTogetherException('Sign in first.');
    return uid;
  }

  listenOpenSessions(groupId: string, onSessions: (s: CookSession[]) => void, _onError: (e: Error) => void): Closeable {
    this.sessionListeners.push([groupId, onSessions]);
    onSessions(this.openOf(groupId));
    return { close: () => removeEntry(this.sessionListeners, groupId, onSessions) };
  }

  listenSession(groupId: string, sessionId: string, onSession: (s: CookSession | null) => void, _onError: (e: Error) => void): Closeable {
    const key = `${groupId}/${sessionId}`;
    this.oneListeners.push([key, onSession]);
    onSession(this.sessions.get(key) ?? null);
    return { close: () => removeEntry(this.oneListeners, key, onSession) };
  }

  listenProgress(groupId: string, sessionId: string, onProgress: (p: CookProgress[]) => void, onError: (e: Error) => void): Closeable {
    const key = `${groupId}/${sessionId}`;
    const s = this.sessions.get(key);
    if (s === undefined || s.hostUid !== this.currentUid()) {
      onError(new CookTogetherException("Only the host can see everyone's progress."));
      return { close: () => {} };
    }
    this.progressListeners.push([key, onProgress]);
    onProgress(this.progressOf(groupId, sessionId));
    return { close: () => removeEntry(this.progressListeners, key, onProgress) };
  }

  async startSession(groupId: string, recipeId: string, r: SessionRecipe, hostUid: string, hostName: string, endsAt: number): Promise<string> {
    const uid = this.me();
    if (uid !== hostUid || !this.isGroupOwner(groupId, uid)) throw new CookTogetherException("Only the group's host can start Cook Together.");
    const id = `s${this.nextId++}`;
    const start = this.now();
    this.sessions.set(`${groupId}/${id}`, CookSessions.of(id, groupId, recipeId, r, hostUid, hostName, start, Math.min(endsAt, start + CookTogetherLimits.sessionMillis), 'OPEN'));
    this.notify(groupId, id);
    return id;
  }

  async endSession(groupId: string, sessionId: string): Promise<void> {
    const key = `${groupId}/${sessionId}`;
    const s = this.sessions.get(key);
    if (s === undefined) throw new CookTogetherException('That session is gone.');
    if (s.hostUid !== this.me() || s.status !== 'OPEN') throw new CookTogetherException('Only the host can end it.');
    this.sessions.set(key, { ...s, status: 'ENDED' });
    this.notify(groupId, sessionId);
  }

  async writeProgress(groupId: string, sessionId: string, uid: string, update: ProgressUpdate): Promise<void> {
    const key = `${groupId}/${sessionId}`;
    const s = this.sessions.get(key);
    if (s === undefined) throw new CookTogetherException('That session is gone.');
    if (uid !== this.me() || !this.isGroupMember(groupId, uid)) throw new CookTogetherException('Not allowed.');
    if (!CookSessions.isOpen(s, this.now())) throw new CookTogetherException('This session has ended.');
    const b = ProgressUpdates.bounded(update);
    this.progressWrites.push([uid, b]);
    this.put(key, CookProgresses.of(uid, b.name, b.step, b.totalSteps, b.done, this.now()));
    this.notifyProgress(key, groupId, sessionId);
  }

  // ---- test helpers ----

  /** Puts a session on the "server" directly (another person's phone started it). */
  seedSession(session: CookSession): void {
    this.sessions.set(`${session.groupId}/${session.id}`, session);
    this.notify(session.groupId, session.id);
  }

  /** A cook's progress as if written at its updatedAt (for stuck tests). */
  seedProgress(groupId: string, sessionId: string, p: CookProgress): void {
    const key = `${groupId}/${sessionId}`;
    this.put(key, p);
    this.notifyProgress(key, groupId, sessionId);
  }

  private put(key: string, p: CookProgress): void {
    let m = this.progress.get(key);
    if (m === undefined) {
      m = new Map();
      this.progress.set(key, m);
    }
    m.set(p.uid, p);
  }

  private notifyProgress(key: string, groupId: string, sessionId: string): void {
    const list = this.progressOf(groupId, sessionId);
    for (const [k, cb] of [...this.progressListeners]) if (k === key) cb(list);
  }

  private openOf(groupId: string): CookSession[] {
    return listedSessions([...this.sessions.values()].filter((it) => it.groupId === groupId), this.now());
  }

  private notify(groupId: string, sessionId: string): void {
    const open = this.openOf(groupId);
    for (const [g, cb] of [...this.sessionListeners]) if (g === groupId) cb(open);
    const key = `${groupId}/${sessionId}`;
    for (const [k, cb] of [...this.oneListeners]) if (k === key) cb(this.sessions.get(key) ?? null);
  }
}
