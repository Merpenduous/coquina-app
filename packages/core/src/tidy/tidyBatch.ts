// "Tidy in the background" (Todd, 2026-12-02): a Tidy everything, Clean up or Organize run over
// TIDY_BATCH_MIN_RECIPES (50) or more recipes is sent to the server as one background job (the `tidyBatch` callable,
// coquina functions/tidyBatch.js), which runs it through Anthropic's Message Batches API at half the token price.
// Fewer recipes run the instant way, exactly as before. The person pays the same actions either way; the saving is
// Coquina's.
//
// This file is the job half shared by all three tools (and, through coquina-core.ref, by the website): the threshold,
// the words, the requests a run sends (the same payloads as the instant path: Clean up 6 at a time, Organize 20,
// Simplify one recipe each), the callable's client, and turning the answers back into the review the tools already
// show. The controllers (aiTidyRun.ts, tidyEverything.ts) use TidyBackground for the waiting and the collecting.
//
// What can happen while it waits, and what the person sees:
//  - they leave, close Coquina, go offline, reinstall: the job is the server's (one per person and box), so opening the
//    tool again finds it (status) and shows it waiting or ready; offline, the screen says it can't check right now.
//  - they edit a recipe that is in the job: every recipe is sent with a fingerprint of its text, and an answer for a
//    recipe whose fingerprint changed (or that was deleted) is left out of the review with a note, never applied.
//  - they cancel: what had not finished is given back by the server; what had finished can still be reviewed.
//  - nobody collects it for TIDY_BATCH_RESULT_DAYS: the server clears it (and gives back everything if it was never
//    opened); the screen says so.
//  - the server has no tidyBatch yet (an older deploy): the run simply goes the instant way.
// Simplify in a background Tidy everything reads each recipe's ORIGINAL steps (all three parts run at once), where the
// instant run reads the cleaned-up ones; the review applies both the same way.
import { AiCallException, type AiCallable } from '../ai/functionsAiGateway';
import { TidyAi } from '../ai/tidyAi';
import { ACTION_COST_DEFAULTS } from '../cloud/cloudContracts';
import { recipe as makeRecipe, type Recipe } from '../model/models';
import type { Step } from '../model/units';
import type { CleanedText } from './cleanUp';
import { CleanUpLogic } from './cleanUp';
import { OrganizeLogic, type OrganizeSuggestion } from './organize';
import type { TidyRunFile } from './aiTidyRun';

/** THE threshold (Todd): a run of this many recipes or more goes to the background; fewer run right away. The server
 *  checks the same number (functions config.js TIDY_BATCH.minRecipes). */
export const TIDY_BATCH_MIN_RECIPES = 50;
/** How long a finished background tidy waits to be opened before the server clears it (config.js TIDY_BATCH.resultDays). */
export const TIDY_BATCH_RESULT_DAYS = 7;
/** How often an open screen asks whether a waiting tidy is ready. */
export const TIDY_BATCH_POLL_MS = 60 * 1000;
/** Actions one Organize group of up to 20 recipes costs when the server doesn't say (functions config.js
 *  ACTION_COSTS.organizePerBatch; getQuota `costs.organize` is the live price, ActionCosts.perGroup). */
export const ORGANIZE_ACTIONS_PER_GROUP = ACTION_COST_DEFAULTS.organize;

/** The actions a background run sets aside up front: Clean up 1 a recipe, Organize [organizePerGroup] (3) a group of
 *  20, Simplify 1 a recipe (the server's own prices; it holds exactly what it prices, and its answer is what counts). */
export function backgroundActions(cleanUp: number, organize: number, simplify: number, organizePerGroup: number = ORGANIZE_ACTIONS_PER_GROUP): number {
  return Math.max(0, cleanUp) + organizePerGroup * OrganizeLogic.usesFor(Math.max(0, organize)) + Math.max(0, simplify);
}

export type TidyBatchTool = 'everything' | 'cleanup' | 'organize';
export type TidyWay = 'instant' | 'background';

/** Which way a run of [recipes] recipes goes. */
export const tidyWayFor = (recipes: number): TidyWay => (recipes >= TIDY_BATCH_MIN_RECIPES ? 'background' : 'instant');

const n = (x: number): string => x.toLocaleString('en-US');
const recipesWord = (x: number): string => (x === 1 ? '1 recipe' : `${n(x)} recipes`);
const unitWord = (x: number, unit: 'actions' | 'uses'): string =>
  unit === 'uses' ? (x === 1 ? '1 use' : `${n(x)} uses`) : x === 1 ? '1 action' : `${n(x)} actions`;
const TOOL_NAMES: Readonly<Record<TidyBatchTool, string>> = { everything: 'Tidy up everything', cleanup: 'Fix the text', organize: 'Courses and tags' };

/** Every word the waiting and ready screens show, the app's and the website's (one copy, so they match). */
export const TidyBatchWords = {
  // Before starting: which way it will go.
  wayBackgroundTitle: 'This tidy runs in the background',
  wayBackground: (recipes: number): string =>
    `${recipesWord(recipes)} is a big job, so we'll work on it for you over the next few hours. You don't need to wait here, and nothing changes until you've looked it over.`,
  wayInstantTitle: 'This tidy runs right away',
  wayInstant: `Under ${TIDY_BATCH_MIN_RECIPES} recipes, so it runs while you wait, usually in a few minutes.`,
  /** The pick screen, when a background run needs more than the person has: the server holds it all up front. */
  needsAllUpFront: (needed: number, left: number): string =>
    `A background tidy sets aside all ${unitWord(needed, 'actions')} when it starts, and you have ${unitWord(left, 'actions')}. Pick fewer recipes, or get a pack in Settings > Advanced features.`,
  /** The question before a background run (always asked: it sets actions aside). */
  confirm: (recipes: number, cost: number, family: boolean): string =>
    family
      ? `Tidy ${recipesWord(recipes)} in the background? It takes a few hours. You can close Coquina meanwhile.`
      : `Tidy ${recipesWord(recipes)} in the background? This sets aside up to ${unitWord(cost, 'actions')} now. You only pay for recipes we finish, and the rest comes back to you. It takes a few hours.`,
  confirmButton: 'Start tidying',

  // Sending (a big box can take a moment to hand over).
  sending: 'Handing your recipes over…',

  // Waiting.
  headline: "We're tidying your recipes",
  body: "This takes a while, so there's no need to wait here. Check back in a few hours.",
  reassurance: [
    'Your recipes are safe. Nothing changes until you look it over, and you can keep using Coquina as usual.',
    "You only pay for recipes we finish. Anything we can't tidy, you get back.",
    'You can close Coquina. The work keeps going without it.',
  ] as readonly string[],
  started: (recipes: number, startedAt: number | null, now: number): string => {
    const when = startedAt === null ? null : ago(now - startedAt);
    return when === null ? `${recipesWord(recipes)}.` : `${recipesWord(recipes)}, started ${when}.`;
  },
  checkNow: 'Check now',
  checking: 'Checking…',
  stillGoing: "Not ready yet. It's still going, so check back a little later.",
  offline: "You're offline, so we can't check right now. Your tidy is still going, and you can check again when you're back online.",
  cancel: 'Cancel this tidy',
  cancelQuestion: 'Cancel this tidy?',
  cancelBody: "Anything we haven't finished comes back to you. Whatever is already done will still be ready to look over.",
  cancelKeep: 'Keep going',
  cancelYes: 'Cancel tidy',
  canceling: "Stopping your tidy… Whatever is already done will be ready to look over, and the rest comes back to you.",

  // Ready.
  readyTitle: 'Your tidy is ready',
  ready: "Have a look and keep what you like. Nothing changes until you apply it.",
  readyCanceled: 'You stopped this tidy. Here is what was finished before it stopped.',
  givenBack: (k: number, unit: 'actions' | 'uses'): string =>
    k <= 0 ? '' : `${unitWord(k, unit)} came back to you for recipes that needed no changes or that we couldn't tidy.`,
  /** In "Left as they were": a recipe changed (or deleted) while the tidy was running. */
  editedWhileWaiting: 'you changed it while we were tidying, so we kept your version',
  deletedWhileWaiting: 'it was deleted while we were tidying',
  notFinished: "we couldn't finish this one, so it's unchanged and you weren't charged for it",

  // Other ends.
  expiredTitle: 'This tidy was cleared',
  expired: `It waited ${TIDY_BATCH_RESULT_DAYS} days without being opened, so we cleared it away. Nothing in your recipes changed, and anything set aside for it came back to you.`,
  /** Cleared after it was opened (its review was looked at, then never applied or let go). */
  expiredOpened: `It wasn't applied within ${TIDY_BATCH_RESULT_DAYS} days, so we cleared it away. Nothing in your recipes changed.`,
  otherTool: (tool: string): string => `A ${toolName(tool)} is already running for this box. You can start this one once it's ready.`,
  openOther: (tool: string): string => `Open ${toolName(tool)}`,
  couldNotStart: "We couldn't start the tidy just now. Nothing was charged. Try again in a few minutes.",
  offlineStart: "You're offline, so we can't start the tidy right now. Nothing was charged. Try again when you're back online.",
  ok: 'OK',
};

function toolName(tool: string): string {
  return (TOOL_NAMES as Record<string, string>)[tool] ?? 'tidy';
}

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function ago(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.floor(h / 24);
  return `${d} days ago`;
}

// ------------------------------------------------------------------------------------------------ the requests

/** One request of a job: the same kind and payload the instant path sends to aiRequest, and the recipes it covers. */
export interface TidyJobRequest {
  readonly kind: 'tidybatch' | 'organize' | 'simplify';
  readonly payload: string;
  readonly recipes: readonly { readonly id: string; readonly fp: string }[];
}

/** cyrb53 of a string, as hex: a fingerprint of the text a tool reads, so an edit while waiting is noticed. */
function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export const TidyJobRequests = {
  /** Title, ingredients, steps, simplified steps, tags and courses: everything a tool reads or its review compares. */
  fingerprint(r: Recipe): string {
    let b = `${r.title}\u0001`;
    for (const i of r.ingredients) b += `${i.raw}\u0002`;
    b += '\u0001';
    for (const s of r.steps) b += `${s.text}\u0002`;
    b += '\u0001';
    for (const s of r.simplifiedSteps ?? []) b += `${s.text}\u0002`;
    b += `\u0001${r.tags.join('\u0002')}\u0001${r.courses.join('\u0002')}`;
    return hash53(b);
  },
  ref: (r: Recipe): { id: string; fp: string } => ({ id: r.id, fp: TidyJobRequests.fingerprint(r) }),

  /** Clean up: the recipes that fit, in TidyAi's own batches (6 at a time, under the payload limit). */
  cleanUp(recipes: readonly Recipe[]): TidyJobRequest[] {
    return TidyAi.cleanUpBatches(recipes.filter((r) => TidyAi.canCleanUp(r))).map((b) => ({
      kind: 'tidybatch' as const,
      payload: CleanUpLogic.batchPayload(b),
      recipes: b.map(TidyJobRequests.ref),
    }));
  },

  /** Organize: OrganizeLogic.batch (20) at a time. */
  organize(recipes: readonly Recipe[]): TidyJobRequest[] {
    const out: TidyJobRequest[] = [];
    for (let i = 0; i < recipes.length; i += OrganizeLogic.batch) {
      const b = recipes.slice(i, i + OrganizeLogic.batch);
      out.push({ kind: 'organize', payload: OrganizeLogic.payload(b), recipes: b.map(TidyJobRequests.ref) });
    }
    return out;
  },

  /** Simplify at [pass], one recipe each (from the recipe's own steps). */
  simplify(recipes: readonly Recipe[], pass: number): TidyJobRequest[] {
    return recipes.filter((r) => r.steps.length >= 2).map((r) => ({ kind: 'simplify' as const, payload: TidyAi.simplifyPayload(r, pass), recipes: [TidyJobRequests.ref(r)] }));
  },

  /** Distinct recipes across requests: what TIDY_BATCH_MIN_RECIPES is about. */
  recipes(reqs: readonly TidyJobRequest[]): number {
    const ids = new Set<string>();
    for (const q of reqs) for (const r of q.recipes) ids.add(r.id);
    return ids.size;
  },
};

// ------------------------------------------------------------------------------------------------ the callable

export type TidyJobState = 'none' | 'building' | 'submitted' | 'canceling' | 'ready' | 'expired';

/** What `status` says about a box's job (never a recipe or an answer). */
export interface TidyJobStatus {
  readonly state: TidyJobState;
  readonly jobId: string | null;
  readonly tool: TidyBatchTool | null;
  readonly level: string | null;
  readonly replace: boolean;
  readonly recipes: number;
  readonly done: number;
  readonly requests: number;
  readonly tidied: number;
  readonly charged: number;
  readonly givenBack: number;
  readonly unit: 'actions' | 'uses';
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly canceled: boolean;
  /** An expired job that was never opened: everything set aside for it came back. */
  readonly refundedAll: boolean;
}

/** One answered request from `results`. */
export interface TidyJobItem {
  readonly id: string;
  readonly kind: string;
  readonly recipes: readonly { readonly id: string; readonly fp: string }[];
  readonly status: string;
  readonly answer: string | null;
}

export type BatchCall<T> =
  | { readonly kind: 'ok'; readonly value: T }
  /** The server has no tidyBatch (NOT_FOUND / UNIMPLEMENTED): go the instant way. */
  | { readonly kind: 'unsupported' }
  /** The server said no: reason (busy, tooFew, balance, limit, paused, familyOff, gone, ...) and its words. */
  | { readonly kind: 'refused'; readonly reason: string; readonly message: string; readonly data: Record<string, unknown> }
  /** No answer (offline, a timeout, an error). */
  | { readonly kind: 'offline' };

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const time = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const isTool = (v: unknown): v is TidyBatchTool => v === 'everything' || v === 'cleanup' || v === 'organize';

export function jobStatusFrom(d: Record<string, unknown>): TidyJobStatus {
  const meta = d['meta'] !== null && typeof d['meta'] === 'object' ? (d['meta'] as Record<string, unknown>) : {};
  const state = d['state'];
  return {
    state: state === 'building' || state === 'submitted' || state === 'canceling' || state === 'ready' || state === 'expired' ? state : 'none',
    jobId: typeof d['jobId'] === 'string' ? d['jobId'] : null,
    tool: isTool(d['tool']) ? d['tool'] : null,
    level: typeof meta['level'] === 'string' ? meta['level'] : null,
    replace: meta['replace'] === true,
    recipes: num(d['recipes']),
    done: num(d['done']),
    requests: num(d['requests']),
    tidied: num(d['tidied']),
    charged: num(d['charged']),
    givenBack: num(d['givenBack']),
    unit: d['unit'] === 'uses' ? 'uses' : 'actions',
    startedAt: time(d['startedAt']),
    endedAt: time(d['endedAt']),
    canceled: d['canceled'] === true,
    refundedAll: d['refundedAll'] === true,
  };
}

/** The `tidyBatch` callable for one box ("mine", "family_<id>", "group_<id>"). */
export class TidyBatchClient {
  static readonly callableName = 'tidyBatch';
  static readonly timeoutSeconds = 120;
  /** Requests per `add` (the server takes up to 40). */
  static readonly perAdd = 40;

  constructor(
    private readonly callable: AiCallable,
    private readonly signedIn: () => boolean,
    readonly box: string,
  ) {}

  /** My box, the family box, a group's box: the job's name on the server. */
  static boxKey(kind: 'mine' | 'family' | 'group', id = ''): string {
    const clean = id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 70);
    return kind === 'mine' ? 'mine' : `${kind}_${clean}`;
  }

  private async call(data: Record<string, unknown>): Promise<BatchCall<Record<string, unknown>>> {
    const signed = ((): boolean => {
      try {
        return this.signedIn();
      } catch {
        return false;
      }
    })();
    if (!signed) return { kind: 'offline' };
    try {
      const r = await this.callable(TidyBatchClient.callableName, { ...data, box: this.box }, TidyBatchClient.timeoutSeconds);
      if (r === null || typeof r !== 'object' || Array.isArray(r)) return { kind: 'offline' };
      const d = r as Record<string, unknown>;
      if (d['ok'] === true) return { kind: 'ok', value: d };
      const reason = typeof d['reason'] === 'string' ? d['reason'] : 'error';
      const message = typeof d['message'] === 'string' && d['message'].trim() !== '' ? d['message'] : TidyBatchWords.couldNotStart;
      return { kind: 'refused', reason, message, data: d };
    } catch (e) {
      if (e instanceof AiCallException && e.error === 'NOT_DEPLOYED') return { kind: 'unsupported' };
      return { kind: 'offline' };
    }
  }

  begin(tool: TidyBatchTool, meta: { level?: string; replace?: boolean } = {}) {
    return this.call({ step: 'begin', tool, meta });
  }
  add(jobId: string, items: readonly TidyJobRequest[]) {
    return this.call({ step: 'add', jobId, items: items.map((q) => ({ kind: q.kind, payload: q.payload, recipes: q.recipes.map((r) => ({ id: r.id, fp: r.fp })) })) });
  }
  start(jobId: string) {
    return this.call({ step: 'start', jobId });
  }
  status() {
    return this.call({ step: 'status' });
  }
  results(jobId: string, after: string | null) {
    return this.call({ step: 'results', jobId, ...(after === null ? {} : { after }) });
  }
  cancel(jobId: string) {
    return this.call({ step: 'cancel', jobId });
  }
  done(jobId: string) {
    return this.call({ step: 'done', jobId });
  }
}

// ------------------------------------------------------------------------------------------------ the answers

/** What a finished job comes back as, per tool, ready for the tools' own reviews. */
export interface TidyBatchCollected {
  readonly cleaned: (readonly [Recipe, CleanedText])[];
  readonly organized: (readonly [Recipe, OrganizeSuggestion])[];
  /** Against the recipe as it is now (its own steps): simplified steps only, as the instant run gives them. */
  readonly simplified: (readonly [Recipe, Step[]])[];
  readonly skipped: (readonly [string, string])[];
  /** A stand-in answer came back (the server's AI is not switched on): nothing to review. */
  readonly stub: boolean;
}

/** The Simplify pass of a Tidy everything level (tidyEverything.ts passFor). */
function passOf(level: string | null): number {
  return level === 'ruthless' ? 3 : level === 'aggressive' ? 2 : 1;
}

export const TidyBatchResults = {
  /**
   * The answers, checked again on this device exactly as the instant run checks them (TidyAi's own checks), against
   * each recipe as it is NOW. A recipe whose fingerprint changed while waiting, or that is gone, is left out with a
   * note: nothing is ever written over a newer edit.
   */
  collect(items: readonly TidyJobItem[], get: (id: string) => Recipe | null, level: string | null): TidyBatchCollected {
    const cleaned: (readonly [Recipe, CleanedText])[] = [];
    const organized: (readonly [Recipe, OrganizeSuggestion])[] = [];
    const simplified: (readonly [Recipe, Step[]])[] = [];
    const skipped: (readonly [string, string])[] = [];
    const seenSkip = new Set<string>();
    let stub = false;
    const skip = (title: string, why: string, key: string): void => {
      if (seenSkip.has(key)) return;
      seenSkip.add(key);
      skipped.push([title, why]);
    };
    for (const it of items) {
      // Each recipe as it is now: null when deleted; edited = its fingerprint differs from what was sent.
      const now = it.recipes.map((ref) => {
        const r = get(ref.id);
        return { ref, r, same: r !== null && TidyJobRequests.fingerprint(r) === ref.fp };
      });
      for (const x of now) {
        if (x.r === null) skip('A recipe', TidyBatchWords.deletedWhileWaiting, `${it.kind}:${x.ref.id}:gone`);
        else if (!x.same) skip(x.r.title, TidyBatchWords.editedWhileWaiting, `${it.kind}:${x.ref.id}:edited`);
      }
      const usable = now.filter((x) => x.same);
      if (usable.length === 0) continue;
      if (it.status !== 'ok' || it.answer === null) {
        for (const x of usable) skip(x.r!.title, TidyBatchWords.notFinished, `${it.kind}:${x.ref.id}:not`);
        continue;
      }
      const answer = it.answer;
      const parsedStub = ((): boolean => {
        try {
          const o = JSON.parse(answer) as Record<string, unknown>;
          return o !== null && typeof o === 'object' && o['stub'] === true;
        } catch {
          return false;
        }
      })();
      if (parsedStub) {
        stub = true;
        continue;
      }
      try {
        if (it.kind === 'tidybatch') {
          // Positions matter (r0, r1, ...): an edited or deleted recipe keeps its place, as null, and is left out.
          const batch = now.map((x) => (x.same ? x.r : null));
          const inBatch: (readonly [string, string])[] = [];
          const a = TidyAi.checkCleanUpBatch(batch, it.answer, inBatch);
          for (const [t, why] of inBatch) skip(t, why, `${it.kind}:${t}:check`);
          if (a.kind === 'ok') cleaned.push(...a.value);
          else for (const x of usable) skip(x.r!.title, TidyAi.notSafe, `${it.kind}:${x.ref.id}:safe`);
        } else if (it.kind === 'organize') {
          // Organize answers name recipes by place ("1".."20") and refuse a group with one missing, so the group is read
          // whole (an edited recipe as it is now, a deleted one as a stand-in), and only the unchanged ones are kept.
          const group = now.map((x) => x.r ?? makeRecipe(x.ref.id, ''));
          const a = TidyAi.checkOrganize(group, it.answer);
          if (a.kind === 'ok') {
            const keep = new Set(usable.map((x) => x.ref.id));
            organized.push(...a.value.filter(([r]) => keep.has(r.id)));
          } else {
            for (const x of usable) skip(x.r!.title, TidyAi.notSafe, `${it.kind}:${x.ref.id}:safe`);
          }
        } else if (it.kind === 'simplify') {
          const r = usable[0]!.r!;
          const a = TidyAi.checkSimplify(r, it.answer, passOf(level));
          if (a.kind === 'ok') simplified.push(...a.value.map(([x, steps]) => [x, steps] as const));
          else if (a.kind === 'stub') stub = true;
          else skip(r.title, TidyAi.notSafe, `${it.kind}:${r.id}:safe`);
        }
      } catch {
        for (const x of usable) skip(x.r!.title, TidyAi.notSafe, `${it.kind}:${x.ref.id}:safe`);
      }
    }
    return { cleaned, organized, simplified, skipped, stub };
  },
};

// ------------------------------------------------------------------------------------------------ the runner

/** What a tool's screen shows while a background job is on: sending, waiting, stopping, collecting, or an end. */
export interface BackgroundView {
  readonly phase: 'sending' | 'waiting' | 'canceling' | 'collecting' | 'expired' | 'otherTool';
  readonly jobId: string | null;
  readonly recipes: number;
  readonly startedAt: number | null;
  /** The last check could not reach the server. */
  readonly offline: boolean;
  /** A check finished and it isn't ready yet (the screen says so once). */
  readonly notYet: boolean;
  readonly checking: boolean;
  /** phase otherTool: which tool's job is running in this box. */
  readonly otherTool: TidyBatchTool | null;
}

export const BackgroundViews = {
  waiting: (jobId: string | null, recipes: number, startedAt: number | null): BackgroundView => ({
    phase: 'waiting', jobId, recipes, startedAt, offline: false, notYet: false, checking: false, otherTool: null,
  }),
};

export type BackgroundStart =
  | { readonly kind: 'started'; readonly status: TidyJobStatus }
  /** Go the instant way (no tidyBatch on the server, or fewer recipes than the server takes). */
  | { readonly kind: 'instant' }
  /** Not started: the person's words (not enough actions, a limit, paused, another tool's job, offline). */
  | { readonly kind: 'refused'; readonly message: string; readonly status: TidyJobStatus | null }
  /** Advanced features not allowed (the consent sheet said no). */
  | { readonly kind: 'notAllowed' };

export type BackgroundCheck =
  | { readonly kind: 'none' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'job'; readonly status: TidyJobStatus };

export interface TidyBackgroundDeps {
  readonly client: TidyBatchClient;
  /** The local note of this tool's job (its id, size and start), so the waiting screen shows offline too. */
  readonly file?: TidyRunFile;
  /** The advanced features sheet (AiGate.consentGiven): nothing is sent without a yes. */
  readonly consent?: () => Promise<boolean>;
  /** Actions were set aside or given back: forget the cached balance. */
  readonly onCharged?: () => void;
  /** How often a screen that is open checks a waiting job; 0 = never by itself (tests). */
  readonly pollMs?: number;
  readonly clock?: () => number;
  /** false: the tool does not look for its job when it is made, only on resumeBackground() (a shared box, whose recipes
   *  arrive a moment after its tools are made: a ready job read against an empty box would look all deleted). */
  readonly autoResume?: boolean;
}

/**
 * One box's background tidies, as one tool sees them. The controllers own the stages; this does the talking: start
 * (consent, begin, the requests in parts, start), check, collect, cancel and done, and keeps a small local note.
 */
export class TidyBackground {
  readonly client: TidyBatchClient;
  readonly pollMs: number;
  private readonly file: TidyRunFile | null;
  private readonly consent: () => Promise<boolean>;
  private readonly onCharged: () => void;
  readonly clock: () => number;
  readonly autoResume: boolean;
  /** The server answered NOT_FOUND once: the instant way from then on (until the app restarts). */
  private unsupported = false;

  constructor(deps: TidyBackgroundDeps) {
    this.client = deps.client;
    this.file = deps.file ?? null;
    this.consent = deps.consent ?? (async () => true);
    this.onCharged = deps.onCharged ?? (() => {});
    this.pollMs = deps.pollMs ?? TIDY_BATCH_POLL_MS;
    this.clock = deps.clock ?? (() => Date.now());
    this.autoResume = deps.autoResume ?? true;
  }

  /** Which way a run of [recipes] recipes goes right now. */
  wayFor(recipes: number): TidyWay {
    return this.unsupported ? 'instant' : tidyWayFor(recipes);
  }

  /** The local note: {jobId, tool, recipes, startedAt}, or null. */
  note(): { jobId: string; recipes: number; startedAt: number | null } | null {
    const j = this.file?.read() ?? null;
    if (j === null || typeof j['jobId'] !== 'string') return null;
    return { jobId: j['jobId'], recipes: typeof j['recipes'] === 'number' ? j['recipes'] : 0, startedAt: typeof j['startedAt'] === 'number' ? j['startedAt'] : null };
  }

  private writeNote(jobId: string, recipes: number, startedAt: number | null): void {
    try {
      this.file?.write({ jobId, recipes, startedAt });
    } catch {
      // the server still has it
    }
  }

  clearNote(): void {
    try {
      this.file?.clear();
    } catch {
      // read() ignores a note whose job is gone
    }
  }

  /** Sends [requests] as [tool]'s job: consent, begin, the requests in parts, start. */
  async start(tool: TidyBatchTool, requests: readonly TidyJobRequest[], meta: { level?: string; replace?: boolean } = {}): Promise<BackgroundStart> {
    if (!(await this.consent().catch(() => false))) return { kind: 'notAllowed' };
    const b = await this.client.begin(tool, meta);
    if (b.kind === 'unsupported') {
      this.unsupported = true;
      return { kind: 'instant' };
    }
    if (b.kind === 'offline') return { kind: 'refused', message: TidyBatchWords.offlineStart, status: null };
    if (b.kind === 'refused') return this.refusedStart(b);
    const jobId = typeof b.value['jobId'] === 'string' ? b.value['jobId'] : '';
    const per = Math.max(1, Math.min(TidyBatchClient.perAdd, num(b.value['maxPerAdd']) || TidyBatchClient.perAdd));
    for (let i = 0; i < requests.length; i += per) {
      const a = await this.client.add(jobId, requests.slice(i, i + per));
      if (a.kind !== 'ok') {
        void this.client.cancel(jobId);
        return a.kind === 'refused' ? this.refusedStart(a) : { kind: 'refused', message: TidyBatchWords.couldNotStart, status: null };
      }
    }
    const s = await this.client.start(jobId);
    if (s.kind === 'unsupported') {
      this.unsupported = true;
      return { kind: 'instant' };
    }
    if (s.kind === 'offline') return { kind: 'refused', message: TidyBatchWords.couldNotStart, status: null };
    if (s.kind === 'refused') {
      if (s.reason === 'tooFew') return { kind: 'instant' };
      return this.refusedStart(s);
    }
    const status = jobStatusFrom(s.value);
    this.onCharged();
    this.writeNote(jobId, status.recipes, status.startedAt ?? this.clock());
    return { kind: 'started', status: { ...status, jobId: status.jobId ?? jobId } };
  }

  private refusedStart(r: { readonly reason: string; readonly message: string; readonly data: Record<string, unknown> }): BackgroundStart {
    if (r.reason === 'busy') {
      const status = jobStatusFrom(r.data);
      return { kind: 'refused', message: TidyBatchWords.otherTool(status.tool ?? ''), status };
    }
    if (r.reason === 'tooFew') return { kind: 'instant' };
    return { kind: 'refused', message: r.message, status: null };
  }

  /** The box's job now. */
  async check(): Promise<BackgroundCheck> {
    const r = await this.client.status();
    if (r.kind === 'unsupported') {
      this.unsupported = true;
      return { kind: 'unsupported' };
    }
    if (r.kind !== 'ok') return { kind: 'offline' };
    const status = jobStatusFrom(r.value);
    if (status.state === 'none') return { kind: 'none' };
    return { kind: 'job', status };
  }

  /** Every answer of a ready job, a page at a time; null when it could not be read (try again later). */
  async collect(jobId: string): Promise<TidyJobItem[] | null> {
    const out: TidyJobItem[] = [];
    let after: string | null = null;
    for (let i = 0; i < 1000; i++) {
      const r = await this.client.results(jobId, after);
      if (r.kind !== 'ok') return null;
      const items = Array.isArray(r.value['items']) ? (r.value['items'] as unknown[]) : [];
      for (const x of items) {
        if (x === null || typeof x !== 'object') continue;
        const o = x as Record<string, unknown>;
        const recipes = Array.isArray(o['recipes'])
          ? (o['recipes'] as unknown[]).flatMap((q) => {
              if (q === null || typeof q !== 'object') return [];
              const qq = q as Record<string, unknown>;
              return typeof qq['id'] === 'string' ? [{ id: qq['id'], fp: typeof qq['fp'] === 'string' ? qq['fp'] : '' }] : [];
            })
          : [];
        out.push({ id: String(o['id'] ?? ''), kind: String(o['kind'] ?? ''), recipes, status: String(o['status'] ?? ''), answer: typeof o['answer'] === 'string' ? o['answer'] : null });
      }
      const next = r.value['next'];
      if (typeof next !== 'string' || next === '') return out;
      after = next;
    }
    return out;
  }

  async cancel(jobId: string): Promise<BackgroundCheck> {
    const r = await this.client.cancel(jobId);
    this.onCharged();
    if (r.kind === 'ok') {
      const status = jobStatusFrom(r.value);
      return status.state === 'none' ? { kind: 'none' } : { kind: 'job', status };
    }
    return r.kind === 'unsupported' ? { kind: 'unsupported' } : { kind: 'offline' };
  }

  /** The person applied or let go of the review: the server's copy goes. Never throws. */
  async done(jobId: string | null): Promise<void> {
    this.clearNote();
    if (jobId === null) return;
    try {
      await this.client.done(jobId);
    } catch {
      // the server clears it after TIDY_BATCH_RESULT_DAYS anyway
    }
  }
}

// ------------------------------------------------------------------------------------------------ the loop

/** What a tool's controller does with what BackgroundLoop finds (aiTidyRun.ts, tidyEverything.ts). */
export interface BackgroundHost {
  readonly tool: TidyBatchTool;
  /** The controller is on its pick screen (a job found for this tool takes over) or waiting on its own job. */
  stage(): 'pick' | 'waiting' | 'other';
  /** Show the waiting screen (or update it). */
  show(view: BackgroundView): void;
  /** The job is ready: here are its answers, checked against the recipes as they are now. */
  ready(collected: TidyBatchCollected, status: TidyJobStatus): void;
  /** The job is gone (cleared after TIDY_BATCH_RESULT_DAYS: 'expired', [refunded] when it was never opened; or done
   *  on another device: 'gone'). */
  ended(why: 'expired' | 'gone', refunded?: boolean): void;
  /** Another tool's job is on in this box (null: none any more). */
  otherTool(tool: TidyBatchTool | null): void;
  getRecipe(id: string): Recipe | null;
}

/**
 * The waiting, shared by the three tools: checks the box's job when the tool opens, every TidyBackground.pollMs while
 * it waits (only while a screen holds the controller, which the app keeps for its whole run), and on "Check now";
 * collects a ready job once; starts and cancels.
 */
export class BackgroundLoop {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy: Promise<void> | null = null;
  private closed = false;
  private view: BackgroundView | null = null;
  /** Bumped by start() and cancel(): a check that began before is out of date and its answer is ignored. */
  private epoch = 0;
  private busyEpoch = 0;

  constructor(
    readonly bg: TidyBackground,
    private readonly host: BackgroundHost,
  ) {}

  /** The view shown now (null when not waiting). */
  get current(): BackgroundView | null {
    return this.view;
  }

  private show(v: BackgroundView): void {
    this.view = v;
    if (!this.closed) this.host.show(v);
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.closed || this.bg.pollMs <= 0 || this.host.stage() !== 'waiting') return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.bg.pollMs);
  }

  /** The tool opened: a job of this tool's that the server still has comes back as waiting (or ready). Offline, the
   *  local note still shows it waiting. */
  resume(): Promise<void> {
    const n = this.bg.note();
    if (n !== null && this.host.stage() === 'pick') this.show({ ...BackgroundViews.waiting(n.jobId, n.recipes, n.startedAt), checking: true });
    return this.refresh();
  }

  /** "Check now" (and the timer). */
  refresh(): Promise<void> {
    if (this.busy !== null) return this.busy.then(() => (this.busyEpoch === this.epoch ? undefined : this.refresh()));
    this.busyEpoch = this.epoch;
    const run = (async () => {
      try {
        await this.check();
      } catch {
        if (this.view !== null && this.host.stage() === 'waiting') this.show({ ...this.view, checking: false, offline: true });
      } finally {
        this.busy = null;
        this.schedule();
      }
    })();
    this.busy = run;
    return run;
  }

  private async check(): Promise<void> {
    if (this.closed) return;
    const epoch = this.epoch;
    const waiting = this.host.stage() === 'waiting';
    if (waiting && this.view !== null) this.show({ ...this.view, checking: true });
    const c = await this.bg.check();
    if (this.closed || epoch !== this.epoch) return;
    const stage = this.host.stage();
    if (c.kind === 'offline') {
      if (stage === 'waiting' && this.view !== null) this.show({ ...this.view, checking: false, offline: true });
      return;
    }
    if (c.kind === 'none' || c.kind === 'unsupported') {
      this.host.otherTool(null);
      if (stage === 'waiting') {
        this.view = null;
        this.bg.clearNote();
        this.host.ended('gone');
      }
      return;
    }
    const st = c.status;
    if (st.tool !== this.host.tool) {
      this.host.otherTool(st.state === 'expired' ? null : st.tool);
      if (stage === 'waiting') {
        this.view = null;
        this.bg.clearNote();
        this.host.ended('gone');
      }
      return;
    }
    this.host.otherTool(null);
    if (stage === 'other') return;
    if (st.state === 'expired') {
      this.view = null;
      await this.bg.done(st.jobId);
      this.host.ended('expired', st.refundedAll);
      return;
    }
    const base: BackgroundView = {
      phase: st.state === 'canceling' ? 'canceling' : 'waiting',
      jobId: st.jobId,
      recipes: st.recipes,
      startedAt: st.startedAt,
      offline: false,
      notYet: waiting && st.state !== 'ready',
      checking: false,
      otherTool: null,
    };
    if (st.state !== 'ready') {
      this.show(base);
      return;
    }
    this.show({ ...base, phase: 'collecting', notYet: false, checking: true });
    const items = st.jobId === null ? null : await this.bg.collect(st.jobId);
    if (this.closed || epoch !== this.epoch) return;
    if (items === null) {
      this.show({ ...base, phase: 'waiting', offline: true, notYet: false });
      return;
    }
    const collected = TidyBatchResults.collect(items, (id) => this.host.getRecipe(id), st.level);
    this.view = null;
    this.bg.clearNote();
    this.host.ready(collected, st);
  }

  /** Starts [tool]'s job. 'instant' = run the instant way instead. */
  async start(requests: readonly TidyJobRequest[], meta: { level?: string; replace?: boolean }): Promise<BackgroundStart> {
    const recipes = TidyJobRequests.recipes(requests);
    this.epoch++;
    this.show({ phase: 'sending', jobId: null, recipes, startedAt: null, offline: false, notYet: false, checking: false, otherTool: null });
    const r = await this.bg.start(this.host.tool, requests, meta);
    if (r.kind === 'started') {
      this.show({ ...BackgroundViews.waiting(r.status.jobId, r.status.recipes || recipes, r.status.startedAt ?? this.bg.clock()) });
      this.schedule();
    } else {
      this.view = null;
      if (r.kind === 'refused' && r.status !== null && r.status.tool !== null && r.status.tool !== this.host.tool) this.host.otherTool(r.status.tool);
    }
    return r;
  }

  /** "Cancel this tidy": the server stops it; what finished is still collected. */
  async cancel(): Promise<void> {
    const v = this.view;
    if (v === null || v.jobId === null) return;
    this.epoch++;
    this.show({ ...v, phase: 'canceling', checking: true });
    const c = await this.bg.cancel(v.jobId);
    if (c.kind === 'offline') {
      this.show({ ...v, offline: true, checking: false });
      return;
    }
    await this.refresh();
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
