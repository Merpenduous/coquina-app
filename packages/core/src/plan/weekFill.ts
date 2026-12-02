// Port of coquina_flutter lib/domain/plan/week_fill.dart (Kotlin WeekFill.kt) and plan/meal_variety.dart.
//
// "Fill my week" (0.2.12): on the phone, no AI. It fills nights that have no dinner (a note or leftovers there count),
// from today on, and never uses a recipe twice in the week. Todd's changes: the favorites/new slider (1.0.7), other
// meal slots (1.0.12), "Mixed" (1.0.20: keep back-to-back days from repeating a main protein or cuisine), and swap
// replacing only the pick tapped (1.0.28). The shuffle is Kotlin's (kotlinShuffled over the XorWowRandom port), so a
// seeded draft picks the same order as Kotlin.
import { KotlinRandom, kotlinShuffled } from '../kotlin/random';
import { recipeEquals, recipeToString, type MealSlot, type Recipe } from '../model/models';
import { MEAL_SLOTS, MealSlots, planEntry, type PlanEntry } from '../model/plan';
import { SearchText } from '../search/dietTags';

// ------------------------------------------------------------------------------------------------ MealVariety

/** What Mixed compares. Either can be null (not known): an unknown never counts as a repeat. */
export interface MealKind {
  readonly protein: string | null;
  readonly cuisine: string | null;
}

/** How much b repeats a: 1 for the same protein, 1 for the same cuisine. */
export const mealKindClash = (a: MealKind, b: MealKind): number =>
  (a.protein !== null && a.protein === b.protein ? 1 : 0) + (a.cuisine !== null && a.cuisine === b.cuisine ? 1 : 0);

const PROTEINS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    chicken: 'chicken', chickens: 'chicken', poultry: 'chicken',
    beef: 'beef', steak: 'beef', steaks: 'beef', brisket: 'beef', sirloin: 'beef', veal: 'beef',
    pork: 'pork', bacon: 'pork', ham: 'pork', sausage: 'pork', sausages: 'pork', chorizo: 'pork', prosciutto: 'pork', pancetta: 'pork',
    turkey: 'turkey',
    lamb: 'lamb', mutton: 'lamb',
    fish: 'seafood', salmon: 'seafood', tuna: 'seafood', shrimp: 'seafood', prawn: 'seafood', prawns: 'seafood', seafood: 'seafood',
    cod: 'seafood', tilapia: 'seafood', halibut: 'seafood', crab: 'seafood', lobster: 'seafood', scallops: 'seafood', mussels: 'seafood', clams: 'seafood',
    tofu: 'tofu', tempeh: 'tofu',
    beans: 'beans', bean: 'beans', lentils: 'beans', lentil: 'beans', chickpeas: 'beans', chickpea: 'beans', garbanzo: 'beans',
    egg: 'eggs', eggs: 'eggs',
  }),
);
const NOT_PROTEIN = new Set(['broth', 'stock', 'bouillon', 'sauce', 'paste', 'powder', 'base', 'fat', 'drippings', 'noodles', 'sprouts']);
const CUISINE_ALIAS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    'tex mex': 'mexican', texmex: 'mexican', cajun: 'southern', creole: 'southern', 'soul food': 'southern',
    bbq: 'american', barbecue: 'american', 'middle eastern cuisine': 'middle eastern', lebanese: 'middle eastern',
    persian: 'middle eastern', turkish: 'middle eastern',
  }),
);
const CUISINES = new Set([
  'italian', 'mexican', 'chinese', 'thai', 'indian', 'japanese', 'korean', 'vietnamese', 'french', 'greek',
  'mediterranean', 'spanish', 'american', 'southern', 'middle eastern', 'moroccan', 'caribbean', 'german',
  'british', 'irish', 'cuban', 'brazilian', 'peruvian', 'filipino', 'ethiopian', 'african', 'asian',
]);

function proteinIn(words: readonly string[], eggs: boolean, line: boolean): string | null {
  if (line && words.some((w) => NOT_PROTEIN.has(w))) return null;
  for (const w of words) {
    const p = PROTEINS.get(w);
    if (p !== undefined && (p !== 'eggs' || eggs)) return p;
  }
  return null;
}

/** Todd's change (1.0.20): a recipe's main protein (name and ingredient names) and cuisine (tags). Plain word lists. */
export const MealVariety = {
  of: (r: Recipe): MealKind => ({ protein: MealVariety.mainProtein(r), cuisine: MealVariety.cuisine(r) }),

  /** The first protein the name says, else the first ingredient that is one. Eggs count only when nothing else does.
   * Broth, stock and sauces are not a protein ("chicken broth"). */
  mainProtein(r: Recipe): string | null {
    const title = SearchText.words(r.title);
    const names = r.ingredients.map((i) => SearchText.words(i.name));
    for (const eggs of [false, true]) {
      const named = proteinIn(title, eggs, false);
      if (named !== null) return named;
      for (const w of names) {
        const p = proteinIn(w, eggs, true);
        if (p !== null) return p;
      }
    }
    return null;
  },

  /** The first tag that names a cuisine ("Italian", "Tex-Mex", "Middle Eastern cuisine"). */
  cuisine(r: Recipe): string | null {
    for (const t of r.tags) {
      const f = SearchText.fold(t).trim();
      const c = CUISINE_ALIAS.get(f) ?? f;
      if (CUISINES.has(c)) return c;
      for (const w of SearchText.words(t)) {
        const cw = CUISINE_ALIAS.get(w) ?? w;
        if (CUISINES.has(cw)) return cw;
      }
    }
    return null;
  },
};

// ------------------------------------------------------------------------------------------------ WeekFill

/** What "Fill my week" picks from. */
export type FillStyle = 'RECENT_FAVORITES' | 'SOMETHING_NEW';
export const FillStyles = {
  label: (s: FillStyle): string => (s === 'RECENT_FAVORITES' ? 'Recent favorites' : 'Something new'),
  help: (s: FillStyle): string => (s === 'RECENT_FAVORITES' ? 'Favorites, rated a smile or better, or cooked lately' : 'Never cooked first, then the longest ago'),
  none: (s: FillStyle): string =>
    s === 'RECENT_FAVORITES'
      ? 'No favorite dinners to pick from. Heart or rate a few, or try Something new.'
      : 'No other dinners to pick from. Add more recipes to your box first.',
};

/** One night of the preview. */
export interface WeekPick {
  readonly epochDay: number;
  readonly recipe: Recipe;
  /** Todd's change (1.0.12): the meal slot it fills (Kotlin filled dinner only). */
  readonly slot: MealSlot;
}

export const weekPick = (epochDay: number, recipe: Recipe, slot: MealSlot = 'DINNER'): WeekPick => ({ epochDay, recipe, slot });
/** Swap / remove key: the day for dinner (as Kotlin), a separate negative key for the other slots. */
export const weekPickKey = (p: WeekPick): number => (p.slot === 'DINNER' ? p.epochDay : -(p.epochDay * 10 + MealSlots.index(p.slot) + 1));
export const weekPickToString = (p: WeekPick): string => `WeekPick(epochDay=${p.epochDay}, recipe=${recipeToString(p.recipe)})`;
const pickEquals = (a: WeekPick, b: WeekPick): boolean => a.epochDay === b.epochDay && recipeEquals(a.recipe, b.recipe);

/** The preview: nothing is saved until the person says so. */
export interface WeekDraft {
  readonly style: FillStyle;
  readonly picks: readonly WeekPick[];
  /** Next ones to swap in, best first. Never holds a recipe that is in picks. */
  readonly spare: readonly Recipe[];
  /** Nights that had no dinner when this was made. */
  readonly openNights: number;
  /** Nights there was no recipe for. */
  readonly short: number;
  /** Todd (2026-12-02): how many picks came from the Sounds good list (absent = none, or the option was off). */
  readonly soundsGood?: number;
}

export const WeekDrafts = {
  /** short defaults to openNights - picks.length, as in Kotlin. */
  of: (style: FillStyle, picks: readonly WeekPick[], spare: readonly Recipe[], openNights: number, short?: number): WeekDraft => ({
    style, picks, spare, openNights, short: short ?? openNights - picks.length,
  }),

  canSwap: (d: WeekDraft): boolean => d.spare.length > 0,

  /** Another recipe for that pick (by weekPickKey); the one it had goes to the back of the line. Only the pick tapped
   * is replaced (Todd's bug, 1.0.28), and it keeps its slot. */
  swap(d: WeekDraft, key: number): WeekDraft {
    const next = d.spare[0];
    if (next === undefined) return d;
    const old = d.picks.find((p) => weekPickKey(p) === key);
    if (old === undefined) return d;
    return { ...d, picks: d.picks.map((p) => (p === old ? { ...p, recipe: next } : p)), spare: [...d.spare.slice(1), old.recipe] };
  },

  /** Leaves that night empty. */
  remove(d: WeekDraft, key: number): WeekDraft {
    const old = d.picks.find((p) => weekPickKey(p) === key);
    if (old === undefined) return d;
    const i = d.picks.findIndex((p) => pickEquals(p, old)); // Kotlin `picks - old`: without the first pick equal to it
    return { ...d, picks: d.picks.filter((_, j) => j !== i), spare: [...d.spare, old.recipe] };
  },

  toString: (d: WeekDraft): string =>
    `WeekDraft(style=${d.style}, picks=[${d.picks.map(weekPickToString).join(', ')}], spare=[${d.spare.map(recipeToString).join(', ')}], ` +
    `openNights=${d.openNights}, short=${d.short})`,
};

const RECENT_DAYS = 60;
const DAY_MS = 86400000;
const DINNER = new Set(['dinner', 'dinners', 'supper', 'main', 'mains', 'entree', 'entrees']);
const JOINERS = new Set(['with', 'and', 'in', 'on', 'over']);
const NOT_DINNER_NAMES = new Set([
  'bread', 'breads', 'muffins', 'biscuits', 'rolls', 'cookies', 'brownies', 'cupcakes', 'cheesecake', 'fudge',
  'pudding', 'frosting', 'icing', 'dressing', 'vinaigrette', 'marinade', 'rub', 'seasoning', 'jam', 'jelly',
  'preserves', 'syrup', 'pickles', 'granola', 'oatmeal', 'pancakes', 'waffles', 'smoothie', 'cocktail',
  'lemonade', 'coffee', 'latte', 'margarita',
]);
const NOT_DINNER = new Set([
  'dessert', 'desserts', 'cake', 'cakes', 'cookie', 'cookies', 'candy', 'drink', 'drinks', 'beverage',
  'beverages', 'cocktail', 'cocktails', 'smoothie', 'smoothies', 'sauce', 'sauces', 'dressing', 'dressings',
  'condiment', 'condiments', 'breakfast', 'brunch', 'snack', 'snacks', 'dip', 'dips', 'side', 'sides', 'bread',
  'breads', 'appetizer', 'appetizers', 'starter', 'starters', 'salad', 'salads', 'baking', 'pie', 'pies', 'jam',
  'jams', 'preserves', 'marinade', 'marinades', 'rub', 'rubs', 'seasoning', 'seasonings', 'coffee', 'icing',
  'frosting',
]);

const iceCream = (w: readonly string[]): boolean => w.some((x, i) => x === 'ice' && w[i + 1] === 'cream');
const saysDinner = (r: Recipe): boolean => r.courses.includes('DINNER') || r.tags.some((t) => SearchText.words(t).some((w) => DINNER.has(w)));

/** What a name ends in is what it is: "Garlic Bread", not "Steak with Garlic Bread". */
function namesNoDinner(title: string): boolean {
  const w = SearchText.words(title);
  if (w.some((x) => JOINERS.has(x))) return false;
  return (
    (w.length > 0 && NOT_DINNER_NAMES.has(w[w.length - 1]!)) ||
    iceCream(w) ||
    w[0] === 'pickled' ||
    (w.length >= 2 && w[w.length - 2] === 'pie' && w[w.length - 1] === 'crust')
  );
}

function ordered(style: FillStyle, pool: readonly Recipe[], lastCooked: ReadonlyMap<string, number>, now: number, random: KotlinRandom): Recipe[] {
  if (style === 'RECENT_FAVORITES') {
    return kotlinShuffled(
      pool.filter((r) => {
        const cooked = lastCooked.get(r.id);
        return r.favorite || (r.rating ?? 0) >= 4 || (cooked !== undefined && now - cooked <= RECENT_DAYS * DAY_MS);
      }),
      random,
    );
  }
  const fresh: Recipe[] = [];
  const cooked: Recipe[] = [];
  for (const r of pool) (r.cookedCount <= 0 && !lastCooked.has(r.id) ? fresh : cooked).push(r);
  const sure: Recipe[] = [];
  const maybe: Recipe[] = [];
  for (const r of kotlinShuffled(fresh, random)) (saysDinner(r) ? sure : maybe).push(r);
  const byAge = cooked.map((r, i) => [lastCooked.get(r.id) ?? 0, i, r] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , r]) => r);
  return [...sure, ...maybe, ...byAge];
}

/** Todd's change (1.0.20): Mixed. What is already on each day of the week (planned meals and this fill's picks, in
 * every slot), so a pick can keep away from the main protein and cuisine of the day before and the day after. */
class Neighbours {
  private readonly days = new Map<number, MealKind[]>();
  private readonly kinds = new Map<string, MealKind>();

  constructor(weekEntries: readonly PlanEntry[], recipes: readonly Recipe[]) {
    const byId = new Map(recipes.map((r) => [r.id, r]));
    for (const e of weekEntries) {
      const r = e.recipeId === null ? undefined : byId.get(e.recipeId);
      if (r !== undefined) this.add(e.epochDay, r);
    }
  }

  private kind(r: Recipe): MealKind {
    let k = this.kinds.get(r.id);
    if (k === undefined) {
      k = MealVariety.of(r);
      this.kinds.set(r.id, k);
    }
    return k;
  }

  add(epochDay: number, r: Recipe): void {
    const list = this.days.get(epochDay);
    if (list === undefined) this.days.set(epochDay, [this.kind(r)]);
    else list.push(this.kind(r));
  }

  private score(r: Recipe, epochDay: number): number {
    const k = this.kind(r);
    let n = 0;
    for (const o of [...(this.days.get(epochDay - 1) ?? []), ...(this.days.get(epochDay + 1) ?? [])]) n += mealKindClash(k, o);
    return n;
  }

  /** The first in line that repeats nothing next door; when every one does, the first that repeats least. */
  bestIndex(line: readonly Recipe[], epochDay: number): number {
    let best = 0;
    let bestScore = -1;
    for (let i = 0; i < line.length; i++) {
      const s = this.score(line[i]!, epochDay);
      if (s === 0) return i;
      if (bestScore < 0 || s < bestScore) {
        best = i;
        bestScore = s;
      }
    }
    return best;
  }
}

/** The first of each folded title, in order (two copies of one recipe would look like a repeat). */
function firstOfEachTitle(rs: readonly Recipe[], seen: Set<string>): Recipe[] {
  return rs.filter((r) => {
    const t = SearchText.fold(r.title);
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
}

const openIn = (weekStart: number, today: number, entries: readonly PlanEntry[], slot: MealSlot, to: number = weekStart + 6): number[] => {
  const taken = new Set(entries.filter((e) => (e.course ?? MealSlots.defaultSlot) === slot).map((e) => e.epochDay));
  const out: number[] = [];
  for (let d = weekStart; d <= to; d++) if (d >= today && !taken.has(d)) out.push(d);
  return out;
};

export interface FillOptions {
  /** null/omitted = Kotlin Random.Default. */
  readonly random?: KotlinRandom | null;
  readonly slot?: MealSlot;
  readonly mixed?: boolean;
  /**
   * Todd (2026-12-02): "When you do 'plan my week/month' give an option for including sounds goods." The Sounds good
   * recipes still to try (plan/soundsGood.ts), best first, when "Include Sounds good recipes" is on; omitted or empty
   * when it is off, and then the draft is exactly what it was without the option. They may include recipes that are
   * not in `recipes` (a family member's Sounds good, from the family's snapshot).
   */
  readonly soundsGood?: readonly Recipe[];
}

export const WeekFill = {
  recentDays: RECENT_DAYS,

  /** A recipe fits a slot: dinner as isDinner; another slot when it is one of its courses (1.0.12). */
  fitsSlot: (r: Recipe, slot: MealSlot): boolean => (slot === 'DINNER' ? WeekFill.isDinner(r) : r.courses.includes(MealSlots.course(slot))),

  /** The week's days from today on with nothing in slot. Plan my meals (Todd, 2026-11-30) passes to: the days from
   * weekStart (the range's first day) through to. */
  openDays: openIn,

  /** The week's nights from today on with nothing in the Dinner slot. */
  openNights: (weekStart: number, today: number, entries: readonly PlanEntry[]): number[] => openIn(weekStart, today, entries, 'DINNER'),

  /** Fill my week over several slots: draftMix per slot (in slot order), never one recipe twice in the week. */
  draftMixSlots(
    favoritePercent: number,
    openBySlot: ReadonlyMap<MealSlot, readonly number[]>,
    recipes: readonly Recipe[],
    weekEntries: readonly PlanEntry[],
    lastCooked: ReadonlyMap<string, number>,
    now: number,
    o: Omit<FillOptions, 'slot'> = {},
  ): WeekDraft {
    const picks: WeekPick[] = [];
    const spare: Recipe[] = [];
    const taken = [...weekEntries];
    let open = 0;
    let soundsGood = 0;
    for (const slot of MEAL_SLOTS) {
      const days = openBySlot.get(slot);
      if (days === undefined || days.length === 0) continue;
      open += days.length;
      const d = WeekFill.draftMix(favoritePercent, days, recipes, taken, lastCooked, now, { ...o, slot });
      soundsGood += d.soundsGood ?? 0;
      picks.push(...d.picks);
      for (const p of d.picks) taken.push(planEntry(`fill-${weekPickKey(p)}`, p.epochDay, 'RECIPE', p.recipe.title, { recipeId: p.recipe.id, course: slot }));
      for (const r of d.spare) if (!spare.some((s) => s.id === r.id) && !picks.some((p) => p.recipe.id === r.id)) spare.push(r);
    }
    picks.sort((a, b) => a.epochDay - b.epochDay || MealSlots.index(a.slot) - MealSlots.index(b.slot));
    const draft = WeekDrafts.of(favoritePercent >= 50 ? 'RECENT_FAVORITES' : 'SOMETHING_NEW', picks, spare, open);
    return soundsGood > 0 ? { ...draft, soundsGood } : draft;
  },

  /** lastCooked: recipe id -> when it was last cooked (epoch ms), from this phone's cook history. */
  draft(
    style: FillStyle,
    nights: readonly number[],
    recipes: readonly Recipe[],
    weekEntries: readonly PlanEntry[],
    lastCooked: ReadonlyMap<string, number>,
    now: number,
    random: KotlinRandom | null = null,
  ): WeekDraft {
    const rnd = random ?? KotlinRandom.defaultRandom;
    const usedIds = new Set(weekEntries.flatMap((e) => (e.recipeId === null ? [] : [e.recipeId])));
    const seenTitles = new Set(weekEntries.map((e) => SearchText.fold(e.title)));
    const line = firstOfEachTitle(ordered(style, recipes.filter((r) => !usedIds.has(r.id) && WeekFill.isDinner(r)), lastCooked, now, rnd), seenTitles);
    const n = Math.min(nights.length, line.length);
    const picks = Array.from({ length: n }, (_, i) => weekPick(nights[i]!, line[i]!));
    return WeekDrafts.of(style, picks, line.slice(picks.length), nights.length);
  },

  /** Todd's change (1.0.7): how many of nights go to favorites at favoritePercent (0 = all new, 100 = all favorites),
   * rounded half up: [favorites, new]. */
  split(nights: number, favoritePercent: number): [number, number] {
    const n = nights < 0 ? 0 : nights;
    const p = Math.min(100, Math.max(0, favoritePercent));
    const fav = Math.trunc((n * p + 50) / 100);
    return [fav, n - fav];
  },

  /** "3 favorites, 4 new" / "All 7 favorites" / "All 7 new"; with Sounds good picks (Todd, 2026-12-02), "2 Sounds good,
   * 3 favorites, 2 new" (the slider splits what is left). */
  mixLabel(nights: number, favoritePercent: number, soundsGood = 0): string {
    if (nights <= 0) return 'Nothing open on those dates';
    const sg = Math.min(Math.max(0, soundsGood), nights);
    if (sg > 0) {
      const head = sg === nights && nights > 1 ? `All ${sg} Sounds good` : `${sg} Sounds good`;
      if (sg === nights) return head;
      const [f, x] = WeekFill.split(nights - sg, favoritePercent);
      const rest = [f > 0 ? `${f} favorite${f === 1 ? '' : 's'}` : null, x > 0 ? `${x} new` : null].filter((v) => v !== null);
      return [head, ...rest].join(', ');
    }
    const [fav, fresh] = WeekFill.split(nights, favoritePercent);
    if (fresh === 0) return nights === 1 ? '1 favorite' : `All ${nights} favorites`;
    if (fav === 0) return nights === 1 ? '1 new' : `All ${nights} new`;
    return `${fav} favorite${fav === 1 ? '' : 's'}, ${fresh} new`;
  },

  /** The slider's draft: split of the nights from the Recent favorites line and the rest from the Something new line (a
   * recipe on both counts as a favorite). When one line runs short the other fills in. Favorites and new are spread
   * through the week. mixed (1.0.20) keeps the same counts but takes, from the line due, the first recipe whose main
   * protein and cuisine differ from the day before and after (best effort).
   *
   * Sounds good (Todd, 2026-12-02), when o.soundsGood has any: those that fit the slot and are not already planned in
   * the range go first, a line of their own, as many nights as there are of them (up to every night), spread through
   * the range like the favorites; the slider then splits the nights left. Mixed, one recipe per title and never twice
   * in the range hold for them too. What is left of them is first in line for Swap. */
  draftMix(
    favoritePercent: number,
    nights: readonly number[],
    recipes: readonly Recipe[],
    weekEntries: readonly PlanEntry[],
    lastCooked: ReadonlyMap<string, number>,
    now: number,
    o: FillOptions = {},
  ): WeekDraft {
    const rnd = o.random ?? KotlinRandom.defaultRandom;
    const slot = o.slot ?? 'DINNER';
    const usedIds = new Set(weekEntries.flatMap((e) => (e.recipeId === null ? [] : [e.recipeId])));
    const seen = new Set(weekEntries.map((e) => SearchText.fold(e.title)));
    // Sounds good first (empty when the option is off, so nothing below changes).
    const sgIds = new Set<string>();
    const sgPool = (o.soundsGood ?? []).filter((r) => {
      if (usedIds.has(r.id) || sgIds.has(r.id) || !WeekFill.fitsSlot(r, slot)) return false;
      sgIds.add(r.id);
      return true;
    });
    const sgQ = firstOfEachTitle(sgPool, seen);
    const sg = Math.min(nights.length, sgQ.length);
    const pool = recipes.filter((r) => !usedIds.has(r.id) && !sgIds.has(r.id) && WeekFill.fitsSlot(r, slot));
    const favs = ordered('RECENT_FAVORITES', pool, lastCooked, now, rnd);
    const favIds = new Set(favs.map((r) => r.id));
    const fresh = ordered('SOMETHING_NEW', pool, lastCooked, now, rnd).filter((r) => !favIds.has(r.id));
    const favQ = firstOfEachTitle(favs, seen);
    const newQ = firstOfEachTitle(fresh, seen);
    const left = nights.length - sg;
    const [wantFav, wantNew] = WeekFill.split(left, favoritePercent);
    let fav = Math.min(wantFav, favQ.length);
    let nu = Math.min(wantNew, newQ.length);
    // One line short: the other fills the nights it can.
    let short = left - fav - nu;
    const moreFav = Math.min(favQ.length - fav, short);
    fav += moreFav;
    short -= moreFav;
    nu += Math.min(newQ.length - nu, short);
    const rest = fav + nu;
    const all = sg + rest;
    const picks: WeekPick[] = [];
    const near = o.mixed === true ? new Neighbours(weekEntries, recipes) : null;
    let si = 0;
    let fi = 0;
    let ni = 0;
    let j = 0;
    for (let i = 0; i < all; i++) {
      // Spread: the i-th night is Sounds good when its running share falls behind (never, with none); otherwise, as
      // before, a favorite when the favorites' running share of the other nights falls behind.
      const takeSg = si < sg && (j >= rest || si * all <= i * sg);
      let queue: Recipe[];
      if (takeSg) {
        si++;
        queue = sgQ;
      } else {
        const takeFav = ni >= nu || (fi < fav && fi * rest <= j * fav);
        if (takeFav) fi++;
        else ni++;
        j++;
        queue = takeFav ? favQ : newQ;
      }
      const r = queue.splice(near === null ? 0 : near.bestIndex(queue, nights[i]!), 1)[0]!;
      near?.add(nights[i]!, r);
      picks.push(weekPick(nights[i]!, r, slot));
    }
    const draft = WeekDrafts.of(favoritePercent >= 50 ? 'RECENT_FAVORITES' : 'SOMETHING_NEW', picks, [...sgQ, ...favQ, ...newQ], nights.length);
    return sg > 0 ? { ...draft, soundsGood: sg } : draft;
  },

  /** Todd's change (1.0.20): how often picks repeat a main protein or a cuisine from one day to the next. */
  clashes(picks: readonly WeekPick[]): number {
    let n = 0;
    for (const a of picks) for (const b of picks) if (b.epochDay === a.epochDay + 1) n += mealKindClash(MealVariety.of(a.recipe), MealVariety.of(b.recipe));
    return n;
  },

  /** Dinner is one of its courses (or tags); or it has no course and neither a tag nor its name says it is clearly not. */
  isDinner(r: Recipe): boolean {
    if (r.courses.length > 0) return r.courses.includes('DINNER');
    if (saysDinner(r)) return true;
    return (
      !r.tags.some((t) => {
        const w = SearchText.words(t);
        return w.some((x) => NOT_DINNER.has(x)) || iceCream(w);
      }) && !namesNoDinner(r.title)
    );
  },
};
