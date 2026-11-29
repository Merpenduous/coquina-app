// Twin of coquina_flutter test/domain/plan/week_fill_test.dart: the Kotlin WeekFillTest cases, plus the exact orders
// kotlin-stdlib 2.4.21 draws on JDK 21 for several seeds (which pins the KotlinRandom port), isDinner and toString
// answers from the JVM probe.
import { describe, expect, test } from 'vitest';
import { KotlinRandom } from '../../src/kotlin/random';
import { recipe, type Course, type MealSlot, type PlanKind, type Recipe } from '../../src/model/models';
import { planEntry, type PlanEntry } from '../../src/model/plan';
import { WeekDrafts, WeekFill, weekPick, weekPickKey, type FillStyle, type WeekDraft } from '../../src/plan/weekFill';

const DAY = 86400000;
const NOW = 1000 * DAY;

const r = (id: string, f: { fav?: boolean; rating?: number; cooked?: number; title?: string; courses?: Course[]; tags?: string[] } = {}): Recipe =>
  recipe(id, f.title ?? `Title ${id}`, { favorite: f.fav ?? false, rating: f.rating ?? null, cookedCount: f.cooked ?? 0, courses: f.courses ?? [], tags: f.tags ?? [] });
const e = (d: number, slot: MealSlot | null, rec: string | null = null, kind: PlanKind = 'RECIPE'): PlanEntry =>
  planEntry(`e${d}${slot}`, d, kind, `Entry ${rec}`, { recipeId: rec, course: slot });
const draft = (style: FillStyle, box: Recipe[], f: { nights?: number[]; week?: PlanEntry[]; last?: Record<string, number>; seed?: number } = {}): WeekDraft =>
  WeekFill.draft(style, f.nights ?? [0, 1, 2, 3, 4, 5, 6], box, f.week ?? [], new Map(Object.entries(f.last ?? {})), NOW, KotlinRandom.of(f.seed ?? 1));
const ids = (d: WeekDraft): string[] => d.picks.map((p) => p.recipe.id);
const gen = (n: number, f: (i: number) => Recipe): Recipe[] => Array.from({ length: n }, (_, i) => f(i));
const show = (d: WeekDraft): string =>
  `picks=[${d.picks.map((p) => `${p.epochDay}:${p.recipe.id}`).join(', ')}] spare=[${d.spare.map((x) => x.id).join(', ')}] open=${d.openNights} short=${d.short}`;

test('onlyNightsWithoutADinner_fromToday', () => {
  const entries = [e(11, 'DINNER', 'a'), e(12, 'LUNCH', 'b'), e(13, 'DINNER', null, 'NOTE'), e(14, null, 'c')];
  expect(WeekFill.openNights(10, 11, entries)).toEqual([12, 15, 16]);
  expect(WeekFill.openNights(10, 17, [])).toEqual([]);
});

test('favorites_areHeartedRated4OrCookedLately', () => {
  const box = [r('heart', { fav: true }), r('four', { rating: 4 }), r('three', { rating: 3 }), r('lately', { cooked: 1 }), r('long', { cooked: 5 }), r('plain')];
  const d = draft('RECENT_FAVORITES', box, { last: { lately: NOW - 10 * DAY, long: NOW - 61 * DAY } });
  expect(new Set(ids(d))).toEqual(new Set(['heart', 'four', 'lately']));
  expect(d.short).toBe(4);
});

test('somethingNew_neverCookedFirst_thenLongestAgo', () => {
  const box = [r('recent', { cooked: 1 }), r('old', { cooked: 2 }), r('otherPhone', { cooked: 1 }), r('n1'), r('n2')];
  const d = draft('SOMETHING_NEW', box, { last: { recent: NOW - DAY, old: NOW - 90 * DAY } });
  expect(new Set(ids(d).slice(0, 2))).toEqual(new Set(['n1', 'n2']));
  expect(ids(d).slice(2)).toEqual(['otherPhone', 'old', 'recent']);
});

test('neverRepeatsInTheWeek_byRecipeOrTitle', () => {
  const box = [...gen(5, (i) => r(`a${i}`, { fav: true })), r('copy', { fav: true, title: 'TITLE  a1' }), r('planned', { fav: true })];
  const d = draft('RECENT_FAVORITES', box, { week: [e(0, 'LUNCH', 'planned')] });
  expect(d.picks).toHaveLength(5);
  expect(ids(d)).not.toContain('planned');
  expect(new Set(d.picks.map((p) => p.recipe.title.toLowerCase().replaceAll('  ', ' '))).size).toBe(d.picks.length);
});

test('dinnersOnly', () => {
  expect(WeekFill.isDinner(r('a'))).toBe(true);
  expect(WeekFill.isDinner(r('a', { courses: ['LUNCH', 'DINNER'], tags: ['dessert'] }))).toBe(true);
  expect(WeekFill.isDinner(r('a', { courses: ['BREAKFAST'] }))).toBe(false);
  expect(WeekFill.isDinner(r('a', { tags: ['Holiday Desserts'] }))).toBe(false);
});

test('swapAndRemove_neverDuplicate', () => {
  const d = draft('SOMETHING_NEW', gen(4, (i) => r(`a${i}`)), { nights: [1, 2, 3] });
  const swapped = WeekDrafts.swap(d, 2);
  expect(swapped.picks[1]!.recipe.id).toBe(d.spare[0]!.id);
  expect(swapped.spare.at(-1)!.id).toBe(d.picks[1]!.recipe.id);
  let x = d;
  for (let it = 0; it < 9; it++) x = WeekDrafts.swap(x, 1 + (it % 3));
  expect(new Set(ids(x)).size).toBe(3);
  expect(new Set([...ids(x), ...x.spare.map((y) => y.id)]).size).toBe(4);
  const removed = WeekDrafts.remove(d, 2);
  expect(removed.picks.map((p) => p.epochDay)).toEqual([1, 3]);
  expect(removed.short).toBe(0);
  expect(WeekDrafts.swap(removed, 2)).toBe(removed);
});

test('swap refreshes only the one meal tapped, and keeps its slot (1.0.28)', () => {
  const d = WeekDrafts.of('SOMETHING_NEW', [weekPick(5, r('b'), 'BREAKFAST'), weekPick(5, r('l'), 'LUNCH'), weekPick(5, r('d')), weekPick(6, r('d2'))], [r('s1'), r('s2')], 2);
  const lunch = WeekDrafts.swap(d, weekPickKey(d.picks[1]!));
  expect(ids(lunch)).toEqual(['b', 's1', 'd', 'd2']);
  expect(lunch.picks[1]!.slot).toBe('LUNCH');
  const dinner = WeekDrafts.swap(d, 5);
  expect(ids(dinner)).toEqual(['b', 'l', 's1', 'd2']);
  expect(dinner.picks[2]!.slot).toBe('DINNER');
});

test('nothingToPick', () => {
  const d = draft('RECENT_FAVORITES', [r('plain')]);
  expect(d.picks).toEqual([]);
  expect(WeekDrafts.canSwap(d)).toBe(false);
});

test('sidesBreadsAndTheLikeAreNotDinner_byTagOrName', () => {
  for (const t of ['Side Dish', 'Breads', 'Appetizers', 'Salad', 'Baking', 'Coffee', 'Ice Cream', 'Jam']) expect(WeekFill.isDinner(r('a', { tags: [t] })), t).toBe(false);
  for (const t of ['Vanilla Frosting', 'Garlic Bread', 'Pickled Onions', 'Pie Crust', 'Strawberry Jam', 'Ice Cream', 'Dry Rub']) expect(WeekFill.isDinner(r('a', { title: t })), t).toBe(false);
  for (const t of ['Chicken Pot Pie', 'Steak with Garlic Bread', 'Crab Cakes', 'Taco Salad', 'French Bread Pizza', 'Creamed Chicken']) expect(WeekFill.isDinner(r('a', { title: t })), t).toBe(true);
  expect(WeekFill.isDinner(r('a', { tags: ['Main dish', 'Pie'] }))).toBe(true);
});

test('somethingNew_knownDinnersBeforeRecipesThatSayNothing_beforeCookedOnes', () => {
  const box = [...gen(30, (i) => r(`plain${i}`)), r('d1', { courses: ['DINNER'] }), r('d2', { tags: ['Dinner'] }), r('cooked', { cooked: 1, courses: ['DINNER'] })];
  const d = draft('SOMETHING_NEW', box);
  expect(new Set(ids(d).slice(0, 2))).toEqual(new Set(['d1', 'd2']));
  expect(d.spare.at(-1)!.id).toBe('cooked');
});

describe("Random(seed) picks the JVM's order", () => {
  test('the drafts of the Kotlin tests (Random(1))', () => {
    expect(show(draft('RECENT_FAVORITES', [r('heart', { fav: true }), r('four', { rating: 4 }), r('three', { rating: 3 }), r('lately', { cooked: 1 }), r('long', { cooked: 5 }), r('plain')],
      { last: { lately: NOW - 10 * DAY, long: NOW - 61 * DAY } }))).toBe('picks=[0:lately, 1:four, 2:heart] spare=[] open=7 short=4');
    expect(show(draft('SOMETHING_NEW', [r('recent', { cooked: 1 }), r('old', { cooked: 2 }), r('otherPhone', { cooked: 1 }), r('n1'), r('n2')],
      { last: { recent: NOW - DAY, old: NOW - 90 * DAY } }))).toBe('picks=[0:n2, 1:n1, 2:otherPhone, 3:old, 4:recent] spare=[] open=7 short=2');
    expect(show(draft('RECENT_FAVORITES', [...gen(5, (i) => r(`a${i}`, { fav: true })), r('copy', { fav: true, title: 'TITLE  a1' }), r('planned', { fav: true })],
      { week: [e(0, 'LUNCH', 'planned')] }))).toBe('picks=[0:a2, 1:a4, 2:a0, 3:copy, 4:a3] spare=[] open=7 short=2');
    const d = draft('SOMETHING_NEW', gen(4, (i) => r(`a${i}`)), { nights: [1, 2, 3] });
    expect(show(d)).toBe('picks=[1:a2, 2:a1, 3:a3] spare=[a0] open=3 short=0');
    expect(show(WeekDrafts.swap(d, 2))).toBe('picks=[1:a2, 2:a0, 3:a3] spare=[a1] open=3 short=0');
    let x = d;
    for (let it = 0; it < 9; it++) x = WeekDrafts.swap(x, 1 + (it % 3));
    expect(show(x)).toBe('picks=[1:a1, 2:a3, 3:a0] spare=[a2] open=3 short=0');
    expect(show(WeekDrafts.remove(d, 2))).toBe('picks=[1:a2, 3:a3] spare=[a0, a1] open=3 short=0');
    expect(show(draft('RECENT_FAVORITES', [r('plain')]))).toBe('picks=[] spare=[] open=7 short=7');
    expect(show(draft('SOMETHING_NEW', [...gen(30, (i) => r(`plain${i}`)), r('d1', { courses: ['DINNER'] }), r('d2', { tags: ['Dinner'] }), r('cooked', { cooked: 1, courses: ['DINNER'] })]))).toBe(
      'picks=[0:d2, 1:d1, 2:plain6, 3:plain24, 4:plain12, 5:plain18, 6:plain3] spare=[plain29, plain23, plain7, ' +
        'plain26, plain0, plain11, plain21, plain15, plain5, plain1, plain19, plain2, plain14, plain13, plain9, ' +
        'plain10, plain20, plain27, plain28, plain8, plain25, plain17, plain22, plain16, plain4, cooked] open=7 short=0',
    );
  });

  test('wider shuffles, other seeds', () => {
    const expected: [number, string, string][] = [
      [42,
        'picks=[0:f15, 1:f0, 2:f6, 3:f16, 4:f3, 5:f8, 6:f11] spare=[f19, f18, f2, f10, f1, f17, f9, f12, f4, f14, f5, f7, f13] open=7 short=0',
        'picks=[0:n15, 1:n0, 2:n6, 3:n3, 4:n18, 5:n9, 6:n12] spare=[n16, n8, n11, n19, n2, n10, n1, n17, n4, n14, n5, n7, n13, c1, c3, c2, c0] open=7 short=0'],
      [0,
        'picks=[0:f1, 1:f11, 2:f15, 3:f7, 4:f17, 5:f12, 6:f0] spare=[f4, f19, f8, f9, f6, f16, f13, f2, f18, f5, f3, f10, f14] open=7 short=0',
        'picks=[0:n15, 1:n12, 2:n0, 3:n9, 4:n6, 5:n18, 6:n3] spare=[n1, n11, n7, n17, n4, n19, n8, n16, n13, n2, n5, n10, n14, c1, c3, c2, c0] open=7 short=0'],
      [-1,
        'picks=[0:f15, 1:f0, 2:f3, 3:f2, 4:f19, 5:f7, 6:f4] spare=[f12, f1, f18, f11, f8, f10, f13, f17, f16, f5, f9, f14, f6] open=7 short=0',
        'picks=[0:n15, 1:n0, 2:n3, 3:n12, 4:n18, 5:n9, 6:n6] spare=[n2, n19, n7, n4, n1, n11, n8, n10, n13, n17, n16, n5, n14, c1, c3, c2, c0] open=7 short=0'],
      [123456789,
        'picks=[0:f16, 1:f15, 2:f8, 3:f19, 4:f5, 5:f2, 6:f7] spare=[f11, f17, f9, f1, f13, f0, f12, f18, f3, f6, f14, f4, f10] open=7 short=0',
        'picks=[0:n15, 1:n9, 2:n0, 3:n12, 4:n18, 5:n3, 6:n6] spare=[n16, n8, n19, n5, n2, n7, n11, n17, n1, n13, n14, n4, n10, c1, c3, c2, c0] open=7 short=0'],
      [-2147483648,
        'picks=[0:f10, 1:f7, 2:f14, 3:f17, 4:f5, 5:f9, 6:f11] spare=[f1, f6, f18, f2, f16, f8, f0, f4, f3, f15, f19, f12, f13] open=7 short=0',
        'picks=[0:n9, 1:n6, 2:n18, 3:n0, 4:n3, 5:n15, 6:n12] spare=[n10, n7, n14, n17, n5, n11, n1, n2, n16, n8, n4, n19, n13, c1, c3, c2, c0] open=7 short=0'],
    ];
    for (const [seed, fav, fresh] of expected) {
      expect(show(draft('RECENT_FAVORITES', gen(20, (i) => r(`f${i}`, { fav: true })), { seed })), `fav20/${seed}`).toBe(fav);
      expect(show(draft('SOMETHING_NEW', [...gen(20, (i) => r(`n${i}`, { tags: i % 3 === 0 ? ['Supper'] : [] })), ...gen(4, (i) => r(`c${i}`, { cooked: i + 1 }))],
        { last: { c0: 5, c2: 3 }, seed })), `new20/${seed}`).toBe(fresh);
    }
  });
});

describe('JVM probe', () => {
  test('isDinner matches the JVM', () => {
    const titles: Record<string, boolean> = {
      'Ice Cream Sandwich': false, 'Pie Crust Pizza': true, 'Pickled Herring with Rice': true, 'Sweet Rolls': false, 'Roast and Gravy': true,
      "Shepherd's Pie": true, 'Banana Bread Pudding': false, Pickled: false, Ice: true, crust: true, 'Chocolate Ice  Cream!': false,
      'Crème Brûlée': true, 'Pot Roast': true, 'Sloppy Joes': true, 'Dinner Rolls': false, 'Main Rolls': false,
    };
    for (const [t, want] of Object.entries(titles)) expect(WeekFill.isDinner(r('a', { title: t })), `title ${t}`).toBe(want);
    const tags: Record<string, boolean> = {
      'Main course': true, 'Entrées': true, 'Side Dish': false, 'ice-cream': false, 'Ice Cream Cake': false, 'SUPPER CLUB': true,
      'Dessért': false, 'Drinks & More': false, Holiday: true,
    };
    for (const [t, want] of Object.entries(tags)) expect(WeekFill.isDinner(r('a', { tags: [t] })), `tag ${t}`).toBe(want);
  });

  test('toString matches the JVM', () => {
    const d = draft('SOMETHING_NEW', gen(4, (i) => r(`a${i}`)), { nights: [1, 2, 3] });
    const one: WeekDraft = { ...d, picks: [{ ...d.picks[0]!, recipe: recipe(d.picks[0]!.recipe.id, 'T') }], spare: [] };
    expect(WeekDrafts.toString(one)).toBe(
      'WeekDraft(style=SOMETHING_NEW, picks=[WeekPick(epochDay=1, recipe=Recipe(id=a2, title=T, description=, ' +
        'photo=null, photoRef=null, prepMinutes=null, cookMinutes=null, totalMinutes=null, servings=null, ' +
        'yieldText=null, sourceUrl=null, sourceName=null, ingredients=[], steps=[], simplifiedSteps=null, tags=[], ' +
        'courses=[], favorite=false, rating=null, notes=, boxId=my-box, cookedCount=0, createdAt=0, updatedAt=0))], ' +
        'spare=[], openNights=3, short=0)',
    );
  });

  test('short defaults to openNights - picks, and can be given', () => {
    expect(WeekDrafts.of('RECENT_FAVORITES', [], [], 7).short).toBe(7);
    expect(WeekDrafts.of('RECENT_FAVORITES', [], [], 7, 2).short).toBe(2);
  });
});
