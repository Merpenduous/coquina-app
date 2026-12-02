// db review CP-4: delta reads of family recipe snapshots and meal wishes (twin of the website's delta.js tests).
import { expect, test } from 'vitest';
import { FamilyDelta, FamilyDeltaCursors } from '../../src/family/familyDelta';

const DAY = 24 * 60 * 60 * 1000;

test('only the family recipe snapshots and wishes', () => {
  for (const p of ['families/f/recipes', 'families/f/mealWishes']) expect(FamilyDelta.isDeltaPath(p)).toBe(true);
  for (const p of ['families/f/plan', 'users/u/recipes', 'groups/g/recipes', 'families/f/recipes/x']) expect(FamilyDelta.isDeltaPath(p)).toBe(false);
});

test('planFor: whole the first time, after 30 days, or with a clock gone back; else from the mark', () => {
  const c = { s: 10, ns: 5, n: 3, full: 1000 };
  expect(FamilyDelta.planFor(null, 2000)).toEqual({ mode: 'full' });
  expect(FamilyDelta.planFor(c, 1000 + DAY)).toEqual({ mode: 'delta', cursor: c });
  expect(FamilyDelta.planFor(c, 1000 + 30 * DAY)).toEqual({ mode: 'full' });
  expect(FamilyDelta.planFor(c, 999)).toEqual({ mode: 'full' });
});

test('newestStamp / laterOf: the newest `_m` (seconds, then nanoseconds); unstamped docs are skipped', () => {
  const ts = (seconds: number, nanoseconds: number) => ({ _m: { seconds, nanoseconds } });
  expect(FamilyDelta.newestStamp([ts(5, 9), ts(6, 1), { title: 'old app' }, null, ts(6, 0)])).toEqual({ s: 6, ns: 1 });
  expect(FamilyDelta.newestStamp([{ title: 'x' }])).toBeNull();
  expect(FamilyDelta.laterOf(null, { s: 1, ns: 0 })).toEqual({ s: 1, ns: 0 });
  expect(FamilyDelta.laterOf({ s: 2, ns: 0 }, { s: 1, ns: 9 })).toEqual({ s: 2, ns: 0 });
});

test('cursors: kept per path in settings; junk reads as none; null forgets', () => {
  let stored: string | null = null;
  const settings = { familyDeltaCursors: () => stored, setFamilyDeltaCursors: (j: string | null) => { stored = j; } };
  const cs = new FamilyDeltaCursors(settings);
  expect(cs.get('families/f/recipes')).toBeNull();
  cs.set('families/f/recipes', { s: 1, ns: 2, n: 3, full: 4 });
  cs.set('families/f/mealWishes', { s: 5, ns: 6, n: 7, full: 8 });
  expect(new FamilyDeltaCursors(settings).get('families/f/recipes')).toEqual({ s: 1, ns: 2, n: 3, full: 4 });
  cs.set('families/f/recipes', null);
  expect(cs.get('families/f/recipes')).toBeNull();
  expect(cs.get('families/f/mealWishes')).toEqual({ s: 5, ns: 6, n: 7, full: 8 });
  stored = '{"families/f/recipes": {"s": -1, "ns": 0, "n": 0, "full": 0}}';
  expect(cs.get('families/f/recipes')).toBeNull();
  stored = 'not json';
  expect(cs.get('families/f/recipes')).toBeNull();
  cs.set('families/f/mealWishes', null);
  expect(stored).toBeNull();
});
