// Open to the meal I'm about to cook (Todd, 2026-12-02): the windows, once per window, recipe vs name only, the plan of
// the place picked, and never after a share, a link or a notification.
import { describe, expect, test } from 'vitest';
import { planEntry, type PlanEntry } from '../../src/model/plan';
import {
  BREAKFAST_WINDOW,
  DINNER_WINDOW,
  LUNCH_WINDOW,
  MEAL_WINDOWS,
  MEALTIME_AWAY_MS,
  Mealtime,
  type MealtimeAsk,
  type MealtimeEntry,
} from '../../src/plan/mealtime';
import { PreferencesFile, SettingsStore } from '../../src/settings/settingsStore';

const TODAY = 20424; // 2025-12-02
const at = (h: number, m = 0): number => h * 60 + m;

const dinner = planEntry('d1', TODAY, 'RECIPE', 'Chili', { recipeId: 'chili', course: 'DINNER' });
const lunch = planEntry('l1', TODAY, 'RECIPE', 'Soup', { recipeId: 'soup', course: 'LUNCH' });
const breakfast = planEntry('b1', TODAY, 'RECIPE', 'Pancakes', { recipeId: 'pancakes', course: 'BREAKFAST' });

function ask(over: Partial<MealtimeAsk<PlanEntry>> = {}): MealtimeAsk<PlanEntry> {
  return { enabled: true, launch: 'normal', midFlow: false, awayMs: null, epochDay: TODAY, minuteOfDay: at(17), lastShown: null, entries: [dinner, lunch, breakfast], ...over };
}

describe('windows', () => {
  test('breakfast 6-10, lunch 11-14, dinner 16-20, local; start counts, end does not', () => {
    expect(MEAL_WINDOWS.map((w) => [w.slot, w.startMinute, w.endMinute])).toEqual([
      ['BREAKFAST', 360, 600],
      ['LUNCH', 660, 840],
      ['DINNER', 960, 1200],
    ]);
    expect(Mealtime.windowAt(at(5, 59))).toBeNull();
    expect(Mealtime.windowAt(at(6))).toBe(BREAKFAST_WINDOW);
    expect(Mealtime.windowAt(at(9, 59))).toBe(BREAKFAST_WINDOW);
    expect(Mealtime.windowAt(at(10))).toBeNull();
    expect(Mealtime.windowAt(at(10, 59))).toBeNull();
    expect(Mealtime.windowAt(at(11))).toBe(LUNCH_WINDOW);
    expect(Mealtime.windowAt(at(13, 59))).toBe(LUNCH_WINDOW);
    expect(Mealtime.windowAt(at(14))).toBeNull();
    expect(Mealtime.windowAt(at(15, 59))).toBeNull();
    expect(Mealtime.windowAt(at(16))).toBe(DINNER_WINDOW);
    expect(Mealtime.windowAt(at(19, 59))).toBe(DINNER_WINDOW);
    expect(Mealtime.windowAt(at(20))).toBeNull();
    expect(Mealtime.windowAt(at(23, 59))).toBeNull();
    expect(Mealtime.windowAt(0)).toBeNull();
  });

  test('the windows can be changed in one place', () => {
    const late = [{ slot: 'DINNER' as const, startMinute: at(18), endMinute: at(22) }];
    expect(Mealtime.decide(ask({ windows: late })).kind).toBe('none');
    expect(Mealtime.decide(ask({ windows: late, minuteOfDay: at(21) }))).toMatchObject({ kind: 'recipe', recipeId: 'chili' });
  });

  test('each boundary opens the right meal', () => {
    expect(Mealtime.decide(ask({ minuteOfDay: at(6) }))).toMatchObject({ kind: 'recipe', recipeId: 'pancakes', slot: 'BREAKFAST' });
    expect(Mealtime.decide(ask({ minuteOfDay: at(9, 59) }))).toMatchObject({ kind: 'recipe', recipeId: 'pancakes' });
    expect(Mealtime.decide(ask({ minuteOfDay: at(10) }))).toEqual({ kind: 'none', reason: 'noWindow' });
    expect(Mealtime.decide(ask({ minuteOfDay: at(11) }))).toMatchObject({ kind: 'recipe', recipeId: 'soup', slot: 'LUNCH' });
    expect(Mealtime.decide(ask({ minuteOfDay: at(14) }))).toEqual({ kind: 'none', reason: 'noWindow' });
    expect(Mealtime.decide(ask({ minuteOfDay: at(16) }))).toMatchObject({ kind: 'recipe', recipeId: 'chili', slot: 'DINNER' });
    expect(Mealtime.decide(ask({ minuteOfDay: at(20) }))).toEqual({ kind: 'none', reason: 'noWindow' });
  });

  test('local time from a Date', () => {
    const d = new Date(2025, 11, 2, 17, 45);
    expect(Mealtime.localNow(d)).toEqual({ epochDay: TODAY, minuteOfDay: at(17, 45) });
    expect(Mealtime.localNow(new Date(2025, 11, 2, 0, 0))).toEqual({ epochDay: TODAY, minuteOfDay: 0 });
    expect(Mealtime.localNow(new Date(1970, 0, 1, 23, 59))).toEqual({ epochDay: 0, minuteOfDay: at(23, 59) });
  });
});

describe('once per meal window per day', () => {
  test('the key names the day and the meal', () => {
    expect(Mealtime.key(TODAY, 'DINNER')).toBe(`${TODAY}:DINNER`);
    const first = Mealtime.decide(ask());
    expect(first).toMatchObject({ kind: 'recipe', key: `${TODAY}:DINNER` });
  });

  test('shown already this window: nothing; the next window, or the same meal tomorrow, opens again', () => {
    const shown = Mealtime.key(TODAY, 'DINNER');
    expect(Mealtime.decide(ask({ lastShown: shown }))).toEqual({ kind: 'none', reason: 'shown' });
    expect(Mealtime.decide(ask({ lastShown: shown, minuteOfDay: at(19, 30), awayMs: MEALTIME_AWAY_MS * 2 }))).toEqual({ kind: 'none', reason: 'shown' });
    // Lunch was shown; dinner still opens.
    expect(Mealtime.decide(ask({ lastShown: Mealtime.key(TODAY, 'LUNCH') }))).toMatchObject({ kind: 'recipe', recipeId: 'chili' });
    // Yesterday's dinner was shown; today's opens.
    const tomorrowDinner = planEntry('d2', TODAY + 1, 'RECIPE', 'Tacos', { recipeId: 'tacos', course: 'DINNER' });
    expect(Mealtime.decide(ask({ epochDay: TODAY + 1, lastShown: shown, entries: [dinner, tomorrowDinner] }))).toMatchObject({ kind: 'recipe', recipeId: 'tacos', key: `${TODAY + 1}:DINNER` });
  });

  test('the phone remembers the key in its settings (default: nothing shown; the switch on)', () => {
    const s = new SettingsStore(new PreferencesFile(null, null));
    expect(s.mealtimeOpen.value).toBe(true);
    expect(s.mealtimeShown()).toBeNull();
    s.setMealtimeShown(Mealtime.key(TODAY, 'DINNER'));
    expect(s.mealtimeShown()).toBe(`${TODAY}:DINNER`);
    expect(Mealtime.decide(ask({ lastShown: s.mealtimeShown() })).kind).toBe('none');
    s.setMealtimeOpen(false);
    expect(s.mealtimeOpen.value).toBe(false);
    expect(Mealtime.decide(ask({ enabled: s.mealtimeOpen.value }))).toEqual({ kind: 'none', reason: 'off' });
  });
});

describe('what opens', () => {
  test('a planned recipe: that recipe', () => {
    expect(Mealtime.decide(ask())).toEqual({ kind: 'recipe', key: `${TODAY}:DINNER`, slot: 'DINNER', recipeId: 'chili', entry: dinner });
  });

  test('several recipes in the meal: the first in plan order', () => {
    const salad = planEntry('d0', TODAY, 'RECIPE', 'Salad', { recipeId: 'salad', course: 'DINNER' });
    expect(Mealtime.decide(ask({ entries: [salad, dinner] }))).toMatchObject({ recipeId: 'salad' });
    expect(Mealtime.decide(ask({ entries: [dinner, salad] }))).toMatchObject({ recipeId: 'chili' });
  });

  test('a meal planned by name only: the Plan on today, no recipe', () => {
    const takeout = planEntry('n1', TODAY, 'NOTE', 'Takeout', { course: 'DINNER' });
    expect(Mealtime.decide(ask({ entries: [takeout, lunch] }))).toEqual({ kind: 'plan', key: `${TODAY}:DINNER`, slot: 'DINNER', epochDay: TODAY });
    // Leftovers are nothing to cook either.
    const left = planEntry('n2', TODAY, 'LEFTOVERS', 'Leftover chili', { recipeId: 'chili', course: 'DINNER' });
    expect(Mealtime.decide(ask({ entries: [left] }))).toMatchObject({ kind: 'plan' });
    // A recipe entry whose recipe id is empty is a name.
    expect(Mealtime.decide(ask({ entries: [{ epochDay: TODAY, kind: 'RECIPE', recipeId: '  ', course: 'DINNER' }] as MealtimeEntry[] as PlanEntry[] }))).toMatchObject({ kind: 'plan' });
  });

  test('a recipe beats a name in the same meal, whatever the order', () => {
    const takeout = planEntry('n1', TODAY, 'NOTE', 'Takeout', { course: 'DINNER' });
    expect(Mealtime.decide(ask({ entries: [takeout, dinner] }))).toMatchObject({ kind: 'recipe', recipeId: 'chili' });
  });

  test('nothing in this meal (other meals, other days, deleted): nothing', () => {
    const yesterday = planEntry('y', TODAY - 1, 'RECIPE', 'Old', { recipeId: 'old', course: 'DINNER' });
    expect(Mealtime.decide(ask({ entries: [lunch, breakfast, yesterday] }))).toEqual({ kind: 'none', reason: 'nothingPlanned' });
    expect(Mealtime.decide(ask({ entries: [{ ...dinner, isDeleted: true } as PlanEntry] }))).toEqual({ kind: 'none', reason: 'nothingPlanned' });
    expect(Mealtime.decide(ask({ entries: [] }))).toEqual({ kind: 'none', reason: 'nothingPlanned' });
  });

  test("the meal is the one the plan shows: the entry's course, else Dinner; a side can say otherwise", () => {
    const noCourse = planEntry('x', TODAY, 'RECIPE', 'Stew', { recipeId: 'stew' });
    expect(Mealtime.decide(ask({ entries: [noCourse] }))).toMatchObject({ kind: 'recipe', recipeId: 'stew', slot: 'DINNER' });
    expect(Mealtime.decide(ask({ entries: [noCourse], minuteOfDay: at(12) }))).toEqual({ kind: 'none', reason: 'nothingPlanned' });
    // The website's own reading (its slotOf looks at the recipe's courses).
    expect(Mealtime.decide(ask({ entries: [noCourse], minuteOfDay: at(12), slotOf: () => 'LUNCH' }))).toMatchObject({ kind: 'recipe', slot: 'LUNCH' });
    // Website documents: course names in any case, SNACKS, no kind.
    expect(Mealtime.defaultSlotOf({ epochDay: 0, course: 'lunch' })).toBe('LUNCH');
    expect(Mealtime.defaultSlotOf({ epochDay: 0, course: 'SNACKS' })).toBe('SNACK');
    expect(Mealtime.defaultSlotOf({ epochDay: 0, course: 'brunch' })).toBe('DINNER');
    expect(Mealtime.isRecipe({ epochDay: 0, recipeId: 'r1' })).toBe(true);
    expect(Mealtime.isRecipe({ epochDay: 0, kind: 'NOTE', recipeId: 'r1' })).toBe(false);
  });

  test('a snack is never a meal window', () => {
    const snack = planEntry('s', TODAY, 'RECIPE', 'Nuts', { recipeId: 'nuts', course: 'SNACK' });
    for (const m of [at(7), at(12), at(17)]) expect(Mealtime.decide(ask({ entries: [snack], minuteOfDay: m })).kind).toBe('none');
  });
});

describe('the plan of the place picked (Me or Family)', () => {
  test('Family shows the family plan only while the family shares one; every other place shows your own', () => {
    expect(Mealtime.planSide('family', true)).toBe('family');
    expect(Mealtime.planSide('family', false)).toBe('me');
    expect(Mealtime.planSide('', true)).toBe('me');
    expect(Mealtime.planSide('friends:abc', true)).toBe('me');
    expect(Mealtime.planSide('class123', true)).toBe('me');
  });

  test('it opens from the plan it is given: the family plan with Family, your own with Me', () => {
    const mine = [planEntry('m', TODAY, 'RECIPE', 'My chili', { recipeId: 'my-chili', course: 'DINNER' })];
    const family = [planEntry('f', TODAY, 'RECIPE', 'Family lasagna', { recipeId: 'fam-lasagna', course: 'DINNER' })];
    const plans = { me: mine, family };
    expect(Mealtime.decide(ask({ entries: plans[Mealtime.planSide('family', true)] }))).toMatchObject({ recipeId: 'fam-lasagna' });
    expect(Mealtime.decide(ask({ entries: plans[Mealtime.planSide('', true)] }))).toMatchObject({ recipeId: 'my-chili' });
    expect(Mealtime.decide(ask({ entries: plans[Mealtime.planSide('family', false)] }))).toMatchObject({ recipeId: 'my-chili' });
  });
});

describe('when it never opens', () => {
  test('a share, a link or a notification opened the app', () => {
    expect(Mealtime.decide(ask({ launch: 'share' }))).toEqual({ kind: 'none', reason: 'launch' });
    expect(Mealtime.decide(ask({ launch: 'link' }))).toEqual({ kind: 'none', reason: 'launch' });
    expect(Mealtime.decide(ask({ launch: 'notification' }))).toEqual({ kind: 'none', reason: 'launch' });
    expect(Mealtime.decide(ask({ launch: 'normal' })).kind).toBe('recipe');
  });

  test('in the middle of something (a screen over the tabs, a sheet)', () => {
    expect(Mealtime.decide(ask({ midFlow: true }))).toEqual({ kind: 'none', reason: 'midFlow' });
  });

  test('switched off in Settings', () => {
    expect(Mealtime.decide(ask({ enabled: false }))).toEqual({ kind: 'none', reason: 'off' });
  });

  test('back to the front: only after 30 minutes away; a cold start always looks', () => {
    expect(MEALTIME_AWAY_MS).toBe(30 * 60 * 1000);
    expect(Mealtime.decide(ask({ awayMs: 0 }))).toEqual({ kind: 'none', reason: 'notAway' });
    expect(Mealtime.decide(ask({ awayMs: MEALTIME_AWAY_MS - 1 }))).toEqual({ kind: 'none', reason: 'notAway' });
    expect(Mealtime.decide(ask({ awayMs: MEALTIME_AWAY_MS })).kind).toBe('recipe');
    expect(Mealtime.decide(ask({ awayMs: null })).kind).toBe('recipe');
    expect(Mealtime.decide(ask({ awayMs: Number.NaN }))).toEqual({ kind: 'none', reason: 'notAway' });
  });

  test('the reasons are checked before the plan is read (skip)', () => {
    expect(Mealtime.skip({ enabled: true, launch: 'normal', midFlow: false, awayMs: null })).toBeNull();
    expect(Mealtime.skip({ enabled: true, launch: 'link', midFlow: false, awayMs: null })).toBe('launch');
  });
});

test('the words', () => {
  expect(Mealtime.mealWord('DINNER')).toBe('Dinner');
  expect(Mealtime.inviteHint('LUNCH')).toBe('Lunch is planned for now. Start cooking opens Cook mode.');
  expect(Mealtime.announcement('BREAKFAST', 'Pancakes')).toBe("Breakfast on today's plan: Pancakes. Start cooking is at the bottom right.");
  expect(Mealtime.SETTING_LABEL).toBe("Open to the meal I'm about to cook");
});
