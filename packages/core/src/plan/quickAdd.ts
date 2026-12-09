// Plan quick add (Todd, 2026-12-02): double-tap a day (the website: double-click it, or its "+ Add") and a search box
// opens. Typing searches recipe names; the FIRST row is always `Add "<typed text>" to <day>`, a meal with no recipe
// (just a name: spaghetti, grilled cheese); Breakfast / Lunch / Dinner / Snack pick the meal (the one tapped, else
// Dinner). Bug hunt 2026-12-03 (#24): Snack was missing; the chips are now Add to a day's, in its order (MEAL_SLOTS).
// Which recipes: the plan's own place. Your own plan: My box. The family's plan: the family box and My box (the family
// plan has always taken your own recipes too: their snapshot goes up so everyone can open them).
import { newId } from '../grocery/merger';
import type { MealSlot } from '../model/models';
import { MEAL_SLOTS, planEntry, type PlanEntry } from '../model/plan';
import { SearchText } from '../search/dietTags';

/** A recipe the box offers: from My box, or the family box (its id there). */
export interface QuickAddRecipe {
  readonly id: string;
  readonly title: string;
  readonly from: 'mine' | 'family';
}

export type QuickAddRow =
  | { readonly kind: 'name'; readonly title: string }
  | { readonly kind: 'recipe'; readonly recipe: QuickAddRecipe };

export const QUICK_ADD_SLOTS: readonly MealSlot[] = MEAL_SLOTS;

/** How many recipe rows the list shows at most. */
export const QUICK_ADD_MAX_ROWS = 50;

const words = (s: string): string[] => SearchText.fold(s).split(' ').filter((w) => w !== '');

export const QuickAdd = {
  /** The meal picked at first: the one tapped (a slot of the day), else Dinner. */
  slotFor: (tapped: MealSlot | null | undefined): MealSlot => (tapped != null && QUICK_ADD_SLOTS.includes(tapped) ? tapped : 'DINNER'),

  /** The rows for [text]: `Add "<text>"` first (when something is typed), then the recipes whose name has every typed
   * word (names that start with the text first, then A-Z; My box before the family box for the same name). With
   * nothing typed, the recipes A-Z. */
  rows(text: string, recipes: readonly QuickAddRecipe[], max = QUICK_ADD_MAX_ROWS): QuickAddRow[] {
    const typed = text.trim().replace(/\s+/g, ' ');
    const want = words(typed);
    const folded = SearchText.fold(typed).trim();
    const hits = recipes
      .filter((r) => r.title.trim() !== '')
      .map((r) => ({ r, f: SearchText.fold(r.title) }))
      .filter(({ f }) => want.every((w) => f.includes(w)))
      .sort(
        (a, b) =>
          Number(folded !== '' && !a.f.startsWith(folded)) - Number(folded !== '' && !b.f.startsWith(folded)) ||
          a.f.localeCompare(b.f) ||
          (a.r.from === b.r.from ? 0 : a.r.from === 'mine' ? -1 : 1),
      )
      .slice(0, max)
      .map(({ r }): QuickAddRow => ({ kind: 'recipe', recipe: r }));
    return typed === '' ? hits : [{ kind: 'name', title: typed }, ...hits];
  },

  /** Todd (2026-12-08): "a placeholder checkbox for just typing the name of a recipe and not having to add anything
   * else". With Just the name ticked, the only row is `Add "<text>"` (a meal by name, nameEntry); no recipes are
   * searched, so a name that matches a recipe in the box still goes on as just that name. */
  nameOnlyRows(text: string): QuickAddRow[] {
    const typed = text.trim().replace(/\s+/g, ' ');
    return typed === '' ? [] : [{ kind: 'name', title: typed }];
  },

  /** The first row's words. */
  addLabel: (text: string, day: string): string => `Add "${text.trim().replace(/\s+/g, ' ')}" to ${day}`,

  /** A meal with no recipe, just its name (as the website's "Add note": kind NOTE, which every app shows by its title). */
  nameEntry: (epochDay: number, text: string, slot: MealSlot): PlanEntry =>
    planEntry(newId(), epochDay, 'NOTE', text.trim().replace(/\s+/g, ' ').slice(0, 200), { course: slot }),

  /** A recipe on the day (a family-box recipe by its id in the box: the plan opens it there). */
  recipeEntry: (epochDay: number, r: Pick<QuickAddRecipe, 'id' | 'title'>, slot: MealSlot): PlanEntry =>
    planEntry(newId(), epochDay, 'RECIPE', r.title, { recipeId: r.id, course: slot }),
} as const;
