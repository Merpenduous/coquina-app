// Port of coquina_flutter lib/features/tidy/tidy_everything.dart (Todd's change 1.0.39, "Tidy everything"): one button
// that runs Clean up, Organize and (at the level picked) Simplify on every recipe a tool has not done yet (its synced
// flag, tidyMarks.ts: an edit does not make a recipe new again; "Redo recipes already tidied" includes them), with ONE
// review at the end. Nothing changes until the review is applied; every change goes into Tidy up's undo list (one entry
// per tool), and Undo here takes back all of them. The estimate (recipes and uses) shows before anything is sent.
//
// Order of the AI work: Clean up first, so Simplify reads the cleaned-up steps; then Organize; then Simplify, ONE pass
// per recipe at the strength picked (Todd, 2026-11-30: "can't you simply be more aggressive in the first pass?").
// Order of the writes: Organize, then Clean
// up, then Simplify (simplified steps only: the recipe's own steps are never replaced). Each write checks the recipe
// was not edited since it was sent, and Organize's check reads the title, which is why it goes before Clean up.
//
// The run belongs to the app (cloud.ts tidyRuns), like the single tools: leaving the screen does not stop it, each
// answer is saved, and a run cut short by a killed app comes back as its review.
import { FunctionsAiGateway } from '../ai/functionsAiGateway';
import { TidyAi, type AiReadiness, type AiRun } from '../ai/tidyAi';
import { AdvancedFeatures, type AdvancedFeature } from '../cloud/advancedFeature';
import type { AuthService } from '../cloud/cloudContracts';
import type { Closeable } from '../cooktogether/cookTogether';
import type { DataContainer } from '../data/dataContainer';
import type { UndoResult } from '../data/tidyRepository';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { copyRecipe, recipeEquals, recipeFromJson, recipeToJson, stepFromJson, stepToJson, type Recipe } from '../model/models';
import type { Step } from '../model/units';
import { AiTidyController, canRun, cleanedFromJson, cleanedToJson, organizeFromJson, organizeToJson, TidyDoneStore, TidyRunFile } from './aiTidyRun';
import { CleanUpLogic, type CleanedText } from './cleanUp';
import { OrganizeLogic, type OrganizeSuggestion } from './organize';
import { TidyFilters } from './tidyFilters';
import { tidyConfirmText, type TidyFlagTool } from './tidyMarks';
import { ACTION_COST_DEFAULTS, ActionCosts, AiQuotas } from '../cloud/cloudContracts';
import { usesLeft } from '../ai/tidyAi';
import { BackgroundLoop, TidyBatchWords, TidyJobRequests, backgroundActions, type BackgroundView, type TidyBackground, type TidyBatchCollected, type TidyBatchTool, type TidyJobStatus, type TidyWay } from './tidyBatch';
import type { BackgroundReady } from './aiTidyRun';

/**
 * The Simplify strengths, the same three as the recipe page's Simplify menu (Todd, 2026-11-30: "Simplify should match
 * the options when you are in the recipe itself"). Each is ONE answer from the original steps, so one use per recipe:
 * Aggressive and Ruthless are the server's "pass" 2 and 3 (functions/lib/aiKinds.js), sent once instead of stacked.
 */
export type SimplifyStrength = 'simplify' | 'aggressive' | 'ruthless';
export const SIMPLIFY_STRENGTHS: readonly { readonly strength: SimplifyStrength; readonly label: string; readonly note: string }[] = [
  { strength: 'simplify', label: 'Simplify', note: 'About half as many steps, in plainer words. Every amount, time and temperature stays.' },
  { strength: 'aggressive', label: 'Aggressive Simplify', note: 'Cuts harder: merges more steps and drops anything repeated or obvious.' },
  { strength: 'ruthless', label: 'Ruthless Simplify', note: 'Only the actions, for a cook who knows the basics: no how-tos, pan sizes or tips.' },
];
/** A saved setting (or an older run's 'light' / 'further') back to a strength; anything else = null. */
export const strengthOf = (saved: unknown): SimplifyStrength | null =>
  saved === 'simplify' || saved === 'aggressive' || saved === 'ruthless' ? saved : saved === 'light' ? 'simplify' : saved === 'further' ? 'ruthless' : null;
export const strengthLabel = (s: SimplifyStrength): string => SIMPLIFY_STRENGTHS.find((x) => x.strength === s)?.label ?? 'Simplify';
/** The server's "pass" for a strength: 1 is the ordinary Simplify. */
export const passFor = (s: SimplifyStrength): 1 | 2 | 3 => (s === 'aggressive' ? 2 : s === 'ruthless' ? 3 : 1);

/** Tidy everything's Simplify choice: Off or one of the strengths. */
export type SimplifyLevel = 'off' | SimplifyStrength;
export const SIMPLIFY_LEVELS: readonly { readonly level: SimplifyLevel; readonly label: string; readonly note: string }[] = [
  { level: 'off', label: 'Off', note: 'Leaves the steps as they are.' },
  ...SIMPLIFY_STRENGTHS.map((x) => ({ level: x.strength, label: x.label, note: `${x.note} 1 action per recipe.` })),
];

/** WAITING: Tidy in the background (2026-12-02, tidyBatch.ts), for TIDY_BATCH_MIN_RECIPES or more recipes. */
export type EverythingStage = 'PICK' | 'RUNNING' | 'WAITING' | 'REVIEW' | 'DONE';
export type EverythingPhase = 'cleanUp' | 'organize' | 'simplify';
export const PHASE_VERBS: Readonly<Record<EverythingPhase, string>> = { cleanUp: 'Cleaning up', organize: 'Organizing', simplify: 'Simplifying' };

export interface EvRow<T> {
  readonly recipe: Recipe;
  readonly value: T;
  readonly accepted: boolean;
}

/** detail_controller.dart: an old simplification with no fewer steps than the original (redone on its own screen). */
export const isStaleSimplification = (simplified: number, original: number): boolean => original >= 4 && simplified >= original;

/** What a run will take, before it starts. */
export interface EverythingPlan {
  readonly cleanUp: readonly Recipe[];
  readonly organize: readonly Recipe[];
  /** Recipes with no simplified steps yet. */
  readonly simplifyNew: readonly Recipe[];
  /** Aggressive and Ruthless only: recipes already simplified on their own screen, redone from their own steps. */
  readonly simplifyHave: readonly Recipe[];
  readonly level: SimplifyLevel;
}

export const EverythingPlans = {
  empty: (level: SimplifyLevel = 'simplify'): EverythingPlan => ({ cleanUp: [], organize: [], simplifyNew: [], simplifyHave: [], level }),
  recipes: (p: EverythingPlan): number => new Set([...p.cleanUp, ...p.organize, ...p.simplifyNew, ...p.simplifyHave].map((r) => r.id)).size,
  cleanUpUses: (p: EverythingPlan): number => p.cleanUp.filter((r) => TidyAi.canCleanUp(r)).length,
  /** Organize's part: [perGroup] for every started 20 recipes (ActionCosts.perGroup: the server's 3 actions, or 1 use on
   *  a family account). Todd 2026-12-02: it was counted as 1 per 20 while a pack buyer paid 3. */
  organizeUses: (p: EverythingPlan, perGroup: number = ACTION_COST_DEFAULTS.organize): number => perGroup * OrganizeLogic.usesFor(p.organize.length),
  simplifyUses: (p: EverythingPlan): number => (p.level === 'off' ? 0 : p.simplifyNew.length + p.simplifyHave.length),
  /** The most it can cost. Uses that change nothing are given back by the server, so it is often less. */
  uses: (p: EverythingPlan, perGroup: number = ACTION_COST_DEFAULTS.organize): number =>
    EverythingPlans.cleanUpUses(p) + EverythingPlans.organizeUses(p, perGroup) + EverythingPlans.simplifyUses(p),
};

/** What Apply wrote: recipes changed per tool, the ones edited meanwhile (left alone), and the undo entries. */
export interface EverythingApplied {
  readonly cleaned: number;
  readonly organized: number;
  readonly simplified: number;
  readonly stale: readonly string[];
  readonly batchIds: readonly string[];
}

export interface EverythingState {
  readonly stage: EverythingStage;
  readonly loaded: boolean;
  readonly level: SimplifyLevel;
  readonly plan: EverythingPlan;
  readonly readiness: AiReadiness | null;
  readonly phase: EverythingPhase;
  readonly progress: readonly [number, number];
  readonly stopping: boolean;
  readonly cleanRows: readonly EvRow<CleanedText>[];
  readonly organizeRows: readonly EvRow<OrganizeSuggestion>[];
  readonly simplifyRows: readonly EvRow<readonly Step[]>[];
  readonly skipped: readonly (readonly [string, string])[];
  readonly stopped: string | null;
  readonly used: number;
  readonly busy: boolean;
  readonly applied: EverythingApplied | null;
  readonly undone: UndoResult | null;
  readonly error: string | null;
  /** "Redo recipes already tidied" (Todd, 2026-12-01): off by default, never remembered. */
  readonly redo: boolean;
  /** How many more recipes the run would take with Redo on (the ones already tidied). */
  readonly redoExtra: number;
  /** Tidy in the background: the waiting screen's view (stage WAITING), else null. */
  readonly background: BackgroundView | null;
  /** The review came from a background tidy (its ready note), else null. */
  readonly ready: BackgroundReady | null;
  /** Another tool's background tidy is on in this box, else null. */
  readonly otherTool: TidyBatchTool | null;
  /** A one-off note on the first screen (a background tidy that couldn't start, or was cleared), else null. */
  readonly notice: { readonly title: string | null; readonly text: string } | null;
}

const initialState = (o: Partial<EverythingState> = {}): EverythingState => ({
  stage: 'PICK',
  loaded: false,
  level: 'simplify',
  plan: EverythingPlans.empty(),
  readiness: null,
  phase: 'cleanUp',
  progress: [0, 0],
  stopping: false,
  cleanRows: [],
  organizeRows: [],
  simplifyRows: [],
  skipped: [],
  stopped: null,
  used: 0,
  busy: false,
  applied: null,
  undone: null,
  error: null,
  redo: false,
  redoExtra: 0,
  background: null,
  ready: null,
  otherTool: null,
  notice: null,
  ...o,
});

export const EverythingStates = {
  hasRows: (s: EverythingState): boolean => s.cleanRows.length > 0 || s.organizeRows.length > 0 || s.simplifyRows.length > 0,
  accepted: (s: EverythingState): number =>
    s.cleanRows.filter((r) => r.accepted).length + s.organizeRows.filter((r) => r.accepted).length + s.simplifyRows.filter((r) => r.accepted).length,
};

const byTitle = (a: Recipe, b: Recipe): number => {
  const x = a.title.toLowerCase();
  const y = b.title.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

export interface TidyEverythingDeps {
  readonly data: DataContainer;
  readonly tidyAi: TidyAi;
  /**
   * Signing in or out re-checks by itself, as the single tools do (aiTidyRun). Without it, a check made at app start
   * before sign-in was restored stayed "Sign in to use advanced features" for a signed-in person (Todd, 2026-11-30).
   */
  readonly auth?: AuthService;
  readonly runFile?: TidyRunFile;
  /** Shared with the Clean up and Organize screens: a recipe this run looked at is done for those tools too. */
  readonly cleanUpDone?: TidyDoneStore;
  readonly organizeDone?: TidyDoneStore;
  /** Simplify at each strength (a stronger one done also counts as the weaker ones done). furtherDone is Ruthless: it
   * kept its old name and file from when "Go further" ended on the ruthless pass. */
  readonly simplifyDone?: TidyDoneStore;
  readonly aggressiveDone?: TidyDoneStore;
  readonly furtherDone?: TidyDoneStore;
  /** A single Clean up or Organize run is going on (the two would send the same recipes twice). */
  readonly busyElsewhere?: () => boolean;
  /** Called after recipes were marked done (the single tools re-count their "new" numbers). */
  readonly onMarked?: () => void;
  readonly clock?: () => number;
  /** Tidy in the background (2026-12-02): this box's jobs. Without it every run is the instant way. */
  readonly background?: TidyBackground | null;
}

export class TidyEverythingController {
  static readonly interrupted = AiTidyController.interrupted;
  readonly runFile: TidyRunFile;
  readonly cleanUpDone: TidyDoneStore;
  readonly organizeDone: TidyDoneStore;
  readonly simplifyDone: TidyDoneStore;
  readonly aggressiveDone: TidyDoneStore;
  readonly furtherDone: TidyDoneStore;
  private readonly data: DataContainer;
  private readonly tidyAi: TidyAi;
  private readonly busyElsewhere: (() => boolean) | null;
  private readonly onMarked: (() => void) | null;
  private readonly clock: () => number;
  private readonly flow = new MutableStateFlow<EverythingState>(initialState());
  private closed = false;
  private userSub: Closeable | null = null;
  private checks = 0;
  private runStarted: number | null = null;
  /** Tidy in the background: null = instant only. */
  readonly loop: BackgroundLoop | null;

  // What the run has so far (also what is saved after each answer).
  private cleaned: (readonly [Recipe, CleanedText])[] = [];
  private organized: (readonly [Recipe, OrganizeSuggestion])[] = [];
  private readonly simplified = new Map<string, readonly [Recipe, readonly Step[]]>();
  private readonly skippedSoFar: (readonly [string, string])[] = [];
  private usedSoFar = 0;

  constructor(deps: TidyEverythingDeps) {
    this.data = deps.data;
    this.tidyAi = deps.tidyAi;
    this.runFile = deps.runFile ?? new TidyRunFile();
    // Without stores of its own (tests): the box's flags, if it has them.
    const marks = deps.data.tidyMarks;
    const store = (tool: TidyFlagTool, withTags: boolean): TidyDoneStore => new TidyDoneStore(null, null, withTags, { marks, tool, clock: deps.clock });
    this.cleanUpDone = deps.cleanUpDone ?? store('cleanup', false);
    this.organizeDone = deps.organizeDone ?? store('organize', true);
    this.simplifyDone = deps.simplifyDone ?? store('simplify', false);
    this.aggressiveDone = deps.aggressiveDone ?? store('simplify_aggressive', false);
    this.furtherDone = deps.furtherDone ?? store('simplify_further', false);
    this.busyElsewhere = deps.busyElsewhere ?? null;
    this.onMarked = deps.onMarked ?? null;
    this.clock = deps.clock ?? (() => Date.now());
    this.loop = deps.background ? new BackgroundLoop(deps.background, this.host()) : null;
    this.replan();
    this.restore();
    if (deps.auth !== undefined) {
      let uid = deps.auth.signedInUser.value?.uid ?? null;
      this.userSub = deps.auth.signedInUser.subscribe((u) => {
        if ((u?.uid ?? null) === uid) return;
        uid = u?.uid ?? null;
        this.check();
      });
    }
    this.check();
    // A background Tidy everything (started here, on another device, or before a reinstall) comes back.
    if (this.loop !== null && this.loop.bg.autoResume && this.flow.value.stage === 'PICK') void this.loop.resume();
  }

  /** Looks for this tool's background tidy now (a shared box calls it once its recipes are in). */
  resumeBackground(): Promise<void> {
    return this.loop !== null && this.flow.value.stage === 'PICK' ? this.loop.resume() : Promise.resolve();
  }

  get state(): StateFlow<EverythingState> {
    return this.flow;
  }

  private host() {
    return {
      tool: 'everything' as const,
      stage: (): 'pick' | 'waiting' | 'other' => {
        const st = this.flow.value.stage;
        return st === 'PICK' ? 'pick' : st === 'WAITING' ? 'waiting' : 'other';
      },
      show: (view: BackgroundView) => this.update((s) => ({ ...s, stage: 'WAITING', background: view, notice: null })),
      ready: (c: TidyBatchCollected, st: TidyJobStatus) => this.backgroundReady(c, st),
      ended: (why: 'expired' | 'gone', refunded = false) =>
        this.update((s) => ({ ...s, stage: 'PICK', background: null,
          notice: why === 'expired' ? { title: TidyBatchWords.expiredTitle, text: refunded ? TidyBatchWords.expired : TidyBatchWords.expiredOpened } : s.notice })),
      otherTool: (tool: TidyBatchTool | null) => this.update((s) => (s.otherTool === tool ? s : { ...s, otherTool: tool })),
      getRecipe: (id: string) => this.data.recipes.get(id),
    };
  }

  /** Which way this run goes (shown before it starts). */
  wayFor(plan: EverythingPlan = this.flow.value.plan): TidyWay {
    return this.loop === null ? 'instant' : this.loop.bg.wayFor(EverythingPlans.recipes(plan));
  }

  /** A background run sets everything aside up front: the shortfall when the person can't cover it (pack actions only). */
  backgroundShort(): { needed: number; left: number } | null {
    const s = this.flow.value;
    if (this.wayFor(s.plan) !== 'background') return null;
    const r = s.readiness;
    if (r === null || r.kind !== 'Ready' || AiQuotas.family(r.quota)) return null;
    const needed = this.backgroundActions(s.plan);
    const left = usesLeft(r.quota);
    return needed > left ? { needed, left } : null;
  }

  /** The actions a background run of [plan] sets aside (tidyBatch.ts backgroundActions). */
  backgroundActions(plan: EverythingPlan = this.flow.value.plan): number {
    const r = this.flow.value.readiness;
    const quota = r !== null && r.kind === 'Ready' ? r.quota : null;
    return backgroundActions(EverythingPlans.cleanUpUses(plan), plan.organize.length, EverythingPlans.simplifyUses(plan), ActionCosts.of(quota, 'organize'));
  }

  /** What Organize's requests of up to 20 recipes count for this account (ActionCosts.perGroup); the screens pass it to
   *  EverythingPlans.organizeUses / uses. */
  get organizePerGroup(): number {
    const r = this.flow.value.readiness;
    return ActionCosts.perGroup(r !== null && r.kind === 'Ready' ? r.quota : null, 'organize');
  }

  /** "Check now". */
  checkBackground(): Promise<void> {
    return this.loop === null ? Promise.resolve() : this.loop.refresh();
  }

  /** "Cancel this tidy". */
  cancelBackground(): Promise<void> {
    return this.loop === null ? Promise.resolve() : this.loop.cancel();
  }

  dismissNotice(): void {
    this.update((s) => ({ ...s, notice: null }));
  }

  /** Everything a background run sends: Clean up, Organize and Simplify at once. Simplify reads each recipe's own
   *  (original) steps, since the parts run together; the review applies them as the instant run's. */
  private async runBackground(plan: EverythingPlan): Promise<void> {
    const loop = this.loop!;
    this.update((s) => ({ ...s, stage: 'WAITING', notice: null, error: null }));
    const requests = [
      ...TidyJobRequests.cleanUp(this.fresh(plan.cleanUp)),
      ...TidyJobRequests.organize(this.fresh(plan.organize)),
      ...(plan.level === 'off' ? [] : TidyJobRequests.simplify(this.fresh([...plan.simplifyNew, ...plan.simplifyHave]), passFor(plan.level))),
    ];
    let r;
    try {
      r = await loop.start(requests, { level: plan.level });
    } catch {
      r = { kind: 'refused' as const, message: TidyBatchWords.couldNotStart, status: null };
    }
    if (r.kind === 'started') return;
    if (r.kind === 'instant') {
      this.update((s) => ({ ...s, stage: 'PICK', background: null }));
      return this.run(true, true);
    }
    const text = r.kind === 'notAllowed' ? FunctionsAiGateway.notAllowedMessage : r.message;
    this.update((s) => ({ ...s, stage: 'PICK', background: null, notice: { title: null, text } }));
    this.check();
  }

  private backgroundReady(c: TidyBatchCollected, st: TidyJobStatus): void {
    const level: SimplifyLevel = st.level === 'off' ? 'off' : strengthOf(st.level) ?? this.flow.value.level;
    this.cleaned = [...c.cleaned];
    this.organized = [...c.organized];
    this.simplified.clear();
    for (const [r, steps] of c.simplified) this.simplified.set(r.id, [r, steps]);
    this.skippedSoFar.length = 0;
    this.skippedSoFar.push(...c.skipped);
    this.usedSoFar = st.charged;
    // As the instant run marks each answer in: a recipe a tool answered is done for that tool.
    this.mark(this.cleanUpDone, c.cleaned.map((x) => x[0]));
    this.mark(this.organizeDone, c.organized.map((x) => x[0]));
    if (level !== 'off') this.markSimplified(level, c.simplified.map((x) => x[0]));
    const ready: BackgroundReady = { jobId: st.jobId, givenBack: st.givenBack, unit: st.unit, canceled: st.canceled };
    const stopped = c.stub ? FunctionsAiGateway.notOnYetMessage : null;
    this.save(level, true, st.charged, stopped, ready);
    this.update((s) => ({ ...s, level, background: null, ready }));
    this.toReview(this.cleaned, this.organized, [...this.simplified.values()], [...this.skippedSoFar], st.charged, stopped);
  }

  /** Recipes per Clean up call (6 when batched): the running screen counts recipes, not calls (Todd, 2026-12-01:
   * "why so few recipes?" when "Recipe 2 of 159" was call 2 of 159 for 951 recipes). */
  get cleanUpPerCall(): number {
    return this.tidyAi.cleanUpPerCall;
  }

  get runElapsed(): number {
    return this.runStarted === null ? 0 : this.clock() - this.runStarted;
  }

  private update(f: (s: EverythingState) => EverythingState): void {
    if (!this.closed) this.flow.value = f(this.flow.value);
  }

  /** Works out the plan for the box as it is now and the level picked. */
  replan(): void {
    const level = this.flow.value.level;
    const redo = this.flow.value.redo;
    let plan: EverythingPlan;
    let redoExtra = 0;
    try {
      const all = this.data.recipes.all();
      plan = this.planFor(all, level, redo);
      redoExtra = EverythingPlans.recipes(redo ? plan : this.planFor(all, level, true)) - EverythingPlans.recipes(redo ? this.planFor(all, level, false) : plan);
    } catch {
      plan = EverythingPlans.empty(level);
    }
    this.update((s) => ({ ...s, loaded: true, plan, redoExtra }));
  }

  /** "Redo recipes already tidied": off (the default), only recipes a tool has not done yet go in. */
  setRedo(on: boolean): void {
    if (this.flow.value.stage !== 'PICK' || this.flow.value.redo === on) return;
    this.update((s) => ({ ...s, redo: on }));
    this.replan();
  }

  /** The question to ask before this run (over TIDY_CONFIRM_OVER recipes), or null to go straight on. */
  confirmText(): string | null {
    const s = this.flow.value;
    const family = s.readiness !== null && s.readiness.kind === 'Ready' && AiQuotas.family(s.readiness.quota);
    // A background tidy always asks (it sets actions aside), and says it runs in the background.
    if (this.wayFor(s.plan) === 'background') return TidyBatchWords.confirm(EverythingPlans.recipes(s.plan), this.backgroundActions(s.plan), family);
    return tidyConfirmText(EverythingPlans.recipes(s.plan), EverythingPlans.uses(s.plan, this.organizePerGroup), family);
  }

  /** redo: every recipe, as if no tool had done any (the explicit "Redo recipes already tidied"). */
  planFor(all: readonly Recipe[], wanted: SimplifyLevel, redo = false): EverythingPlan {
    const notDone = (store: TidyDoneStore, xs: readonly Recipe[]): Recipe[] => (redo ? [...xs] : store.notDone(xs));
    // Todd's change (1.0.39): a feature switched off in Settings is left out of the run.
    let off: Set<AdvancedFeature>;
    try {
      off = AdvancedFeatures.parse(this.data.settings.advancedOff.value);
    } catch {
      off = new Set();
    }
    const level: SimplifyLevel = off.has('simplify') ? 'off' : wanted;
    const sorted = [...all].sort(byTitle);
    const clean = off.has('cleanUp') ? [] : notDone(this.cleanUpDone, sorted);
    const organize = off.has('organize') ? [] : notDone(this.organizeDone, sorted);
    const simplifyNew: Recipe[] = [];
    const simplifyHave: Recipe[] = [];
    if (level !== 'off') {
      const store = this.doneStore(level);
      for (const r of notDone(store, sorted)) {
        if (r.steps.length < 2) continue; // one step can't get any shorter
        const have = r.simplifiedSteps;
        const fresh = have !== null && have.length > 0 && !isStaleSimplification(have.length, r.steps.length);
        if (!fresh) simplifyNew.push(r);
        else if (level !== 'simplify') simplifyHave.push(r);
        // Simplify + already simplified on its own screen: nothing to do
      }
    }
    return { cleanUp: clean.filter((r) => TidyAi.canCleanUp(r)), organize, simplifyNew, simplifyHave, level };
  }

  private doneStore(s: SimplifyStrength): TidyDoneStore {
    return s === 'ruthless' ? this.furtherDone : s === 'aggressive' ? this.aggressiveDone : this.simplifyDone;
  }

  /** Marks Simplify done at this strength and every weaker one. */
  private markSimplified(s: SimplifyStrength, recipes: Iterable<Recipe>): void {
    const list = [...recipes];
    this.mark(this.simplifyDone, list);
    if (s !== 'simplify') this.mark(this.aggressiveDone, list);
    if (s === 'ruthless') this.mark(this.furtherDone, list);
  }

  setLevel(level: SimplifyLevel): void {
    if (this.flow.value.stage !== 'PICK' || this.flow.value.level === level) return;
    this.update((s) => ({ ...s, level }));
    this.replan();
  }

  check(): void {
    const n = ++this.checks;
    this.update((s) => ({ ...s, readiness: null }));
    void (async () => {
      let r: AiReadiness;
      try {
        r = await this.tidyAi.readiness();
      } catch {
        r = { kind: 'Offline' };
      }
      if (n === this.checks) this.update((s) => ({ ...s, readiness: r }));
    })();
  }

  get canStart(): boolean {
    const s = this.flow.value;
    return s.stage === 'PICK' && s.loaded && canRun(s.readiness, EverythingPlans.uses(s.plan, this.organizePerGroup)) && !(this.busyElsewhere?.() ?? false);
  }

  stopRun(): void {
    this.update((s) => ({ ...s, stopping: true }));
  }

  private readonly keepGoing = (): boolean => !this.flow.value.stopping;

  /** Starts the run; the promise ends with the review (a screen need not wait for it). A run over TIDY_CONFIRM_OVER
   * recipes needs confirmed (the person said yes to confirmText). */
  run(confirmed = false, instant = false): Promise<void> {
    if (!this.canStart || (!confirmed && this.confirmText() !== null)) return Promise.resolve();
    const plan = this.flow.value.plan;
    // Tidy in the background (2026-12-02): TIDY_BATCH_MIN_RECIPES or more recipes go to the server as one job.
    if (!instant && this.wayFor(plan) === 'background') return this.runBackground(plan);
    this.runStarted = this.clock();
    this.update((s) => ({
      ...s,
      stage: 'RUNNING',
      phase: 'cleanUp',
      progress: [0, 0],
      stopping: false,
      error: null,
      cleanRows: [],
      organizeRows: [],
      simplifyRows: [],
      skipped: [],
      stopped: null,
      used: 0,
    }));
    return this.go(plan);
  }

  private progressTo(phase: EverythingPhase, done: number, total: number): void {
    this.update((s) => ({ ...s, phase, progress: [done, total] }));
  }

  /** Read again: the review compares against what was sent. */
  private fresh(xs: readonly Recipe[]): Recipe[] {
    const out: Recipe[] = [];
    for (const r of xs) {
      const f = this.data.recipes.get(r.id);
      if (f !== null) out.push(f);
    }
    return out;
  }

  private async go(plan: EverythingPlan): Promise<void> {
    this.cleaned = [];
    this.organized = [];
    this.simplified.clear();
    this.skippedSoFar.length = 0;
    this.usedSoFar = 0;
    let stopped: string | null = null;
    try {
      const toClean = this.fresh(plan.cleanUp);
      if (toClean.length > 0) {
        const run: AiRun<CleanedText> = await this.tidyAi.cleanUp(toClean, {
          keepGoing: this.keepGoing,
          onProgress: (d, t) => this.progressTo('cleanUp', d, t),
          onStep: (soFar) => {
            this.cleaned = [...soFar.results];
            this.save(plan.level, false, this.usedSoFar + soFar.used);
            this.mark(this.cleanUpDone, soFar.results.map((r) => r[0]));
          },
        });
        this.cleaned = [...run.results];
        this.skippedSoFar.push(...run.skipped);
        this.usedSoFar += run.used;
        stopped = run.stopped;
      }
      const toOrganize = stopped === null ? this.fresh(plan.organize) : [];
      if (toOrganize.length > 0) {
        const run: AiRun<OrganizeSuggestion> = await this.tidyAi.organize(toOrganize, {
          keepGoing: this.keepGoing,
          onProgress: (d, t) => this.progressTo('organize', d, t),
          onStep: (soFar) => {
            this.organized = [...soFar.results];
            this.save(plan.level, false, this.usedSoFar + soFar.used);
            this.mark(this.organizeDone, soFar.results.map((r) => r[0]));
          },
        });
        this.organized = [...run.results];
        this.skippedSoFar.push(...run.skipped);
        this.usedSoFar += run.used;
        stopped = run.stopped;
      }
      if (stopped === null && plan.level !== 'off') stopped = await this.simplifyAll(plan);
    } catch {
      stopped = FunctionsAiGateway.genericMessage; // what came before is kept
    }
    this.save(plan.level, true, this.usedSoFar, stopped);
    this.toReview(this.cleaned, this.organized, [...this.simplified.values()], [...this.skippedSoFar], this.usedSoFar, stopped);
  }

  /** The cleaned-up version of r when this run cleaned it up, else r: what Simplify reads. */
  private base(r: Recipe): Recipe {
    for (const [seen, c] of this.cleaned) if (seen.id === r.id) return CleanUpLogic.apply(r, c);
    return r;
  }

  private async simplifyAll(plan: EverythingPlan): Promise<string | null> {
    if (plan.level === 'off') return null;
    const level = plan.level;
    const originals = new Map(this.fresh([...plan.simplifyNew, ...plan.simplifyHave]).map((r) => [r.id, r] as const));
    // One answer per recipe, from its own (cleaned-up) steps, at the strength picked: one use each.
    const sent = [...plan.simplifyNew, ...plan.simplifyHave].flatMap((r) => {
      const o = originals.get(r.id);
      return o === undefined ? [] : [this.base(o)];
    });
    let stopped: string | null = null;
    if (sent.length > 0) {
      const run = await this.tidyAi.simplify(sent, passFor(level), {
        keepGoing: this.keepGoing,
        onProgress: (d, t) => this.progressTo('simplify', d, t),
        onStep: (soFar) => {
          this.take(originals, soFar.results);
          this.save(plan.level, false, this.usedSoFar + soFar.used);
        },
      });
      this.take(originals, run.results);
      this.skippedSoFar.push(...run.skipped);
      this.usedSoFar += run.used;
      stopped = run.stopped;
    }
    this.markSimplified(level, originals.values());
    return stopped;
  }

  /** Simplify results are kept against the recipe as it was read (not the cleaned copy that was sent). */
  private take(originals: ReadonlyMap<string, Recipe>, results: readonly (readonly [Recipe, readonly Step[]])[]): void {
    for (const [sent, steps] of results) {
      const o = originals.get(sent.id);
      if (o !== undefined) this.simplified.set(o.id, [o, steps]);
    }
  }

  private mark(store: TidyDoneStore, recipes: Iterable<Recipe>): void {
    try {
      store.markDone(recipes);
      this.onMarked?.();
    } catch {
      // not remembered: the next run offers them again
    }
  }

  private save(level: SimplifyLevel, finished: boolean, used: number, stopped: string | null = null, background: BackgroundReady | null = null): void {
    this.runFile.write({
      ...(background === null ? {} : { background: { ...background } }),
      finished,
      level,
      used,
      stopped,
      skipped: this.skippedSoFar.map((it) => [it[0], it[1]]),
      cleanUp: this.cleaned.map(([r, v]) => ({ recipe: recipeToJson(r), value: cleanedToJson(v) })),
      organize: this.organized.map(([r, v]) => ({ recipe: recipeToJson(r), value: organizeToJson(v) })),
      simplify: [...this.simplified.values()].map(([r, steps]) => ({ recipe: recipeToJson(r), value: steps.map((s) => stepToJson(s)) })),
    });
  }

  /** A saved run (the app was closed or killed): straight to its review. */
  private restore(): void {
    const saved = this.runFile.read();
    if (saved === null || this.flow.value.stage !== 'PICK') return;
    const read = <T>(key: string, value: (j: unknown) => T | null): (readonly [Recipe, T])[] => {
      const out: (readonly [Recipe, T])[] = [];
      for (const r of Array.isArray(saved[key]) ? (saved[key] as unknown[]) : []) {
        try {
          if (r === null || typeof r !== 'object') continue;
          const v = value((r as Record<string, unknown>)['value']);
          if (v === null) continue;
          out.push([recipeFromJson((r as Record<string, unknown>)['recipe']), v]);
        } catch {
          // a row that can't be read is left out
        }
      }
      return out;
    };
    const steps = (j: unknown): Step[] | null => (Array.isArray(j) ? j.filter((s) => s !== null && typeof s === 'object').map((s) => stepFromJson(s)) : null);
    const lv = saved['level'];
    const level: SimplifyLevel = lv === 'off' ? 'off' : strengthOf(lv) ?? 'simplify';
    const used = saved['used'];
    const skipped: (readonly [string, string])[] = [];
    for (const it of Array.isArray(saved['skipped']) ? (saved['skipped'] as unknown[]) : []) {
      if (Array.isArray(it) && it.length === 2 && typeof it[0] === 'string' && typeof it[1] === 'string') skipped.push([it[0], it[1]]);
    }
    const stopped = saved['stopped'];
    const bg = saved['background'];
    const ready: BackgroundReady | null = bg !== null && typeof bg === 'object' && !Array.isArray(bg)
      ? (() => {
          const b = bg as Record<string, unknown>;
          return { jobId: typeof b['jobId'] === 'string' ? b['jobId'] : null, givenBack: typeof b['givenBack'] === 'number' ? b['givenBack'] : 0,
            unit: b['unit'] === 'uses' ? 'uses' as const : 'actions' as const, canceled: b['canceled'] === true };
        })()
      : null;
    this.update((s) => ({ ...s, level, ready }));
    this.toReview(
      read('cleanUp', cleanedFromJson),
      read('organize', organizeFromJson),
      read('simplify', steps),
      skipped,
      typeof used === 'number' && Number.isInteger(used) ? used : 0,
      saved['finished'] === true ? (typeof stopped === 'string' ? stopped : null) : TidyEverythingController.interrupted,
    );
  }

  private toReview(
    cleaned: readonly (readonly [Recipe, CleanedText])[],
    organized: readonly (readonly [Recipe, OrganizeSuggestion])[],
    simplified: readonly (readonly [Recipe, readonly Step[]])[],
    skipped: readonly (readonly [string, string])[],
    used: number,
    stopped: string | null,
  ): void {
    const safely = (f: () => boolean): boolean => {
      try {
        return f();
      } catch {
        return false; // a row that cannot be compared is left as it was
      }
    };
    const cleanRows = cleaned.filter(([r, c]) => safely(() => CleanUpLogic.diff(r, c).length > 0)).map(([r, c]) => ({ recipe: r, value: c, accepted: true }));
    const organizeRows = organized.filter(([r, o]) => safely(() => !recipeEquals(TidyFilters.applyOrganize(r, o, false), r))).map(([r, o]) => ({ recipe: r, value: o, accepted: true }));
    const simplifyRows = simplified.map(([r, steps]) => ({ recipe: r, value: steps, accepted: true }));
    const shown = new Set([...cleanRows, ...organizeRows, ...simplifyRows].map((r) => r.recipe.id));
    const nothing = [...new Set([...cleaned, ...organized].map(([r]) => r.id))].filter((id) => !shown.has(id)).length;
    this.update((s) => ({
      ...s,
      stage: 'REVIEW',
      cleanRows,
      organizeRows,
      simplifyRows,
      skipped: [...skipped, ...(nothing > 0 ? [[nothing === 1 ? '1 recipe' : `${nothing} recipes`, 'nothing to change'] as const] : [])],
      stopped,
      used,
      stopping: false,
    }));
    if (cleanRows.length === 0 && organizeRows.length === 0 && simplifyRows.length === 0) {
      this.runFile.clear();
      // A background tidy with nothing to apply is over: the server's copy goes.
      const ready = this.flow.value.ready;
      if (ready !== null && this.loop !== null) void this.loop.bg.done(ready.jobId);
    }
  }

  setClean(id: string, on: boolean): void {
    this.update((s) => ({ ...s, cleanRows: s.cleanRows.map((r) => (r.recipe.id === id ? { ...r, accepted: on } : r)) }));
  }
  setOrganize(id: string, on: boolean): void {
    this.update((s) => ({ ...s, organizeRows: s.organizeRows.map((r) => (r.recipe.id === id ? { ...r, accepted: on } : r)) }));
  }
  setSimplify(id: string, on: boolean): void {
    this.update((s) => ({ ...s, simplifyRows: s.simplifyRows.map((r) => (r.recipe.id === id ? { ...r, accepted: on } : r)) }));
  }

  /** Every row of one part on or off. */
  setAll(part: EverythingPhase, on: boolean): void {
    this.update((s) =>
      part === 'cleanUp'
        ? { ...s, cleanRows: s.cleanRows.map((r) => ({ ...r, accepted: on })) }
        : part === 'organize'
          ? { ...s, organizeRows: s.organizeRows.map((r) => ({ ...r, accepted: on })) }
          : { ...s, simplifyRows: s.simplifyRows.map((r) => ({ ...r, accepted: on })) },
    );
  }

  /** Todd (2026-11-30): "Accept all": every suggestion in all three parts ticked, then applied, in one tap. */
  acceptAllAndApply(): void {
    if (this.flow.value.stage !== 'REVIEW' || this.flow.value.busy) return;
    for (const part of ['cleanUp', 'organize', 'simplify'] as const) this.setAll(part, true);
    this.applyAccepted();
  }

  applyAccepted(): void {
    const s = this.flow.value;
    if (s.busy || s.stage !== 'REVIEW' || EverythingStates.accepted(s) === 0) return;
    this.update((it) => ({ ...it, busy: true, error: null }));
    try {
      const batches: string[] = [];
      const stale: string[] = [];
      let organized = 0;
      let cleaned = 0;
      let simplified = 0;
      const org = s.organizeRows.filter((r) => r.accepted).map((r) => [r.recipe, r.value] as const);
      if (org.length > 0) {
        const a = this.data.tidy.applyOrganize(org, false);
        organized = a.changed;
        stale.push(...a.stale);
        if (a.batchId !== null) batches.push(a.batchId);
      }
      const clean = s.cleanRows.filter((r) => r.accepted).map((r) => [r.recipe, r.value] as const);
      if (clean.length > 0) {
        const a = this.data.tidy.applyCleanUp(clean);
        cleaned = a.changed;
        stale.push(...a.stale);
        if (a.batchId !== null) batches.push(a.batchId);
      }
      const simp = s.simplifyRows.filter((r) => r.accepted).map((r) => [r.recipe, r.value] as const);
      if (simp.length > 0) {
        // A recipe cleaned up in this same review has the cleaned steps now: those count as not edited.
        const also = new Map(s.cleanRows.map((r) => [r.recipe.id, CleanUpLogic.apply(r.recipe, r.value).steps] as const));
        const a = this.data.tidy.applySimplify(simp, also);
        simplified = a.changed;
        stale.push(...a.stale);
        if (a.batchId !== null) batches.push(a.batchId);
      }
      this.runFile.clear();
      if (s.ready !== null && this.loop !== null) void this.loop.bg.done(s.ready.jobId);
      // Everything reviewed is done now, so the next run skips it until it is edited.
      const ids = new Set([...s.cleanRows, ...s.organizeRows, ...s.simplifyRows].map((r) => r.recipe.id));
      const reviewed = this.fresh([...ids].map((id) => ({ id }) as Recipe));
      this.mark(this.cleanUpDone, reviewed);
      this.mark(this.organizeDone, reviewed);
      if (s.level !== 'off') {
        const simpReviewed = reviewed.filter((r) => s.simplifyRows.some((it) => it.recipe.id === r.id));
        this.markSimplified(s.level, simpReviewed);
      }
      this.update((it) => ({ ...it, busy: false, stage: 'DONE', ready: null, applied: { cleaned, organized, simplified, stale: [...new Set(stale)], batchIds: batches } }));
    } catch {
      this.update((it) => ({ ...it, busy: false, error: "Couldn't save all of that. Check Recent changes in Tidy up." }));
    }
  }

  /** Takes back everything Apply wrote (newest first). Anything edited since is left alone. */
  undo(): void {
    const a = this.flow.value.applied;
    if (a === null || a.batchIds.length === 0 || this.flow.value.busy || this.flow.value.undone !== null) return;
    let restored = 0;
    let leftAlone = 0;
    for (const id of [...a.batchIds].reverse()) {
      try {
        const r = this.data.tidy.undo(id);
        restored += r.restored;
        leftAlone += r.leftAlone;
      } catch {
        leftAlone++;
      }
    }
    this.update((it) => ({ ...it, busy: false, undone: { restored, leftAlone } }));
  }

  /** Back to the start (a run that is going on is left alone). Throws away a review that was not applied. */
  reset(): void {
    const s = this.flow.value;
    if (s.stage === 'RUNNING' || s.stage === 'WAITING' || s.busy) return;
    this.runFile.clear();
    // A background tidy's review that was let go (or already applied): the server's copy goes too.
    if (s.ready !== null && this.loop !== null) void this.loop.bg.done(s.ready.jobId);
    this.update((it) => initialState({ readiness: it.readiness, level: it.level, otherTool: it.otherTool }));
    this.replan();
  }

  close(): void {
    this.closed = true;
    this.userSub?.close();
    this.userSub = null;
    this.loop?.close();
  }
}
