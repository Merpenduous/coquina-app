// Tidy up's flags on the recipes of one database (tidy/tidyMarks.ts): kept in recipe_tidy, and for the person's own
// recipes synced as the recipe's `tidy` field (users/{uid}/recipes/{id}.tidy) through the same outbox as every other
// recipe field. A shared box's in-memory container has one too (no account, so nothing is queued): BoxTidy loads it
// from the box and saves what changes back through the box's own path.
import type { Closeable } from '../cooktogether/cookTogether';
import { TidyRecords, type TidyMarks, type TidyRecord, type TidyFlagTool } from '../tidy/tidyMarks';
import type { RecipeDatabase } from './recipeDatabase';
import type { SyncOutboxWriter } from './syncOutboxWriter';

export class RecipeTidyMarks implements TidyMarks {
  constructor(
    private readonly db: RecipeDatabase,
    private readonly outbox: SyncOutboxWriter | null,
  ) {}

  private static read(text: string | null): TidyRecord | null {
    if (text === null) return null;
    try {
      return TidyRecords.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }

  get(id: string): TidyRecord | null {
    return RecipeTidyMarks.read(this.db.recipeTidy.get(id));
  }

  /** Every recipe's flags (for a box that saves them back). */
  all(): Map<string, TidyRecord> {
    const out = new Map<string, TidyRecord>();
    for (const [id, t] of this.db.recipeTidy.all()) {
      const r = RecipeTidyMarks.read(t);
      if (r !== null) out.set(id, r);
    }
    return out;
  }

  mark(ids: readonly string[], tools: readonly TidyFlagTool[], at: number): void {
    if (ids.length === 0 || tools.length === 0) return;
    this.db.transaction(() => {
      for (const id of new Set(ids)) {
        const was = this.get(id);
        const next = TidyRecords.with(was, tools, at);
        if (TidyRecords.equals(was, next)) continue;
        this.write(id, next, at);
      }
    });
  }

  /** A copied recipe's flags as they came with it (Todd, 2026-12-02: "pulls into or from your own box should pull flags
   * and everything as-is"): merged into any it has (a tool done in either stays done, the later time kept) and synced
   * like a mark. Unknown tools are dropped. */
  adopt(id: string, r: TidyRecord | null | undefined, at: number): void {
    const was = this.get(id);
    const next = TidyRecords.merge(was, TidyRecords.clean(r ?? null));
    if (next === null || TidyRecords.equals(was, next)) return;
    this.write(id, next, at);
  }

  /** Sets one recipe's flags as given (a shared box loading what it has). Not synced. */
  put(id: string, r: TidyRecord | null, at: number): void {
    const now = r === null ? null : JSON.stringify(TidyRecords.toJson(r));
    if (this.db.recipeTidy.get(id) !== now) this.db.recipeTidy.put(id, now, at);
  }

  private write(id: string, r: TidyRecord, at: number): void {
    this.db.recipeTidy.put(id, JSON.stringify(TidyRecords.toJson(r)), at);
    // Synced as the recipe's own `tidy` field. Signed out: the recipe is uploaded whole (flags included) at the next
    // sign-in, as any change made signed out is.
    const queued = this.outbox?.recipeTidy(id, r, at) ?? false;
    if (!queued && this.outbox !== null) this.db.writeQuietly('UPDATE recipes SET pendingSync = 1 WHERE id = ?', [id]);
  }

  /** Runs onChange after every change to the flags (BoxTidy saves them back). */
  observe(onChange: () => void): Closeable {
    let first = true;
    return this.db.watch(
      ['recipe_tidy'],
      () => null,
      () => {
        if (first) first = false;
        else onChange();
      },
    );
  }
}
