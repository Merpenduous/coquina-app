// Port of coquina_flutter lib/features/tidy ai_tidy_controller.dart, tidy_done.dart, tidy_run_file.dart and canRun
// (tidy_parts.dart): the view-model half of Organize and Clean up. Pick -> run (server AI) -> review -> apply -> undo.
//
// The controllers live as long as the app (as Flutter's TidyRuns), not as long as the screen, so a run keeps going
// when the screen is left. Each answer is saved (TidyRunFile, the Flutter app's own files/tidy-run-<tool>.json), so a
// run cut short by a killed app comes back as a review. Which recipes a tool already did is the recipe's own synced
// flag (TidyDoneStore over tidyMarks.ts, 2026-12-01), so the one-tap run skips them on every device, edited or not; the
// old files/tidy_done_<tool>.json only seeds those flags once.
import type { AuthService } from '../cloud/cloudContracts';
import { TidyAi, usesLeft, type AiReadiness, type AiRun } from '../ai/tidyAi';
import { FunctionsAiGateway } from '../ai/functionsAiGateway';
import type { DataContainer } from '../data/dataContainer';
import { FileText, type FilePort } from '../data/filePort';
import type { ApplyResult, UndoResult } from '../data/tidyRepository';
import { kotlinJsonEncode } from '../kotlin/json';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { CourseLogic, recipeEquals, recipeFromJson, recipeToJson, type Course, type Recipe } from '../model/models';
import { CleanUpLogic, cleanedText, type CleanedText } from './cleanUp';
import { OrganizeLogic, organizeSuggestion, type OrganizeSuggestion } from './organize';
import { TidyFilters } from './tidyFilters';
import { MemoryTidyMarks, TidyRecords, tidyConfirmText, type TidyMarks, type TidyFlagTool } from './tidyMarks';
import { ActionCosts, AiQuotas, type AiQuota } from '../cloud/cloudContracts';
import { BackgroundLoop, TidyBatchWords, TidyJobRequests, backgroundActions, type BackgroundView, type TidyBackground, type TidyBatchCollected, type TidyBatchTool, type TidyJobRequest, type TidyJobStatus, type TidyWay } from './tidyBatch';

// ------------------------------------------------------------------------------------------------ TidyDoneStore

/** FNV-1a 64-bit of text's UTF-8 bytes, unsigned. The hash is kept as two 32-bit halves in plain numbers: with a
 * BigInt for every byte (as this was first written) one pass over a box of 951 recipes took 0.2 s, and the app makes
 * five passes at startup. The bytes are TextEncoder's (a lone surrogate counts as U+FFFD), without the buffer. */
export function fnv1a64(text: string): bigint {
  // Offset basis 0xcbf29ce484222325.
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  // One byte: h = ((h ^ byte) * 0x100000001b3) mod 2^64. The prime is 2^40 + 0x1b3, and lo * 0x1b3 is under 2^41,
  // so a double holds it exactly.
  const add = (byte: number): void => {
    lo = (lo ^ byte) >>> 0;
    const p = lo * 0x1b3;
    hi = (hi * 0x1b3 + ((p / 0x100000000) | 0) + ((lo << 8) >>> 0)) >>> 0;
    lo = p >>> 0;
  };
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) {
      // add(c), written out: nearly every character of a recipe is ASCII, and a call for each one is the slow part
      // on the phone's engine.
      lo = (lo ^ c) >>> 0;
      const p = lo * 0x1b3;
      hi = (hi * 0x1b3 + ((p / 0x100000000) | 0) + ((lo << 8) >>> 0)) >>> 0;
      lo = p >>> 0;
      continue;
    }
    if (c < 0x800) {
      add(0xc0 | (c >> 6));
      add(0x80 | (c & 0x3f));
      continue;
    }
    if (c >= 0xd800 && c <= 0xdfff) {
      const next = c <= 0xdbff && i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        i++;
        add(0xf0 | (cp >> 18));
        add(0x80 | ((cp >> 12) & 0x3f));
        add(0x80 | ((cp >> 6) & 0x3f));
        add(0x80 | (cp & 0x3f));
        continue;
      }
      c = 0xfffd;
    }
    add(0xe0 | (c >> 12));
    add(0x80 | ((c >> 6) & 0x3f));
    add(0x80 | (c & 0x3f));
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

/** Fingerprints already worked out, by recipe object (recipes are immutable: an edit is a new object), as [with tags,
 * without]. Every tool asks about every recipe at startup and again after each run. */
const fingerprints = new WeakMap<Recipe, [string | null, string | null]>();

/**
 * Which recipes a tool already did. Since 2026-12-01 this is the recipe's own synced flag (tidyMarks.ts: Todd, "tidy up
 * needs to have a flag on every recipe for what's been done. We don't want people accidentally re-running 10000
 * recipes over and over again"; and "don't have editing a recipe count as new again"): once a tool has looked at a
 * recipe it is done for that tool, edited or not, on every device and for every member of a shared box.
 *
 * The phone's old done file (files/tidy_done_<tool>.json: recipe id -> content fingerprint) is read once as the source
 * of a migration: a recipe it lists with the fingerprint it has now gets its synced flag, so work done before counts.
 * The file itself is left as it was (nothing writes it any more).
 */
export class TidyDoneStore {
  private legacy: Map<string, string> | null = null;
  readonly marks: TidyMarks;
  readonly tool: TidyFlagTool;
  private readonly clock: () => number;

  /** withTags: the old fingerprint of Organize also read tags and courses; Clean up's did not (the migration only). */
  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
    readonly withTags = true,
    o: { marks?: TidyMarks; tool?: TidyFlagTool; clock?: () => number } = {},
  ) {
    this.marks = o.marks ?? new MemoryTidyMarks();
    this.tool = o.tool ?? (withTags ? 'organize' : 'cleanup');
    this.clock = o.clock ?? (() => Date.now());
  }

  static fileIn(filesDir: string, tool: string): string {
    return `${filesDir}/tidy_done_${tool}.json`;
  }

  /** FNV-1a 64-bit over the fields a tool reads, hex; byte for byte the Flutter fingerprint (Dart enum names). Dart's
   * `toUnsigned(64)` is a no-op on its 64-bit int, so Flutter wrote a hash with the top bit set as NEGATIVE hex
   * ("-731f6e5933ac7a4e"); the same is written here, or every recipe Flutter marked done would read as new. Only the
   * migration of the old done files reads it now. */
  static fingerprintOf(r: Recipe, withTags = true): string {
    let known = fingerprints.get(r);
    if (known === undefined) fingerprints.set(r, (known = [null, null]));
    const slot = withTags ? 0 : 1;
    const had = known[slot];
    if (had !== null) return had;
    let b =`${r.title}\u0001`;
    for (const i of r.ingredients) b += `${i.raw}\u0002`;
    b += '\u0001';
    for (const s of r.steps) b += `${s.text}\u0002`;
    if (withTags) b += `\u0001${r.tags.join('\u0002')}\u0001${r.courses.map((c: Course) => c.toLowerCase()).join('\u0002')}`;
    const h = fnv1a64(b);
    return (known[slot] = h >= 1n << 63n ? `-${((1n << 64n) - h).toString(16)}` : h.toString(16));
  }

  fingerprint(r: Recipe): string {
    return TidyDoneStore.fingerprintOf(r, this.withTags);
  }

  /** The old done file, read once (id -> fingerprint). */
  private legacyList(): Map<string, string> {
    if (this.legacy !== null) return this.legacy;
    const m = new Map<string, string>();
    if (this.files !== null && this.path !== null) {
      try {
        const text = FileText.read(this.files, this.path);
        const j: unknown = text === null ? null : JSON.parse(text);
        if (j !== null && typeof j === 'object' && !Array.isArray(j)) {
          for (const [k, v] of Object.entries(j as Record<string, unknown>)) if (typeof v === 'string') m.set(k, v);
        }
      } catch {
        // A broken file: nothing to bring over.
      }
    }
    return (this.legacy = m);
  }

  /** First look at each recipe: one the old done file lists with the content it has now is flagged done (synced). */
  private migrate(recipes: readonly Recipe[]): void {
    const old = this.legacyList();
    if (old.size === 0) return;
    const up: string[] = [];
    for (const r of recipes) {
      const fp = old.get(r.id);
      if (fp === undefined) continue;
      old.delete(r.id); // looked at once
      if (!TidyRecords.has(this.marks.get(r.id), this.tool) && fp === this.fingerprint(r)) up.push(r.id);
    }
    if (up.length === 0) return;
    try {
      this.marks.mark(up, [this.tool], this.clock());
    } catch {
      // tried again next start (the file is still there)
    }
  }

  /** The recipes a default run takes: never done by this tool. */
  notDone(recipes: readonly Recipe[]): Recipe[] {
    this.migrate(recipes);
    return recipes.filter((r) => !TidyRecords.has(this.marks.get(r.id), this.tool));
  }

  isDone(r: Recipe): boolean {
    this.migrate([r]);
    return TidyRecords.has(this.marks.get(r.id), this.tool);
  }

  markDone(recipes: Iterable<Recipe>): void {
    const ids = [...recipes].map((r) => r.id);
    if (ids.length === 0) return;
    try {
      this.marks.mark(ids, [this.tool], this.clock());
    } catch {
      // Not remembered this time: the next run just offers them again.
    }
  }
}

// ------------------------------------------------------------------------------------------------ TidyRunFile

/** One AI run, saved after every answer. Nothing is written to recipes until Apply, so losing it loses only
 * suggestions. No files: kept in memory. */
export class TidyRunFile {
  static readonly version = 1;
  private memory: Record<string, unknown> | null = null;

  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
  ) {}

  static fileIn(filesDir: string, tool: string): string {
    return `${filesDir}/tidy-run-${tool}.json`;
  }

  read(): Record<string, unknown> | null {
    if (this.files === null || this.path === null) return this.memory;
    try {
      const text = FileText.read(this.files, this.path);
      if (text === null) return null;
      const j: unknown = JSON.parse(text);
      return j !== null && typeof j === 'object' && !Array.isArray(j) && (j as Record<string, unknown>)['v'] === TidyRunFile.version ? (j as Record<string, unknown>) : null;
    } catch {
      return null; // unreadable: start fresh
    }
  }

  write(run: Record<string, unknown>): void {
    const data = { ...run, v: TidyRunFile.version };
    if (this.files === null || this.path === null) {
      this.memory = data;
      return;
    }
    try {
      // kotlinJsonEncode, as the Room columns: a recipe's Doubles are KDouble-wrapped and print as Dart wrote them.
      FileText.writeAtomic(this.files, this.path, kotlinJsonEncode(data));
    } catch {
      // kept for this run only
    }
  }

  clear(): void {
    this.memory = null;
    if (this.files === null || this.path === null) return;
    try {
      if (this.files.exists(this.path)) this.files.delete(this.path);
    } catch {
      // read() ignores a run that is already applied (its recipes no longer match)
    }
  }
}

// ------------------------------------------------------------------------------------------------ the controller

/** A run can start. */
export const canRun = (readiness: AiReadiness | null, needed: number): boolean => readiness !== null && readiness.kind === 'Ready' && usesLeft(readiness.quota) > 0 && needed > 0;

/** WAITING (Tidy in the background, 2026-12-02): a run of TIDY_BATCH_MIN_RECIPES or more is the server's job now;
 * `background` says what the screen shows (tidyBatch.ts). */
export type AiStage = 'PICK' | 'RUNNING' | 'WAITING' | 'REVIEW' | 'DONE';

/** A review that came from a background tidy: what the ready screen says on top of it. */
export interface BackgroundReady {
  readonly jobId: string | null;
  readonly givenBack: number;
  readonly unit: 'actions' | 'uses';
  readonly canceled: boolean;
}

/** accepted: null = not decided yet (Clean up); Organize rows start ticked. */
export interface AiRow<T> {
  readonly recipe: Recipe;
  readonly value: T;
  readonly accepted: boolean | null;
}

export interface AiTidyState<T> {
  readonly stage: AiStage;
  readonly loaded: boolean;
  readonly recipes: readonly Recipe[];
  readonly selected: ReadonlySet<string>;
  readonly readiness: AiReadiness | null;
  readonly progress: readonly [number, number];
  readonly stopping: boolean;
  readonly rows: readonly AiRow<T>[];
  readonly skipped: readonly (readonly [string, string])[];
  readonly stopped: string | null;
  readonly used: number;
  readonly replace: boolean;
  readonly busy: boolean;
  readonly result: ApplyResult | null;
  readonly undone: UndoResult | null;
  readonly error: string | null;
  /** Todd (2026-12-01): "Redo recipes already tidied". Off by default and never remembered: only then do "select
   * all", the one-tap run and Organize's "Missing details" include recipes this tool already did. */
  readonly redo: boolean;
  /** The recipes this tool already did (shown as such in the pick list). */
  readonly doneIds: ReadonlySet<string>;
  /** Tidy in the background: the waiting screen's view (stage WAITING), else null. */
  readonly background: BackgroundView | null;
  /** The review came from a background tidy (its ready note), else null. */
  readonly ready: BackgroundReady | null;
  /** Another tool's background tidy is on in this box (the pick screen says so), else null. */
  readonly otherTool: TidyBatchTool | null;
  /** A one-off note on the pick screen (a background tidy that couldn't start, or was cleared), else null. */
  readonly notice: { readonly title: string | null; readonly text: string } | null;
}

const initial = <T>(readiness: AiReadiness | null = null): AiTidyState<T> => ({
  stage: 'PICK',
  loaded: false,
  recipes: [],
  selected: new Set(),
  readiness,
  progress: [0, 0],
  stopping: false,
  rows: [],
  skipped: [],
  stopped: null,
  used: 0,
  replace: false,
  busy: false,
  result: null,
  undone: null,
  error: null,
  redo: false,
  doneIds: new Set(),
  background: null,
  ready: null,
  otherTool: null,
  notice: null,
});

export interface AiTidyDeps {
  readonly data: DataContainer;
  readonly tidyAi: TidyAi;
  readonly auth: AuthService;
  readonly runFile?: TidyRunFile;
  readonly done?: TidyDoneStore;
  readonly clock?: () => number;
  /** Tidy in the background (2026-12-02): this box's jobs. Without it every run is the instant way. */
  readonly background?: TidyBackground | null;
}

export abstract class AiTidyController<T> {
  /** Shown on a review brought back after the app was closed mid-run. */
  static readonly interrupted = "Coquina was closed before this finished. Here's what was done; the rest wasn't sent and didn't count.";

  private readonly flow = new MutableStateFlow<AiTidyState<T>>(initial<T>());
  private readonly countsFlow = new MutableStateFlow<readonly [number, number]>([0, 0], (a, b) => a[0] === b[0] && a[1] === b[1]);
  readonly runFile: TidyRunFile;
  readonly done: TidyDoneStore;
  protected readonly data: DataContainer;
  protected readonly tidyAi: TidyAi;
  private readonly clock: () => number;
  private checks = 0;
  private runStarted: number | null = null;
  private closed = false;
  private readonly userSub: { close(): void };
  /** Recipes ticked one by one: kept when Redo is switched off again. */
  private readonly explicit = new Set<string>();
  /** 1.0.39: true while Tidy everything is sending (the same recipes would go twice). */
  blockedBy: (() => boolean) | null = null;
  /** Tidy in the background: null = instant only. */
  readonly loop: BackgroundLoop | null;

  constructor(deps: AiTidyDeps) {
    this.data = deps.data;
    this.tidyAi = deps.tidyAi;
    this.runFile = deps.runFile ?? new TidyRunFile();
    this.done = deps.done ?? new TidyDoneStore();
    this.clock = deps.clock ?? (() => Date.now());
    this.loop = deps.background ? new BackgroundLoop(deps.background, this.host()) : null;
    this.load();
    // Signing in or out re-checks by itself.
    let uid = deps.auth.signedInUser.value?.uid ?? null;
    this.userSub = deps.auth.signedInUser.subscribe((u) => {
      if ((u?.uid ?? null) === uid) return;
      uid = u?.uid ?? null;
      this.check();
    });
    this.check();
    // A background tidy of this tool's (started here, on another device, or before a reinstall) comes back.
    if (this.loop !== null && this.loop.bg.autoResume && this.flow.value.stage === 'PICK') void this.loop.resume();
  }

  /** Looks for this tool's background tidy now (a shared box calls it once its recipes are in). */
  resumeBackground(): Promise<void> {
    return this.loop !== null && this.flow.value.stage === 'PICK' ? this.loop.resume() : Promise.resolve();
  }

  get state(): StateFlow<AiTidyState<T>> {
    return this.flow;
  }

  /** Which tool this is, to the server's background jobs. */
  abstract readonly batchTool: TidyBatchTool;
  /** The requests a background run of [recipes] sends (the instant run's payloads). */
  protected abstract backgroundRequests(recipes: readonly Recipe[]): TidyJobRequest[];
  /** This tool's answers out of a finished background job. */
  protected abstract backgroundResults(c: TidyBatchCollected): (readonly [Recipe, T])[];

  private host() {
    const toolNow = (): TidyBatchTool => this.batchTool;
    return {
      // A getter: the subclass's batchTool is set after this base constructor has made the loop.
      get tool(): TidyBatchTool {
        return toolNow();
      },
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

  /** Which way a run of these recipes goes (shown before it starts). */
  wayFor(recipes: readonly Recipe[]): TidyWay {
    return this.loop === null ? 'instant' : this.loop.bg.wayFor(recipes.length);
  }

  /** The actions a background run of [recipes] sets aside (tidyBatch.ts backgroundActions). */
  abstract backgroundActions(recipes: readonly Recipe[]): number;

  /** A background run sets everything aside up front: true when the person can't cover it (pack actions only; a family
   *  account's uses are checked by the server). */
  backgroundShort(s: AiTidyState<T> = this.flow.value): { needed: number; left: number } | null {
    const picked = this.picked(s);
    if (this.wayFor(picked) !== 'background') return null;
    const r = s.readiness;
    if (r === null || r.kind !== 'Ready' || AiQuotas.family(r.quota)) return null;
    const needed = this.backgroundActions(picked);
    const left = usesLeft(r.quota);
    return needed > left ? { needed, left } : null;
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

  private backgroundReady(c: TidyBatchCollected, st: TidyJobStatus): void {
    const results = this.backgroundResults(c);
    const run: AiRun<T> = { results, skipped: c.skipped, used: st.charged, stopped: c.stub ? FunctionsAiGateway.notOnYetMessage : null };
    this.done.markDone(results.map((r) => r[0]));
    const ready: BackgroundReady = { jobId: st.jobId, givenBack: st.givenBack, unit: st.unit, canceled: st.canceled };
    this.runFile.write({ ...this.saved(run, true, st.replace), background: { ...ready } });
    this.update((s) => ({ ...s, background: null, ready }));
    this.toReview(run, st.replace);
  }

  private async runBackground(picked: readonly Recipe[], replace: boolean): Promise<void> {
    const loop = this.loop!;
    this.update((it) => ({ ...it, stage: 'WAITING', notice: null, error: null }));
    let r;
    try {
      r = await loop.start(this.backgroundRequests(picked), { replace });
    } catch {
      r = { kind: 'refused' as const, message: TidyBatchWords.couldNotStart, status: null };
    }
    if (r.kind === 'started') return;
    if (r.kind === 'instant') {
      this.update((it) => ({ ...it, stage: 'PICK', background: null }));
      return this.run(true, true);
    }
    const text = r.kind === 'notAllowed' ? FunctionsAiGateway.notAllowedMessage : r.message;
    this.update((it) => ({ ...it, stage: 'PICK', background: null, notice: { title: null, text } }));
    this.check();
  }

  /** [not done by this tool yet, already done] for the one-tap button. */
  get doneCounts(): StateFlow<readonly [number, number]> {
    return this.countsFlow;
  }

  abstract startSelected(recipe: Recipe): boolean;
  abstract usesFor(recipes: readonly Recipe[]): number;
  protected abstract ask(recipes: readonly Recipe[], keepGoing: () => boolean, onProgress: (done: number, total: number) => void, onStep: (run: AiRun<T>) => void): Promise<AiRun<T>>;
  abstract valueToJson(value: T): Record<string, unknown>;
  abstract valueFromJson(json: unknown): T | null;
  abstract changes(recipe: Recipe, value: T): boolean;
  abstract readonly startAccepted: boolean | null;
  protected abstract apply(rows: readonly (readonly [Recipe, T])[], replace: boolean): ApplyResult;
  /** Recipes per use (Organize sends 20 at a time; Clean up one). */
  get batchSize(): number {
    return 1;
  }

  /** Would Apply really write this row? (Organize: depends on the replace switch.) */
  writes(_recipe: Recipe, _value: T, _replace: boolean): boolean {
    return true;
  }

  /** The rows Apply would write: accepted, and not already as suggested. */
  toApply(s: AiTidyState<T>): AiRow<T>[] {
    return s.rows.filter((r) => r.accepted === true && this.writes(r.recipe, r.value, s.replace));
  }

  /** What one request counts (Organize: the server's price for up to 20 recipes; Clean up: 1 a recipe). */
  protected requestPrice(_quota: AiQuota | null): number {
    return 1;
  }

  /** The quota the last check read, or null. */
  protected get quota(): AiQuota | null {
    const r = this.flow.value.readiness;
    return r !== null && r.kind === 'Ready' ? r.quota : null;
  }

  /** What a run of [recipes] costs: actions, or a family account's uses (Todd 2026-12-02: Organize is 3 actions per 20
   *  recipes, not 1 use; read from getQuota `costs`, ActionCosts.perGroup). */
  costFor(recipes: readonly Recipe[], quota: AiQuota | null = this.quota): number {
    return this.usesFor(recipes) * this.requestPrice(quota);
  }

  needed(s: AiTidyState<T>): number {
    return this.costFor(s.recipes.filter((r) => s.selected.has(r.id)), s.readiness !== null && s.readiness.kind === 'Ready' ? s.readiness.quota : null);
  }

  /** Todd's change (1.0.25): how long the current run has been going, in ms (for the time-left estimate). */
  get runElapsed(): number {
    return this.runStarted === null ? 0 : this.clock() - this.runStarted;
  }

  private update(f: (s: AiTidyState<T>) => AiTidyState<T>): void {
    if (!this.closed) this.flow.value = f(this.flow.value);
  }

  private countDone(): void {
    if (this.closed) return;
    try {
      const all = this.data.recipes.all();
      const fresh = new Set(this.done.notDone(all).map((r) => r.id));
      this.countsFlow.value = [fresh.size, all.length - fresh.size];
      const doneIds = new Set(all.filter((r) => !fresh.has(r.id)).map((r) => r.id));
      const was = this.flow.value.doneIds;
      if (was.size !== doneIds.size || [...doneIds].some((id) => !was.has(id))) this.update((s) => ({ ...s, doneIds }));
    } catch {
      // The box closed meanwhile: the counts just stay as they were.
    }
  }

  private load(): void {
    const all = [...this.data.recipes.all()].sort((a, b) => {
      const x = a.title.toLowerCase();
      const y = b.title.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
    this.countDone();
    // Recipes this tool already did are never ticked to start with (Todd, 2026-12-01: no accidental re-runs).
    this.update((s) => ({ ...s, loaded: true, recipes: all, selected: new Set(this.bulk(all.filter((r) => this.startSelected(r)), s.redo).map((r) => r.id)) }));
    this.restore();
  }

  /** A saved run (the app was closed or killed): straight to its review. */
  private restore(): void {
    const saved = this.runFile.read();
    if (saved === null || this.flow.value.stage !== 'PICK') return;
    const results: (readonly [Recipe, T])[] = [];
    const list = Array.isArray(saved['results']) ? (saved['results'] as unknown[]) : [];
    for (const r of list) {
      try {
        if (r === null || typeof r !== 'object') continue;
        const value = this.valueFromJson((r as Record<string, unknown>)['value']);
        if (value === null) continue;
        results.push([recipeFromJson((r as Record<string, unknown>)['recipe']), value]);
      } catch {
        // a row that can't be read is left out
      }
    }
    const skipped: (readonly [string, string])[] = [];
    for (const it of Array.isArray(saved['skipped']) ? (saved['skipped'] as unknown[]) : []) {
      if (Array.isArray(it) && it.length === 2 && typeof it[0] === 'string' && typeof it[1] === 'string') skipped.push([it[0], it[1]]);
    }
    const finished = saved['finished'] === true;
    const used = saved['used'];
    const stopped = saved['stopped'];
    const bg = saved['background'];
    if (bg !== null && typeof bg === 'object' && !Array.isArray(bg)) {
      const b = bg as Record<string, unknown>;
      const ready: BackgroundReady = { jobId: typeof b['jobId'] === 'string' ? b['jobId'] : null, givenBack: typeof b['givenBack'] === 'number' ? b['givenBack'] : 0,
        unit: b['unit'] === 'uses' ? 'uses' : 'actions', canceled: b['canceled'] === true };
      this.update((it) => ({ ...it, ready }));
    }
    this.toReview(
      { results, skipped, used: typeof used === 'number' && Number.isInteger(used) ? used : 0, stopped: finished ? (typeof stopped === 'string' ? stopped : null) : AiTidyController.interrupted },
      saved['replace'] === true,
    );
  }

  private saved(run: AiRun<T>, finished: boolean, replace: boolean): Record<string, unknown> {
    return {
      finished,
      replace,
      used: run.used,
      stopped: run.stopped,
      skipped: run.skipped.map((it) => [it[0], it[1]]),
      results: run.results.map((r) => ({ recipe: recipeToJson(r[0]), value: this.valueToJson(r[1]) })),
    };
  }

  /** Back to the start (a run that is going on is left alone). Throws away a review that was not applied. */
  reset(): void {
    const s = this.flow.value;
    if (s.stage === 'RUNNING' || s.stage === 'WAITING' || s.busy) return;
    this.runFile.clear();
    // A background tidy's review that was let go (or already applied): the server's copy goes too.
    if (s.ready !== null && this.loop !== null) void this.loop.bg.done(s.ready.jobId);
    this.update((it) => ({ ...initial<T>(it.readiness), otherTool: it.otherTool }));
    this.load();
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

  /** One recipe ticked or unticked by hand: the only way (besides Redo) to pick one this tool already did. */
  toggle(id: string): void {
    this.update((s) => {
      const next = new Set(s.selected);
      if (next.has(id)) {
        next.delete(id);
        this.explicit.delete(id);
      } else {
        next.add(id);
        this.explicit.add(id);
      }
      return { ...s, selected: next };
    });
  }

  /** What a bulk pick may take: without Redo, only recipes this tool has not done. */
  private bulk(recipes: readonly Recipe[], redo: boolean): Recipe[] {
    if (redo) return [...recipes];
    try {
      return this.done.notDone(recipes);
    } catch {
      return [...recipes];
    }
  }

  /** A bulk pick ("Select all", "All", "Missing details"): recipes already done stay out unless Redo is on. */
  selectOnly(recipes: readonly Recipe[]): void {
    this.explicit.clear();
    this.update((s) => ({ ...s, selected: new Set(this.bulk(recipes, s.redo).map((r) => r.id)) }));
  }

  /** "Redo recipes already tidied" (off by default, forgotten on leaving). Switched off, the done recipes a bulk pick
   * took are unticked again (ones ticked by hand stay). */
  setRedo(on: boolean): void {
    const s = this.flow.value;
    if (s.stage !== 'PICK' || s.redo === on) return;
    this.update((it) => ({
      ...it,
      redo: on,
      selected: on ? it.selected : new Set([...it.selected].filter((id) => !it.doneIds.has(id) || this.explicit.has(id))),
    }));
  }

  /** The recipes the one-tap run takes: new to this tool, or every recipe with Redo on. */
  allNew(): Recipe[] {
    return this.bulk(this.data.recipes.all(), this.flow.value.redo);
  }

  /** Is the person on a family account (count only in the confirm)? */
  private get family(): boolean {
    const r = this.flow.value.readiness;
    return r !== null && r.kind === 'Ready' && AiQuotas.family(r.quota);
  }

  /** The question to ask before a run of these recipes (over TIDY_CONFIRM_OVER), or null to go straight on. */
  confirmText(recipes: readonly Recipe[]): string | null {
    // A background tidy always asks (it sets actions aside), and says it runs in the background.
    if (this.wayFor(recipes) === 'background') return TidyBatchWords.confirm(recipes.length, this.backgroundActions(recipes), this.family);
    return tidyConfirmText(recipes.length, this.costFor(recipes), this.family);
  }

  /** The picked recipes, as a run would send them. */
  picked(s: AiTidyState<T> = this.flow.value): Recipe[] {
    return s.recipes.filter((r) => s.selected.has(r.id));
  }

  setReplace(on: boolean): void {
    this.update((s) => ({ ...s, replace: on }));
  }

  setAccepted(id: string, accepted: boolean): void {
    this.update((s) => ({ ...s, rows: s.rows.map((r) => (r.recipe.id === id ? { ...r, accepted } : r)) }));
  }

  /** Todd (2026-11-30): "Accept all" on every review: every suggestion accepted, then saved, in one tap. */
  acceptAllAndApply(): void {
    if (this.flow.value.stage !== 'REVIEW' || this.flow.value.busy) return;
    this.update((s) => ({ ...s, rows: s.rows.map((r) => ({ ...r, accepted: true })) }));
    this.applyAccepted();
  }

  stopRun(): void {
    this.update((s) => ({ ...s, stopping: true }));
  }

  /** Todd's change (1.0.34): one tap runs every recipe this tool has not done yet (all of them with Redo on). Over
   * TIDY_CONFIRM_OVER recipes it only starts once the person said yes to confirmText (confirmed). */
  runAllNew(confirmed = false): boolean {
    if (this.flow.value.stage !== 'PICK') return false;
    const fresh = this.allNew();
    if (fresh.length === 0 || (this.confirmText(fresh) !== null && !confirmed)) return false;
    const ids = new Set(fresh.map((r) => r.id));
    this.explicit.clear();
    this.update((s) => ({ ...s, selected: new Set(s.recipes.filter((r) => ids.has(r.id)).map((r) => r.id)) }));
    void this.run(true);
    return true;
  }

  /** Tidy everything marked recipes done in the same store: the "new" count is read again. */
  recount(): void {
    this.countDone();
  }

  /**
   * Reads the box again for the pick list (Todd, 2026-12-01: "organize ... doesn't show a list" in the family box). A
   * family or group box's Tidy up is made over an empty box that fills a moment later, so the list read at start was
   * empty while the "all new" count, re-counted after the box filled, was right. Only on the pick screen: a run or a
   * review is left alone.
   */
  reloadRecipes(): void {
    const s = this.flow.value;
    if (this.closed || s.stage !== 'PICK' || s.busy) return;
    this.load();
  }

  /** Resolves when the run it starts has reached its review (at once when it cannot start). A run over
   * TIDY_CONFIRM_OVER recipes needs confirmed (the person said yes to confirmText). */
  run(confirmed = false, instant = false): Promise<void> {
    const s = this.flow.value;
    if (s.stage !== 'PICK' || !canRun(s.readiness, this.needed(s)) || (this.blockedBy?.() ?? false)) return Promise.resolve();
    if (!confirmed && this.confirmText(this.picked(s)) !== null) return Promise.resolve();
    // Tidy in the background (2026-12-02): TIDY_BATCH_MIN_RECIPES or more go to the server as one job.
    if (!instant && this.wayFor(this.picked(s)) === 'background') {
      const picked = this.picked(s).map((r) => this.data.recipes.get(r.id)).filter((r): r is Recipe => r !== null);
      return this.runBackground(picked, s.replace);
    }
    this.runStarted = this.clock();
    this.update((it) => ({ ...it, stage: 'RUNNING', progress: [0, 0], stopping: false, error: null }));
    return (async () => {
      let run: AiRun<T>;
      try {
        // Read again: the review compares against what was sent, not against an old copy of the list.
        const picked = s.recipes.filter((r) => s.selected.has(r.id)).map((r) => this.data.recipes.get(r.id)).filter((r): r is Recipe => r !== null);
        run = await this.ask(
          picked,
          () => !this.flow.value.stopping,
          (done, total) => this.update((it) => ({ ...it, progress: [done, total] })),
          (soFar) => {
            this.runFile.write(this.saved(soFar, false, s.replace));
            // Todd's change (1.0.36): each recipe is done as soon as its answer is in, changed or not.
            this.done.markDone(soFar.results.map((r) => r[0]));
            this.countDone();
          },
        );
      } catch {
        run = { results: [], skipped: [], used: 0, stopped: FunctionsAiGateway.genericMessage };
      }
      this.runFile.write(this.saved(run, true, this.flow.value.replace));
      this.toReview(run);
    })();
  }

  private toReview(run: AiRun<T>, replace?: boolean): void {
    const changed: (readonly [Recipe, T])[] = [];
    const same: (readonly [Recipe, T])[] = [];
    for (const r of run.results) {
      let c: boolean;
      try {
        c = this.changes(r[0], r[1]);
      } catch {
        c = false; // a row that cannot be compared is left as it was, the others are kept
      }
      (c ? changed : same).push(r);
    }
    this.update((it) => ({
      ...it,
      stage: 'REVIEW',
      rows: changed.map((r) => ({ recipe: r[0], value: r[1], accepted: this.startAccepted })),
      skipped: [...run.skipped, ...same.map((r) => [r[0].title, 'nothing to change'] as const)],
      stopped: run.stopped,
      used: run.used,
      replace: replace ?? it.replace,
    }));
    // Todd's change (1.0.25): a review with nothing to apply is not kept for later.
    if (changed.length === 0) this.runFile.clear();
    // A background tidy with nothing to apply is over: the server's copy goes (Done then only resets the screen).
    const ready = this.flow.value.ready;
    if (changed.length === 0 && ready !== null && this.loop !== null) void this.loop.bg.done(ready.jobId);
    // Todd's change (1.0.34): nothing to change = done (until edited).
    this.done.markDone(same.map((r) => r[0]));
    this.countDone();
  }

  applyAccepted(): void {
    const s = this.flow.value;
    const rows = this.toApply(s);
    if (s.busy || rows.length === 0) return;
    this.update((it) => ({ ...it, busy: true, error: null }));
    try {
      const result = this.apply(
        rows.map((r) => [r.recipe, r.value] as const),
        s.replace,
      );
      this.runFile.clear();
      if (s.ready !== null && this.loop !== null) void this.loop.bg.done(s.ready.jobId);
      // Todd's change (1.0.34): every reviewed recipe is done now (as it is after applying, or as it was).
      this.done.markDone(s.rows.map((r) => this.data.recipes.get(r.recipe.id)).filter((r): r is Recipe => r !== null));
      this.countDone();
      this.update((it) => ({ ...it, busy: false, stage: 'DONE', result, ready: null }));
    } catch {
      this.update((it) => ({ ...it, busy: false, error: "Couldn't save all of that. Check Recent changes in Tidy up." }));
    }
  }

  undo(): void {
    const id = this.flow.value.result?.batchId ?? null;
    if (id === null || this.flow.value.busy) return;
    let r: UndoResult | null;
    try {
      r = this.data.tidy.undo(id);
    } catch {
      r = null;
    }
    this.update((it) => ({ ...it, busy: false, undone: r }));
  }

  close(): void {
    this.closed = true;
    this.userSub.close();
    this.loop?.close();
  }
}

export class OrganizeController extends AiTidyController<OrganizeSuggestion> {
  readonly startAccepted = true;
  readonly batchTool = 'organize' as const;
  protected backgroundRequests(recipes: readonly Recipe[]): TidyJobRequest[] {
    return TidyJobRequests.organize(recipes);
  }
  protected backgroundResults(c: TidyBatchCollected): (readonly [Recipe, OrganizeSuggestion])[] {
    return c.organized;
  }
  backgroundActions(recipes: readonly Recipe[]): number {
    return backgroundActions(0, recipes.length, 0, ActionCosts.of(this.quota, 'organize'));
  }
  startSelected(recipe: Recipe): boolean {
    return OrganizeLogic.needsOrganizing(recipe);
  }
  /** Requests: one per 20 recipes (costFor is the price). */
  usesFor(recipes: readonly Recipe[]): number {
    return OrganizeLogic.usesFor(recipes.length);
  }
  protected override requestPrice(quota: AiQuota | null): number {
    return ActionCosts.perGroup(quota, 'organize');
  }
  override get batchSize(): number {
    return OrganizeLogic.batch;
  }
  protected ask(recipes: readonly Recipe[], keepGoing: () => boolean, onProgress: (d: number, t: number) => void, onStep: (r: AiRun<OrganizeSuggestion>) => void) {
    return this.tidyAi.organize(recipes, { keepGoing, onProgress, onStep });
  }
  valueToJson(v: OrganizeSuggestion): Record<string, unknown> {
    return organizeToJson(v);
  }
  valueFromJson(j: unknown): OrganizeSuggestion | null {
    return organizeFromJson(j);
  }
  changes(recipe: Recipe, value: OrganizeSuggestion): boolean {
    return !recipeEquals(TidyFilters.applyOrganize(recipe, value, false), recipe) || !recipeEquals(TidyFilters.applyOrganize(recipe, value, true), recipe);
  }
  override writes(recipe: Recipe, value: OrganizeSuggestion, replace: boolean): boolean {
    return !recipeEquals(TidyFilters.applyOrganize(recipe, value, replace), recipe);
  }
  protected apply(rows: readonly (readonly [Recipe, OrganizeSuggestion])[], replace: boolean): ApplyResult {
    return this.data.tidy.applyOrganize(rows, replace);
  }
}

export class CleanUpController extends AiTidyController<CleanedText> {
  readonly startAccepted = null;
  readonly batchTool = 'cleanup' as const;
  protected backgroundRequests(recipes: readonly Recipe[]): TidyJobRequest[] {
    return TidyJobRequests.cleanUp(recipes);
  }
  protected backgroundResults(c: TidyBatchCollected): (readonly [Recipe, CleanedText])[] {
    return c.cleaned;
  }
  backgroundActions(recipes: readonly Recipe[]): number {
    return backgroundActions(this.usesFor(recipes), 0, 0);
  }
  startSelected(): boolean {
    return false;
  }
  usesFor(recipes: readonly Recipe[]): number {
    return recipes.filter((r) => TidyAi.canCleanUp(r)).length;
  }
  /** Todd's change (1.0.38): batch Clean up sends up to 6 recipes per call (the uses stay one per recipe). */
  override get batchSize(): number {
    return this.tidyAi.cleanUpPerCall;
  }
  protected ask(recipes: readonly Recipe[], keepGoing: () => boolean, onProgress: (d: number, t: number) => void, onStep: (r: AiRun<CleanedText>) => void) {
    return this.tidyAi.cleanUp(recipes, { keepGoing, onProgress, onStep });
  }
  valueToJson(v: CleanedText): Record<string, unknown> {
    return cleanedToJson(v);
  }
  valueFromJson(j: unknown): CleanedText | null {
    return cleanedFromJson(j);
  }
  changes(recipe: Recipe, value: CleanedText): boolean {
    return CleanUpLogic.diff(recipe, value).length > 0;
  }
  protected apply(rows: readonly (readonly [Recipe, CleanedText])[]): ApplyResult {
    return this.data.tidy.applyCleanUp(rows);
  }
}

// ------------------------------------------------------------------------------------------------ saved-run JSON

const texts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((e): e is string => typeof e === 'string') : []);
const allTexts = (x: unknown): string[] | null => (Array.isArray(x) && x.every((e) => typeof e === 'string') ? (x as string[]) : null);

export const organizeToJson = (v: OrganizeSuggestion): Record<string, unknown> => ({
  recipeId: v.recipeId,
  courses: [...v.courses],
  tags: [...v.tags],
  cuisine: v.cuisine,
  unsent: [...v.unsent],
});

export function organizeFromJson(j: unknown): OrganizeSuggestion | null {
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (typeof o['recipeId'] !== 'string' || typeof o['cuisine'] !== 'string') return null;
  const courses = texts(o['courses'])
    .map((w) => CourseLogic.fromName(w))
    .filter((c): c is Course => c !== null);
  return organizeSuggestion(o['recipeId'], courses, texts(o['tags']), o['cuisine'], texts(o['unsent']));
}

export const cleanedToJson = (v: CleanedText): Record<string, unknown> => ({ title: v.title, ingredients: [...v.ingredients], steps: [...v.steps], changes: [...v.changes] });

export function cleanedFromJson(j: unknown): CleanedText | null {
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const ing = allTexts(o['ingredients']);
  const steps = allTexts(o['steps']);
  const changes = allTexts(o['changes']);
  if (typeof o['title'] !== 'string' || ing === null || steps === null || changes === null) return null;
  return cleanedText(o['title'], ing, steps, changes);
}

// ------------------------------------------------------------------------------------------------ labels

/** Todd's change (1.0.25): progress as recipe ranges: "Recipes 21–40 of 940" or "Recipe 3 of 47". Null for one use. */
export function batchProgressLabel(done: number, batches: number, batchSize: number, recipes: number): string | null {
  if (batches <= 1 || batchSize < 1) return null;
  const total = Math.min(Math.max(recipes, (batches - 1) * batchSize + 1), batches * batchSize);
  const at = Math.min(Math.max(done, 0), batches - 1);
  if (batchSize === 1) return `Recipe ${at + 1} of ${total}`;
  const from = at * batchSize + 1;
  const to = Math.min(Math.max((at + 1) * batchSize, from), total);
  return `Recipes ${from}–${to} of ${total}`;
}

/** What a run will cover, before it starts: "940 recipes, about 141 actions" ([family]: "about 47 uses"). */
export const runSizeLabel = (recipes: number, cost: number, family = false): string =>
  `${recipes === 1 ? '1 recipe' : `${recipes} recipes`}, about ${family ? (cost === 1 ? '1 use' : `${cost} uses`) : cost === 1 ? '1 action' : `${cost} actions`}`;

/**
 * The price words on the Organize, Clean up and Tidy everything screens, the app's (AiTidyScreens.tsx) and the
 * website's (views/tidy.js). Todd 2026-12-02: in actions, as the rest of the app ("Organize: 3 actions per 20
 * recipes"), at the server's price (getQuota `costs`). A family account never spends actions: the server counts its own
 * uses (Organize 1 per 20 recipes), so its numbers stay in advanced feature uses.
 */
export const TidyCostWords = {
  amount: (n: number, family = false): string =>
    family ? (n === 1 ? '1 advanced feature use' : `${n} advanced feature uses`) : n === 1 ? '1 action' : `${n} actions`,
  /** Is the account in [r] a family one? (Not known yet = not.) */
  family: (r: AiReadiness | null): boolean => r !== null && r.kind === 'Ready' && AiQuotas.family(r.quota),
  checking: 'Checking how many actions you have…',
  noneLeft: (family = false): string => (family ? 'You have no advanced feature uses left for now.' : 'You have no actions left for now.'),
  /** "Uses 9 actions." (or "Uses up to 4 actions." when fewer are left). */
  price(r: AiReadiness | null, needed: number): string {
    const left = r !== null && r.kind === 'Ready' ? usesLeft(r.quota) : needed;
    const family = TidyCostWords.family(r);
    return left >= 1 && left < needed ? `Uses up to ${TidyCostWords.amount(left, family)}.` : `Uses ${TidyCostWords.amount(needed, family)}.`;
  },
  tooMany: (needed: number, left: number, family = false): string =>
    `All of these would take ${TidyCostWords.amount(needed, family)}. You have ${TidyCostWords.amount(left, family)} left, so it will stop after that many.`,
  used: (n: number, family = false): string => `Used ${TidyCostWords.amount(n, family)}.`,
  /** Organize's pick screen. */
  organizeIntro: (perGroup: number, family = false): string =>
    `Suggests courses, tags and cuisine (saved as a tag). ${TidyCostWords.amount(perGroup, family)} per 20 recipes.`,
  /** Clean up's pick screen (one per recipe, batch or not: the server's tidybatch price). */
  cleanUpIntro: (family = false): string => `Or pick recipes to clean up. ${TidyCostWords.amount(1, family)} per recipe.`,
};

export const MANY_BATCHES_MESSAGE = 'Advanced features can take several minutes on a large number of recipes.';
/** Seconds one use takes when none has finished yet (erring long). */
export const FALLBACK_SECONDS_PER_BATCH = 20;

/** The rough time left after done of total uses in elapsedMs. Null for a single use. */
export function timeLeftLabel(done: number, total: number, elapsedMs: number): string | null {
  if (total <= 1) return null;
  const left = Math.min(Math.max(total - done, 0), total);
  if (left === 0) return 'Almost done';
  const perBatch = done > 0 ? elapsedMs / 1000 / done : FALLBACK_SECONDS_PER_BATCH;
  const seconds = perBatch * left;
  if (seconds < 60) return 'Less than a minute left';
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? 'About 1 minute left' : `About ${minutes} minutes left`;
}
