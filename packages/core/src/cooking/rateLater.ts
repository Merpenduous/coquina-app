// Port of coquina_flutter lib/features/cooking/rate_later.dart (Todd's change 1.0.5: "How easy was this to make ...
// Ask about rating the meal but 30 minutes later."). Saving a cook asks how easy it was there and then; the meal itself
// is asked about `delayMs` later, once it has been eaten: a notification at that time (the same native reminder the
// meal trains use) and a "How was it?" prompt the next time the app is open after it.
//
// What is still to be asked lives in files/rate-later.json ({recipeId: dueAtMillis}, the Flutter app's own file), so a
// prompt survives the app being closed and an update from Flutter. Without files (tests) it is kept in memory.
import type { FilePort } from '../data/filePort';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { Recipe } from '../model/models';

/** Posts the "rate it" notification at a time (the native half) or only remembers it. */
export interface RateLaterNotifier {
  schedule(id: string, atMillis: number, title: string, text: string): void;
  cancel(id: string): void;
}

export class InProcessRateLaterNotifier implements RateLaterNotifier {
  readonly scheduled = new Map<string, readonly [number, string, string]>();
  schedule(id: string, atMillis: number, title: string, text: string): void {
    this.scheduled.set(id, [atMillis, title, text]);
  }
  cancel(id: string): void {
    this.scheduled.delete(id);
  }
}

/** One meal waiting to be rated. */
export interface RateLaterDue {
  readonly recipeId: string;
  readonly dueAt: number;
}

export class RateLater {
  /** How long after the cook the meal is asked about. */
  static readonly delayMs = 30 * 60 * 1000;
  static readonly fileName = 'rate-later.json';
  /** The reminder's id (one per recipe: cooking it again moves the reminder). */
  static reminderId = (recipeId: string): string => `rate-${recipeId}`;
  static pathIn = (filesDir: string): string => `${filesDir}/${RateLater.fileName}`;

  private memory: Map<string, number> | null = null;
  private readonly _changes = new MutableStateFlow(0);
  private readonly now: () => number;

  constructor(
    private readonly files: FilePort | null,
    private readonly path: string | null,
    readonly notifier: RateLaterNotifier = new InProcessRateLaterNotifier(),
    now?: () => number,
  ) {
    this.now = now ?? (() => Date.now());
  }

  /** Changes whenever something is asked for or answered (the prompt listens). */
  get changes(): StateFlow<number> {
    return this._changes;
  }

  private read(): Map<string, number> {
    if (this.memory !== null) return this.memory;
    const out = new Map<string, number>();
    if (this.files !== null && this.path !== null) {
      try {
        const bytes = this.files.read(this.path);
        if (bytes !== null) {
          const json = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
          if (json !== null && typeof json === 'object' && !Array.isArray(json)) {
            for (const [k, v] of Object.entries(json)) if (typeof v === 'number' && Number.isInteger(v)) out.set(k, v);
          }
        }
      } catch {
        // A broken file just means nothing is waiting.
      }
    }
    return (this.memory = out);
  }

  private write(m: Map<string, number>): void {
    this.memory = m;
    this._changes.value = this._changes.value + 1;
    if (this.files === null || this.path === null) return;
    try {
      this.files.write(this.path, new TextEncoder().encode(JSON.stringify(Object.fromEntries(m))));
    } catch {
      // Kept in memory for this run.
    }
  }

  /** After a saved cook of recipe: notify in delayMs, and ask when the app is next open after that. */
  ask(recipe: Pick<Recipe, 'id' | 'title'>): void {
    const due = this.now() + RateLater.delayMs;
    const m = new Map(this.read());
    m.set(recipe.id, due);
    this.write(m);
    this.notifier.schedule(RateLater.reminderId(recipe.id), due, `How was ${recipe.title}?`, 'Tap to rate it.');
  }

  /** The oldest meal whose time has come, or null. */
  due(): RateLaterDue | null {
    const now = this.now();
    let best: RateLaterDue | null = null;
    for (const [recipeId, dueAt] of this.read()) {
      if (dueAt > now) continue;
      if (best === null || dueAt < best.dueAt) best = { recipeId, dueAt };
    }
    return best;
  }

  /** When the next meal comes due (past or future), or null when nothing waits. */
  next(): number | null {
    let n: number | null = null;
    for (const v of this.read().values()) if (n === null || v < n) n = v;
    return n;
  }

  /** Rated, dismissed, or the recipe is gone: never asked again (and its notification, if still to come, cancelled). */
  done(recipeId: string): void {
    const m = new Map(this.read());
    this.notifier.cancel(RateLater.reminderId(recipeId));
    if (!m.delete(recipeId)) return;
    this.write(m);
  }

  pending(): ReadonlyMap<string, number> {
    return this.read();
  }
}
