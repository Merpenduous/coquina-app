// Twins of coquina_flutter test/domain/plan/week_fill_mix_test.dart (the 1.0.7 slider), week_fill_mixed_test.dart (the
// 1.0.20 "Mixed" variety) and week_fill_slots_test.dart (the 1.0.12 slots). The settings-store check of the slots file
// (fillSlotsOf) belongs to the data layer and is not here.
import { describe, expect, test } from 'vitest';
import { KotlinRandom } from '../../src/kotlin/random';
import { recipe, recipeEquals, type Course, type MealSlot, type Recipe } from '../../src/model/models';
import { MealSlots, planEntry } from '../../src/model/plan';
import { ingredient } from '../../src/model/units';
import { mealKindClash, MealVariety, WeekFill, weekPickKey, type WeekDraft } from '../../src/plan/weekFill';

const DAY = 86400000;
const NO = new Map<string, number>();
const gen = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
const rnd = (seed: number) => ({ random: KotlinRandom.of(seed) });
const pickIds = (d: WeekDraft): string[] => d.picks.map((p) => p.recipe.id);

describe('the favorites/new slider (1.0.7)', () => {
  const now = 20000 * DAY;
  const nights = (n: number): number[] => gen(n, (i) => 20000 + i);
  const box = [...gen(6, (i) => recipe(`f${i}`, `Fave ${i}`, { favorite: true })), ...gen(6, (i) => recipe(`n${i}`, `New ${i}`))];

  test('split rounds half up and always adds up', () => {
    expect(WeekFill.split(7, 0)).toEqual([0, 7]);
    expect(WeekFill.split(7, 100)).toEqual([7, 0]);
    expect(WeekFill.split(7, 50)).toEqual([4, 3]);
    expect(WeekFill.split(6, 50)).toEqual([3, 3]);
    expect(WeekFill.split(5, 43)).toEqual([2, 3]);
    expect(WeekFill.split(0, 70)).toEqual([0, 0]);
    expect(WeekFill.split(4, 150)).toEqual([4, 0]);
    for (let n = 0; n <= 7; n++) {
      for (let p = 0; p <= 100; p += 5) {
        const [f, x] = WeekFill.split(n, p);
        expect(f + x).toBe(n);
        expect(f >= 0 && f <= n).toBe(true);
      }
    }
  });

  test('the live label', () => {
    expect(WeekFill.mixLabel(7, 43)).toBe('3 favorites, 4 new');
    expect(WeekFill.mixLabel(7, 100)).toBe('All 7 favorites');
    expect(WeekFill.mixLabel(7, 0)).toBe('All 7 new');
    expect(WeekFill.mixLabel(2, 50)).toBe('1 favorite, 1 new');
    expect(WeekFill.mixLabel(1, 100)).toBe('1 favorite');
    expect(WeekFill.mixLabel(0, 50)).toBe('Nothing open on those dates');
  });

  test('the mix picks that many of each, spread through the week, no repeats', () => {
    const d = WeekFill.draftMix(43, nights(7), box, [], NO, now, rnd(1));
    expect(d.picks).toHaveLength(7);
    const fav = d.picks.map((p) => p.recipe.favorite);
    expect(fav.filter(Boolean)).toHaveLength(3);
    expect(new Set(pickIds(d)).size).toBe(7);
    for (let i = 0; i + 2 < fav.length; i++) expect(fav[i] && fav[i + 1] && fav[i + 2]).toBe(false);
    expect(d.style).toBe('SOMETHING_NEW');
    expect(d.spare).toHaveLength(5);
  });

  test('all favorites and all new are the two ends', () => {
    const all = WeekFill.draftMix(100, nights(5), box, [], NO, now);
    expect(all.picks.every((p) => p.recipe.favorite)).toBe(true);
    expect(all.style).toBe('RECENT_FAVORITES');
    expect(WeekFill.draftMix(0, nights(5), box, [], NO, now).picks.every((p) => !p.recipe.favorite)).toBe(true);
  });

  test('one side short: the other fills in; nothing at all leaves picks empty', () => {
    const d = WeekFill.draftMix(100, nights(4), [recipe('f', 'Only Fave', { favorite: true }), ...box.slice(6)], [], NO, now);
    expect(d.picks).toHaveLength(4);
    expect(d.picks.filter((p) => p.recipe.favorite)).toHaveLength(1);
    expect(WeekFill.draftMix(50, nights(3), [], [], NO, now).picks).toEqual([]);
  });

  test('a recipe cooked lately counts as a favorite, not new; recipes already in the week are skipped', () => {
    const two = [recipe('a', 'Cooked Lately', { cookedCount: 1 }), recipe('b', 'Never')];
    const d = WeekFill.draftMix(0, nights(2), two, [planEntry('x', 20000, 'RECIPE', 'Never', { recipeId: 'b' })], new Map([['a', now - 3 * DAY]]), now);
    expect(pickIds(d)).toEqual(['a']);
  });
});

const WEEK = 20000; // a Monday's epoch day
const NOW = (WEEK + 7) * DAY;
const SEVEN = gen(7, (i) => WEEK + i);

describe('Mixed (1.0.20)', () => {
  const proteins = ['chicken thighs', 'ground beef', 'pork chops', 'ground turkey', 'lamb shoulder', 'salmon fillets', 'firm tofu', 'black beans'];
  const cuisines = ['Italian', 'Mexican', 'Chinese', 'Thai', 'Indian', 'Japanese', 'Greek', 'French'];
  /** Every protein with every cuisine: count recipes, half of them favorites. */
  const varied = (prefix: string, course: Course, count = 64): Recipe[] =>
    gen(count, (i) =>
      recipe(`${prefix}${i}`, `${prefix} dish ${i}`, {
        courses: [course],
        favorite: i % 2 === 0,
        tags: ['weeknight', cuisines[Math.floor(i / proteins.length) % cuisines.length]!],
        ingredients: [
          ingredient('2 tbsp olive oil', { name: 'olive oil' }),
          ingredient(`1 lb ${proteins[i % proteins.length]}`, { name: proteins[i % proteins.length]! }),
          ingredient('1 onion', { name: 'onion' }),
        ],
      }),
    );

  test('the name first, then the first ingredient that is one; broth and sauce are not', () => {
    expect(MealVariety.mainProtein(recipe('a', 'Chicken in Peanut Sauce'))).toBe('chicken');
    expect(MealVariety.mainProtein(recipe('a', 'Weeknight stew', {
      ingredients: [ingredient('4 cups chicken broth', { name: 'chicken broth' }), ingredient('2 lb beef chuck', { name: 'beef chuck' }), ingredient('1 lb bacon', { name: 'bacon' })],
    }))).toBe('beef');
    expect(MealVariety.mainProtein(recipe('a', 'Shrimp tacos'))).toBe('seafood');
    expect(MealVariety.mainProtein(recipe('a', 'Falafel', { ingredients: [ingredient('chickpeas')] }))).toBe('beans');
  });

  test('eggs count only when nothing else does', () => {
    expect(MealVariety.mainProtein(recipe('a', 'Meatballs', { ingredients: [ingredient('1 egg', { name: 'egg' }), ingredient('1 lb ground pork', { name: 'ground pork' })] }))).toBe('pork');
    expect(MealVariety.mainProtein(recipe('a', 'Frittata', { ingredients: [ingredient('8 eggs', { name: 'eggs' })] }))).toBe('eggs');
    expect(MealVariety.mainProtein(recipe('a', 'Pasta primavera'))).toBeNull();
  });

  test('a cuisine is a tag', () => {
    expect(MealVariety.cuisine(recipe('a', 'x', { tags: ['quick', 'Italian'] }))).toBe('italian');
    expect(MealVariety.cuisine(recipe('a', 'x', { tags: ['Tex-Mex'] }))).toBe('mexican');
    expect(MealVariety.cuisine(recipe('a', 'x', { tags: ['Middle Eastern'] }))).toBe('middle eastern');
    expect(MealVariety.cuisine(recipe('a', 'x', { tags: ['quick'] }))).toBeNull();
  });

  test('with enough variety no two days running share a protein or a cuisine, at any slider position', () => {
    const box = varied('d', 'DINNER');
    for (const percent of [0, 30, 50, 100]) {
      for (let seed = 0; seed < 25; seed++) {
        const d = WeekFill.draftMix(percent, SEVEN, box, [], NO, NOW, { ...rnd(seed), mixed: true });
        expect(d.picks).toHaveLength(7);
        expect(WeekFill.clashes(d.picks), `seed ${seed} at ${percent}%`).toBe(0);
      }
    }
  });

  test('Mixed keeps the slider counts: the same favorites and new as with it off', () => {
    const box = varied('d', 'DINNER');
    const favs = (d: WeekDraft): number => d.picks.filter((p) => p.recipe.favorite).length;
    const all = (d: WeekDraft): string[] => [...pickIds(d), ...d.spare.map((r) => r.id)].sort();
    for (let seed = 0; seed < 10; seed++) {
      const off = WeekFill.draftMix(30, SEVEN, box, [], NO, NOW, rnd(seed));
      const on = WeekFill.draftMix(30, SEVEN, box, [], NO, NOW, { ...rnd(seed), mixed: true });
      expect(favs(on)).toBe(favs(off));
      expect(all(on)).toEqual(all(off));
    }
  });

  test('every slot of the day before and after counts, planned meals too', () => {
    const box = [...varied('l', 'LUNCH'), ...varied('d', 'DINNER')];
    const open = new Map<MealSlot, number[]>([['LUNCH', SEVEN], ['DINNER', SEVEN]]);
    for (let seed = 0; seed < 25; seed++) {
      const d = WeekFill.draftMixSlots(50, open, box, [], NO, NOW, { ...rnd(seed), mixed: true });
      expect(d.picks).toHaveLength(14);
      expect(WeekFill.clashes(d.picks), `seed ${seed}`).toBe(0);
    }
    const planned = box.find((r) => r.id === 'd0')!; // chicken, Italian
    const entries = [planEntry('p', WEEK + 1, 'RECIPE', planned.title, { recipeId: planned.id })];
    const dinners = box.filter((r) => r.id.startsWith('d'));
    for (let seed = 0; seed < 25; seed++) {
      const d = WeekFill.draftMix(50, [WEEK, WEEK + 2], dinners, entries, NO, NOW, { ...rnd(seed), mixed: true });
      for (const p of d.picks) expect(mealKindClash(MealVariety.of(p.recipe), MealVariety.of(planned)), `seed ${seed} ${p.recipe.title}`).toBe(0);
    }
  });

  test('too little variety still fills every night (best effort)', () => {
    const box = gen(9, (i) => recipe(`c${i}`, `Chicken dish ${i}`, { courses: ['DINNER'], favorite: i % 2 === 0, tags: ['Italian'] }));
    const d = WeekFill.draftMix(50, SEVEN, box, [], NO, NOW, { ...rnd(3), mixed: true });
    expect(d.picks).toHaveLength(7);
    expect(d.short).toBe(0);
    expect(new Set(pickIds(d)).size).toBe(7);
  });

  test('some variety: repeats only where it cannot be helped', () => {
    const box = gen(8, (i) => recipe(`r${i}`, i < 6 ? `Chicken ${i}` : `Beef ${i}`, { courses: ['DINNER'], favorite: true }));
    const d = WeekFill.draftMix(100, SEVEN, box, [], NO, NOW, { ...rnd(5), mixed: true });
    expect(d.picks).toHaveLength(7);
    expect(WeekFill.clashes(d.picks)).toBeLessThanOrEqual(3);
    expect(d.picks.filter((p) => p.recipe.title.startsWith('Beef'))).toHaveLength(2);
  });

  test('off: the same draft as before, seed for seed; Mixed is deterministic for a seed', () => {
    const box = varied('d', 'DINNER', 20);
    const same = (a: WeekDraft, b: WeekDraft): boolean =>
      a.picks.length === b.picks.length && a.picks.every((p, i) => p.epochDay === b.picks[i]!.epochDay && recipeEquals(p.recipe, b.picks[i]!.recipe)) &&
      a.spare.length === b.spare.length && a.spare.every((r, i) => r.id === b.spare[i]!.id);
    for (let seed = 0; seed < 5; seed++) {
      expect(same(WeekFill.draftMix(50, SEVEN, box, [], NO, NOW, rnd(seed)), WeekFill.draftMix(50, SEVEN, box, [], NO, NOW, { ...rnd(seed), mixed: false }))).toBe(true);
    }
    const big = varied('d', 'DINNER');
    const run = (): WeekDraft => WeekFill.draftMix(50, SEVEN, big, [], NO, NOW, { ...rnd(11), mixed: true });
    expect(same(run(), run())).toBe(true);
  });
});

describe('slots (1.0.12)', () => {
  const box = [
    ...gen(8, (i) => recipe(`b${i}`, `Breakfast ${i}`, { courses: ['BREAKFAST'], favorite: i % 2 === 0 })),
    ...gen(8, (i) => recipe(`l${i}`, `Lunch ${i}`, { courses: ['LUNCH'] })),
    ...gen(8, (i) => recipe(`d${i}`, `Dinner ${i}`, { courses: ['DINNER'], favorite: i % 2 === 1 })),
    ...gen(3, (i) => recipe(`s${i}`, `Snack ${i}`, { courses: ['SNACKS'] })),
    recipe('both', 'Brunch bake', { courses: ['BREAKFAST', 'LUNCH'] }),
  ];

  test('a recipe fits a slot by its courses; dinner keeps the old dinner rule', () => {
    expect(WeekFill.fitsSlot(box[0]!, 'BREAKFAST')).toBe(true);
    expect(WeekFill.fitsSlot(box[0]!, 'DINNER')).toBe(false);
    expect(WeekFill.fitsSlot(box.at(-1)!, 'LUNCH')).toBe(true);
    expect(WeekFill.fitsSlot(recipe('x', 'Beef stew'), 'DINNER')).toBe(WeekFill.isDinner(recipe('x', 'Beef stew')));
    expect(WeekFill.fitsSlot(recipe('x', 'Beef stew'), 'SNACK')).toBe(false);
  });

  test('open days are per slot: a planned lunch does not close that day for dinner', () => {
    const entries = [planEntry('a', WEEK + 1, 'RECIPE', 'Soup', { course: 'LUNCH' }), planEntry('b', WEEK + 2, 'RECIPE', 'Stew')];
    expect(WeekFill.openDays(WEEK, WEEK, entries, 'LUNCH')).toEqual(SEVEN.filter((d) => d !== WEEK + 1));
    expect(WeekFill.openDays(WEEK, WEEK, entries, 'DINNER')).toEqual(SEVEN.filter((d) => d !== WEEK + 2));
    expect(WeekFill.openDays(WEEK, WEEK + 5, entries, 'SNACK')).toEqual([WEEK + 5, WEEK + 6]);
  });

  test('Plan my meals: open days over a range of dates, from today on', () => {
    const entries = [planEntry('b', WEEK + 9, 'RECIPE', 'Stew')];
    expect(WeekFill.openDays(WEEK + 3, WEEK + 4, entries, 'DINNER', WEEK + 10)).toEqual([WEEK + 4, WEEK + 5, WEEK + 6, WEEK + 7, WEEK + 8, WEEK + 10]);
  });

  test('several slots: each day gets one of each chosen slot, matching courses, never one recipe twice', () => {
    const open = new Map<MealSlot, number[]>([['BREAKFAST', gen(5, (i) => WEEK + i)], ['DINNER', SEVEN]]);
    const d = WeekFill.draftMixSlots(50, open, box, [], NO, NOW, rnd(7));
    expect(d.openNights).toBe(12);
    expect(d.picks).toHaveLength(12);
    expect(d.picks.filter((p) => p.slot === 'BREAKFAST')).toHaveLength(5);
    expect(d.picks.filter((p) => p.slot === 'DINNER')).toHaveLength(7);
    for (const p of d.picks) expect(WeekFill.fitsSlot(p.recipe, p.slot), `${p.recipe.title} as ${p.slot}`).toBe(true);
    expect(new Set(pickIds(d)).size).toBe(d.picks.length);
    expect(new Set(d.picks.map(weekPickKey)).size).toBe(d.picks.length);
    for (const p of d.picks.filter((x) => x.slot === 'DINNER')) expect(weekPickKey(p)).toBe(p.epochDay);
    for (let i = 1; i < d.picks.length; i++) {
      const a = d.picks[i - 1]!;
      const b = d.picks[i]!;
      expect(a.epochDay < b.epochDay || (a.epochDay === b.epochDay && MealSlots.index(a.slot) < MealSlots.index(b.slot))).toBe(true);
    }
  });

  test('too few recipes for a slot leaves the rest open instead of using another course', () => {
    const d = WeekFill.draftMixSlots(50, new Map<MealSlot, number[]>([['SNACK', SEVEN]]), box, [], NO, NOW, rnd(1));
    expect(d.openNights).toBe(7);
    expect(d.picks).toHaveLength(3);
    expect(d.picks.every((p) => p.recipe.courses.includes('SNACKS'))).toBe(true);
  });
});
