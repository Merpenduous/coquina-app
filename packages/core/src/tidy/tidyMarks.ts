// A synced flag on every recipe for which Tidy up tools have already run on it (Todd, 2026-12-01: "oh my word - tidy
// up needs to have a flag on every recipe for what's been done. We don't want people accidentally re-running 10000
// recipes over and over again"; and, the same day, "don't have editing a recipe count as new again").
//
// The record is a FLAG per tool, not a fingerprint of the content: once a tool has looked at a recipe it stays done for
// that tool, edited or not, on every device, for every member, in every box. Each value is when that tool was done
// (epoch millis). It travels with the recipe as one field, `tidy`:
//
//   users/{uid}/recipes/{id}.tidy              the person's own recipes (synced per field, like every recipe field)
//   families/{fid}/familyBox/{id}.tidy         the family box and Friend Group boxes (server only: markFamilyBoxTidy)
//   groups/{gid}/recipes/{id}.tidy             a Cooking Class's shared copies (written by the sharer, like the copy)
//
// On the phone the person's own flags live in a table of their own, `recipe_tidy` (recipeDatabase.ts), beside Room's
// `recipes`, so recipe.db stays readable by older builds.
export type TidyFlagTool = 'cleanup' | 'organize' | 'simplify' | 'simplify_aggressive' | 'simplify_further';
export const TIDY_TOOLS: readonly TidyFlagTool[] = ['cleanup', 'organize', 'simplify', 'simplify_aggressive', 'simplify_further'];

/** tool -> when it was done (epoch millis). A tool not in it has not run on the recipe. */
export type TidyRecord = Readonly<Partial<Record<TidyFlagTool, number>>>;

const isTool = (k: string): k is TidyFlagTool => (TIDY_TOOLS as readonly string[]).includes(k);

export const TidyRecords = {
  /** The recipe field that holds it. */
  field: 'tidy',

  /** A stored or synced value back to a record (unknown tools and bad values left out). Null = nothing done. A `true`
   * (a hand-written flag) counts as done at time 1. */
  parse(v: unknown): TidyRecord | null {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Partial<Record<TidyFlagTool, number>> = {};
    for (const t of TIDY_TOOLS) {
      const x = (v as Record<string, unknown>)[t];
      if (typeof x === 'number' && Number.isFinite(x) && x > 0) out[t] = Math.trunc(x);
      else if (x === true) out[t] = 1;
    }
    return Object.keys(out).length === 0 ? null : out;
  },

  /** Always in TIDY_TOOLS order, so two copies of one record print (and compare) the same. */
  toJson(r: TidyRecord): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of TIDY_TOOLS) if (r[t] !== undefined) out[t] = r[t]!;
    return out;
  },

  has: (r: TidyRecord | null | undefined, tool: TidyFlagTool): boolean => r != null && r[tool] !== undefined,

  /** Both together: a tool done in either is done (the later time kept). */
  merge(a: TidyRecord | null, b: TidyRecord | null): TidyRecord | null {
    if (a === null) return b;
    if (b === null) return a;
    const out: Partial<Record<TidyFlagTool, number>> = {};
    for (const t of TIDY_TOOLS) {
      const x = a[t];
      const y = b[t];
      if (x !== undefined || y !== undefined) out[t] = Math.max(x ?? 0, y ?? 0);
    }
    return out;
  },

  equals(a: TidyRecord | null, b: TidyRecord | null): boolean {
    if (a === null || b === null) return a === b;
    return TIDY_TOOLS.every((t) => a[t] === b[t]);
  },

  /** r with tools marked done at `at` (a tool already done keeps its first time). */
  with(r: TidyRecord | null, tools: readonly TidyFlagTool[], at: number): TidyRecord {
    const out: Partial<Record<TidyFlagTool, number>> = { ...(r ?? {}) };
    for (const t of tools) if (out[t] === undefined) out[t] = Math.max(1, Math.trunc(at));
    return out;
  },

  /** Only the known tools are ever written: anything else is dropped. */
  clean: (r: TidyRecord | null): TidyRecord | null => (r === null ? null : TidyRecords.parse(TidyRecords.toJson(r))),
};

/** Where one box's flags are kept: the person's own recipes (synced), or a shared box's in-memory copy. */
export interface TidyMarks {
  get(id: string): TidyRecord | null;
  /** Marks tools done on these recipes at `at`; a tool already marked keeps its time. */
  mark(ids: readonly string[], tools: readonly TidyFlagTool[], at: number): void;
}

/** Memory only (tests, and a store made without a box). */
export class MemoryTidyMarks implements TidyMarks {
  private readonly m = new Map<string, TidyRecord>();
  get(id: string): TidyRecord | null {
    return this.m.get(id) ?? null;
  }
  mark(ids: readonly string[], tools: readonly TidyFlagTool[], at: number): void {
    for (const id of ids) this.m.set(id, TidyRecords.with(this.get(id), tools, at));
  }
}

/** A run larger than this asks first (Todd, 2026-12-01), with Cancel as the default. */
export const TIDY_CONFIRM_OVER = 50;

/** "Tidy 1,240 recipes? This uses about 1,240 actions." Family accounts see the count only (their actions are not
 * counted the same way). Null when the run is small enough to go without asking. */
export function tidyConfirmText(recipes: number, actions: number, family: boolean): string | null {
  if (recipes <= TIDY_CONFIRM_OVER) return null;
  const n = (x: number): string => x.toLocaleString('en-US');
  const what = `Tidy ${n(recipes)} recipes?`;
  return family ? what : `${what} This uses about ${actions === 1 ? '1 action' : `${n(actions)} actions`}.`;
}
