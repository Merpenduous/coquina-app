// Todd (2026-12-08): "lock recipes from getting moved in the meal plan if you mark them as 'I made this'. Give the
// option to add to another day though."
//
// A planned meal is MADE when this phone logged a cook of its recipe on the meal's own day, in the phone's zone: "I made
// this" on the recipe page and at the end of Cook mode both write a cook_log row stamped with the time. Nothing new is
// stored or synced; the cook log already says it. A made meal stays on its day: the Plan's hold menu offers Add to
// another day (a new meal on the plan, the made one left where it is) in place of Move to another day
// (PlanEntryMenu.choices), and PlanRepository.move refuses it.
//
// What counts:
//   - a meal with a recipe (kind RECIPE); a meal planned by name, or a leftovers night, is never made;
//   - a cook on the very day the meal is planned. A cook on another day locks nothing, so a meal planned for Tuesday and
//     made on Monday can still be moved, and moving it onto Monday locks it there;
//   - the cooks on this phone. In the family's shared plan a meal is locked for whoever made it; the rest of the family
//     doesn't have that person's cook log.
import { LocalDate } from '../kotlin/time';
import type { PlanEntry } from '../model/plan';

/** What a cook needs to place it on a day: its recipe and when it was logged (epoch milliseconds). */
export interface CookStamp {
  readonly recipeId: string;
  readonly cookedAt: number;
}

const key = (recipeId: string, day: number): string => `${day}|${recipeId}`;

export const MadeMeals = {
  /** The phone's own calendar day (an epoch day) for [ms]. */
  dayOf(ms: number): number {
    const d = new Date(ms);
    return LocalDate.of(d.getFullYear(), d.getMonth() + 1, d.getDate()).toEpochDay();
  },

  /** Midnight at the start of [epochDay] in the phone's zone, in epoch milliseconds. */
  startOf(epochDay: number): number {
    const d = LocalDate.ofEpochDay(epochDay);
    const at = new Date(2000, d.month - 1, d.dayOfMonth);
    at.setFullYear(d.year); // a two-digit year passed to new Date() would land in the 1900s
    return at.getTime();
  },

  /** Can this meal be made at all: it names a recipe and isn't a leftovers night or a meal planned by name. */
  canBeMade: (entry: Pick<PlanEntry, 'kind' | 'recipeId'>): boolean => entry.kind === 'RECIPE' && entry.recipeId !== null,

  /** Todd (2026-12-08): "lighten things that have been made and are past". A made meal on a day before [today] is
   * drawn lighter on the Plan; today's made meal and anything not made stay as they are. */
  isFaded: (entry: Pick<PlanEntry, 'id' | 'epochDay'>, made: ReadonlySet<string>, today: number): boolean =>
    entry.epochDay < today && made.has(entry.id),

  /** The ids of [entries] that are made: a cook of the meal's recipe on the meal's day. */
  madeIds(entries: readonly Pick<PlanEntry, 'id' | 'kind' | 'recipeId' | 'epochDay'>[], cooks: readonly CookStamp[]): ReadonlySet<string> {
    if (entries.length === 0 || cooks.length === 0) return EMPTY;
    const cooked = new Set(cooks.map((c) => key(c.recipeId, MadeMeals.dayOf(c.cookedAt))));
    const out = new Set<string>();
    for (const e of entries) if (MadeMeals.canBeMade(e) && cooked.has(key(e.recipeId!, e.epochDay))) out.add(e.id);
    return out.size === 0 ? EMPTY : out;
  },
} as const;

const EMPTY: ReadonlySet<string> = new Set();
