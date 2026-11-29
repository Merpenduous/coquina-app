// Port of coquina_flutter lib/domain/cooktogether/progress_writer.dart (Kotlin ProgressWriter.kt).
//
// Kotlin runs this on a CoroutineScope with `delay` for the debounce and a Mutex so writes go one at a time. Here the
// debounce is a timer from a Scheduler (the real setTimeout in the app, a virtual clock in tests) and a send is an
// un-awaited promise behind a FIFO Mutex. A write never starts synchronously: like a launched coroutine, it waits for
// the event loop.
import { CookTogetherLimits, ProgressUpdates, type ProgressUpdate } from './cookTogether';

/** Where timers come from. */
export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realScheduler: Scheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, Math.max(0, ms)),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Kotlin's kotlinx.coroutines Mutex: FIFO, not reentrant. */
export class Mutex {
  private locked = false;
  private readonly waiters: (() => void)[] = [];

  get isLocked(): boolean {
    return this.locked;
  }

  tryLock(): boolean {
    if (this.locked) return false;
    this.locked = true;
    return true;
  }

  lock(): Promise<void> {
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  unlock(): void {
    if (!this.locked) throw new Error('This mutex is not locked');
    const next = this.waiters.shift();
    if (next === undefined) this.locked = false;
    else next();
  }

  async withLock<R>(action: () => R | Promise<R>): Promise<R> {
    await this.lock();
    try {
      return await action();
    } finally {
      this.unlock();
    }
  }
}

/** A cook's progress writes for one session, debounced: step changes within debounceMillis of each other become ONE
 * write of the latest step. start (joining) and done write at once; flush (leaving the screen) sends whatever is still
 * waiting. Nothing is written twice in a row unchanged; writes run one at a time, in order. A write that fails is
 * dropped (Kotlin runCatching); only a successful write counts as "last sent", so the same update offered again is
 * retried. */
export class ProgressWriter {
  private readonly writeLock = new Mutex();
  private pending: ProgressUpdate | null = null;
  private lastSent: ProgressUpdate | null = null;
  private latest: ProgressUpdate | null = null;
  private timer: unknown = null;

  constructor(
    private readonly name: string,
    private readonly write: (u: ProgressUpdate) => void | Promise<void>,
    readonly debounceMillis: number = CookTogetherLimits.debounceMillis,
    private readonly scheduler: Scheduler = realScheduler,
  ) {}

  /** Joined the session: write step 0 (or where they are) straight away. */
  start(step: number, totalSteps: number): void {
    this.sendNow(this.next(step, totalSteps, null));
  }

  /** Moved to another step: one write after debounceMillis of quiet. */
  step(step: number, totalSteps: number): void {
    this.pending = this.next(step, totalSteps, null);
    this.cancelTimer();
    this.timer = this.scheduler.setTimeout(() => {
      const toSend = this.pending;
      this.pending = null;
      this.timer = null;
      if (toSend !== null) void this.send(toSend);
    }, Math.max(0, this.debounceMillis));
  }

  /** "I made this": done = true, written at once (and kept true for any later step change). */
  done(totalSteps: number): void {
    this.sendNow(this.next(totalSteps, totalSteps, true));
  }

  /** Leaving: send anything still waiting now. */
  flush(): void {
    this.cancelTimer();
    const toSend = this.pending;
    this.pending = null;
    if (toSend !== null) void this.send(toSend);
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.scheduler.clearTimeout(this.timer);
    this.timer = null;
  }

  private sendNow(u: ProgressUpdate): void {
    this.cancelTimer();
    this.pending = null;
    void this.send(u);
  }

  private next(step: number, totalSteps: number, done: boolean | null): ProgressUpdate {
    const wasDone = this.latest?.done === true;
    const u = ProgressUpdates.bounded(ProgressUpdates.of(this.name, step, totalSteps, done ?? wasDone));
    this.latest = u;
    return u;
  }

  private send(u: ProgressUpdate): Promise<void> {
    return this.writeLock.withLock(async () => {
      if (ProgressUpdates.equals(this.lastSent, u)) return;
      try {
        await this.write(u);
      } catch {
        return; // Kotlin runCatching drops it; lastSent stays as it was
      }
      this.lastSent = u;
    });
  }
}
