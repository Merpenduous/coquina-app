// How long a cook took, corrected for plating and eating before closing it (Todd 2026-12-29). Each case is a cook
// walked through page by page with a made-up clock; the last test holds the screen to the rule.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CookClock, type CookClockState, type PageFacts } from '../../src/cooking/cookClock';
import { MakeTime } from '../../src/cooking/makeTime';

const MIN = 60_000;
/** A cook: [page, minutes on it] visits in order, stopped at the end. */
function cook(visits: readonly (readonly [number, number])[]): CookClockState {
  let now = 1_700_000_000_000;
  let s = CookClock.start(visits[0]![0], now);
  for (let i = 1; i < visits.length; i++) {
    now += visits[i - 1]![1] * MIN;
    s = CookClock.move(s, visits[i]![0], now);
  }
  return CookClock.stop(s, now + visits[visits.length - 1]![1] * MIN);
}
const page = (p: number, f: Partial<PageFacts> = {}): PageFacts => ({ page: p, writtenSeconds: 0, timerSeconds: 0, timerRunning: false, allowanceSeconds: 180, ...f });
const minutes = (s: number | null): number | null => (s === null ? null : s / 60);

test('a normal cook counts as it was, and nothing is asked', () => {
  const s = cook([[0, 4], [1, 6], [2, 8], [3, 22], [4, 5]]);
  const e = CookClock.estimate(s, [page(0), page(1), page(2), page(3, { writtenSeconds: 20 * 60 }), page(4)]);
  expect(e.ask).toBeNull();
  expect(e.pages.every((p) => !p.trimmed)).toBe(true);
  expect(minutes(CookClock.total(e))).toBe(45);
});

test('ate before finishing: the last step ran 25 minutes, the best guess is picked, and the question offers 5, 10 or all 25', () => {
  const s = cook([[0, 3], [1, 5], [2, 7], [3, 25]]);
  const e = CookClock.estimate(s, [page(0), page(1), page(2), page(3, { allowanceSeconds: 300 })]);
  expect(e.ask).toEqual({ page: 3, allMinutes: 25, options: [5, 10, 25], pick: 5, floorMinutes: 0 });
  expect(CookClock.question(e.ask!, 9)).toBe('You were on step 9 for 25 minutes. Count it as:');
  expect(e.ask!.options.map((m) => CookClock.optionLabel(e.ask!, m))).toEqual(['5 min', '10 min', 'All 25']);
  // Ignoring the question keeps the best guess.
  expect(minutes(CookClock.total(e))).toBe(20);
  expect(minutes(CookClock.total(e, 10))).toBe(25);
  expect(minutes(CookClock.total(e, 25))).toBe(40);
  // A typed number.
  expect(minutes(CookClock.total(e, 12))).toBe(27);
  expect(minutes(CookClock.total(e, 400))).toBe(40);
});

test('a long bake with a timer is never trimmed: the timer (with added time) is what the page should take', () => {
  const s = cook([[0, 5], [1, 50], [2, 4]]);
  // No time written in the step; a 40 minute timer was started and 5 minutes added.
  const e = CookClock.estimate(s, [page(0), page(1, { timerSeconds: 45 * 60 }), page(2)]);
  expect(e.ask).toBeNull();
  expect(minutes(CookClock.total(e))).toBe(59);
});

test('a long bake with no timer started still counts the time the step writes', () => {
  const written = [page(0), page(1, { writtenSeconds: 45 * 60 }), page(2)];
  // On the bake step for 50 minutes: within twice the written 45, so it counts in full.
  expect(minutes(CookClock.total(CookClock.estimate(cook([[0, 5], [1, 50], [2, 4]]), written)))).toBe(59);
  // On it for 2 hours (dinner was eaten): trimmed, but never below the 45 minutes it writes.
  const e = CookClock.estimate(cook([[0, 5], [1, 120], [2, 4]]), written);
  expect(e.ask).toMatchObject({ page: 1, pick: 45, options: [45, 90, 120], floorMinutes: 45 });
  expect(minutes(CookClock.total(e))).toBe(54);
  expect(CookClock.clampAnswer(e.ask!, 10)).toBe(45);
});

test('a page is never trimmed while a timer started on it is still running', () => {
  const s = cook([[0, 3], [1, 40]]);
  const e = CookClock.estimate(s, [page(0), page(1, { timerSeconds: 10 * 60, timerRunning: true })]);
  expect(e.ask).toBeNull();
  expect(minutes(CookClock.total(e))).toBe(43);
  // The same page once its timer has rung: 40 minutes against a 10 minute timer is an overrun.
  expect(CookClock.estimate(s, [page(0), page(1, { timerSeconds: 10 * 60 })]).ask).toMatchObject({ page: 1, pick: 10 });
});

test('a quick flip through the steps is still not a cook', () => {
  let s = CookClock.start(0, 0);
  for (let p = 1; p < 6; p++) s = CookClock.move(s, p, p * 5_000);
  const e = CookClock.estimate(CookClock.stop(s, 40_000), [0, 1, 2, 3, 4, 5].map((p) => page(p)));
  expect(e.ask).toBeNull();
  expect(CookClock.total(e)).toBeNull();
});

test('a long gap in the middle is trimmed; with two overruns only the longest is asked about and the other goes quietly', () => {
  const s = cook([[0, 4], [1, 90], [2, 6], [3, 30]]);
  const e = CookClock.estimate(s, [page(0), page(1), page(2), page(3)]);
  expect(e.ask).toMatchObject({ page: 1, allMinutes: 90, pick: 3 });
  expect(e.pages.filter((p) => p.trimmed).map((p) => p.page)).toEqual([1, 3]);
  // Step 4's half hour counts as its 3 minutes whatever is answered about step 2.
  expect(minutes(CookClock.total(e))).toBe(4 + 3 + 6 + 3);
  expect(minutes(CookClock.total(e, 90))).toBe(4 + 90 + 6 + 3);
});

test('time in the background counts: the clock is wall-clock stamps, so nothing is lost while nothing ticks', () => {
  // Opened at 0, the phone slept for 8 minutes, the next page was asked for at 8:00.
  const s = CookClock.stop(CookClock.move(CookClock.start(0, 0), 1, 8 * MIN), 14 * MIN);
  expect(CookClock.seconds(s, 0)).toBe(480);
  expect(minutes(CookClock.total(CookClock.estimate(s, [page(0), page(1)])))).toBe(14);
});

test('going back adds the visits up, and a page is judged on its whole time', () => {
  const s = cook([[0, 2], [1, 6], [2, 3], [1, 7], [2, 4]]);
  expect(CookClock.seconds(s, 1)).toBe(13 * 60);
  expect(CookClock.seconds(s, 2)).toBe(7 * 60);
  // 13 minutes on step 2 over two visits: past 10 minutes and past twice its 3, so it is an overrun.
  const e = CookClock.estimate(s, [page(0), page(1), page(2)]);
  expect(e.ask).toMatchObject({ page: 1, allMinutes: 13, pick: 3, options: [3, 6, 13] });
});

test('no steps: only the gather page is timed, and a recipe with nothing at all gives no time', () => {
  const gather = CookClock.estimate(cook([[0, 6]]), [page(0, { allowanceSeconds: CookClock.gatherAllowance(8) })]);
  expect(gather.ask).toBeNull();
  expect(minutes(CookClock.total(gather))).toBe(6);
  const nothing = CookClock.estimate(CookClock.stop(CookClock.start(0, 0), 0), []);
  expect(CookClock.total(nothing)).toBeNull();
});

test('the limits stay: under a minute and over 12 hours do not count', () => {
  expect(CookClock.total(CookClock.estimate(cook([[0, 0.5]]), [page(0)]))).toBeNull();
  // 13 hours on a step with a 13 hour timer still running: not trimmed, and past the limit.
  const long = CookClock.estimate(cook([[0, 13 * 60]]), [page(0, { timerSeconds: 13 * 3600, timerRunning: true })]);
  expect(CookClock.total(long)).toBeNull();
  expect(MakeTime.minSeconds).toBe(60);
  expect(MakeTime.maxSeconds).toBe(12 * 60 * 60);
});

test('the allowances are modest, and a written time or a timer replaces them', () => {
  expect(CookClock.stepAllowance('Stir.')).toBe(120);
  expect(CookClock.stepAllowance('x'.repeat(320))).toBe(240);
  expect(CookClock.stepAllowance('x'.repeat(5000))).toBe(300);
  expect(CookClock.gatherAllowance(0)).toBe(60);
  expect(CookClock.gatherAllowance(12)).toBe(240);
  expect(CookClock.gatherAllowance(500)).toBe(600);
  expect(CookClock.expected(page(1, { writtenSeconds: 600, timerSeconds: 900 }))).toBe(900);
  expect(CookClock.expected(page(1, { writtenSeconds: 600 }))).toBe(600);
  expect(CookClock.expected(page(1))).toBe(180);
});

test('moving to the page already showing, or after the cook stopped, changes nothing', () => {
  const s = CookClock.start(2, 0);
  expect(CookClock.move(s, 2, 5000)).toBe(s);
  const stopped = CookClock.stop(s, 9000);
  expect(CookClock.move(stopped, 3, 20_000)).toBe(stopped);
  expect(CookClock.stop(stopped, 30_000)).toBe(stopped);
});

test('Cook mode times pages with the clock and saves the corrected time, with no pop-up', () => {
  const screen = readFileSync(join(__dirname, '../../../../apps/mobile/src/ui/screens/CookScreen.tsx'), 'utf8');
  expect(screen).toContain('CookClock.start(');
  expect(screen).toContain('CookClock.move(');
  expect(screen).toContain('CookClock.estimate(');
  expect(screen).toContain('CookClock.total(');
  expect(screen).toContain('CookClock.question(');
  // The old whole-session time is gone from the save.
  expect(screen).not.toContain('MakeTime.secondsBetween(started');
});
