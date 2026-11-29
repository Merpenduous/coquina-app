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
