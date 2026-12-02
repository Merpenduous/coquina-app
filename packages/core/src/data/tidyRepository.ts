// Port of coquina_flutter lib/services/tidy/tidy_repository.dart (Kotlin core/tidy/TidyRepository.kt): applies what a
// person accepted on the Tidy up screens, through the normal repositories (so it syncs, only the changed fields, last
// write wins per field). Each item is re-read first: one that changed since the review is left alone. What was there
// before goes into the TidyStore so the batch can be undone.
//
// The repositories here are synchronous, so each call runs to the end before another can start: Kotlin's lock and
// NonCancellable have nothing left to guard.
import { GroceryLists, newId } from '../grocery/merger';
import { kx, type JsonElement } from '../kotlin/jsonElement';
import { recipeEquals, stepsEqual, type Recipe } from '../model/models';
import type { Step } from '../model/units';
import type { PantryItem } from '../model/models';
import { CleanUpLogic, type CleanedText } from '../tidy/cleanUp';
import { DuplicateFinder } from '../tidy/duplicates';
import type { OrganizeSuggestion } from '../tidy/organize';
import { applyPantryCleanUp, PantryCleanUpWords, type PantryCleanUpPlan, type PantryCleanUpResult } from '../pantry/pantryCleanUp';
import { pantryMergeRemoved, type PantryMerge } from '../tidy/pantryTidy';
import { TidyFilters } from '../tidy/tidyFilters';
import type { RecipeDatabase } from './recipeDatabase';
import { pantryItemEquals, type GroceryRepository, type PantryRepository, type PlanRepository, type RecipeRepository } from './repositories';
import { SyncMappers } from './syncOutboxWriter';
import { undoBatch, type PantryChange, type RecipeChange, type Repointed, type SourceChange, type TidyStore, type TidyTool, type UndoBatch } from './tidyStore';

/** changed = how many were written; stale = names left alone because they changed since the review. */
export interface ApplyResult {
  readonly changed: number;
  readonly stale: readonly string[];
  readonly batchId: string | null;
}
/** leftAlone = things edited again since, which Undo does not overwrite. */
export interface UndoResult {
  readonly restored: number;
  readonly leftAlone: number;
}

const LONG_MIN = Number.MIN_SAFE_INTEGER;
const LONG_MAX = Number.MAX_SAFE_INTEGER;
const strEq = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const recipesLabel = (n: number): string => (n === 1 ? '1 recipe' : `${n} recipes`);
const same = (a: PantryItem, b: PantryItem): boolean => pantryItemEquals({ ...a, updatedAt: 0 }, { ...b, updatedAt: 0 });

/** Field by field: what the batch changed goes back where it is still as the batch left it. Second = something wasn't. */
function putBack(
  now: ReadonlyMap<string, JsonElement>,
  before: ReadonlyMap<string, JsonElement>,
  after: ReadonlyMap<string, JsonElement>,
  ignore: ReadonlySet<string>,
): [Map<string, JsonElement>, boolean] {
  const out = new Map(now);
  let missed = false;
  for (const key of before.keys()) {
    if (ignore.has(key) || kx.equals(before.get(key), after.get(key))) continue;
    if (kx.equals(now.get(key), after.get(key))) out.set(key, before.get(key)!);
    else if (!kx.equals(now.get(key), before.get(key))) missed = true;
  }
  return [out, missed];
}

export class TidyRepository {
  constructor(
    private readonly db: RecipeDatabase,
    private readonly recipes: RecipeRepository,
    private readonly pantry: PantryRepository,
    private readonly plan: PlanRepository,
    private readonly grocery: GroceryRepository,
    private readonly store: TidyStore,
    private readonly clock: () => number,
    private readonly uid: () => string | null,
  ) {}

  applyOrganize(reviewed: readonly (readonly [Recipe, OrganizeSuggestion])[], replace: boolean): ApplyResult {
    return this.applyToRecipes(
      'ORGANIZE',
      (n) => `Organized ${recipesLabel(n)}`,
      reviewed,
      (now, seen) => strEq(now.courses, seen.courses) && strEq(now.tags, seen.tags) && now.title === seen.title,
      (now, s) => TidyFilters.applyOrganize(now, s, replace),
    );
  }

  applyCleanUp(reviewed: readonly (readonly [Recipe, CleanedText])[]): ApplyResult {
    return this.applyToRecipes('CLEAN_UP', (n) => `Cleaned up ${recipesLabel(n)}`, reviewed, CleanUpLogic.sameText, CleanUpLogic.apply);
  }

  /** Todd's change (1.0.39, "Tidy everything"): saves simplified steps, filed under Clean up. also = steps per recipe
   * id that also count as "not edited since" (the cleaned-up steps, when the same review cleaned it up first). */
  applySimplify(reviewed: readonly (readonly [Recipe, readonly Step[]])[], also: ReadonlyMap<string, readonly Step[]> = new Map()): ApplyResult {
    return this.applyToRecipes(
      'CLEAN_UP',
      (n) => `Simplified ${recipesLabel(n)}`,
      reviewed,
      (now, seen) => stepsEqual(now.steps, seen.steps) || (also.get(seen.id) !== undefined && stepsEqual(now.steps, also.get(seen.id)!)),
      (now, steps) => ({ ...now, simplifiedSteps: [...steps] }),
    );
  }

  private applyToRecipes<T>(
    tool: TidyTool,
    label: (n: number) => string,
    reviewed: readonly (readonly [Recipe, T])[],
    unchanged: (now: Recipe, seen: Recipe) => boolean,
    change: (r: Recipe, v: T) => Recipe,
  ): ApplyResult {
    const stale: string[] = [];
    const done: RecipeChange[] = [];
    // Remembered before the first write, as intended; corrected below to what was really written.
    const intended: RecipeChange[] = [];
    for (const [seen, value] of reviewed) {
      const now = this.recipes.get(seen.id);
      if (now === null || !unchanged(now, seen)) continue;
      const after = change(now, value);
      if (!recipeEquals(after, now)) intended.push({ before: now, after });
    }
    const batch = undoBatch(newId(), tool, label(intended.length), this.clock(), { uid: this.uid(), recipes: intended });
    if (intended.length > 0) this.remember(batch);
    for (const [seen, value] of reviewed) {
      let before: Recipe | null = null;
      const after = this.recipes.updateIf(seen.id, (now) => {
        before = now;
        if (!unchanged(now, seen)) return null;
        const c = change(now, value);
        return recipeEquals(c, now) ? null : c;
      });
      const b = before as Recipe | null;
      if (after !== null && b !== null) done.push({ before: b, after });
      else if (b === null || !unchanged(b, seen)) stale.push(seen.title);
    }
    if (done.length === 0) {
      this.forget(batch.id);
      return { changed: 0, stale, batchId: null };
    }
    this.remember({ ...batch, label: label(done.length), recipes: done });
    return { changed: done.length, stale, batchId: batch.id };
  }

  /** Merges others into keep: content of keep, everything personal from all of them. Plan entries, "from this recipe"
   * marks on the grocery list and the cook history move to the kept copy before the others are removed. Nothing
   * happens when any of them changed since the review. */
  mergeDuplicates(keep: Recipe, others: readonly Recipe[]): ApplyResult {
    const stale: Recipe[] = [];
    for (const seen of [keep, ...others]) {
      const now = this.recipes.get(seen.id);
      if (now === null || !DuplicateFinder.sameContent(now, seen)) stale.push(seen);
    }
    if (others.length === 0 || others.some((it) => it.id === keep.id) || stale.length > 0) {
      return { changed: 0, stale: stale.map((it) => it.title), batchId: null };
    }
    // Remembered before the first write, as intended: whatever happens next, the copies can be brought back.
    const allPlans = this.plan.range(LONG_MIN, LONG_MAX);
    const repointed: Repointed[] = others.map((other) => ({
      from: other.id,
      to: keep.id,
      planIds: allPlans.filter((it) => it.recipeId === other.id).map((it) => it.id),
      cookLogIds: this.db.cookLog.idsFor(other.id),
    }));
    let batch = undoBatch(newId(), 'DUPLICATES', `Merged ${others.length + 1} copies of ${keep.title}`, this.clock(), {
      uid: this.uid(),
      recipes: [{ before: keep, after: DuplicateFinder.merge(keep, others) }],
      removed: [...others],
      repointed,
    });
    this.remember(batch);
    let before: Recipe | null = null;
    const after = this.recipes.updateIf(keep.id, (now) => {
      before = now;
      return DuplicateFinder.sameContent(now, keep) ? DuplicateFinder.merge(now, others) : null;
    });
    if (after === null) {
      this.forget(batch.id);
      return { changed: 0, stale: [keep.title], batchId: null };
    }
    batch = { ...batch, recipes: [{ before: before as unknown as Recipe, after }] };
    this.remember(batch);
    const sources = new Map<string, SourceChange>();
    others.forEach((other, i) => {
      const moved = repointed[i]!;
      const entries = this.plan.range(LONG_MIN, LONG_MAX).filter((it) => moved.planIds.includes(it.id) && it.recipeId === other.id);
      if (entries.length > 0) this.plan.upsertAll(entries.map((it) => ({ ...it, recipeId: keep.id })));
      this.recipes.moveCooks(moved.cookLogIds, other.id, keep.id);
      for (const [b, a] of this.grocery.repointSource(GroceryLists.recipeSource(other.id), GroceryLists.recipeSource(keep.id))) {
        sources.set(a.id, { itemId: a.id, before: sources.get(a.id)?.before ?? b.sources, after: a.sources });
      }
    });
    if (sources.size > 0) this.remember({ ...batch, sources: [...sources.values()] });
    for (const it of others) this.recipes.delete(it.id);
    return { changed: others.length, stale: [], batchId: batch.id };
  }

  markNotDuplicates(recipes: readonly Recipe[]): void {
    this.store.update((d) => {
      const pairs: string[] = [];
      for (let i = 0; i < recipes.length; i++) for (const b of recipes.slice(i + 1)) pairs.push(DuplicateFinder.pairKey(recipes[i]!.id, b.id));
      const set = new Set([...d.notDuplicates, ...pairs]);
      return { ...d, notDuplicates: [...set] };
    });
  }

  notDuplicates(): Set<string> {
    return new Set(this.store.load().notDuplicates);
  }

  mergePantry(reviewed: readonly PantryMerge[]): ApplyResult {
    const stale: string[] = [];
    const changes: PantryChange[] = [];
    const label = (n: number): string => `Merged ${n} pantry item${n === 1 ? '' : 's'}`;
    // Remembered before the first write, as intended; corrected below to what was really written.
    const shelf = new Map(this.pantry.all().map((it) => [it.id, it] as const));
    const fresh = reviewed.filter((m) => m.items.every((seen) => shelf.get(seen.id) !== undefined && same(shelf.get(seen.id)!, seen)));
    const batch = undoBatch(newId(), 'PANTRY', label(fresh.length), this.clock(), {
      uid: this.uid(),
      pantry: fresh.flatMap((m): PantryChange[] => [
        { before: shelf.get(m.merged.id)!, after: m.merged },
        ...pantryMergeRemoved(m).map((it) => ({ before: shelf.get(it.id)!, after: null })),
      ]),
    });
    if (fresh.length > 0) this.remember(batch);
    for (const m of reviewed) {
      const now = new Map(this.pantry.all().map((it) => [it.id, it] as const));
      if (m.items.some((seen) => now.get(seen.id) === undefined || !same(now.get(seen.id)!, seen))) {
        stale.push(m.merged.name);
        continue;
      }
      const keptBefore = now.get(m.merged.id)!;
      this.pantry.upsert([m.merged]);
      const keptAfter = this.pantry.all().find((it) => it.id === m.merged.id)!;
      changes.push({ before: keptBefore, after: keptAfter });
      for (const it of pantryMergeRemoved(m)) {
        changes.push({ before: now.get(it.id)!, after: null });
        this.pantry.delete(it.id);
      }
    }
    if (changes.length === 0) {
      this.forget(batch.id);
      return { changed: 0, stale, batchId: null };
    }
    const merged = changes.filter((it) => it.after !== null).length;
    this.remember({ ...batch, label: label(merged), pantry: changes });
    return { changed: merged, stale, batchId: batch.id };
  }

  /**
   * Clean up pantry (pantry/pantryCleanUp.ts) on this account's own pantry, as one Tidy batch: Undo (here, or Tidy up's
   * Recent changes) puts every row back where it is still as the clean-up left it.
   */
  cleanUpPantry(plan: PantryCleanUpPlan, off: ReadonlySet<string>): PantryCleanUpResult & { readonly batchId: string | null } {
    const r = applyPantryCleanUp(this.pantry, plan, off);
    if (r.stale || r.changes.length === 0) return { ...r, batchId: null };
    const shelf = new Map(this.pantry.all().map((it) => [it.id, it] as const));
    const n = r.edited + r.merged;
    const batch = undoBatch(newId(), 'PANTRY', PantryCleanUpWords.applied(n).replace(/\.$/, ''), this.clock(), {
      uid: this.uid(),
      pantry: r.changes.map((c) => ({ before: c.before, after: c.after === null ? null : (shelf.get(c.after.id) ?? c.after) })),
    });
    this.remember(batch);
    return { ...r, batchId: batch.id };
  }

  /** Adds the batch, or corrects the one already there with the same id. */
  private remember(batch: UndoBatch): void {
    this.store.update((d) => ({ ...d, batches: [batch, ...d.batches.filter((it) => it.id !== batch.id)] }));
  }

  private forget(batchId: string): void {
    this.store.update((d) => ({ ...d, batches: d.batches.filter((it) => it.id !== batchId) }));
  }

  /** Todd's change (1.0.5): "Give ability to dismiss recent changes". The batch stops being offered for Undo; nothing
   * in the box changes. batchIds null = all of this account's. */
  dismiss(batchIds: ReadonlySet<string> | null = null): void {
    const me = this.uid();
    this.store.update((d) => ({ ...d, batches: d.batches.filter((it) => it.uid !== me || (batchIds !== null && !batchIds.has(it.id))) }));
  }

  /** What can be undone, newest first: this account's batches only. */
  undoable(): UndoBatch[] {
    const me = this.uid();
    return this.store.load().batches.filter((it) => it.uid === me);
  }

  /** Puts a batch back as new writes. Anything changed again since (here or on another phone) is left as it is now. */
  undo(batchId: string): UndoResult {
    const batch = this.undoable().find((it) => it.id === batchId);
    if (batch === undefined) return { restored: 0, leftAlone: 0 };
    let restored = 0;
    let leftAlone = 0;
    // A batch that was cut short can hold things that were never changed: those are fine as they are.
    for (const gone of batch.removed) {
      const now = this.recipes.get(gone.id);
      if (now === null) {
        this.recipes.save(gone);
        restored++;
      } else if (!DuplicateFinder.sameContent(now, gone)) {
        leftAlone++;
      }
    }
    for (const r of batch.repointed) {
      const entries = this.plan.range(LONG_MIN, LONG_MAX).filter((it) => r.planIds.includes(it.id) && it.recipeId === r.to);
      if (entries.length > 0) this.plan.upsertAll(entries.map((it) => ({ ...it, recipeId: r.from })));
      this.recipes.moveCooks(r.cookLogIds, r.to, r.from);
    }
    if (batch.sources.length > 0) {
      this.grocery.restoreSources(new Map(batch.sources.map((it) => [it.itemId, [it.before, it.after] as const])));
    }
    for (const c of batch.recipes) {
      let skipped = false;
      const written = this.recipes.updateIf(
        c.after.id,
        (now) => {
          const [back, missed] = putBack(SyncMappers.recipeFields(now), SyncMappers.recipeFields(c.before), SyncMappers.recipeFields(c.after), new Set(['updatedAt']));
          skipped = missed;
          return SyncMappers.decodeRecipe(now.id, back) ?? now;
        },
        true,
      );
      if (written === null || skipped) leftAlone++;
      else restored++;
    }
    const shelf = new Map(this.pantry.all().map((it) => [it.id, it] as const));
    for (const c of batch.pantry) {
      const now = shelf.get(c.before.id) ?? null;
      const after = c.after;
      if (after === null && now === null) {
        this.pantry.upsert([c.before]);
        restored++;
      } else if (after !== null && now !== null && same(now, after)) {
        this.pantry.upsert([c.before]);
        restored++;
      } else if (now !== null && same(now, c.before)) {
        // already as it was
      } else {
        leftAlone++;
      }
    }
    this.forget(batchId);
    return { restored, leftAlone };
  }
}
