// "Add this week to the list" on the Plan tab (apps/mobile TabScreens.tsx; the website's Plan page uses the same rule)
// and Add to a day's "Also add to grocery list" (apps/mobile AddToDay.tsx).
//
// Bug hunt 2026-12-02 (phase 1, item 5): a recipe added with Add to a day's "Also add to grocery list" was added again
// by Add this week to the list, so Milk read 2 cups for a recipe that needs 1. And the button said nothing. Now each
// planned meal is added once, and the button says what happened.
//
// Bug hunt 2026-12-03 (verify p2, new issue 1): Add to a day tagged its lines recipe:<recipe id>, and that tag counted
// for every meal of the recipe in any week, so cooking the same recipe again a week later added no groceries ("Its
// ingredients are already on your list." / "Already on your list."). Now every add is tagged with the planned meal it
// is for (plan:<entry id>, as this button always tagged), so:
// - the same meal again (a second tap, Add this week again for the same week, Add to a day onto the meal that already
//   has the recipe) adds nothing;
// - another meal of the recipe, on another day or in another week, adds its ingredients, merged into the lines still
//   to buy (GroceryLists.merge: 1 cup + 1 cup of milk is 2 cups; a line already bought is left alone).
// Lists made in between still have recipe:<id> lines. Such a tag stands for ONE meal: the earliest planned meal of that
// recipe (among the plan [around] the one asked about) that has no tag of its own. So the meal it was added for is
// still covered, and a later meal of the same recipe is not.
import { GroceryLists } from '../grocery/merger';
import type { GroceryItem } from '../model/models';
import type { PlanEntry } from '../model/plan';

/** The list tag for a meal on the plan. */
export const planListSource = (entryId: string): string => `plan:${entryId}`;
/** The tag Add to a day's "Also add to grocery list" used from 2026-12-02 to 2026-12-03: still read on older lists
 * (WeekToList.covered), no longer written. */
export const recipeListSource = (recipeId: string): string => `recipe:${recipeId}`;

/** How far around today the plan is read to place an older recipe:<id> tag (WeekToList.aroundDays). Add to a day offers
 * two weeks ahead; the tag was only written from 2026-12-02. */
const AROUND_BEFORE_DAYS = 28;
const AROUND_AFTER_DAYS = 42;

type Meal = Pick<PlanEntry, 'id' | 'epochDay' | 'recipeId'>;

export const WeekToList = {
  /** The plan days to read for [around]: from four weeks before today to six weeks after, and the days asked about. */
  aroundDays(today: number, from: number = today, to: number = from): readonly [number, number] {
    return [Math.min(from, today - AROUND_BEFORE_DAYS), Math.max(to, today + AROUND_AFTER_DAYS)];
  },

  /**
   * The planned meals (ids) whose ingredients are already on [list]: their own tag (plan:<id>) is there, bought or not;
   * or an older recipe:<id> tag still to buy stands for them (the earliest meal of that recipe in [around] without a
   * tag of its own; one tag, one meal).
   */
  covered(list: readonly GroceryItem[], around: readonly Meal[]): Set<string> {
    const out = new Set<string>();
    const meals = dedupe(around).filter((e) => e.recipeId !== null);
    for (const e of meals) if (GroceryLists.hasSource(list, planListSource(e.id))) out.add(e.id);
    const recipeTags = new Set(list.filter((it) => !it.checked).flatMap((it) => it.sources.filter((s) => s.startsWith('recipe:'))));
    const ordered = [...meals].sort((a, b) => a.epochDay - b.epochDay);
    for (const tag of recipeTags) {
      const first = ordered.find((e) => !out.has(e.id) && recipeListSource(e.recipeId!) === tag);
      if (first !== undefined) out.add(first.id);
    }
    return out;
  },

  /** The meals of [entries] still to add, in order ([around]: the plan read to place older recipe:<id> tags; the
   * entries themselves are always in it). */
  toAdd(list: readonly GroceryItem[], entries: readonly PlanEntry[], around: readonly Meal[] = []): PlanEntry[] {
    const covered = WeekToList.covered(list, [...entries, ...around]);
    return entries.filter((e) => e.recipeId !== null && !covered.has(e.id));
  },

  /** Is this one planned meal on the list already (Add to a day, just after putting it on the plan)? */
  onList(list: readonly GroceryItem[], entry: Meal, around: readonly Meal[] = []): boolean {
    return WeekToList.covered(list, [entry, ...around]).has(entry.id);
  },

  /** How many list lines are new or changed (an amount merged in) between [before] and [after]. */
  changedLines(before: readonly GroceryItem[], after: readonly GroceryItem[]): number {
    const was = new Map(before.map((it) => [it.id, JSON.stringify(it)] as const));
    return after.filter((it) => was.get(it.id) !== JSON.stringify(it)).length;
  },

  /** What the button says: "Added 5 items to your list." / "Already on your list." / null (no recipes planned). */
  message(planned: number, lines: number): string | null {
    if (planned === 0) return null;
    if (lines === 0) return 'Already on your list.';
    return `Added ${lines} ${lines === 1 ? 'item' : 'items'} to your list.`;
  },
};

/** Each meal once (the first copy), whatever order they came in. */
function dedupe(meals: readonly Meal[]): Meal[] {
  const seen = new Set<string>();
  return meals.filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
}
