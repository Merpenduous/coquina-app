// Sounds good, for Plan my meals (Todd, 2026-12-02): "on rate - those aren't doing 'sounds good' to add to suggestions
// for the week, they are just adding to 'sounds good' in general. When you do 'plan my week/month' give an option for
// including sounds goods."
//
// So a thumbs up in Rate (and Sounds good on a recipe page) stays a general "I'd be interested" list: it never puts
// anything on a day and never changes the recipe. Plan my meals, with "Include Sounds good recipes" on, takes them from
// that list first (WeekFill.draftMix's soundsGood option). The list is:
// - the person's own Rate thumbs up on recipes in My box (users/{uid}/foodCourt; the latest answer on a card wins, so a
//   later thumbs down takes it off), and
// - the family's Sounds good (families/{fid}/mealWishes): every member's on the family's plan, only the person's own on
//   their own plan, or whoever the planner's people choice picks.
// Thumbs up on a group's recipe is not on it: the planner can only plan a recipe the plan can open (your own, or a
// family snapshot), and a group recipe is neither until it is copied to your box.
//
// Todd (2026-12-02, round 4): "Sounds good stays until the person changes it" and planning never takes it off. So:
// - no expiry: every Rate answer counts, however old (CourtDays.ALL; the 90 days are only Rate's own deck memory);
// - putting a wish on a day no longer marks it planned (readers ignore plannedFor, which older builds wrote);
// - instead of dropping a recipe once planned or cooked, the planner rotates (SoundsGood.order): the ones not planned
//   or cooked since their Sounds good first, then the rest, least recently planned or cooked first.
//
// "Sounds good filter by people in family or group" (Todd, 2026-12-02): who said Sounds good on each recipe of the box
// showing on Recipes (SoundsGood.whoInBox), for the Filters sheet's Sounds good section (RecipeFinder's SoundsGood
// filter) and the planner's people choice (SoundsGood.byPeople).
import type { MealWish } from '../family/family';
import { wishVotes } from '../family/family';
import { SharedMarkKeys } from '../family/sharedMarks';
import type { CourtDay } from '../foodcourt/foodCourt';
import { LocalDate } from '../kotlin/time';
import type { Recipe } from '../model/models';
import type { PlanEntry } from '../model/plan';
import { SOUNDS_GOOD_ANYONE } from '../search/recipeSearch';

const DAY_MS = 86400000;
/** Rate's card key for a recipe in My box (FoodCourtCards.own). */
const OWN_KEY = 'm_';

/** One recipe on the Sounds good list, and the day (epoch day) it got its Sounds good (the latest, when several). */
export interface SoundsGoodMark {
  readonly recipeId: string;
  readonly since: number;
  /** Who said it (uids), when known: the planner's people choice keeps only the people picked. */
  readonly by?: readonly string[];
}

/** recipeId -> the uids who said Sounds good on it (the box showing on Recipes). */
export type SoundsGoodWho = ReadonlyMap<string, ReadonlySet<string>>;

/** The box a who-map is for: My box, a family's or friend group's box (its family id), or a Cooking Class's. */
export type SoundsGoodBox = { readonly kind: 'own' } | { readonly kind: 'family'; readonly familyId: string } | { readonly kind: 'group'; readonly groupId: string };

/** A person the Sounds good filter offers. ANYONE stands for "any of them". */
export interface SoundsGoodPerson {
  readonly uid: string;
  readonly name: string;
}

const uniq = (xs: readonly string[]): string[] => [...new Set(xs)];

export const SoundsGood = {
  /** Every Rate card the person's latest answer is a thumbs up on: card key -> the epoch day of that answer. */
  rateUps(days: readonly CourtDay[]): Map<string, number> {
    const latest = new Map<string, { verdict: string; day: string }>();
    const sorted = [...days].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    for (const d of sorted) for (const [key, verdict] of d.votes) latest.set(key, { verdict, day: d.day });
    const out = new Map<string, number>();
    for (const [key, v] of latest) {
      if (v.verdict !== 'up') continue;
      try {
        out.set(key, LocalDate.parse(v.day).toEpochDay());
      } catch {
        // not a day id
      }
    }
    return out;
  },

  /** The person's own Rate thumbs up on recipes in My box: newest first, the latest answer on each card wins. [me]: the
   * person, so the marks say who (the planner's people choice). */
  fromRate(days: readonly CourtDay[], me: string | null = null): SoundsGoodMark[] {
    const out: SoundsGoodMark[] = [];
    for (const [key, since] of SoundsGood.rateUps(days)) {
      if (!key.startsWith(OWN_KEY) || key.length <= OWN_KEY.length) continue;
      out.push(me === null ? { recipeId: key.slice(OWN_KEY.length), since } : { recipeId: key.slice(OWN_KEY.length), since, by: [me] });
    }
    return out.sort((a, b) => b.since - a.since);
  },

  /** The family's Sounds good, most votes first, each with who said it; only `by`'s own when given (the person's own
   * plan). Planned ones count too (Todd, round 4: planning never takes one off). */
  fromWishes(wishes: readonly MealWish[], by: string | null = null): SoundsGoodMark[] {
    const mine = by === null ? wishes : wishes.filter((w) => w.wishedBy === by);
    return wishVotes(mine).map((v) => ({
      recipeId: v.recipeId,
      since: Math.floor(Math.max(0, ...v.wishes.map((w) => w.wishedAt)) / DAY_MS),
      by: uniq(v.wishes.map((w) => w.wishedBy)),
    }));
  },

  /** One list: the first list's order first; a recipe on several keeps its first place, its latest day and everyone
   * who said it. */
  merge(...lists: readonly (readonly SoundsGoodMark[])[]): SoundsGoodMark[] {
    const out: SoundsGoodMark[] = [];
    const at = new Map<string, number>();
    for (const list of lists) {
      for (const m of list) {
        const i = at.get(m.recipeId);
        if (i === undefined) {
          at.set(m.recipeId, out.length);
          out.push(m);
          continue;
        }
        const was = out[i]!;
        const by = was.by === undefined && m.by === undefined ? undefined : uniq([...(was.by ?? []), ...(m.by ?? [])]);
        out[i] = { recipeId: was.recipeId, since: Math.max(was.since, m.since), ...(by === undefined ? {} : { by }) };
      }
    }
    return out;
  },

  /** The planner's people choice: only marks someone in [uids] said (null = everyone's). */
  byPeople(marks: readonly SoundsGoodMark[], uids: ReadonlySet<string> | null): SoundsGoodMark[] {
    if (uids === null) return [...marks];
    return marks.filter((m) => (m.by ?? []).some((u) => uids.has(u)));
  },

  /**
   * The planner's order (Todd, round 4: planning never takes one off, so it rotates): the ones not cooked (lastCooked,
   * epoch ms) and not on the plan (planned) on or after their day first, in the list's order; then the rest, the least
   * recently planned or cooked first. Nothing is left out.
   */
  order(marks: readonly SoundsGoodMark[], lastCooked: ReadonlyMap<string, number>, planned: readonly PlanEntry[]): SoundsGoodMark[] {
    const lastPlanned = new Map<string, number>();
    for (const e of planned) {
      if (e.recipeId === null) continue;
      const was = lastPlanned.get(e.recipeId);
      if (was === undefined || e.epochDay > was) lastPlanned.set(e.recipeId, e.epochDay);
    }
    const fresh: SoundsGoodMark[] = [];
    const used: { m: SoundsGoodMark; last: number; i: number }[] = [];
    marks.forEach((m, i) => {
      const cooked = lastCooked.get(m.recipeId);
      const uses = [cooked === undefined ? null : Math.floor(cooked / DAY_MS), lastPlanned.get(m.recipeId) ?? null].filter((d): d is number => d !== null && d >= m.since);
      if (uses.length === 0) fresh.push(m);
      else used.push({ m, last: Math.max(...uses), i });
    });
    used.sort((a, b) => a.last - b.last || a.i - b.i);
    return [...fresh, ...used.map((u) => u.m)];
  },

  /** Was "still to try" (dropped a recipe once planned or cooked); now the same rotation as order. */
  stillToTry(marks: readonly SoundsGoodMark[], lastCooked: ReadonlyMap<string, number>, planned: readonly PlanEntry[]): SoundsGoodMark[] {
    return SoundsGood.order(marks, lastCooked, planned);
  },

  /**
   * Who said Sounds good on each recipe of a box, by the recipe's id in that box (Todd, 2026-12-02: "sounds good filter
   * by people in family or group"):
   * - [me]'s own Rate thumbs up on the box's cards (days: Rate's answers; m_<id>, f_<family>_<key> or g_<group>_<id>);
   * - the family's or friend group's Sounds good (wishes: that family's mealWishes; on My box, the current family's,
   *   whose wishes on your own recipes carry your recipe's id);
   * - a Cooking Class's (groupMarks: recipeId -> {uid: when}, from the group's vote copy).
   */
  whoInBox(
    box: SoundsGoodBox,
    o: { me: string | null; days?: readonly CourtDay[]; wishes?: readonly MealWish[]; groupMarks?: ReadonlyMap<string, Readonly<Record<string, number>>> },
  ): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    const add = (rid: string, uid: string): void => {
      if (rid === '' || uid === '') return;
      let s = out.get(rid);
      if (s === undefined) out.set(rid, (s = new Set()));
      s.add(uid);
    };
    const prefix = box.kind === 'own' ? OWN_KEY : box.kind === 'family' ? SharedMarkKeys.family(box.familyId, '') : SharedMarkKeys.group(box.groupId, '');
    if (o.me !== null && o.days !== undefined) {
      for (const key of SoundsGood.rateUps(o.days).keys()) if (key.startsWith(prefix)) add(key.slice(prefix.length), o.me);
    }
    if (box.kind !== 'group') for (const w of o.wishes ?? []) add(w.recipeId, w.wishedBy);
    if (box.kind === 'group') for (const [rid, byUid] of o.groupMarks ?? []) for (const uid of Object.keys(byUid)) add(rid, uid);
    return out;
  },

  /**
   * The people the Sounds good filter offers: You first (always, while signed in), then everyone else who said Sounds
   * good on something in the box, by name; people [blocked] are left out. [names]: uid -> name (family or group
   * members; anyone missing shows as "Someone"). With anyone besides you, "Anyone" comes first.
   */
  people(who: SoundsGoodWho, me: string | null, names: ReadonlyMap<string, string>, blocked: ReadonlySet<string> = new Set()): SoundsGoodPerson[] {
    const others = new Set<string>();
    for (const uids of who.values()) for (const u of uids) if (u !== me && !blocked.has(u)) others.add(u);
    const rest = [...others]
      .map((uid) => ({ uid, name: names.get(uid)?.trim() || 'Someone' }))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.uid < b.uid ? -1 : 1));
    const you = me === null ? [] : [{ uid: me, name: 'You' }];
    return [...(rest.length > 0 ? [{ uid: SOUNDS_GOOD_ANYONE, name: 'Anyone' }] : []), ...you, ...rest];
  },

  /** The who-map without people [blocked] (the finder matches on this). */
  withoutBlocked(who: SoundsGoodWho, blocked: ReadonlySet<string>): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const [rid, uids] of who) {
      const keep = new Set([...uids].filter((u) => !blocked.has(u)));
      if (keep.size > 0) out.set(rid, keep);
    }
    return out;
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
