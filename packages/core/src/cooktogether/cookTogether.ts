// Port of coquina_flutter lib/domain/cooktogether/cook_together.dart (Kotlin CookTogether.kt).
//
// Cook Together: the group's host (the group owner) picks a recipe and starts a session; the group's cooks join it and
// cook from the same copy while the host watches everyone's step.
//
// Firestore layout, shared with Claude/firebase/firestore.rules (section "Cook Together"):
//   groups/{groupId}/cookSessions/{sessionId}
//       {recipeId, recipe: {title, servings, ingredients: [line], steps: [text]}, hostUid, hostName,
//        startedAt (server time), endsAt (about startedAt + 6 h), status: 'open' | 'ended'}
//       read: group members. create: the group owner only. update: the host, 'open' -> 'ended' only.
//   groups/{groupId}/cookSessions/{sessionId}/progress/{uid}
//       {name, step, totalSteps, done, updatedAt (server time)}
//       written only by that cook while the session is open and not past its end; read by that cook and the host.
//
// Times are epoch milliseconds in JS numbers. Kotlin Longs wrap at 2^63; nothing near that is a real timestamp, so the
// overflow cases the Kotlin probe recorded are an accepted deviation (see the parity test).
import { coerceAtMost, coerceIn } from '../kotlin/numbers';
import { kotlinIsBlank, kotlinTake, kotlinTrim } from '../kotlin/strings';
import { recipe, type Recipe } from '../model/models';
import { ingredient, step as mkStep, type Ingredient } from '../model/units';
import { IngredientParser } from '../parse/parsing';

/** Kotlin `object CookTogetherLimits`. Every value is shared with firestore.rules. */
export const CookTogetherLimits = {
  sessionHours: 6,
  /** 21,600,000. */
  sessionMillis: 6 * 60 * 60 * 1000,
  /** A cook whose last update is older than this (and who isn't done) is shown as stuck. */
  stuckMillis: 5 * 60 * 1000,
  /** Step changes are coalesced for this long before one progress write. */
  debounceMillis: 1000,
  maxSteps: 200,
  maxIngredients: 150,
  titleMax: 200,
  /** Per ingredient line / step text. */
  lineMax: 1000,
  nameMax: 60,
  recipeIdMax: 100,
  servingsMax: 1000,
} as const;

/** Kotlin `enum class CookSessionStatus(val wire)`: OPEN / ENDED, stored as 'open' / 'ended'. */
export type CookSessionStatus = 'OPEN' | 'ENDED';
export const CookSessionStatuses = {
  wire: (s: CookSessionStatus): 'open' | 'ended' => (s === 'OPEN' ? 'open' : 'ended'),
  /** null for anything else (including null). */
  fromWire: (s: string | null | undefined): CookSessionStatus | null => (s === 'open' ? 'OPEN' : s === 'ended' ? 'ENDED' : null),
};

/** The recipe copy a session carries: just what Cook mode needs, size-bounded. */
export interface SessionRecipe {
  readonly title: string;
  readonly servings: number | null;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
}

const list = (xs: readonly string[]): string => `[${xs.join(', ')}]`;

export const SessionRecipes = {
  of: (title: string, servings: number | null, ingredients: readonly string[], steps: readonly string[]): SessionRecipe => ({
    title, servings, ingredients, steps,
  }),

  /** Kotlin `SessionRecipe.from(recipe)`: title, servings, ingredient lines and step texts (original steps). */
  from(r: Recipe): SessionRecipe {
    const title = kotlinTrim(r.title);
    const s = r.servings;
    const L = CookTogetherLimits;
    return {
      title: kotlinTake(kotlinIsBlank(title) ? 'Recipe' : title, L.titleMax),
      servings: s !== null && s >= 1 && s <= L.servingsMax ? s : null,
      ingredients: r.ingredients.map((it) => kotlinTrim(it.raw)).filter((it) => it !== '').slice(0, L.maxIngredients).map((it) => kotlinTake(it, L.lineMax)),
      steps: r.steps.map((it) => kotlinTrim(it.text)).filter((it) => it !== '').slice(0, L.maxSteps).map((it) => kotlinTake(it, L.lineMax)),
    };
  },

  /** As a Recipe for Cook mode / saving, under id. Ingredient lines are parsed again (amounts still scale). */
  toRecipe(s: SessionRecipe, id: string): Recipe {
    const parse = (line: string): Ingredient => {
      try {
        return IngredientParser.parse(line);
      } catch {
        return ingredient(line);
      }
    };
    return recipe(id, s.title, { servings: s.servings, ingredients: s.ingredients.map(parse), steps: s.steps.map((it) => mkStep(it)) });
  },

  toString: (s: SessionRecipe): string =>
    `SessionRecipe(title=${s.title}, servings=${s.servings === null ? 'null' : s.servings}, ingredients=${list(s.ingredients)}, steps=${list(s.steps)})`,
};

export interface CookSession {
  readonly id: string;
  readonly groupId: string;
  readonly recipeId: string;
  readonly recipe: SessionRecipe;
  readonly hostUid: string;
  readonly hostName: string;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  /** Epoch milliseconds. */
  readonly endsAt: number;
  readonly status: CookSessionStatus;
}

export const CookSessions = {
  of: (
    id: string, groupId: string, recipeId: string, r: SessionRecipe, hostUid: string, hostName: string,
    startedAt: number, endsAt: number, status: CookSessionStatus,
  ): CookSession => ({ id, groupId, recipeId, recipe: r, hostUid, hostName, startedAt, endsAt, status }),

  /** The server stops progress writes at the earlier of endsAt and startedAt + 6 h; so does the app. */
  closesAt: (s: CookSession): number => Math.min(s.endsAt, s.startedAt + CookTogetherLimits.sessionMillis),
  isOpen: (s: CookSession, now: number): boolean => s.status === 'OPEN' && now < CookSessions.closesAt(s),
  isHost: (s: CookSession, uid: string | null): boolean => uid !== null && uid === s.hostUid,
  totalSteps: (s: CookSession): number => s.recipe.steps.length,

  toString: (s: CookSession): string =>
    `CookSession(id=${s.id}, groupId=${s.groupId}, recipeId=${s.recipeId}, recipe=${SessionRecipes.toString(s.recipe)}, ` +
    `hostUid=${s.hostUid}, hostName=${s.hostName}, startedAt=${s.startedAt}, endsAt=${s.endsAt}, status=${s.status})`,
};

/** One cook's place in the recipe. step is the 0-based page index (0..totalSteps). */
export interface CookProgress {
  readonly uid: string;
  readonly name: string;
  readonly step: number;
  readonly totalSteps: number;
  readonly done: boolean;
  /** Epoch milliseconds; 0 when the server has not stamped it yet. */
  readonly updatedAt: number;
}

export const CookProgresses = {
  of: (uid: string, name: string, step: number, totalSteps: number, done: boolean, updatedAt: number): CookProgress => ({
    uid, name, step, totalSteps, done, updatedAt,
  }),

  /** "Step 3 of 9" (1-based); "Done" once they made it. `step + 1` wraps at 32 bits like Kotlin Int. */
  label(p: CookProgress): string {
    if (p.done) return 'Done';
    if (p.totalSteps <= 0) return 'Getting started';
    return `Step ${coerceAtMost((p.step + 1) | 0, p.totalSteps)} of ${p.totalSteps}`;
  },

  /** 0..1 for the progress bar, in Kotlin Float (float32) arithmetic: 2 of 5 is 0.4f = 0.4000000059604645. */
  fraction(p: CookProgress): number {
    if (p.done) return 1.0;
    if (p.totalSteps <= 0) return 0.0;
    const numerator = Math.fround(coerceAtMost((p.step + 1) | 0, p.totalSteps));
    return coerceIn(Math.fround(numerator / Math.fround(p.totalSteps)), 0.0, 1.0);
  },

  toString: (p: CookProgress): string =>
    `CookProgress(uid=${p.uid}, name=${p.name}, step=${p.step}, totalSteps=${p.totalSteps}, done=${p.done}, updatedAt=${p.updatedAt})`,
};

/** Kotlin `object Stuck`: not done and no update for stuckMillis or more. */
export const Stuck = {
  isStuck: (p: CookProgress, now: number, after: number = CookTogetherLimits.stuckMillis): boolean =>
    !p.done && p.updatedAt > 0 && now - p.updatedAt >= after,
};

/** Who sees what on a group card. Kotlin `sealed interface CookTogetherCard`. */
export type CookTogetherCard =
  /** Host, nothing running: "Cook Together" starts one. */
  | { readonly kind: 'HostCanStart' }
  /** Host, a session is running: open the host screen. */
  | { readonly kind: 'HostRunning'; readonly session: CookSession }
  /** A cook, a session is running: badge + "Join cooking". */
  | { readonly kind: 'CookCanJoin'; readonly session: CookSession }
  /** A cook, nothing running: a quiet line, no button. */
  | { readonly kind: 'CookWaiting' };

export const CookTogetherCards = {
  of(isHost: boolean, open: CookSession | null, now: number): CookTogetherCard {
    const live = open !== null && CookSessions.isOpen(open, now) ? open : null;
    if (isHost && live !== null) return { kind: 'HostRunning', session: live };
    if (isHost) return { kind: 'HostCanStart' };
    if (live !== null) return { kind: 'CookCanJoin', session: live };
    return { kind: 'CookWaiting' };
  },
  toString: (c: CookTogetherCard): string =>
    c.kind === 'HostRunning' || c.kind === 'CookCanJoin' ? `${c.kind}(session=${CookSessions.toString(c.session)})` : c.kind,
};

/** What the Groups card listener keeps: sessions still marked open whose endsAt is in the future. Input order kept. */
export const listedSessions = (sessions: readonly CookSession[], now: number): CookSession[] =>
  sessions.filter((it) => it.status === 'OPEN' && it.endsAt > now);

/** The newest live session (of equal startedAt the first wins, like Kotlin's maxByOrNull). */
export function newestOpen(sessions: readonly CookSession[], now: number): CookSession | null {
  let best: CookSession | null = null;
  for (const s of sessions) if (CookSessions.isOpen(s, now) && (best === null || s.startedAt > best.startedAt)) best = s;
  return best;
}

/** Ids for a cook's own copy of a session's recipe: one per session, so saving twice never duplicates. */
export const CookTogetherIds = {
  savedRecipeId: (groupId: string, sessionId: string): string => `ct_${groupId}_${sessionId}`,
};

/** A progress write, before the server stamps updatedAt. */
export interface ProgressUpdate {
  readonly name: string;
  readonly step: number;
  readonly totalSteps: number;
  readonly done: boolean;
}

export const ProgressUpdates = {
  of: (name: string, step: number, totalSteps: number, done: boolean): ProgressUpdate => ({ name, step, totalSteps, done }),

  /** Clamped into what the rules accept (0 <= step <= totalSteps <= 200, name <= 60). */
  bounded(u: ProgressUpdate): ProgressUpdate {
    const total = coerceIn(u.totalSteps, 0, CookTogetherLimits.maxSteps);
    const trimmed = kotlinTrim(u.name);
    return {
      name: kotlinTake(kotlinIsBlank(trimmed) ? 'Cook' : trimmed, CookTogetherLimits.nameMax),
      step: coerceIn(u.step, 0, total),
      totalSteps: total,
      done: u.done,
    };
  },

  equals: (a: ProgressUpdate | null, b: ProgressUpdate | null): boolean =>
    a !== null && b !== null && a.name === b.name && a.step === b.step && a.totalSteps === b.totalSteps && a.done === b.done,

  toString: (u: ProgressUpdate): string => `ProgressUpdate(name=${u.name}, step=${u.step}, totalSteps=${u.totalSteps}, done=${u.done})`,
};

/** Kotlin `class CookTogetherException(message) : Exception(message)`. */
export class CookTogetherException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CookTogetherException';
  }
}

/** A listener handle (Kotlin AutoCloseable). */
export interface Closeable {
  close(): void;
}

/** The server side: Firestore in the app, FakeCookTogetherRemote in tests. Writes are fire-and-forget on Firestore (its
 * offline cache queues them). */
export interface CookTogetherRemote {
  /** Open sessions of a group not yet past endsAt (listedSessions; any member may listen). */
  listenOpenSessions(groupId: string, onSessions: (s: CookSession[]) => void, onError: (e: Error) => void): Closeable;
  /** One session (open or ended); null when it is gone. */
  listenSession(groupId: string, sessionId: string, onSession: (s: CookSession | null) => void, onError: (e: Error) => void): Closeable;
  /** Every cook's progress: the host only (the rules refuse anyone else). */
  listenProgress(groupId: string, sessionId: string, onProgress: (p: CookProgress[]) => void, onError: (e: Error) => void): Closeable;
  /** Creates the session; returns its id. hostUid must be the group owner. endsAt is epoch milliseconds. */
  startSession(groupId: string, recipeId: string, r: SessionRecipe, hostUid: string, hostName: string, endsAt: number): Promise<string>;
  /** Host: status 'open' -> 'ended'. */
  endSession(groupId: string, sessionId: string): Promise<void>;
  /** The caller's own progress doc (server time stamped). */
  writeProgress(groupId: string, sessionId: string, uid: string, update: ProgressUpdate): Promise<void>;
}

