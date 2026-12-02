// Port of coquina_flutter lib/services/ai/ai_callable.dart and functions_ai_gateway.dart (Kotlin core/ai/AiCallable.kt,
// FunctionsAiGateway.kt): AiGateway over the Cloud Functions callables `aiRequest` and `getQuota`. The server counts
// every help; this class only maps answers and failures to AiResult with words a person can read. Signed out it answers
// signInMessage without touching the network, so callers can fall back to the offline rules.
//
// As in Dart, the backstop timeout cannot cancel the call: a late answer is ignored. The callable's own deadline is 190 s
// (Todd 2026-12-01: was 60 s, under the server's 180 s, so slow answers were charged and lost). Every ask sends a
// requestId, the same one on its own retries, so a server from then on never charges a repeat twice.
import { newId } from '../grocery/merger';
import { ActionCosts, AiResults, aiQuota, type AiGateway, type AiKind, type AiQuota, type AiResult, type EntitlementSource } from '../cloud/cloudContracts';
import { kotlinIsBlank, kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import { kotlinDoubleToInt } from '../kotlin/numbers';
import { LocalDate } from '../kotlin/time';

/** Kotlin `fun interface AiCallable`: call a callable by name. Implementations throw AiCallException. */
export type AiCallable = (name: string, data: Record<string, unknown> | null, timeoutSeconds: number) => Promise<unknown>;

/** Why a callable failed, reduced to what callers need to choose a friendly message. */
export type AiCallError =
  | 'UNAUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'RESOURCE_EXHAUSTED'
  | 'INVALID_ARGUMENT'
  | 'UNAVAILABLE'
  /** The callable does not exist on the server yet (NOT_FOUND / UNIMPLEMENTED). */
  | 'NOT_DEPLOYED'
  | 'TIMEOUT'
  | 'OTHER'
  /** 1.0.12 server: the answer failed the server's own check (`unavailable` + details.reason "refused"). */
  | 'REFUSED'
  /** 1.0.12 server: the model itself did not answer (`unavailable` + details.reason "model"). */
  | 'MODEL_DOWN';

/** Never carries a token or server text that could hold one; error is all callers read. */
export class AiCallException extends Error {
  constructor(readonly error: AiCallError) {
    super(error);
    this.name = 'AiCallException';
  }
}

/** The mapping half of FirebaseAiCallable, for an app callable over any Functions SDK. */
export const AiCallErrors = {
  /** A 1.0.12 server says why an `unavailable` happened; older servers (and real network trouble) send no details. */
  withDetails(error: AiCallError, details: unknown): AiCallError {
    if (error !== 'UNAVAILABLE' || details === null || typeof details !== 'object') return error;
    switch ((details as Record<string, unknown>)['reason']) {
      case 'refused':
        return 'REFUSED';
      case 'model':
        return 'MODEL_DOWN';
      default:
        return error;
    }
  },

  /** A Functions error code ("permission-denied", or "functions/permission-denied" as React Native Firebase gives it). */
  mapCode(code: string): AiCallError {
    switch (code.replace(/^functions\//, '')) {
      case 'unauthenticated':
        return 'UNAUTHENTICATED';
      case 'permission-denied':
        return 'PERMISSION_DENIED';
      case 'resource-exhausted':
        return 'RESOURCE_EXHAUSTED';
      case 'invalid-argument':
        return 'INVALID_ARGUMENT';
      case 'not-found':
      case 'unimplemented':
        return 'NOT_DEPLOYED';
      case 'deadline-exceeded':
        return 'TIMEOUT';
      case 'unavailable':
      case 'cancelled':
      case 'internal':
        return 'UNAVAILABLE';
      default:
        return 'OTHER';
    }
  },
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 1.0.13: whatever the app's AI gateway is, it can say that the Cloud Functions are not deployed yet. */
export interface AiServerStatus extends AiGateway {
  readonly serverMissing: boolean;
}

/** 0.2.11's kinds: a server from before them refuses the kind (Todd's 1.0.21: adapt too). */
const NEW_KINDS: ReadonlySet<AiKind> = new Set<AiKind>(['ORGANIZE', 'TIDY', 'TIDY_BATCH', 'SCAN', 'LEARN_FORMAT', 'ADAPT', 'ADAPT_SAVE', 'STANDARDIZE', 'FILE_COLLECTIONS', 'COMPARE', 'LABEL']);

export class FunctionsAiGateway implements AiServerStatus {
  static readonly aiRequest = 'aiRequest';
  static readonly getQuota = 'getQuota';
  /** How long the app waits for `aiRequest`: past the server's 180 s function timeout, so an answer is never lost. */
  static readonly askTimeoutSeconds = 190;
  /** Backstop a few seconds past the callable's own deadline. */
  static readonly askGuardMillis = (FunctionsAiGateway.askTimeoutSeconds + 5) * 1000;
  static readonly quotaTimeoutSeconds = 10;
  /** 1.0.12: a passing blip (no network for a moment) is tried again after these waits. Todd 2026-12-01: "model down"
   * is no longer retried here: the server has already tried the model three times by then. */
  static readonly appRetryDelays: readonly number[] = [2000, 6000];

  static readonly signInMessage = 'Sign in to use advanced features.';
  static readonly offlineMessage = "Can't reach advanced features right now. Check your connection and try again.";
  /** 1.0.13 (App Store 2.3.10): names the store this phone has ("Google Play" / "the App Store"). */
  static verifyMessage(store = 'Google Play'): string {
    return `Advanced features couldn't check this copy of Coquina. Update the app from ${store} and try again.`;
  }
  static readonly timeoutMessage = 'Advanced features took too long this time. Try again in a minute.';
  static readonly refusedMessage = "Advanced features couldn't do this one safely, so nothing changed and no use was counted.";
  static readonly modelDownMessage =
    "Advanced features aren't answering right now (it's on our side, not your connection). Try again in a few minutes. No use was counted.";
  static readonly workingMessage = 'Working on it. This can take a minute or two.';
  static readonly genericMessage = "Advanced features didn't work this time. Try again in a minute.";
  static readonly notReadyMessage = "Advanced features are still being switched on. Simplify uses Coquina's built-in kitchen rules for now.";
  static readonly notOnYetMessage = "This isn't switched on yet. Nothing was changed and no advanced feature use was counted.";
  static readonly limitFallbackMessage = "You've used this month's advanced feature uses. They come back on the 1st.";
  static readonly outOfActionsMessage = 'Advanced features need actions. See an example or get a pack in Settings > Advanced features.';
  /** 2026-12-02: the server's words (functions/lib/starter.js NOT_COVERED_MESSAGE) for a feature the free starter actions
   * don't cover. */
  static readonly starterNotCoveredMessage = "Your free starter actions don't cover this feature. Get a pack in Settings > Advanced features.";
  /** 2026-12-02: this month's starter pool is used up (getQuota starterPausedUntil); the server says the date itself. */
  static readonly starterRestingMessage =
    "Free starter actions are resting until next month: this month's free allowance is used up. Packs work as usual: Settings > Advanced features.";
  static readonly notAllowedMessage = 'Advanced features are off until you allow them. Nothing was sent.';

  private missing = false;

  constructor(
    private readonly callable: AiCallable,
    private readonly signedIn: () => boolean,
    /**
     * bulk: Todd's change (2026-12-01, "if someone is trying to run a tidy everything, let them"): Tidy everything's own
     * gateway sends `bulk: 'everything'` with every request and quota read. A server from then on lets a family
     * account's Tidy kinds skip the daily cap and the month count (spend ceiling still applies); others ignore it.
     */
    private readonly o: { retryDelays?: readonly number[]; store?: string; bulk?: 'everything'; newRequestId?: () => string } = {},
  ) {}

  /** True after a callable answered NOT_FOUND / UNIMPLEMENTED. Cleared by the next success. */
  get serverMissing(): boolean {
    return this.missing;
  }

  async ask(kind: AiKind, payload: string): Promise<AiResult> {
    const requestId = (this.o.newRequestId ?? newId)();
    let r = await this.askOnce(kind, payload, requestId);
    for (const wait of this.o.retryDelays ?? []) {
      if (!(r.kind === 'Error' && r.message === FunctionsAiGateway.offlineMessage)) break;
      await sleep(wait);
      if (!this.isSignedIn()) break;
      r = await this.askOnce(kind, payload, requestId);
    }
    return r;
  }

  private async askOnce(kind: AiKind, payload: string, requestId: string): Promise<AiResult> {
    if (!this.isSignedIn()) return AiResults.error(FunctionsAiGateway.signInMessage);
    try {
      const data: Record<string, unknown> = { kind: FunctionsAiGateway.serverKind(kind), payload, requestId };
      if (this.o.bulk !== undefined) data['bulk'] = this.o.bulk;
      const call = this.callable(FunctionsAiGateway.aiRequest, data, FunctionsAiGateway.askTimeoutSeconds);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const guard = new Promise<typeof TIMED_OUT>((res) => {
        timer = setTimeout(() => res(TIMED_OUT), FunctionsAiGateway.askGuardMillis);
      });
      let answer: unknown;
      try {
        answer = await Promise.race([call, guard]);
      } finally {
        clearTimeout(timer);
      }
      if (answer === TIMED_OUT) {
        call.catch(() => {});
        return AiResults.error(FunctionsAiGateway.timeoutMessage);
      }
      const result = AiResponses.toResult(answer);
      this.missing = false;
      return result;
    } catch (e) {
      if (e instanceof AiCallException) {
        if (e.error === 'NOT_DEPLOYED') this.missing = true;
        // An older server answers a kind it doesn't know with INVALID_ARGUMENT.
        if (NEW_KINDS.has(kind) && (e.error === 'INVALID_ARGUMENT' || e.error === 'NOT_DEPLOYED')) return AiResults.error(FunctionsAiGateway.notOnYetMessage);
        return AiResponses.fromError(e.error, this.o.store);
      }
      return AiResults.error(FunctionsAiGateway.genericMessage);
    }
  }

  async remaining(): Promise<AiQuota | null> {
    if (!this.isSignedIn()) return null;
    try {
      const ask = this.o.bulk !== undefined ? { bulk: this.o.bulk } : null;
      const q = AiResponses.toQuota(await this.callable(FunctionsAiGateway.getQuota, ask, FunctionsAiGateway.quotaTimeoutSeconds));
      this.missing = false;
      return q;
    } catch (e) {
      if (e instanceof AiCallException && e.error === 'NOT_DEPLOYED') this.missing = true;
      return null;
    }
  }

  private isSignedIn(): boolean {
    try {
      return this.signedIn();
    } catch {
      return false;
    }
  }

  /** App kinds onto the server's kinds (functions/config.js AI_KINDS). */
  static serverKind(kind: AiKind): string {
    switch (kind) {
      case 'CLEAN_UP':
        return 'cleanup';
      case 'SIMPLIFY':
        return 'simplify';
      case 'SUGGEST_TAGS':
        return 'tags';
      case 'SUBSTITUTE':
        return 'substitute';
      case 'FILL_WEEK':
        return 'mealplan';
      case 'MEAL_TRAIN_IDEAS':
        return 'mealtrain';
      case 'ASK':
        return 'ask';
      case 'ORGANIZE':
        return 'organize';
      case 'TIDY':
        return 'tidy';
      case 'TIDY_BATCH':
        return 'tidybatch';
      case 'SCAN':
        return 'scan';
      case 'LEARN_FORMAT':
        return 'learnformat';
      case 'ADAPT':
        return 'adapt';
      case 'ADAPT_SAVE':
        return 'adaptsave';
      case 'STANDARDIZE':
        return 'standardize';
      case 'FILE_COLLECTIONS':
        return 'filecollections';
      case 'COMPARE':
        return 'compare';
      case 'LABEL':
        return 'label';
    }
  }
}

const TIMED_OUT = Symbol('timedOut');

/** Kotlin `(v as? Number)?.toInt()`. */
const int = (v: unknown): number | null => (typeof v === 'number' ? (Number.isInteger(v) ? v | 0 : kotlinDoubleToInt(v)) : null);

function parseDate(v: unknown): LocalDate | null {
  if (typeof v !== 'string') return null;
  try {
    return LocalDate.parse(v);
  } catch {
    return null;
  }
}

/** Pure mapping of callable answers to domain types. */
export const AiResponses = {
  toResult(data: unknown): AiResult {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return AiResults.error(FunctionsAiGateway.genericMessage);
    const d = data as Record<string, unknown>;
    const m = d['message'];
    const message = typeof m === 'string' && !kotlinIsBlank(m) ? m : null;
    switch (d['ok']) {
      case true: {
        const text = d['text'];
        if (typeof text !== 'string') return AiResults.error(FunctionsAiGateway.genericMessage);
        return AiResults.ok(text, int(d['remaining']), {
          counted: d['counted'] !== false,
          givenBack: Math.max(int(d['givenBack']) ?? 0, 0),
          ...(typeof d['brand'] === 'string' ? { brand: d['brand'].trim() } : {}),
          ...(typeof d['category'] === 'string' ? { category: d['category'].trim() } : {}),
        });
      }
      case false:
        switch (d['reason']) {
          case 'limit':
          case 'global':
            return AiResults.limitReached(message ?? FunctionsAiGateway.limitFallbackMessage, parseDate(d['resetsOn']));
          // The daily cap clears tomorrow; the server's resetsOn is the MONTHLY reset, so it is not passed on.
          case 'daily':
            return AiResults.limitReached(message ?? FunctionsAiGateway.limitFallbackMessage, null);
          // 2026-12-02: with the actions the server says are left (Adapt can cost 2 with 1 left: not "none left").
          case 'balance':
            return AiResults.limitReached(message ?? FunctionsAiGateway.outOfActionsMessage, null, true, int(d['balance']));
          default: {
            const reason = d['reason'];
            const why = d['why'];
            return AiResults.error(message ?? FunctionsAiGateway.genericMessage, {
              reason: typeof reason === 'string' && reason !== '' ? reason : null,
              detail: typeof why === 'string' && !kotlinIsBlank(why) ? kotlinTrim(why) : null,
            });
          }
        }
      default:
        return AiResults.error(FunctionsAiGateway.genericMessage);
    }
  },

  fromError(error: AiCallError, store?: string): AiResult {
    switch (error) {
      case 'UNAUTHENTICATED':
        return AiResults.error(FunctionsAiGateway.signInMessage);
      case 'PERMISSION_DENIED':
        return AiResults.error(FunctionsAiGateway.verifyMessage(store));
      case 'RESOURCE_EXHAUSTED':
        return AiResults.limitReached(FunctionsAiGateway.limitFallbackMessage, null);
      case 'UNAVAILABLE':
        return AiResults.error(FunctionsAiGateway.offlineMessage);
      case 'TIMEOUT':
        return AiResults.error(FunctionsAiGateway.timeoutMessage);
      case 'REFUSED':
        return AiResults.error(FunctionsAiGateway.refusedMessage);
      case 'MODEL_DOWN':
        return AiResults.error(FunctionsAiGateway.modelDownMessage);
      case 'NOT_DEPLOYED':
        return AiResults.error(FunctionsAiGateway.notReadyMessage);
      case 'INVALID_ARGUMENT':
      case 'OTHER':
        return AiResults.error(FunctionsAiGateway.genericMessage);
    }
  },

  toQuota(data: unknown): AiQuota | null {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    const d = data as Record<string, unknown>;
    const used = int(d['used']);
    if (used === null) return null;
    const limit = int(d['limit']);
    if (limit === null) return null;
    const plus = d['plus'] === true;
    const usedToday = d['usedToday'];
    const dailyLimit = d['dailyLimit'];
    return aiQuota(used, limit, parseDate(d['resetsOn']), plus, {
      plusSource: AiResponses.plusSource(d['source'], plus),
      // Both or neither: one without the other can't be shown sensibly.
      usedToday: typeof dailyLimit === 'number' ? int(usedToday) : null,
      dailyLimit: typeof usedToday === 'number' ? int(dailyLimit) : null,
      // 1.0.13 server (action ledger); an older server sends no balance.
      balance: d['ledger'] === true ? (int(d['balance']) ?? 0) : null,
      // 2026-12-02: the one-time starter (a server from before it sends neither).
      starterBalance: d['ledger'] === true ? int(d['starterBalance']) : null,
      starterKinds: Array.isArray(d['starterKinds']) ? (d['starterKinds'] as unknown[]).filter((k): k is string => typeof k === 'string') : null,
      starterPausedUntil: typeof d['starterPausedUntil'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d['starterPausedUntil']) ? d['starterPausedUntil'] : null,
      // AI economics review (2026-12-02): what each feature costs now; an older server sends none.
      costs: ActionCosts.fromWire(d['costs']),
    });
  },

  /** getQuota's `source`: "family" | "play" | null. Unknown or missing while Plus = null (source not known). */
  plusSource(value: unknown, plus: boolean): EntitlementSource | null {
    switch (typeof value === 'string' ? kotlinLowercase(value) : null) {
      case 'family':
        return 'FAMILY';
      case 'play':
        return 'PLAY';
      default:
        return plus ? null : 'NONE';
    }
  },
};
