// Port of coquina_flutter lib/services/tidy/tidy_ai.dart (Kotlin core/tidy/TidyAi.kt): runs the `organize`, `tidy`
// (and 1.0.38 `tidybatch`) and `simplify` AI kinds over many recipes and checks every answer. Never retries by itself
// and never makes a result up.
//
// As in Dart (PORTING.md "Kotlin bugs mirrored for now"): a throw while checking one answer counts that answer as
// refused (the help was spent, the recipe skipped as not safe) and the run goes on; a throw from the gateway itself
// stops the run with genericMessage, keeping what came so far.
import { ActionCosts, AiQuotas, type AiGateway, type AiKind, type AiQuota, type AiResult } from '../cloud/cloudContracts';
import type { Recipe } from '../model/models';
import type { Step } from '../model/units';
import { StepLinker } from '../parse/parsing';
import { CleanUpLogic, type CleanedText } from '../tidy/cleanUp';
import { AiAnswers, AiJson, OrganizeLogic, type AiAnswer, type OrganizeSuggestion } from '../tidy/organize';
import { TidyFilters } from '../tidy/tidyFilters';
import { AiBackedRecipeAi } from './aiBackedRecipeAi';
import { FunctionsAiGateway, type AiServerStatus } from './functionsAiGateway';

/** Can AI run right now, and what will it cost? Asked BEFORE anything is sent. */
export type AiReadiness = { readonly kind: 'SignedOut' } | { readonly kind: 'Offline' } | { readonly kind: 'NotOnYet' } | { readonly kind: 'Ready'; readonly quota: AiQuota };

/** Uses that can actually be spent now (the month's and today's, whichever is less). */
export function usesLeft(quota: AiQuota): number {
  const today = AiQuotas.remainingToday(quota);
  const month = AiQuotas.remaining(quota);
  return today === null || month < today ? month : today;
}

/** One AI run. results = what came back checked; skipped = [title, why] left as they were; stopped = why the run ended
 * early, or null when it got to the end; used = answers that came, or the server's own count when more. */
export interface AiRun<T> {
  readonly results: readonly (readonly [Recipe, T])[];
  readonly skipped: readonly (readonly [string, string])[];
  readonly used: number;
  readonly stopped: string | null;
}

export interface RunHooks<T> {
  /** Asked between uses: false = stop there and hand back what came so far. */
  keepGoing?: () => boolean;
  onProgress?: (done: number, total: number) => void;
  /** After each answer, what came so far (Tidy up saves it, so a killed app keeps the paid-for answers). */
  onStep?: (soFar: AiRun<T>) => void;
}

type Check<T> = (batch: readonly Recipe[], text: string) => AiAnswer<(readonly [Recipe, T])[]>;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const chunked = (xs: readonly Recipe[], size: number): Recipe[][] => {
  const out: Recipe[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
};
const norm = (s: readonly Step[]): string => s.map((it) => it.text.toLowerCase().replace(/[^a-z0-9]+/g, '')).join('|');

export class TidyAi {
  static readonly cleanUpBatch = 6;
  /** Payload room per batch (the server takes 20,000 characters; one recipe alone may be up to 12,000). */
  private static readonly batchPayloadChars = 18000;
  /** The app's waits when really offline: about two minutes of trying while the app is open. */
  static readonly appOfflineWaits: readonly number[] = [5000, 10000, 15000, 20000, 30000, 30000, 30000];

  // Todd 2026-12-02: not "1 advanced feature use": an Organize request costs a pack buyer 3 actions.
  static readonly mayCount = 'The last one may still count.';
  static readonly stopped = 'You stopped it here.';
  static readonly tooLong = 'too long for advanced features';
  static readonly nothingToTidy = 'no ingredients or steps';
  static readonly notAnswered = "Advanced features couldn't do this one, so it's unchanged";
  static readonly notSafe = "the rewrite changed something it shouldn't, so it's unchanged";
  static readonly keepsFailing = "Advanced features aren't giving answers we can trust right now, so it stopped. Try again later.";
  private static readonly maxRefused = 2;

  private batchUnsupported = false;

  constructor(
    private readonly gateway: AiGateway,
    private readonly signedIn: () => boolean,
    private readonly o: { offlineWaits?: readonly number[]; batchCleanUp?: boolean } = {},
  ) {}

  /** Recipes per call a Clean up run sends now (for the progress line). */
  get cleanUpPerCall(): number {
    return this.o.batchCleanUp === true && !this.batchUnsupported ? TidyAi.cleanUpBatch : 1;
  }

  static canCleanUp(recipe: Recipe): boolean {
    return CleanUpLogic.hasText(recipe) && !CleanUpLogic.tooLong(recipe);
  }

  async readiness(): Promise<AiReadiness> {
    if (!this.signedIn()) return { kind: 'SignedOut' };
    const quota = await this.gateway.remaining();
    if (quota !== null) return { kind: 'Ready', quota };
    if ((this.gateway as Partial<AiServerStatus>).serverMissing === true) return { kind: 'NotOnYet' };
    return { kind: 'Offline' };
  }

  organize(recipes: readonly Recipe[], hooks: RunHooks<OrganizeSuggestion> = {}): Promise<AiRun<OrganizeSuggestion>> {
    return this.run<OrganizeSuggestion>(chunked(recipes, OrganizeLogic.batch), 'ORGANIZE', OrganizeLogic.payload, hooks, (batch, text) => TidyAi.checkOrganize(batch, text));
  }

  /** One Organize answer for [batch] (in the order sent), checked: also what a background tidy's answers go through. */
  static checkOrganize(batch: readonly Recipe[], text: string): AiAnswer<(readonly [Recipe, OrganizeSuggestion])[]> {
    const a = OrganizeLogic.parse(batch, TidyFilters.scrubOrganizeAnswer(batch, text)); // Todd's change (1.0.25)
    if (a.kind !== 'ok') return a;
    const out: (readonly [Recipe, OrganizeSuggestion])[] = [];
    for (let i = 0; i < batch.length && i < a.value.length; i++) out.push([batch[i]!, a.value[i]!]);
    return AiAnswers.ok(out);
  }

  /** Recipes with nothing to tidy or too long for one use are skipped before a use is spent on them. */
  async cleanUp(recipes: readonly Recipe[], hooks: RunHooks<CleanedText> = {}): Promise<AiRun<CleanedText>> {
    const fits = recipes.filter((r) => TidyAi.canCleanUp(r));
    const left = recipes.filter((r) => !TidyAi.canCleanUp(r));
    const leftSkipped = left.map((r) => [r.title, CleanUpLogic.hasText(r) ? TidyAi.tooLong : TidyAi.nothingToTidy] as const);
    if (this.o.batchCleanUp === true && !this.batchUnsupported && fits.length > 0) {
      const batched = await this.cleanUpBatched(fits, hooks);
      const oldServer = batched.stopped === FunctionsAiGateway.notOnYetMessage && batched.used === 0 && batched.results.length === 0;
      if (!oldServer) return { ...batched, skipped: [...leftSkipped, ...batched.skipped] };
      this.batchUnsupported = true; // a server from before 1.0.38: one at a time from here on
    }
    const run = await this.run<CleanedText>(
      fits.map((r) => [r]),
      'TIDY',
      (b) => CleanUpLogic.payload(b[0]!),
      hooks,
      (batch, text) => {
        const recipe = batch[0]!;
        const a = CleanUpLogic.parse(recipe, text);
        // Todd's change (1.0.25): format-only edits are put back (TidyFilters.dropTrivial).
        return a.kind === 'ok' ? AiAnswers.ok([[recipe, TidyFilters.dropTrivial(recipe, a.value)] as const]) : a;
      },
    );
    return { ...run, skipped: [...leftSkipped, ...run.skipped] };
  }

  /** Todd's change (1.0.38): batch Clean up. Each recipe in an answer is checked on its own, exactly as a single `tidy`
   * answer is; one refused or failing the phone's check is left as it was and listed in skipped. */
  private async cleanUpBatched(fits: readonly Recipe[], hooks: RunHooks<CleanedText>): Promise<AiRun<CleanedText>> {
    const inBatch: (readonly [string, string])[] = [];
    const onStep = hooks.onStep;
    const run = await this.run<CleanedText>(
      TidyAi.cleanUpBatches(fits),
      'TIDY_BATCH',
      CleanUpLogic.batchPayload,
      { ...hooks, onStep: onStep === undefined ? undefined : (soFar) => onStep({ ...soFar, skipped: [...soFar.skipped, ...inBatch] }) },
      (batch, text) => TidyAi.checkCleanUpBatch(batch, text, inBatch),
    );
    return { ...run, skipped: [...run.skipped, ...inBatch] };
  }

  /** Also what a background tidy's answers go through (tidyBatch.ts); there a recipe edited or deleted while it waited
   * keeps its place in [batch] as null and is left out. */
  static checkCleanUpBatch(batch: readonly (Recipe | null)[], text: string, skipped: (readonly [string, string])[]): AiAnswer<(readonly [Recipe, CleanedText])[]> {
    const obj = AiJson.parseObject(text);
    if (obj === null) return AiAnswers.refused('unreadable');
    if (AiJson.isStub(obj)) return AiAnswers.stub;
    // Read the entries with plain JSON.parse: AiJson keeps true/false/numbers as kotlinx literals, not booleans.
    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      return AiAnswers.refused('unreadable');
    }
    const list = decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded) ? (decoded as Record<string, unknown>)['recipes'] : undefined;
    if (!Array.isArray(list)) return AiAnswers.refused('unreadable');
    const byId = new Map<string, Record<string, unknown>>();
    for (const e of list) {
      if (e !== null && typeof e === 'object' && !Array.isArray(e) && typeof (e as Record<string, unknown>)['id'] === 'string') {
        const id = (e as Record<string, unknown>)['id'] as string;
        if (!byId.has(id)) byId.set(id, e as Record<string, unknown>);
      }
    }
    const ok: (readonly [Recipe, CleanedText])[] = [];
    for (let i = 0; i < batch.length; i++) {
      const recipe = batch[i];
      if (recipe === null || recipe === undefined) continue;
      const e = byId.get(`r${i}`);
      if (e === undefined || e['refused'] === true) {
        skipped.push([recipe.title, TidyAi.notAnswered]);
        continue;
      }
      let a: AiAnswer<CleanedText>;
      try {
        a = CleanUpLogic.parse(recipe, JSON.stringify({ title: e['title'], ingredients: e['ingredients'], steps: e['steps'], changes: e['changes'] }));
      } catch {
        a = AiAnswers.refused('number');
      }
      if (a.kind === 'ok') ok.push([recipe, TidyFilters.dropTrivial(recipe, a.value)]);
      else if (a.kind === 'stub') return AiAnswers.stub;
      else skipped.push([recipe.title, TidyAi.notSafe]);
    }
    return AiAnswers.ok(ok);
  }

  /** fits in batches of at most cleanUpBatch recipes and batchPayloadChars of payload, in order. */
  static cleanUpBatches(fits: readonly Recipe[]): Recipe[][] {
    const out: Recipe[][] = [];
    let current: Recipe[] = [];
    let chars = 0;
    for (const r of fits) {
      const n = CleanUpLogic.payload(r).length + 20;
      if (current.length > 0 && (current.length >= TidyAi.cleanUpBatch || chars + n > TidyAi.batchPayloadChars)) {
        out.push(current);
        current = [];
        chars = 0;
      }
      current.push(r);
      chars += n;
    }
    if (current.length > 0) out.push(current);
    return out;
  }

  /** Todd's change (1.0.39, "Tidy everything"): one Simplify pass over many recipes, one recipe per use. */
  simplify(recipes: readonly Recipe[], pass = 1, hooks: RunHooks<Step[]> = {}): Promise<AiRun<Step[]>> {
    return this.run<Step[]>(
      recipes.map((r) => [r]),
      'SIMPLIFY',
      (b) => TidyAi.simplifyPayload(b[0]!, pass),
      hooks,
      (batch, text) => TidyAi.checkSimplify(batch[0]!, text, pass),
    );
  }

  static simplifyPayload(recipe: Recipe, pass: number): string {
    const base = AiBackedRecipeAi.simplifyPayload(recipe);
    return pass <= 1 ? base : `${base.substring(0, base.length - 1)},"pass":${Math.min(Math.max(pass, 2), 3)}}`;
  }

  static checkSimplify(recipe: Recipe, text: string, pass: number): AiAnswer<(readonly [Recipe, Step[]])[]> {
    const obj = AiJson.parseObject(text);
    if (obj !== null && AiJson.isStub(obj)) return AiAnswers.stub;
    const steps = AiBackedRecipeAi.parseSteps(text);
    if (pass <= 1) {
      if (steps === null || !AiBackedRecipeAi.acceptableStepCount(recipe.steps.length, steps.length)) return AiAnswers.refused('steps');
      return AiAnswers.ok([[recipe, StepLinker.linkWithDetail(recipe.ingredients, steps)] as const]);
    }
    if (steps === null || !AiBackedRecipeAi.acceptableStepCount(recipe.steps.length, steps.length) || norm(steps) === norm(recipe.steps)) return AiAnswers.ok([]);
    return AiAnswers.ok([[recipe, StepLinker.linkWithDetail(recipe.ingredients, steps)] as const]);
  }

  /** What one answer cost: [price] (Organize: 3 actions, or 1 use on a family account), or for a batch Clean up one per
   *  recipe less what the server gave back (at least 1). */
  private static uses(kind: AiKind, batch: readonly Recipe[], givenBack: number, price: number): number {
    return kind === 'TIDY_BATCH' ? Math.min(Math.max(batch.length - givenBack, 1), batch.length) : price;
  }

  /** What one request of [kind] counts for the account in [q] (the server's price; Organize is not 1). */
  private static priceOf(kind: AiKind, q: AiQuota | null): number {
    return kind === 'ORGANIZE' ? ActionCosts.perGroup(q, 'organize') : 1;
  }

  private async run<T>(batches: readonly (readonly Recipe[])[], kind: AiKind, payload: (b: readonly Recipe[]) => string, hooks: RunHooks<T>, check: Check<T>): Promise<AiRun<T>> {
    const results: (readonly [Recipe, T])[] = [];
    const skipped: (readonly [string, string])[] = [];
    let used = 0;
    const stop = (message: string | null): AiRun<T> => ({ results: [...results], skipped: [...skipped], used, stopped: message });
    const keepGoing = hooks.keepGoing ?? (() => true);
    const onProgress = hooks.onProgress ?? (() => {});
    const step = (): void => {
      try {
        hooks.onStep?.(stop(null));
      } catch {
        // saving is a bonus; the run goes on
      }
    };
    // Anything thrown anywhere in the run (the quota read, a payload, a progress callback) stops it with the generic
    // message and keeps the results already gathered.
    try {
      let refusedInARow = 0;
      if (batches.length === 0) return stop(null);
      if (!this.signedIn()) return stop(FunctionsAiGateway.signInMessage);
      const before = await this.gateway.remaining();
      const usedBefore = before?.used ?? null;
      const price = TidyAi.priceOf(kind, before);
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i]!;
        if (!keepGoing()) return stop(TidyAi.stopped);
        onProgress(i, batches.length);
        let r: AiResult;
        try {
          r = await this.gateway.ask(kind, payload(batch));
          // 1.0.36: really offline (no answer, no quota either) = wait for the connection, then the same recipe again.
          for (const wait of this.o.offlineWaits ?? []) {
            if (!(r.kind === 'Error' && r.message === FunctionsAiGateway.offlineMessage)) break;
            if ((await this.gateway.remaining()) !== null) break; // the server answers: it was this recipe
            await sleep(wait);
            if (!keepGoing()) return stop(TidyAi.stopped);
            r = await this.gateway.ask(kind, payload(batch));
          }
        } catch {
          return stop(FunctionsAiGateway.genericMessage);
        }
        const refusedHere = (): AiRun<T> | null => {
          refusedInARow++;
          for (const it of batch) skipped.push([it.title, TidyAi.notAnswered]);
          return refusedInARow >= TidyAi.maxRefused ? stop(TidyAi.keepsFailing) : null;
        };
        if (r.kind === 'LimitReached') return stop(r.message);
        if (r.kind === 'Error') {
          if (r.message === FunctionsAiGateway.refusedMessage) {
            // 1.0.12 server: its own check refused this one (the use was given back): leave it and go on.
            const s = refusedHere();
            if (s !== null) return s;
          } else if (r.message === FunctionsAiGateway.notAllowedMessage || r.message === FunctionsAiGateway.modelDownMessage || r.message === FunctionsAiGateway.notOnYetMessage) {
            return stop(r.message);
          } else {
            const quota = await this.gateway.remaining();
            if (quota !== null && usedBefore !== null && quota.used - usedBefore > used) used = quota.used - usedBefore;
            // The server may still be working on it, or its answer was lost: its count is not final yet.
            if (r.message === FunctionsAiGateway.timeoutMessage) return stop(`${r.message} ${TidyAi.mayCount}`);
            // A refused answer looks the same as being offline; if the quota still answers, it was this recipe.
            const refused = r.message === FunctionsAiGateway.offlineMessage && quota !== null;
            if (!refused) return stop(quota === null && r.message === FunctionsAiGateway.offlineMessage ? `${r.message} ${TidyAi.mayCount}` : r.message);
            const s = refusedHere();
            if (s !== null) return s;
          }
        } else {
          let a: AiAnswer<(readonly [Recipe, T])[]>;
          try {
            a = check(batch, r.text);
          } catch {
            a = AiAnswers.refused('number');
          }
          if (a.kind === 'ok') {
            // 1.0.36: an answer that changed nothing is given back by the server (counted: false).
            if (r.counted) used += TidyAi.uses(kind, batch, r.givenBack, price);
            refusedInARow = 0;
            results.push(...a.value);
          } else if (a.kind === 'stub') {
            // The server counts its stand-in answer too, so the screen must not say it was free.
            used += TidyAi.uses(kind, batch, 0, price);
            return stop(FunctionsAiGateway.notOnYetMessage);
          } else {
            used += TidyAi.uses(kind, batch, r.givenBack, price);
            refusedInARow++;
            for (const it of batch) skipped.push([it.title, TidyAi.notSafe]);
            if (refusedInARow >= TidyAi.maxRefused) return stop(TidyAi.keepsFailing);
          }
        }
        step();
      }
      onProgress(batches.length, batches.length);
      return stop(null);
    } catch {
      return stop(FunctionsAiGateway.genericMessage);
    }
  }
}
