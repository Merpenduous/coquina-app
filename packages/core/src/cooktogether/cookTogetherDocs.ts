// Port of coquina_flutter lib/services/cooktogether/cook_together_docs.dart (Kotlin CookTogetherDocs.kt): Cook Together
// documents <-> domain objects. Pure: the caller passes the server-time marker and a Timestamp maker. Key sets match
// firestore.rules exactly (the rules refuse any extra or missing key); servings, step and totalSteps are whole numbers.
import { GroupDocs, type TimestampOf } from '../groups/groupDocs';
import { kotlinDoubleToInt } from '../kotlin/numbers';
import { kotlinIsBlank } from '../kotlin/strings';
import {
  CookProgresses,
  CookSessions,
  CookSessionStatuses,
  CookTogetherException,
  ProgressUpdates,
  SessionRecipes,
  type CookProgress,
  type CookSession,
  type ProgressUpdate,
  type SessionRecipe,
} from './cookTogether';

/** Kotlin `(v as? Number)?.toInt()`. */
const int = (v: unknown): number | null => (typeof v !== 'number' ? null : Number.isInteger(v) ? v | 0 : kotlinDoubleToInt(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export const CookTogetherDocs = {
  sessions: 'cookSessions',
  progress: 'progress',
  sessionKeys: ['recipeId', 'recipe', 'hostUid', 'hostName', 'startedAt', 'endsAt', 'status'] as const,
  recipeKeys: ['title', 'servings', 'ingredients', 'steps'] as const,
  progressKeys: ['name', 'step', 'totalSteps', 'done', 'updatedAt'] as const,

  sessionsPath: (groupId: string): string => `${GroupDocs.groups}/${groupId}/cookSessions`,
  progressPath: (groupId: string, sessionId: string): string => `${GroupDocs.groups}/${groupId}/cookSessions/${sessionId}/progress`,

  /** The new session doc. serverTime = serverTimestamp() (the rules want startedAt == request.time). */
  sessionData(recipeId: string, r: SessionRecipe, hostUid: string, hostName: string, endsAt: number, serverTime: unknown, ts: TimestampOf): Record<string, unknown> {
    return {
      recipeId,
      recipe: CookTogetherDocs.recipeData(r),
      hostUid,
      hostName,
      startedAt: serverTime,
      endsAt: ts(endsAt),
      status: CookSessionStatuses.wire('OPEN'),
    };
  },

  recipeData: (r: SessionRecipe): Record<string, unknown> => ({ title: r.title, servings: r.servings, ingredients: [...r.ingredients], steps: [...r.steps] }),

  /** The caller's progress doc (a full overwrite: exact keys). */
  progressData(u: ProgressUpdate, serverTime: unknown): Record<string, unknown> {
    const b = ProgressUpdates.bounded(u);
    return { name: b.name, step: b.step, totalSteps: b.totalSteps, done: b.done, updatedAt: serverTime };
  },

  /** Null when the doc is unreadable. A pending server time (null) reads as fallbackNow. */
  parseSession(groupId: string, id: string, data: Readonly<Record<string, unknown>>, fallbackNow: number): CookSession | null {
    const rm = data['recipe'];
    if (rm === null || typeof rm !== 'object' || Array.isArray(rm)) return null;
    const m = rm as Record<string, unknown>;
    const title = m['title'];
    if (typeof title !== 'string') return null;
    const recipe = SessionRecipes.of(title, int(m['servings']), strings(m['ingredients']), strings(m['steps']));
    const startedMs = GroupDocs.millis(data['startedAt']);
    const hostUid = data['hostUid'];
    if (typeof hostUid !== 'string') return null;
    const endsAt = GroupDocs.millis(data['endsAt']);
    if (endsAt <= 0) return null;
    const st = data['status'];
    const status = CookSessionStatuses.fromWire(typeof st === 'string' ? st : null);
    if (status === null) return null;
    const recipeId = data['recipeId'];
    const hostName = data['hostName'];
    return CookSessions.of(
      id,
      groupId,
      typeof recipeId === 'string' ? recipeId : '',
      recipe,
      hostUid,
      typeof hostName === 'string' && !kotlinIsBlank(hostName) ? hostName : 'Host',
      startedMs > 0 ? startedMs : fallbackNow,
      endsAt,
      status,
    );
  },

  parseProgress(uid: string, data: Readonly<Record<string, unknown>>, fallbackNow: number): CookProgress | null {
    const step = int(data['step']);
    if (step === null) return null;
    const total = int(data['totalSteps']);
    if (total === null) return null;
    const name = data['name'];
    const updated = GroupDocs.millis(data['updatedAt']);
    return CookProgresses.of(uid, typeof name === 'string' && !kotlinIsBlank(name) ? name : 'Cook', step, total, data['done'] === true, updated > 0 ? updated : fallbackNow);
  },
};

/** Firestore Cook Together's words and waits (Kotlin FirestoreCookTogetherRemote companion). */
export const CookTogetherServer = {
  writeWaitMs: 4000,
  startWaitMs: 10000,
  offline: "You're offline, so the session didn't start. Try again when you have a connection.",
  startRefused: "The server didn't allow starting the session. Check that your phone's date and time are set automatically.",
  refused: "The server didn't allow that. Is the session still open?",
  generic: 'Something went wrong. Try again in a minute.',

  /** Runs write for at most waitMs. Not finished by then: withdraw is called (fire and forget: it cancels the queued
   * write) and the caller gets `offline`. Errors from write pass through. */
  async awaitServer(
    waitMs: number,
    write: () => Promise<void>,
    withdraw: () => void,
    timers: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void } = {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    },
  ): Promise<void> {
    const running = write();
    let handle: unknown = null;
    const timeout = new Promise<'TIMEOUT'>((resolve) => {
      handle = timers.set(() => resolve('TIMEOUT'), waitMs);
    });
    try {
      const r = await Promise.race([running.then(() => 'DONE' as const), timeout]);
      if (r === 'DONE') return;
    } finally {
      timers.clear(handle);
    }
    running.catch(() => {});
    try {
      withdraw();
    } catch {
      // Kotlin runCatching(withdraw).
    }
    throw new CookTogetherException(CookTogetherServer.offline);
  },
};
