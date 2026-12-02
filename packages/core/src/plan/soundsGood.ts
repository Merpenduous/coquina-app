// Sounds good, for Plan my meals (Todd, 2026-12-02): "on rate - those aren't doing 'sounds good' to add to suggestions
// for the week, they are just adding to 'sounds good' in general. When you do 'plan my week/month' give an option for
// including sounds goods."
//
// So a thumbs up in Rate (and Sounds good on a recipe page) stays a general "I'd be interested" list: it never puts
// anything on a day and never changes the recipe. Plan my meals, with "Include Sounds good recipes" on, takes the ones
// still to try from that list first (WeekFill.draftMix's soundsGood option). The list is:
// - the person's own Rate thumbs up on recipes in My box (users/{uid}/foodCourt, the last 90 days; the latest answer
//   on a card wins, so a later thumbs down takes it off), and
// - the family's Sounds good (families/{fid}/mealWishes not yet on a day): every member's on the family's plan, only
//   the person's own on their own plan.
// Thumbs up on a group's recipe is not on it: the planner can only plan a recipe the plan can open (your own, or a
// family snapshot), and a group recipe is neither until it is copied to your box.
//
// "Still to try": a Sounds good recipe drops back to an ordinary one once it has been cooked (this phone's cook log)
// or put on the plan on or after the day it got its Sounds good, so the same few don't fill every week for 90 days.
import type { MealWish } from '../family/family';
import { wishVotes } from '../family/family';
import type { CourtDay } from '../foodcourt/foodCourt';
import { LocalDate } from '../kotlin/time';
import type { Recipe } from '../model/models';
import type { PlanEntry } from '../model/plan';

const DAY_MS = 86400000;
/** Rate's card key for a recipe in My box (FoodCourtCards.own). */
const OWN_KEY = 'm_';

/** One recipe on the Sounds good list, and the day (epoch day) it got its Sounds good (the latest, when several). */
export interface SoundsGoodMark {
  readonly recipeId: string;
  readonly since: number;
}

export const SoundsGood = {
  /** The person's own Rate thumbs up on recipes in My box: newest first, the latest answer on each card wins. */
  fromRate(days: readonly CourtDay[]): SoundsGoodMark[] {
    const latest = new Map<string, { verdict: string; day: string }>();
    const sorted = [...days].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    for (const d of sorted) for (const [key, verdict] of d.votes) latest.set(key, { verdict, day: d.day });
    const out: SoundsGoodMark[] = [];
    for (const [key, v] of latest) {
      if (v.verdict !== 'up' || !key.startsWith(OWN_KEY) || key.length <= OWN_KEY.length) continue;
      let since: number;
      try {
        since = LocalDate.parse(v.day).toEpochDay();
      } catch {
        continue;
      }
      out.push({ recipeId: key.slice(OWN_KEY.length), since });
    }
    return out.sort((a, b) => b.since - a.since);
  },

  /** The family's Sounds good not yet on a day, most votes first; only `by`'s own when given (the person's own plan). */
  fromWishes(wishes: readonly MealWish[], by: string | null = null): SoundsGoodMark[] {
    const mine = by === null ? wishes : wishes.filter((w) => w.wishedBy === by);
    return wishVotes(mine).map((v) => ({
      recipeId: v.recipeId,
      since: Math.floor(Math.max(0, ...v.wishes.map((w) => w.wishedAt)) / DAY_MS),
    }));
  },

  /** One list: the first list's order first; a recipe on several keeps its first place and its latest day. */
  merge(...lists: readonly (readonly SoundsGoodMark[])[]): SoundsGoodMark[] {
    const out: SoundsGoodMark[] = [];
    const at = new Map<string, number>();
    for (const list of lists) {
      for (const m of list) {
        const i = at.get(m.recipeId);
        if (i === undefined) {
          at.set(m.recipeId, out.length);
          out.push(m);
        } else if (m.since > out[i]!.since) out[i] = { ...out[i]!, since: m.since };
      }
    }
    return out;
  },

  /** The ones still to try: not cooked (lastCooked, epoch ms) and not on the plan (planned) on or after their day. */
  stillToTry(marks: readonly SoundsGoodMark[], lastCooked: ReadonlyMap<string, number>, planned: readonly PlanEntry[]): SoundsGoodMark[] {
    const lastPlanned = new Map<string, number>();
    for (const e of planned) {
      if (e.recipeId === null) continue;
      const was = lastPlanned.get(e.recipeId);
      if (was === undefined || e.epochDay > was) lastPlanned.set(e.recipeId, e.epochDay);
    }
    return marks.filter((m) => {
      const cooked = lastCooked.get(m.recipeId);
      if (cooked !== undefined && Math.floor(cooked / DAY_MS) >= m.since) return false;
      const plannedOn = lastPlanned.get(m.recipeId);
      return plannedOn === undefined || plannedOn < m.since;
    });
  },

  /** The recipes, in the list's order (resolve: the person's own copy, else the family's snapshot; null = gone). */
  recipes(marks: readonly SoundsGoodMark[], resolve: (recipeId: string) => Recipe | null): Recipe[] {
    const out: Recipe[] = [];
    for (const m of marks) {
      const r = resolve(m.recipeId);
      if (r !== null) out.push(r);
    }
    return out;
  },
};
