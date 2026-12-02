// Todd (2026-12-02): "When you do 'plan my week/month' give an option for including sounds goods." The Sounds good list
// (plan/soundsGood.ts) and Plan my meals with "Include Sounds good recipes" on and off (WeekFill's soundsGood option).
import { describe, expect, test } from 'vitest';
import { mealWish } from '../../src/family/family';
import type { CourtDay } from '../../src/foodcourt/foodCourt';
import { KotlinRandom } from '../../src/kotlin/random';
import { LocalDate } from '../../src/kotlin/time';
import { recipe, type Course, type MealSlot, type Recipe } from '../../src/model/models';
import { planEntry } from '../../src/model/plan';
import { ingredient } from '../../src/model/units';
import { SoundsGood } from '../../src/plan/soundsGood';
import { WeekFill, WeekDrafts, weekPickKey, type WeekDraft } from '../../src/plan/weekFill';

const DAY = 86400000;
const NO = new Map<string, number>();
const WEEK = 20000;
const NOW = WEEK * DAY;
const gen = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
const nights = (n: number, from = WEEK): number[] => gen(n, (i) => from + i);
const rnd = (seed: number) => ({ random: KotlinRandom.of(seed) });
const ids = (d: WeekDraft): string[] => d.picks.map((p) => p.recipe.id);
const box = [...gen(6, (i) => recipe(`f${i}`, `Fave ${i}`, { favorite: true })), ...gen(6, (i) => recipe(`n${i}`, `New ${i}`))];
const sg = gen(4, (i) => recipe(`s${i}`, `Sounds Good ${i}`));
const withSg = [...box, ...sg];

describe('Plan my meals: Include Sounds good recipes', () => {
  test('off (omitted or empty) is exactly the draft without the option', () => {
    for (const percent of [0, 50, 100]) {
      for (let seed = 0; seed < 10; seed++) {
        const plain = WeekFill.draftMix(percent, nights(7), withSg, [], NO, NOW, rnd(seed));
        const off = WeekFill.draftMix(percent, nights(7), withSg, [], NO, NOW, { ...rnd(seed), soundsGood: [] });
        expect(WeekDrafts.toString(off)).toBe(WeekDrafts.toString(plain));
        expect(off.soundsGood).toBeUndefined();
        const mixedPlain = WeekFill.draftMix(percent, nights(7), withSg, [], NO, NOW, { ...rnd(seed), mixed: true });
        const mixedOff = WeekFill.draftMix(percent, nights(7), withSg, [], NO, NOW, { ...rnd(seed), mixed: true, soundsGood: [] });
        expect(WeekDrafts.toString(mixedOff)).toBe(WeekDrafts.toString(mixedPlain));
      }
    }
  });

  test('off: the Sounds good recipes are just recipes (at All favorites, none of them is picked)', () => {
    for (let seed = 0; seed < 10; seed++) {
      const d = WeekFill.draftMix(100, nights(5), withSg, [], NO, NOW, rnd(seed));
      expect(ids(d).some((id) => id.startsWith('s'))).toBe(false);
    }
  });

  test('on: every Sounds good recipe is planned, spread out, and the slider splits the rest', () => {
    for (let seed = 0; seed < 10; seed++) {
      const d = WeekFill.draftMix(100, nights(7), withSg, [], NO, NOW, { ...rnd(seed), soundsGood: sg.slice(0, 2) });
      expect(d.picks).toHaveLength(7);
      expect(ids(d).filter((id) => id.startsWith('s')).sort()).toEqual(['s0', 's1']);
      expect(d.soundsGood).toBe(2);
      // the other 5 at All favorites are favorites
      expect(d.picks.filter((p) => !p.recipe.id.startsWith('s')).every((p) => p.recipe.favorite)).toBe(true);
      // spread: not both on the first two nights
      expect(ids(d).slice(0, 2).every((id) => id.startsWith('s'))).toBe(false);
      expect(new Set(ids(d)).size).toBe(7);
    }
    const half = WeekFill.draftMix(50, nights(7), withSg, [], NO, NOW, { ...rnd(3), soundsGood: sg.slice(0, 3) });
    expect(half.picks.filter((p) => p.recipe.id.startsWith('s'))).toHaveLength(3);
    expect(half.picks.filter((p) => p.recipe.favorite)).toHaveLength(2); // split(4, 50) = [2, 2]
    expect(half.picks.filter((p) => p.recipe.id.startsWith('n'))).toHaveLength(2);
    expect(WeekFill.mixLabel(half.openNights, 50, half.soundsGood)).toBe('3 Sounds good, 2 favorites, 2 new');
  });

  test('on: more Sounds good than nights fills every night with them, in the list order, the rest first for Swap', () => {
    const d = WeekFill.draftMix(50, nights(2), withSg, [], NO, NOW, { ...rnd(1), soundsGood: sg });
    expect(ids(d)).toEqual(['s0', 's1']);
    expect(d.spare.slice(0, 2).map((r) => r.id)).toEqual(['s2', 's3']);
    const swapped = WeekDrafts.swap(d, weekPickKey(d.picks[0]!));
    expect(swapped.picks[0]!.recipe.id).toBe('s2');
    expect(WeekFill.mixLabel(2, 50, 2)).toBe('All 2 Sounds good');
    expect(WeekFill.mixLabel(1, 50, 1)).toBe('1 Sounds good');
    expect(WeekFill.mixLabel(7, 43, 0)).toBe('3 favorites, 4 new');
  });

  test('on: it still keeps to the meal, the dates already planned, one per title and never twice', () => {
    const dessert = recipe('cake', 'Chocolate Cake', { courses: ['SNACKS'] });
    const lunch = recipe('wrap', 'Turkey Wrap', { courses: ['LUNCH'] });
    const planned = recipe('planned', 'Already Planned');
    const twin = recipe('twin', 'Fave 0'); // same title as a planned-in-range recipe
    const all = [...box, dessert, lunch, planned, twin];
    const entries = [planEntry('e1', WEEK, 'RECIPE', 'Already Planned', { recipeId: 'planned' }), planEntry('e2', WEEK + 1, 'RECIPE', 'Fave 0', { recipeId: 'f0' })];
    const open = WeekFill.openDays(WEEK, WEEK, entries, 'DINNER', WEEK + 6);
    expect(open).toEqual(nights(5, WEEK + 2));
    const d = WeekFill.draftMix(50, open, all, entries, NO, NOW, { ...rnd(2), soundsGood: [dessert, lunch, planned, twin] });
    expect(ids(d)).not.toContain('cake');
    expect(ids(d)).not.toContain('wrap');
    expect(ids(d)).not.toContain('planned');
    expect(ids(d)).not.toContain('twin');
    expect(d.soundsGood).toBeUndefined();
    expect(d.picks.every((p) => open.includes(p.epochDay))).toBe(true);

    // Over several meals, the lunch one goes to lunch, and nothing is used twice.
    const slots = new Map<MealSlot, number[]>([['LUNCH', nights(3)], ['DINNER', nights(3)]]);
    const lunches = gen(3, (i) => recipe(`l${i}`, `Lunch ${i}`, { courses: ['LUNCH'] as Course[] }));
    const both = recipe('both', 'Soup', { courses: ['LUNCH', 'DINNER'] as Course[] });
    const m = WeekFill.draftMixSlots(50, slots, [...box, ...lunches, lunch, both], [], NO, NOW, { ...rnd(4), soundsGood: [both, lunch] });
    const lunchIds = m.picks.filter((p) => p.slot === 'LUNCH').map((p) => p.recipe.id);
    expect(lunchIds).toContain('wrap');
    expect(lunchIds).toContain('both');
    expect(m.picks.filter((p) => p.recipe.id === 'both')).toHaveLength(1);
    expect(m.soundsGood).toBe(2);
    expect(new Set(m.picks.map((p) => p.recipe.id)).size).toBe(m.picks.length);
  });

  test('on: a family Sounds good that is not in My box (the family snapshot) can be planned', () => {
    const snapshot = recipe('fam1', 'Grandma Lasagna');
    const d = WeekFill.draftMix(50, nights(3), box, [], NO, NOW, { ...rnd(5), soundsGood: [snapshot] });
    expect(ids(d)).toContain('fam1');
  });

  test('on with Mixed: a Sounds good recipe keeps away from the same protein next door when another one can', () => {
    const chicken = (id: string, fav = false): Recipe =>
      recipe(id, `${id} chicken bake`, { favorite: fav, ingredients: [ingredient('1 lb chicken', { name: 'chicken' })] });
    const beef = recipe('sgBeef', 'Beef stew');
    const sgChicken = chicken('sgChicken');
    const entries = [planEntry('e', WEEK, 'RECIPE', 'c0 chicken bake', { recipeId: 'c0' })];
    const d = WeekFill.draftMix(100, [WEEK + 1], [chicken('c0', true), beef, sgChicken], entries, NO, NOW, { ...rnd(0), mixed: true, soundsGood: [sgChicken, beef] });
    expect(ids(d)).toEqual(['sgBeef']);
  });
});

describe('the Sounds good list', () => {
  const day = (iso: string): number => LocalDate.parse(iso).toEpochDay();
  const court = (iso: string, votes: [string, 'up' | 'down'][]): CourtDay => ({ day: iso, votes: new Map(votes) });

  test('Rate: thumbs up on My box recipes, the latest answer wins, newest first', () => {
    const days = [
      court('2026-12-01', [['m_a', 'up'], ['m_b', 'up'], ['m_c', 'down'], ['f_fam_x', 'up'], ['g_grp_y', 'up']]),
      court('2026-11-20', [['m_d', 'up']]),
      court('2026-12-02', [['m_b', 'down'], ['m_c', 'up']]),
    ];
    expect(SoundsGood.fromRate(days)).toEqual([
      { recipeId: 'c', since: day('2026-12-02') },
      { recipeId: 'a', since: day('2026-12-01') },
      { recipeId: 'd', since: day('2026-11-20') },
    ]);
    expect(SoundsGood.fromRate([])).toEqual([]);
  });

  test("family: planned ones too (round 4), most votes first, who said it; only the person's own for their own plan", () => {
    const wishes = [
      mealWish('w1', 'r1', 'One', 'me', { wishedAt: 10 * DAY }),
      mealWish('w2', 'r2', 'Two', 'sis', { wishedAt: 11 * DAY }),
      mealWish('w3', 'r2', 'Two', 'me', { wishedAt: 12 * DAY + 5 }),
      mealWish('w4', 'r3', 'Three', 'me', { wishedAt: 13 * DAY, plannedFor: 20, planEntryId: 'p' }),
    ];
    expect(SoundsGood.fromWishes(wishes)).toEqual([
      { recipeId: 'r2', since: 12, by: ['sis', 'me'] },
      { recipeId: 'r3', since: 13, by: ['me'] },
      { recipeId: 'r1', since: 10, by: ['me'] },
    ]);
    expect(SoundsGood.fromWishes(wishes, 'sis')).toEqual([{ recipeId: 'r2', since: 11, by: ['sis'] }]);
  });

  test('merge keeps the first place and the latest day', () => {
    expect(SoundsGood.merge([{ recipeId: 'a', since: 5 }, { recipeId: 'b', since: 1 }], [{ recipeId: 'b', since: 9 }, { recipeId: 'c', since: 2 }])).toEqual([
      { recipeId: 'a', since: 5 },
      { recipeId: 'b', since: 9 },
      { recipeId: 'c', since: 2 },
    ]);
    // and everyone who said it
    expect(SoundsGood.merge([{ recipeId: 'a', since: 5, by: ['me'] }], [{ recipeId: 'a', since: 3, by: ['sis', 'me'] }])).toEqual([{ recipeId: 'a', since: 5, by: ['me', 'sis'] }]);
  });

  test("Rate with the person's uid says who; the people choice keeps only the people picked", () => {
    const days = [court('2026-12-01', [['m_a', 'up']])];
    expect(SoundsGood.fromRate(days, 'me')).toEqual([{ recipeId: 'a', since: day('2026-12-01'), by: ['me'] }]);
    const marks = SoundsGood.merge(SoundsGood.fromRate(days, 'me'), [{ recipeId: 'b', since: 1, by: ['sis'] }, { recipeId: 'c', since: 1, by: ['dad', 'me'] }]);
    expect(SoundsGood.byPeople(marks, null).map((m) => m.recipeId)).toEqual(['a', 'b', 'c']);
    expect(SoundsGood.byPeople(marks, new Set(['me'])).map((m) => m.recipeId)).toEqual(['a', 'c']);
    expect(SoundsGood.byPeople(marks, new Set(['sis', 'dad'])).map((m) => m.recipeId)).toEqual(['b', 'c']);
    expect(SoundsGood.byPeople(marks, new Set())).toEqual([]);
  });

  test('a thumbs up years ago still counts until a later answer changes it (no expiry)', () => {
    const days = [court('2019-03-04', [['m_old', 'up'], ['m_gone', 'up']]), court('2026-12-01', [['m_gone', 'down']])];
    expect(SoundsGood.fromRate(days).map((m) => m.recipeId)).toEqual(['old']);
  });

  test('order: planning never drops one; the ones not planned or cooked since go first, then the least recently used', () => {
    const marks = [
      { recipeId: 'cookedAfter', since: 100 },
      { recipeId: 'cookedBefore', since: 100 },
      { recipeId: 'plannedAfter', since: 100 },
      { recipeId: 'plannedBefore', since: 100 },
      { recipeId: 'untouched', since: 100 },
    ];
    const cooked = new Map([
      ['cookedAfter', 101 * DAY + 3600000],
      ['cookedBefore', 99 * DAY],
    ]);
    const planned = [
      planEntry('p1', 100, 'RECIPE', 'x', { recipeId: 'plannedAfter' }),
      planEntry('p2', 90, 'RECIPE', 'x', { recipeId: 'plannedBefore' }),
      planEntry('p3', 95, 'NOTE', 'a note'),
    ];
    expect(SoundsGood.order(marks, cooked, planned).map((m) => m.recipeId)).toEqual(['cookedBefore', 'plannedBefore', 'untouched', 'plannedAfter', 'cookedAfter']);
    expect(SoundsGood.stillToTry(marks, cooked, planned)).toEqual(SoundsGood.order(marks, cooked, planned));
    // a later plan puts it further back; the list order breaks ties
    const later = [...planned, planEntry('p4', 105, 'RECIPE', 'x', { recipeId: 'cookedBefore' })];
    expect(SoundsGood.order(marks, cooked, later).map((m) => m.recipeId)).toEqual(['plannedBefore', 'untouched', 'plannedAfter', 'cookedAfter', 'cookedBefore']);
    expect(SoundsGood.order([{ recipeId: 'x', since: 1 }, { recipeId: 'y', since: 1 }], NO, [planEntry('a', 5, 'RECIPE', 'y', { recipeId: 'y' }), planEntry('b', 5, 'RECIPE', 'x', { recipeId: 'x' })]).map((m) => m.recipeId)).toEqual(['x', 'y']);
  });

  test('who said it, per box: your Rate answers on that box, the family or friend group wishes, a class\'s marks', () => {
    const days = [court('2026-12-01', [['m_a', 'up'], ['m_b', 'down'], ['f_fam_k1', 'up'], ['f_pals_k9', 'up'], ['g_cls_r1', 'up'], ['g_other_r1', 'up']])];
    const wishes = [mealWish('w1', 'a', 'A', 'sis', { wishedByName: 'Sis' }), mealWish('w2', 'k1', 'K', 'dad', { plannedFor: 3 }), mealWish('w3', 'k1', 'K', 'me')];
    const as = (m: Map<string, Set<string>>): Record<string, string[]> => Object.fromEntries([...m].map(([k, v]) => [k, [...v].sort()]));
    expect(as(SoundsGood.whoInBox({ kind: 'own' }, { me: 'me', days, wishes }))).toEqual({ a: ['me', 'sis'], k1: ['dad', 'me'] });
    expect(as(SoundsGood.whoInBox({ kind: 'family', familyId: 'fam' }, { me: 'me', days, wishes }))).toEqual({ a: ['sis'], k1: ['dad', 'me'] });
    expect(as(SoundsGood.whoInBox({ kind: 'family', familyId: 'pals' }, { me: 'me', days }))).toEqual({ k9: ['me'] });
    const groupMarks = new Map<string, Record<string, number>>([['r1', { ann: 5 }], ['r2', { me: 6, bob: 7 }]]);
    expect(as(SoundsGood.whoInBox({ kind: 'group', groupId: 'cls' }, { me: 'me', days, wishes, groupMarks }))).toEqual({ r1: ['ann', 'me'], r2: ['bob', 'me'] });
    expect(as(SoundsGood.whoInBox({ kind: 'own' }, { me: null, days }))).toEqual({});
  });

  test('the people offered: Anyone and You first, then by name; blocked people left out', () => {
    const who = new Map([['a', new Set(['me', 'zed'])], ['b', new Set(['amy', 'blocked'])]]);
    const names = new Map([['zed', 'Zed'], ['amy', 'amy'], ['blocked', 'Mallory']]);
    expect(SoundsGood.people(who, 'me', names, new Set(['blocked']))).toEqual([
      { uid: '*', name: 'Anyone' },
      { uid: 'me', name: 'You' },
      { uid: 'amy', name: 'amy' },
      { uid: 'zed', name: 'Zed' },
    ]);
    expect(SoundsGood.people(new Map([['a', new Set(['me'])]]), 'me', names)).toEqual([{ uid: 'me', name: 'You' }]);
    expect(SoundsGood.people(new Map([['a', new Set(['x'])]]), null, new Map())).toEqual([{ uid: '*', name: 'Anyone' }, { uid: 'x', name: 'Someone' }]);
    expect([...SoundsGood.withoutBlocked(who, new Set(['blocked'])).entries()].map(([k, v]) => [k, [...v]])).toEqual([['a', ['me', 'zed']], ['b', ['amy']]]);
  });

  test('recipes: in order, gone ones skipped', () => {
    const r = new Map([['a', recipe('a', 'A')], ['c', recipe('c', 'C')]]);
    expect(SoundsGood.recipes([{ recipeId: 'c', since: 0 }, { recipeId: 'b', since: 0 }, { recipeId: 'a', since: 0 }], (id) => r.get(id) ?? null).map((x) => x.id)).toEqual(['c', 'a']);
  });
});
