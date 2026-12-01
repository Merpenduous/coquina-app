// Tidy up on a shared box (Todd, 2026-12-01: "tidy up doesn't seem to work in family/group"). Tidy up's tools work on
// a DataContainer (its recipes, its undo list), and until now only on My box, whatever box the Recipes tab showed.
//
// A shared box gets its own small container, in memory: the recipes the person may change there are copied in, the
// same tools run on it (the same AI gate, so the same advanced features allowance and spend cap: no free path), and
// every recipe that then differs from what was loaded is saved back through the box's own path. For the family box
// that is updateFamilyBoxRecipe (the owner's change goes straight in, a member's waits for the owner's approval); for a
// group it is sharing the recipe again, which updates the person's own copy there (only the sharer may change a
// group's copy). Undo in the box's Tidy up saves the earlier version back the same way.
import type { Closeable } from '../cooktogether/cookTogether';
import { DataContainer } from '../data/dataContainer';
import { RecipeDatabase } from '../data/recipeDatabase';
import { prepareRoomDatabase } from '../data/roomSchema';
import type { SettingsStore } from '../settings/settingsStore';
import type { SqlPort } from '../data/sqlPort';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { copyRecipe, MY_BOX, recipeToJson, type Recipe } from '../model/models';

export type BoxSaveOutcome = 'updated' | 'pending';

/** Where a shared box's recipes come from and go back to. */
export interface BoxTidySource {
  /** "the family box", "Book club": for the screen. */
  readonly name: string;
  /** What the screen says about which recipes are included and where changes go. */
  readonly note: string;
  /** The recipes the person may change in the box, whole (their ids are the box's own). */
  load(): Promise<Recipe[]>;
  /** Saves one changed recipe back to the box. */
  save(edited: Recipe): Promise<BoxSaveOutcome>;
}

export interface BoxTidyState {
  readonly stage: 'LOADING' | 'READY' | 'FAILED';
  /** Recipes loaded (the ones the tools can change). */
  readonly count: number;
  /** Saved back since loading: straight in, and waiting for the owner. */
  readonly updated: number;
  readonly pending: number;
  readonly failed: number;
  readonly error: string | null;
}

const START: BoxTidyState = { stage: 'LOADING', count: 0, updated: 0, pending: 0, failed: 0, error: null };

/** What a recipe holds that Tidy up can change (times left out: every save sets them). */
export const tidyKey = (r: Recipe): string => JSON.stringify(recipeToJson(copyRecipe(r, { createdAt: 0, updatedAt: 0, boxId: MY_BOX })));

export class BoxTidy {
  private readonly stateFlow = new MutableStateFlow<BoxTidyState>(START);
  private readonly sent = new Map<string, string>();
  private sub: Closeable | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private again = false;
  private closed = false;

  constructor(
    /** The box's own container (BoxTidy.container). */
    readonly data: DataContainer,
    readonly source: BoxTidySource,
    private readonly o: { quietMs?: number } = {},
  ) {}

  /** A memory-only container sharing the person's settings (Advanced features, the Simplify strength) and no
   * account, so nothing in it is ever synced as their own recipes. */
  static container(sql: SqlPort, scratch: SqlPort, settings: SettingsStore, clock?: () => number): DataContainer {
    prepareRoomDatabase(sql, scratch, { wal: false });
    return new DataContainer(new RecipeDatabase(sql), settings, { clock });
  }

  get state(): StateFlow<BoxTidyState> {
    return this.stateFlow;
  }

  /** Loads the box's recipes, then saves back whatever the tools change. */
  async start(): Promise<void> {
    this.stateFlow.value = START;
    let rs: Recipe[];
    try {
      rs = await this.source.load();
    } catch (e) {
      this.stateFlow.value = { ...START, stage: 'FAILED', error: e instanceof Error ? e.message : "Couldn't read the box. Try again." };
      return;
    }
    if (this.closed) return;
    const here = rs.map((r) => copyRecipe(r, { boxId: MY_BOX }));
    this.data.recipes.addNew(here, this.data.clock(), { keepCreatedAt: true });
    this.sent.clear();
    for (const r of this.data.recipes.all()) this.sent.set(r.id, tidyKey(r));
    this.stateFlow.value = { ...START, stage: 'READY', count: here.length };
    this.sub = this.data.recipes.observeAll(() => this.soon());
  }

  private soon(): void {
    if (this.closed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.o.quietMs ?? 800);
  }

  /** Saves back every recipe that differs from what the box has, one at a time. */
  async flush(): Promise<void> {
    if (this.flushing !== null) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      do {
        this.again = false;
        for (const r of this.data.recipes.all()) {
          const k = tidyKey(r);
          if (this.sent.get(r.id) === k) continue;
          let outcome: BoxSaveOutcome | null = null;
          try {
            outcome = await this.source.save(r);
          } catch {
            outcome = null;
          }
          const s = this.stateFlow.value;
          if (outcome === null) {
            this.stateFlow.value = { ...s, failed: s.failed + 1 };
            // Marked as sent so it isn't tried over and over; a later change to it tries again.
            this.sent.set(r.id, k);
            continue;
          }
          this.sent.set(r.id, k);
          this.stateFlow.value = outcome === 'updated' ? { ...s, updated: s.updated + 1 } : { ...s, pending: s.pending + 1 };
        }
      } while (this.again && !this.closed);
    })();
    try {
      await this.flushing;
    } finally {
      this.flushing = null;
    }
  }

  /** Leaving the box's Tidy up: whatever changed in the last moment is saved back first. */
  async close(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.sub?.close();
    this.sub = null;
    if (this.stateFlow.value.stage === 'READY') await this.flush();
    this.closed = true;
  }
}
