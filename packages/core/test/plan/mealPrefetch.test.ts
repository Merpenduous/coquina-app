// Get today's meals ready (Todd, 2026-12-03): what to fetch ahead, the pure half (plan/mealPrefetch.ts).
import { expect, test } from 'vitest';
import { MealPrefetch, PREFETCH_MAX, PREFETCH_OPEN_FRESH_MS, type PrefetchAsk, type PrefetchSpot } from '../../src/plan/mealPrefetch';
import type { MealtimeEntry } from '../../src/plan/mealtime';

const TODAY = 20_425;
const DAY_MS = 86_400_000;
/** Times in tests are whole UTC days, so the day of a time is its epoch day (no time zone involved). */
const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);
const at = (day: number, hour = 9): number => day * DAY_MS + hour * 3_600_000;

const meal = (day: number, recipeId: string | null, course: string | null = 'DINNER', kind = 'RECIPE', isDeleted = false): MealtimeEntry => ({ epochDay: day, recipeId, course, kind, isDeleted });

/** Box recipes are 'b…' ids, own recipes 'o…' ids (with a backed-up photo when they end in 'p'); anything else is not here. */
const box = (recipeId: string, fid = 'fam1', hasPhoto = true): PrefetchSpot<string> => ({ kind: 'box', ref: recipeId, fid, id: recipeId, hasPhoto });
function ask(plans: MealtimeEntry[][], o: Partial<PrefetchAsk<string>> & { kept?: Record<string, number>; photos?: Set<string>; groups?: Record<string, string> } = {}): PrefetchAsk<string> {
  return {
    today: TODAY,
    plans,
    where: (rid) => (rid.startsWith('b') ? box(rid, o.groups?.[rid] ?? 'fam1') : rid.startsWith('o') ? { kind: 'own', photoRef: rid.endsWith('p') ? `ref-${rid}` : null } : null),
    keptAt: (s) => o.kept?.[s.id] ?? null,
    photoHere: (s) => (s.kind === 'own' ? o.photos?.has(s.photoRef ?? '') === true : o.photos?.has(s.id) === true),
    network: 'unmetered',
    dayOf,
    ...o,
  };
}
const ids = (a: PrefetchAsk<string>): string[] => MealPrefetch.plan(a).map((j) => j.recipeId);

test('today and tomorrow only: today first, each day by meal, then plan order; meals by name, leftovers and removed meals have nothing to get', () => {
  const plan = [
    meal(TODAY - 1, 'b-yesterday'),
    meal(TODAY + 1, 'b-tomorrow-breakfast', 'BREAKFAST'),
    meal(TODAY, 'b-dinner', 'DINNER'),
    meal(TODAY, 'b-snack', 'SNACKS'),
    meal(TODAY, 'b-lunch', 'LUNCH'),
    meal(TODAY, 'b-no-course', null), // Dinner, as the Plan shows it
    meal(TODAY, null, 'LUNCH', 'NOTE'),
    meal(TODAY, 'b-leftovers', 'DINNER', 'LEFTOVERS'),
    meal(TODAY, 'b-removed', 'DINNER', 'RECIPE', true),
    meal(TODAY + 2, 'b-day-after'),
  ];
  expect(ids(ask([plan]))).toEqual(['b-lunch', 'b-dinner', 'b-no-course', 'b-snack', 'b-tomorrow-breakfast']);
});

test("the place picked's plan first, then the person's own; a recipe planned twice (or in both plans) is got once", () => {
  const family = [meal(TODAY, 'b-family'), meal(TODAY + 1, 'b-shared'), meal(TODAY + 1, 'b-family')];
  const mine = [meal(TODAY, 'b-mine'), meal(TODAY, 'b-shared', 'LUNCH'), meal(TODAY + 1, 'b-mine-tomorrow')];
  expect(ids(ask([family, mine]))).toEqual(['b-family', 'b-shared', 'b-mine', 'b-mine-tomorrow']);
});

test('at most 10 recipes a run; ones already fresh do not count against it', () => {
  const plan = Array.from({ length: 14 }, (_, i) => meal(TODAY + (i % 2), `b${i}`));
  expect(MealPrefetch.plan(ask([plan]))).toHaveLength(PREFETCH_MAX);
  // The first four (fetched today, photos here) are skipped, so the cap reaches four further.
  const fresh = { b0: at(TODAY), b2: at(TODAY), b4: at(TODAY), b6: at(TODAY) };
  const got = ids(ask([plan], { kept: fresh, photos: new Set(Object.keys(fresh)) }));
  expect(got).toHaveLength(PREFETCH_MAX);
  expect(got).not.toContain('b0');
  expect(ids(ask([plan], { max: 3 }))).toEqual(['b0', 'b2', 'b4']);
});

test('skip what is fresh: a copy fetched today is not fetched again, one from yesterday (or kept without a time) is', () => {
  const plan = [meal(TODAY, 'b-today'), meal(TODAY, 'b-yesterday'), meal(TODAY, 'b-never'), meal(TODAY, 'b-all-here')];
  const jobs = MealPrefetch.plan(ask([plan], { kept: { 'b-today': at(TODAY, 1), 'b-yesterday': at(TODAY - 1, 23), 'b-all-here': at(TODAY) }, photos: new Set(['b-today', 'b-all-here']) }));
  expect(jobs.map((j) => [j.recipeId, j.recipe, j.photo])).toEqual([
    ['b-yesterday', true, true],
    ['b-never', true, true],
  ]);
  // Fetched today, photo not here yet: only the photo.
  const photoOnly = MealPrefetch.plan(ask([[meal(TODAY, 'b-x')]], { kept: { 'b-x': at(TODAY) } }));
  expect(photoOnly.map((j) => [j.recipe, j.photo])).toEqual([[false, true]]);
});

test("own recipes are already here: only a backed-up photo that isn't, and only on an unmetered network", () => {
  const plan = [meal(TODAY, 'o-local'), meal(TODAY, 'o-backedup-p'), meal(TODAY, 'o-kept-p'), meal(TODAY, 'gone-or-snapshot')];
  const jobs = MealPrefetch.plan(ask([plan], { photos: new Set(['ref-o-kept-p']) }));
  expect(jobs.map((j) => [j.recipeId, j.recipe, j.photo])).toEqual([['o-backedup-p', false, true]]);
});

test('the network: photos only when unmetered; recipes alone (a few KB) when the phone cannot tell; nothing on mobile data or offline', () => {
  const plan = [meal(TODAY, 'b1'), meal(TODAY, 'o-p')];
  expect(MealPrefetch.plan(ask([plan], { network: 'unmetered' })).map((j) => [j.recipeId, j.recipe, j.photo])).toEqual([
    ['b1', true, true],
    ['o-p', false, true],
  ]);
  expect(MealPrefetch.plan(ask([plan], { network: 'unknown' })).map((j) => [j.recipeId, j.recipe, j.photo])).toEqual([['b1', true, false]]);
  expect(MealPrefetch.plan(ask([plan], { network: 'metered' }))).toEqual([]);
  expect(MealPrefetch.plan(ask([plan], { network: 'offline' }))).toEqual([]);
});

test('a call tried today (it failed) is not tried again today; tomorrow it is', () => {
  const plan = [meal(TODAY, 'b1'), meal(TODAY + 1, 'b2')];
  const tried = new Set([MealPrefetch.recipeKey(TODAY, 'fam1', 'b1'), MealPrefetch.photoKey(TODAY, 'fam1/b1')]);
  expect(ids(ask([plan], { tried: (k) => tried.has(k) }))).toEqual(['b2']);
  expect(ids(ask([plan], { today: TODAY + 1, tried: (k) => tried.has(k) }))).toEqual(['b2']);
  expect(ids(ask([[meal(TODAY + 1, 'b1')]], { today: TODAY + 1, tried: (k) => tried.has(k) }))).toEqual(['b1']);
});

test('the same box recipe reached through two plan ids is one job', () => {
  const twice: PrefetchAsk<string> = { ...ask([[meal(TODAY, 'b-a'), meal(TODAY, 'b-b')]]), where: () => box('b-same') };
  expect(MealPrefetch.plan(twice)).toHaveLength(1);
});

test('a page opened within 15 minutes of a fetch uses that copy; later it asks the server as before', () => {
  const t = at(TODAY);
  expect(MealPrefetch.freshForOpen(t, t + 60_000)).toBe(true);
  expect(MealPrefetch.freshForOpen(t, t + PREFETCH_OPEN_FRESH_MS)).toBe(false);
  expect(MealPrefetch.freshForOpen(null, t)).toBe(false);
  expect(MealPrefetch.freshForOpen(t + 60_000, t)).toBe(false); // the clock went back: ask
});
