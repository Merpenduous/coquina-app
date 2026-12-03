// "Add this week to the list" on the Plan tab (apps/mobile TabScreens.tsx; the website's Plan page uses the same rule).
// Bug hunt 2026-12-02 (phase 1, item 5): a recipe added with Add to a day's "Also add to grocery list" (its list lines
// tagged recipe:<id>) was added again by Add this week to the list (tagged plan:<entry id>), so Milk read 2 cups for a
// recipe that needs 1. And the button said nothing. Now each planned meal is added once, and the button says what
// happened.
import { GroceryLists } from '../grocery/merger';
import type { GroceryItem } from '../model/models';
import type { PlanEntry } from '../model/plan';

/** The list tag for a meal on the plan. */
export const planListSource = (entryId: string): string => `plan:${entryId}`;
/** The list tag Add to a day's "Also add to grocery list" (and the recipe page) uses. */
export const recipeListSource = (recipeId: string): string => `recipe:${recipeId}`;

export const WeekToList = {
  /**
   * The planned meals still to add, in order. A meal is already on the list when its own tag is there (added by this
   * button before), or when its recipe was added with "Also add to grocery list" and is still to buy: that one add
   * covers one meal of the recipe (the same recipe twice in the week adds the second).
   */
  toAdd(list: readonly GroceryItem[], entries: readonly PlanEntry[]): PlanEntry[] {
    const coveredBy = new Set<string>();
    const out: PlanEntry[] = [];
    for (const e of entries) {
      if (e.recipeId === null) continue;
      if (GroceryLists.hasSource(list, planListSource(e.id))) continue;
      const tag = recipeListSource(e.recipeId);
      if (!coveredBy.has(tag) && list.some((it) => !it.checked && it.sources.includes(tag))) {
        coveredBy.add(tag);
        continue;
      }
      out.push(e);
    }
    return out;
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
