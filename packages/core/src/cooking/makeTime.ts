// Port of coquina_flutter lib/domain/cooking/make_time.dart. Todd's change (1.0.29): "Rating for meals should ...
// include your average time to make it." A cook is timed from the moment Cook mode opens to the moment it first
// reaches "You made it!". The recipe keeps a running total and a count, so the average needs no history.
import { copyRecipe, type Recipe } from '../model/models';

export const MakeTime = {
  /** Shorter than this is a skim through the steps, not a cook. */
  minSeconds: 60,
  /** Longer than this, Cook mode was left open (overnight, say): not counted. */
  maxSeconds: 12 * 60 * 60,

  /** The seconds a cook took, from startedAt to madeItAt (epoch ms), or null when it should not count. */
  secondsBetween(startedAt: number, madeItAt: number | null): number | null {
    if (madeItAt === null) return null;
    const seconds = Math.trunc((madeItAt - startedAt) / 1000);
    return seconds < MakeTime.minSeconds || seconds > MakeTime.maxSeconds ? null : seconds;
  },

  /** The recipe with one more timed cook of seconds (null: unchanged). */
  add: (r: Recipe, seconds: number | null): Recipe =>
    seconds === null ? r : copyRecipe(r, { makeSecondsTotal: r.makeSecondsTotal + seconds, makeTimedCount: r.makeTimedCount + 1 }),

  /** The recipe with one timed cook's seconds changed from `from` to `to` (null or 0: no time), for fixing a cook's
   * time (Todd, 2026-12-06: "I hit Finish by accident"). Never below zero. */
  change(r: Recipe, from: number | null, to: number | null): Recipe {
    let total = r.makeSecondsTotal;
    let count = r.makeTimedCount;
    if (from !== null && from > 0 && count > 0) {
      count -= 1;
      total = count === 0 ? 0 : Math.max(0, total - from);
    }
    if (to !== null && to > 0) {
      total += to;
      count += 1;
    }
    return total === r.makeSecondsTotal && count === r.makeTimedCount ? r : copyRecipe(r, { makeSecondsTotal: total, makeTimedCount: count });
  },

  /** Your time set by hand (Todd, 2026-12-06: "I already know how long it takes me"): the average becomes `minutes`,
   * kept with as many cooks behind it as before (at least one), so later cooks blend in at the same weight. null or 0
   * clears it. */
  setAverage(r: Recipe, minutes: number | null): Recipe {
    if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) return copyRecipe(r, { makeSecondsTotal: 0, makeTimedCount: 0 });
    const m = Math.min(MakeTime.maxSeconds / 60, Math.round(minutes));
    const count = Math.max(1, r.makeTimedCount);
    return copyRecipe(r, { makeSecondsTotal: m * 60 * count, makeTimedCount: count });
  },

  /** Minutes typed in a box ("45", " 90 "), or null for blank or not a number. */
  parseMinutes(s: string): number | null {
    const n = Number.parseInt(s.trim(), 10);
    return Number.isFinite(n) && n > 0 ? Math.min(MakeTime.maxSeconds / 60, n) : null;
  },

  /** The average in whole minutes (at least 1), or null before the first timed cook. */
  averageMinutes(r: Recipe): number | null {
    if (r.makeTimedCount <= 0 || r.makeSecondsTotal <= 0) return null;
    return Math.max(1, Math.round(r.makeSecondsTotal / r.makeTimedCount / 60));
  },

  /** "45 min", "1 hr", "1 hr 20 min". */
  format(minutes: number): string {
    if (minutes < 60) return `${minutes} min`;
    const h = Math.trunc(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
  },

  /** "Your average time to make it: 45 min (3 times)", or null before the first timed cook. */
  summary(r: Recipe): string | null {
    const avg = MakeTime.averageMinutes(r);
    if (avg === null) return null;
    const n = r.makeTimedCount;
    return `Your average time to make it: ${MakeTime.format(avg)} (${n === 1 ? 'once' : `${n} times`})`;
  },
};
