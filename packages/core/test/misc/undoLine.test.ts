// Bug hunt 2026-12-03 (verify p2): the Undo line's time (8 s, held while touched) and the Plan's one Undo line (#15).
import { expect, test } from 'vitest';
import { PlanUndo, UNDO_LINE_MS, UndoLineClock, undoLineMs, type PlanUndoScope } from '../../src/misc/undoLine';

test('an Undo line stays 8 s; a line with nothing to tap 3 s', () => {
  expect(UNDO_LINE_MS).toEqual({ plain: 3000, action: 8000 });
  expect(undoLineMs(true)).toBe(8000);
  expect(undoLineMs(false)).toBe(3000);
});

test('the countdown stands still while a finger is on the line', () => {
  const c = new UndoLineClock(8000, 0);
  expect(c.remaining(5000)).toBe(3000);
  c.hold(5000);
  expect(c.held).toBe(true);
  expect(c.remaining(60000)).toBe(3000); // held for a minute: nothing ran
  c.release(60000);
  expect(c.remaining(61000)).toBe(2000);
  expect(c.remaining(70000)).toBe(0);
});

test('let go at the last moment: a second more, so it does not vanish under the finger', () => {
  const c = new UndoLineClock(8000, 0);
  c.hold(7900);
  c.release(9000);
  expect(c.remaining(9000)).toBe(1000);
  // Holding or letting go twice changes nothing.
  c.release(9500);
  expect(c.remaining(9500)).toBe(500);
  c.hold(9500);
  c.hold(9900);
  expect(c.remaining(20000)).toBe(500);
});

const now = (o: Partial<{ visible: boolean; weekStart: number; place: string | null; entryIds: ReadonlySet<string> }> = {}) => ({
  visible: true, weekStart: 100, place: null, entryIds: new Set(['a', 'b', 'c']), ...o,
});

test("the Plan's Undo line goes when the tab is left, the week or place changes, or its meal is gone (#15)", () => {
  const added: PlanUndoScope = { weekStart: 100, place: null, entryIds: ['a', 'b'] };
  expect(PlanUndo.keep(added, now())).toBe(true);
  expect(PlanUndo.keep(added, now({ visible: false }))).toBe(false); // another tab, or a screen over the Plan
  expect(PlanUndo.keep(added, now({ weekStart: 107 }))).toBe(false); // next week
  expect(PlanUndo.keep(added, now({ place: 'fam1' }))).toBe(false); // the family's plan now
  expect(PlanUndo.keep(added, now({ entryIds: new Set(['a', 'c']) }))).toBe(false); // b was removed
  // Remove's and Move's Undo take nothing off: only the tab, week and place count.
  const removed: PlanUndoScope = { weekStart: 100, place: null, entryIds: [] };
  expect(PlanUndo.keep(removed, now({ entryIds: new Set() }))).toBe(true);
  expect(PlanUndo.keep(removed, now({ weekStart: 93 }))).toBe(false);
});

test('what the line says after Plan my meals or the quick add', () => {
  expect(PlanUndo.addedText(1)).toBe('Added 1 meal.');
  expect(PlanUndo.addedText(5)).toBe('Added 5 meals.');
});
