// Virtual time standing in for kotlinx-coroutines-test's runTest with advanceTimeBy / runCurrent (twin of coquina_flutter
// test/domain/virtual_time.dart). Timers come from this scheduler; promise continuations are native microtasks, which
// only run while the test awaits, so between two synchronous test steps nothing runs, as on a StandardTestDispatcher.
//   - runCurrent(): drains microtasks, then runs every timer due at or before now in (time, creation) order, draining
//     the microtasks each one schedules;
//   - advanceTimeBy(ms): the same for timers due strictly BEFORE now + ms, moving the clock to each one's time, then
//     sets the clock to now + ms. A timer due exactly at now + ms is left for the next runCurrent(), as in Kotlin.
import type { Scheduler } from '../src/cooktogether/progressWriter';

interface VTimer {
  due: number;
  seq: number;
  fn: () => void;
}

/** Lets every pending native microtask (and the ones they schedule) run. */
const drainMicrotasks = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class VirtualTime implements Scheduler {
  private now = 0;
  private seq = 0;
  private readonly timers: VTimer[] = [];

  get currentTime(): number {
    return this.now;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const t: VTimer = { due: this.now + Math.max(0, ms), seq: this.seq++, fn };
    this.timers.push(t);
    return t;
  }

  clearTimeout(handle: unknown): void {
    const i = this.timers.indexOf(handle as VTimer);
    if (i >= 0) this.timers.splice(i, 1);
  }

  /** A virtual `delay(ms)` for code under test. */
  delay(ms: number): Promise<void> {
    return new Promise((resolve) => this.setTimeout(resolve, ms));
  }

  runCurrent(): Promise<void> {
    return this.runWhile((due) => due <= this.now);
  }

  async advanceTimeBy(ms: number): Promise<void> {
    if (ms < 0) throw new RangeError('Can not advance time by a negative delay');
    const target = this.now + ms;
    if (target > this.now) await this.runWhile((due) => due < target);
    this.now = target;
  }

  private async runWhile(eligible: (due: number) => boolean): Promise<void> {
    for (;;) {
      await drainMicrotasks();
      let next: VTimer | null = null;
      for (const t of this.timers) {
        if (!eligible(t.due)) continue;
        if (next === null || t.due < next.due || (t.due === next.due && t.seq < next.seq)) next = t;
      }
      if (next === null) return;
      if (next.due > this.now) this.now = next.due;
      this.timers.splice(this.timers.indexOf(next), 1);
      next.fn();
    }
  }
}
