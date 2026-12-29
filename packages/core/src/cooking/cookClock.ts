// How long a cook really took (Todd, 2026-12-29): "corrected for people who plate and eat before closing it".
//
// Before, a cook was timed from Cook mode opening to "You made it!" (makeTime.ts). Someone who served dinner, ate,
// and only then tapped "I made this" had the whole meal counted as cooking. Now each page of Cook mode is timed on
// its own (the gather page included; return visits add up), and at "You made it!" a page that ran far past what it
// could have needed is counted as what it should have taken.
//
// The rules, all here so they can be tested without a phone:
//   - A page's time is the wall-clock time it was on screen, summed over every visit. Wall-clock stamps, not a
//     ticking counter, so a phone that slept or an app in the background loses nothing.
//   - What a page should take (expected): the times written in the step (TimerDetector) or the timers started on it
//     with any time added, whichever is more; a step with neither gets a modest allowance for hands-on work.
//   - At "You made it!", a page over 10 minutes AND over twice its expected time counts as its expected time.
//     Never while a timer started on that page is still running, and never below the time the step writes.
//   - The longest such page is asked about once, on the "You made it!" page; the others are trimmed quietly.
//   - The total still has to pass MakeTime's limits (1 minute to 12 hours) to count at all.
import { MakeTime } from './makeTime';

/** Time on each page so far, and the page showing now (null once the cook is stopped). */
export interface CookClockState {
  readonly ms: Readonly<Record<number, number>>;
  readonly at: { readonly page: number; readonly since: number } | null;
}

/** What is known about one page when the cook ends. */
export interface PageFacts {
  readonly page: number;
  /** The times the step itself writes ("simmer 20 minutes"), added up; 0 for none and for the gather page. */
  readonly writtenSeconds: number;
  /** The timers started on this page, each at its full length with any time added; 0 for none. */
  readonly timerSeconds: number;
  /** A timer started on this page is still running. */
  readonly timerRunning: boolean;
  /** Hands-on time for a page with no written time and no timer (CookClock.stepAllowance / gatherAllowance). */
  readonly allowanceSeconds: number;
}

export interface PageTime {
  readonly page: number;
  readonly actualSeconds: number;
  readonly expectedSeconds: number;
  /** What it counts as: the actual time, or the expected time when it ran over. */
  readonly countedSeconds: number;
  readonly trimmed: boolean;
}

/** The one question on the "You made it!" page. */
export interface CookTimeAsk {
  readonly page: number;
  /** "25": the whole time on the page, in minutes. */
  readonly allMinutes: number;
  /** The choices in minutes, shortest first, the last being all of it: [5, 10, 25]. */
  readonly options: readonly number[];
  /** The best guess, already picked: 5. */
  readonly pick: number;
  /** The least a typed answer may be: the time the step writes, in minutes (0 when it writes none). */
  readonly floorMinutes: number;
}

export interface CookEstimate {
  readonly pages: readonly PageTime[];
  readonly ask: CookTimeAsk | null;
}

const minutesUp = (seconds: number): number => Math.max(1, Math.ceil(seconds / 60));

export const CookClock = {
  /** A page must run past this before it can count as an overrun. */
  overSeconds: 10 * 60,
  /** ...and past this many times what it should have taken. */
  overFactor: 2,

  /** A step with no written time and no timer: 2 minutes, plus 1 for every 150 characters it runs to, at most 5. */
  stepAllowance: (text: string): number => Math.min(5, 2 + Math.floor(text.trim().length / 150)) * 60,
  /** The gather page: 1 minute, plus 15 seconds for each ingredient, at most 10 minutes. */
  gatherAllowance: (ingredients: number): number => Math.min(10 * 60, 60 + 15 * Math.max(0, ingredients)),

  /** Cook mode opened on [page] at [now] (epoch ms). */
  start: (page: number, now: number): CookClockState => ({ ms: {}, at: { page, since: now } }),

  /** The page on screen changed to [page] at [now]: the visit that just ended is added to its page. */
  move(s: CookClockState, page: number, now: number): CookClockState {
    if (s.at === null || s.at.page === page) return s;
    return { ...CookClock.stop(s, now), at: { page, since: now } };
  },

  /** "You made it!" at [now]: the last visit is added and the clock stops for good. */
  stop(s: CookClockState, now: number): CookClockState {
    if (s.at === null) return s;
    const spent = Math.max(0, now - s.at.since);
    return { ms: { ...s.ms, [s.at.page]: (s.ms[s.at.page] ?? 0) + spent }, at: null };
  },

  /** Whole seconds spent on [page], every visit added up. */
  seconds: (s: CookClockState, page: number): number => Math.trunc((s.ms[page] ?? 0) / 1000),

  /** What a page should take: its written time or its timers (the larger), else its allowance. */
  expected(f: PageFacts): number {
    const timed = Math.max(f.writtenSeconds, f.timerSeconds);
    return timed > 0 ? timed : f.allowanceSeconds;
  },

  /**
   * Every page's time, corrected, and the one question to ask (null when nothing ran over). [s] is the stopped
   * clock; a page with no facts (there should be none) counts as it was.
   */
  estimate(s: CookClockState, facts: readonly PageFacts[]): CookEstimate {
    const byPage = new Map(facts.map((f) => [f.page, f]));
    const pages: PageTime[] = Object.keys(s.ms)
      .map(Number)
      .sort((a, b) => a - b)
      .map((page) => {
        const actual = CookClock.seconds(s, page);
        const f = byPage.get(page);
        if (f === undefined) return { page, actualSeconds: actual, expectedSeconds: actual, countedSeconds: actual, trimmed: false };
        // Never below what the step writes, whatever the timers said.
        const expected = Math.max(CookClock.expected(f), f.writtenSeconds);
        const over = !f.timerRunning && actual > CookClock.overSeconds && actual > CookClock.overFactor * expected;
        return { page, actualSeconds: actual, expectedSeconds: expected, countedSeconds: over ? expected : actual, trimmed: over };
      });
    let longest: PageTime | null = null;
    for (const p of pages) if (p.trimmed && (longest === null || p.actualSeconds > longest.actualSeconds)) longest = p;
    if (longest === null) return { pages, ask: null };
    const all = Math.max(1, Math.round(longest.actualSeconds / 60));
    const pick = Math.min(all, minutesUp(longest.expectedSeconds));
    const options = [...new Set([pick, pick * 2, all])].filter((m) => m <= all).sort((a, b) => a - b);
    const floor = Math.ceil((byPage.get(longest.page)?.writtenSeconds ?? 0) / 60);
    return { pages, ask: { page: longest.page, allMinutes: all, options, pick, floorMinutes: Math.min(floor, all) } };
  },

  /** A typed answer made fit: whole minutes, no less than the step writes, no more than the page really ran. */
  clampAnswer(ask: CookTimeAsk, minutes: number): number {
    if (!Number.isFinite(minutes)) return ask.pick;
    return Math.min(ask.allMinutes, Math.max(ask.floorMinutes, Math.round(minutes)));
  },

  /**
   * The cook's seconds: every page as counted, with the asked page counted as [answerMinutes] (null: the best guess;
   * all of it: its real time to the second). Null when the total is outside MakeTime's limits, as before.
   */
  total(e: CookEstimate, answerMinutes: number | null = null): number | null {
    let seconds = 0;
    for (const p of e.pages) {
      if (e.ask !== null && p.page === e.ask.page && answerMinutes !== null) {
        const m = CookClock.clampAnswer(e.ask, answerMinutes);
        seconds += m >= e.ask.allMinutes ? p.actualSeconds : m * 60;
      } else seconds += p.countedSeconds;
    }
    return seconds < MakeTime.minSeconds || seconds > MakeTime.maxSeconds ? null : seconds;
  },

  /** "You were on step 9 for 25 minutes. Count it as:" */
  question: (ask: CookTimeAsk, stepNumber: number): string =>
    `You were on step ${stepNumber} for ${ask.allMinutes} ${ask.allMinutes === 1 ? 'minute' : 'minutes'}. Count it as:`,

  /** A choice's label: "5 min", or "All 25" for the last. */
  optionLabel: (ask: CookTimeAsk, minutes: number): string => (minutes >= ask.allMinutes ? `All ${ask.allMinutes}` : `${minutes} min`),
};
