// Port of coquina_flutter lib/features/tidy/tidy_everything.dart (Todd's change 1.0.39, "Tidy everything"): one button
// that runs Clean up, Organize and (at the level picked) Simplify on every recipe that is new or edited since, with ONE
// review at the end. Nothing changes until the review is applied; every change goes into Tidy up's undo list (one entry
// per tool), and Undo here takes back all of them. The estimate (recipes and uses) shows before anything is sent.
//
// Order of the AI work: Clean up first, so Simplify reads the cleaned-up steps; then Organize; then Simplify (pass 1,
// and for "Go further" passes 2 and 3 on the ones that are still changing). Order of the writes: Organize, then Clean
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

/** The Simplify level: the same steps as on a recipe (Simplify, then up to two "Go further" passes). */
export type SimplifyLevel = 'off' | 'light' | 'further';
export const SIMPLIFY_LEVELS: readonly { readonly level: SimplifyLevel; readonly label: string; readonly note: string }[] = [
  { level: 'off', label: 'Off', note: 'Leaves the steps as they are.' },
  { level: 'light', label: 'Simplify', note: 'Fewer, shorter steps. 1 use per recipe.' },
  { level: 'further', label: 'Go further', note: 'As short as it can safely go, for cooks who know the basics. Up to 3 uses per recipe.' },
];

export type EverythingStage = 'PICK' | 'RUNNING' | 'REVIEW' | 'DONE';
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
  /** Recipes Simplify starts from scratch (pass 1). */
  readonly simplifyNew: readonly Recipe[];
  /** "Go further" only: recipes already simplified on their own screen, which start at pass 2. */
  readonly simplifyHave: readonly Recipe[];
  readonly level: SimplifyLevel;
}

export const EverythingPlans = {
  empty: (level: SimplifyLevel = 'light'): EverythingPlan => ({ cleanUp: [], organize: [], simplifyNew: [], simplifyHave: [], level }),
  recipes: (p: EverythingPlan): number => new Set([...p.cleanUp, ...p.organize, ...p.simplifyNew, ...p.simplifyHave].map((r) => r.id)).size,
  cleanUpUses: (p: EverythingPlan): number => p.cleanUp.filter((r) => TidyAi.canCleanUp(r)).length,
  organizeUses: (p: EverythingPlan): number => OrganizeLogic.usesFor(p.organize.length),
  simplifyUses: (p: EverythingPlan): number => (p.level === 'off' ? 0 : p.level === 'light' ? p.simplifyNew.length : p.simplifyNew.length * 3 + p.simplifyHave.length * 2),
  /** The most it can cost. Uses that change nothing are given back by the server, so it is often less. */
  uses: (p: EverythingPlan): number => EverythingPlans.cleanUpUses(p) + EverythingPlans.organizeUses(p) + EverythingPlans.simplifyUses(p),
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
  readonly pass: number;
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
}

const initialState = (o: Partial<EverythingState> = {}): EverythingState => ({
  stage: 'PICK',
  loaded: false,
  level: 'light',
  plan: EverythingPlans.empty(),
  readiness: null,
  phase: 'cleanUp',
  pass: 1,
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
  /** Simplify at each level ("Go further" done also counts as Simplify done). */
  readonly simplifyDone?: TidyDoneStore;
  readonly furtherDone?: TidyDoneStore;
  /** A single Clean up or Organize run is going on (the two would send the same recipes twice). */
  readonly busyElsewhere?: () => boolean;
  /** Called after recipes were marked done (the single tools re-count their "new" numbers). */
  readonly onMarked?: () => void;
  readonly clock?: () => number;
}

export class TidyEverythingController {
  static readonly interrupted = AiTidyController.interrupted;
  readonly runFile: TidyRunFile;
  readonly cleanUpDone: TidyDoneStore;
  readonly organizeDone: TidyDoneStore;
  readonly simplifyDone: TidyDoneStore;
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
    this.cleanUpDone = deps.cleanUpDone ?? new TidyDoneStore(null, null, false);
    this.organizeDone = deps.organizeDone ?? new TidyDoneStore();
    this.simplifyDone = deps.simplifyDone ?? new TidyDoneStore(null, null, false);
    this.furtherDone = deps.furtherDone ?? new TidyDoneStore(null, null, false);
    this.busyElsewhere = deps.busyElsewhere ?? null;
    this.onMarked = deps.onMarked ?? null;
    this.clock = deps.clock ?? (() => Date.now());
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
  }

  get state(): StateFlow<EverythingState> {
    return this.flow;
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
    let plan: EverythingPlan;
    try {
      plan = this.planFor(this.data.recipes.all(), level);
    } catch {
      plan = EverythingPlans.empty(level);
    }
    this.update((s) => ({ ...s, loaded: true, plan }));
  }

  planFor(all: readonly Recipe[], wanted: SimplifyLevel): EverythingPlan {
    // Todd's change (1.0.39): a feature switched off in Settings is left out of the run.
    let off: Set<AdvancedFeature>;
    try {
      off = AdvancedFeatures.parse(this.data.settings.advancedOff.value);
    } catch {
      off = new Set();
    }
    const level: SimplifyLevel = off.has('simplify') ? 'off' : wanted;
    const sorted = [...all].sort(byTitle);
    const clean = off.has('cleanUp') ? [] : this.cleanUpDone.notDone(sorted);
    const organize = off.has('organize') ? [] : this.organizeDone.notDone(sorted);
    const simplifyNew: Recipe[] = [];
    const simplifyHave: Recipe[] = [];
    if (level !== 'off') {
      const store = level === 'further' ? this.furtherDone : this.simplifyDone;
      for (const r of store.notDone(sorted)) {
        if (r.steps.length < 2) continue; // one step can't get any shorter
        const have = r.simplifiedSteps;
        const fresh = have !== null && have.length > 0 && !isStaleSimplification(have.length, r.steps.length);
        if (!fresh) simplifyNew.push(r);
        else if (level === 'further') simplifyHave.push(r);
        // light + already simplified on its own screen: nothing to do
      }
    }
    return { cleanUp: clean.filter((r) => TidyAi.canCleanUp(r)), organize, simplifyNew, simplifyHave, level };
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
    return s.stage === 'PICK' && s.loaded && canRun(s.readiness, EverythingPlans.uses(s.plan)) && !(this.busyElsewhere?.() ?? false);
  }

  stopRun(): void {
    this.update((s) => ({ ...s, stopping: true }));
  }

  private readonly keepGoing = (): boolean => !this.flow.value.stopping;

  /** Starts the run; the promise ends with the review (a screen need not wait for it). */
  run(): Promise<void> {
    if (!this.canStart) return Promise.resolve();
    const plan = this.flow.value.plan;
    this.runStarted = this.clock();
    this.update((s) => ({
      ...s,
      stage: 'RUNNING',
      phase: 'cleanUp',
      pass: 1,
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

  private progressTo(phase: EverythingPhase, pass: number, done: number, total: number): void {
    this.update((s) => ({ ...s, phase, pass, progress: [done, total] }));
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
          onProgress: (d, t) => this.progressTo('cleanUp', 1, d, t),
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
          onProgress: (d, t) => this.progressTo('organize', 1, d, t),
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
    const originals = new Map(this.fresh([...plan.simplifyNew, ...plan.simplifyHave]).map((r) => [r.id, r] as const));
    // The steps each recipe would show now: pass 1's answer, or the simplification it already had.
    const current = new Map<string, readonly Step[]>();
    const passes = plan.level === 'further' ? 3 : 1;
    const pass = async (n: number, recipes: readonly Recipe[]): Promise<[string | null, Set<string>]> => {
      if (recipes.length === 0) return [null, new Set()];
      const run = await this.tidyAi.simplify(recipes, n, {
        keepGoing: this.keepGoing,
        onProgress: (d, t) => this.progressTo('simplify', n, d, t),
        onStep: (soFar) => {
          this.take(originals, soFar.results);
          this.save(plan.level, false, this.usedSoFar + soFar.used);
        },
      });
      this.take(originals, run.results);
      for (const [r, steps] of run.results) current.set(r.id, steps);
      this.skippedSoFar.push(...run.skipped);
      this.usedSoFar += run.used;
      return [run.stopped, new Set(run.results.map(([r]) => r.id))];
    };
    const first = plan.simplifyNew.flatMap((r) => {
      const o = originals.get(r.id);
      return o === undefined ? [] : [this.base(o)];
    });
    let [stopped, moving] = await pass(1, first);
    for (const r of plan.simplifyHave) {
      const have = originals.get(r.id)?.simplifiedSteps ?? null;
      if (have !== null) {
        current.set(r.id, have);
        moving.add(r.id);
      }
    }
    // Only the ones a pass changed go on to the next (the recipe screen stops the same way).
    for (let n = 2; n <= passes && stopped === null && moving.size > 0; n++) {
      const next = [...moving].flatMap((id) => {
        const o = originals.get(id);
        return o === undefined ? [] : [copyRecipe(this.base(o), { steps: [...(current.get(id) ?? [])] })];
      });
      [stopped, moving] = await pass(n, next);
    }
    this.mark(this.simplifyDone, originals.values());
    if (plan.level === 'further') this.mark(this.furtherDone, originals.values());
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

  private save(level: SimplifyLevel, finished: boolean, used: number, stopped: string | null = null): void {
    this.runFile.write({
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
    const level: SimplifyLevel = lv === 'off' || lv === 'light' || lv === 'further' ? lv : 'light';
    const used = saved['used'];
    const skipped: (readonly [string, string])[] = [];
    for (const it of Array.isArray(saved['skipped']) ? (saved['skipped'] as unknown[]) : []) {
      if (Array.isArray(it) && it.length === 2 && typeof it[0] === 'string' && typeof it[1] === 'string') skipped.push([it[0], it[1]]);
    }
    const stopped = saved['stopped'];
    this.update((s) => ({ ...s, level }));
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
    if (cleanRows.length === 0 && organizeRows.length === 0 && simplifyRows.length === 0) this.runFile.clear();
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
      // Everything reviewed is done now, so the next run skips it until it is edited.
      const ids = new Set([...s.cleanRows, ...s.organizeRows, ...s.simplifyRows].map((r) => r.recipe.id));
      const reviewed = this.fresh([...ids].map((id) => ({ id }) as Recipe));
      this.mark(this.cleanUpDone, reviewed);
      this.mark(this.organizeDone, reviewed);
      if (s.level !== 'off') {
        const simpReviewed = reviewed.filter((r) => s.simplifyRows.some((it) => it.recipe.id === r.id));
        this.mark(this.simplifyDone, simpReviewed);
        if (s.level === 'further') this.mark(this.furtherDone, simpReviewed);
      }
      this.update((it) => ({ ...it, busy: false, stage: 'DONE', applied: { cleaned, organized, simplified, stale: [...new Set(stale)], batchIds: batches } }));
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
    if (s.stage === 'RUNNING' || s.busy) return;
    this.runFile.clear();
    this.update((it) => initialState({ readiness: it.readiness, level: it.level }));
    this.replan();
  }

  /** "Start over": every recipe counts as new again for all three tools. */
  forgetDone(): void {
    for (const d of [this.cleanUpDone, this.organizeDone, this.simplifyDone, this.furtherDone]) d.forgetAll();
    this.onMarked?.();
    this.replan();
  }

  close(): void {
    this.closed = true;
    this.userSub?.close();
    this.userSub = null;
  }
}
