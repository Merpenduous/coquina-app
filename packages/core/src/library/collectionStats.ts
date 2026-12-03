// Collection dashboard and time machine (Todd, 2026-12-01: "Create a culinary collection dashboard" and "the recipe time
// machine", build plan https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). Free features: everything here is counted on
// the phone from the recipe box and the cook log, and nothing is sent anywhere. Pure functions so the app and the
// website show the same numbers.
import type { Recipe } from '../model/models';
import { MealVariety } from '../plan/weekFill';
import { SearchText } from '../search/dietTags';
import { countNoun } from '../misc/words';

export interface NameCount {
  readonly name: string;
  readonly count: number;
}

export interface CollectionStats {
  readonly total: number;
  /** Cooked at least once (the recipe's cooked count, or a cook in the log). */
  readonly cooked: number;
  readonly notCooked: number;
  readonly favorites: number;
  /** Distinct tags across the box. */
  readonly tags: number;
  /** Cuisines from the tags (MealVariety.cuisine), biggest first. */
  readonly cuisines: readonly NameCount[];
  /** Recipes with no cuisine tag yet ("Not sorted yet"; Organize can fill these in). */
  readonly noCuisine: number;
  /** No link and no source name. */
  readonly noSource: number;
  /** Groups of two or more recipes with the same title (Tidy up > Find duplicates looks closer). */
  readonly sameTitleGroups: number;
  /** The ingredient in the most recipes, leaving out salt, pepper, water and the like. */
  readonly topIngredient: NameCount | null;
  /** Added in the calendar year of now. */
  readonly addedThisYear: number;
  /** Recipes added in each year, newest year first. */
  readonly byYear: readonly { readonly year: number; readonly count: number }[];
}

/** Words that describe an ingredient rather than name it ("2 cloves garlic, minced" -> garlic). */
const DESCRIBING = new Set([
  'fresh', 'freshly', 'chopped', 'minced', 'diced', 'sliced', 'grated', 'shredded', 'crushed', 'ground', 'dried', 'large', 'small',
  'medium', 'whole', 'finely', 'roughly', 'thinly', 'clove', 'cloves', 'of', 'to', 'taste', 'and', 'or', 'a', 'the', 'peeled', 'softened',
  'melted', 'room', 'temperature', 'optional', 'about', 'plus', 'more', 'for', 'serving', 'divided', 'packed', 'cup', 'cups', 'tbsp', 'tsp',
]);
/** Too common to be interesting. */
const BASICS = new Set(['salt', 'pepper', 'black pepper', 'water', 'kosher salt', 'sea salt', 'salt pepper', 'ice', 'ice water', 'cold water', 'warm water']);

/** "2 Cloves Garlic, minced" -> "garlic"; null when nothing is left. */
export function ingredientKey(name: string): string | null {
  const words = SearchText.fold(name).split(' ').filter((w) => w !== '' && !DESCRIBING.has(w) && !/^\d/.test(w));
  if (words.length === 0) return null;
  const key = words.join(' ');
  return BASICS.has(key) ? null : key;
}

const yearOf = (ms: number): number => new Date(ms).getFullYear();
/** Bug hunt 2026-12-02: the starter recipes carry a placeholder write time (epoch millis 1, data/sampleRecipes.ts), so
 * the Time machine said "Added Dec 1969" and offered a 1969 chip. A date before 2000 is no real date in Coquina: it is
 * unknown, left out of the years, the counts and the lists. */
export const KNOWN_DATES_FROM = Date.UTC(2000, 0, 1);
export const isKnownDate = (ms: number): boolean => Number.isFinite(ms) && ms >= KNOWN_DATES_FROM;
const capitalize = (s: string): string => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export const CollectionStatsOf = {
  /** lastCooked: recipe id -> last cook on this phone (RecipeRepository.lastCooked). */
  of(recipes: readonly Recipe[], lastCooked: ReadonlyMap<string, number>, now: number): CollectionStats {
    let cooked = 0;
    let favorites = 0;
    let noCuisine = 0;
    let noSource = 0;
    let addedThisYear = 0;
    const thisYear = yearOf(now);
    const tags = new Set<string>();
    const cuisines = new Map<string, number>();
    const titles = new Map<string, number>();
    const ingredients = new Map<string, number>();
    const years = new Map<number, number>();
    for (const r of recipes) {
      if (r.cookedCount > 0 || lastCooked.has(r.id)) cooked++;
      if (r.favorite) favorites++;
      for (const t of r.tags) {
        const f = SearchText.fold(t);
        if (f !== '') tags.add(f);
      }
      const c = MealVariety.cuisine(r);
      if (c === null) noCuisine++;
      else cuisines.set(c, (cuisines.get(c) ?? 0) + 1);
      if ((r.sourceUrl ?? '').trim() === '' && (r.sourceName ?? '').trim() === '') noSource++;
      const title = SearchText.fold(r.title);
      if (title !== '') titles.set(title, (titles.get(title) ?? 0) + 1);
      const seen = new Set<string>();
      for (const i of r.ingredients) {
        const k = ingredientKey(i.name);
        if (k !== null && !seen.has(k)) {
          seen.add(k);
          ingredients.set(k, (ingredients.get(k) ?? 0) + 1);
        }
      }
      if (isKnownDate(r.createdAt)) {
        const y = yearOf(r.createdAt);
        years.set(y, (years.get(y) ?? 0) + 1);
        if (y === thisYear) addedThisYear++;
      }
    }
    let top: NameCount | null = null;
    for (const [name, count] of ingredients) if (top === null || count > top.count || (count === top.count && name < top.name)) top = { name, count };
    return {
      total: recipes.length,
      cooked,
      notCooked: recipes.length - cooked,
      favorites,
      tags: tags.size,
      cuisines: [...cuisines].map(([name, count]) => ({ name: capitalize(name), count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1)),
      noCuisine,
      noSource,
      sameTitleGroups: [...titles.values()].filter((n) => n >= 2).length,
      topIngredient: top,
      addedThisYear,
      byYear: [...years].map(([year, count]) => ({ year, count })).sort((a, b) => b.year - a.year),
    };
  },

  /** The bars: the biggest cuisines, the rest as "Other", and "Not sorted yet"; shares are of the whole box. */
  bars(s: CollectionStats, max = 5): readonly { readonly name: string; readonly count: number; readonly share: number }[] {
    if (s.total === 0) return [];
    const head = s.cuisines.slice(0, max);
    const other = s.cuisines.slice(max).reduce((n, c) => n + c.count, 0);
    const rows = [...head, ...(other > 0 ? [{ name: 'Other', count: other }] : []), ...(s.noCuisine > 0 ? [{ name: 'Not sorted yet', count: s.noCuisine }] : [])];
    return rows.map((r) => ({ ...r, share: r.count / s.total }));
  },
};

/** Bug hunt p4 (2026-12-03): My collection said "1 recipe" for an account whose 953 other recipes are in the family
 * box. Its numbers stay My box's (the cook log, favorites, collections and dates are your own), and a line above them
 * says so, with how many each shared box holds. */
export const CollectionScope = {
  /** "My box: 1 recipe · Family box: 953 recipes", or null with no shared box to name (My box is all there is). */
  line(mine: number, shared: readonly NameCount[]): string | null {
    if (shared.length === 0) return null;
    return [`My box: ${countNoun(mine, 'recipe')}`, ...shared.map((b) => `${b.name}: ${countNoun(b.count, 'recipe')}`)].join(' · ');
  },
  /** Under the line: which box the numbers count. */
  note: 'Everything here is from My box.',
};

// ------------------------------------------------------------------------------------------------ time machine

/** One cook from the log: which recipe and when. */
export interface CookAt {
  readonly recipeId: string;
  readonly cookedAt: number;
}

export type TimeMachineView =
  | { readonly kind: 'added'; readonly year: number }
  | { readonly kind: 'cooked'; readonly year: number }
  | { readonly kind: 'notMade'; readonly years: number }
  | { readonly kind: 'mostCooked'; readonly year: number };

export interface TimeMachineRow {
  readonly recipe: Recipe;
  /** What to show beside it: "Added Mar 2018", "Cooked 4 times", "Last made Jun 2019". */
  readonly note: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthYear = (ms: number): string => {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};
const DAY = 86400000;

export const TimeMachine = {
  /** Years that have something to show, newest first: added in, or cooked in. */
  years(recipes: readonly Recipe[], cooks: readonly CookAt[]): number[] {
    const ys = new Set<number>();
    for (const r of recipes) if (isKnownDate(r.createdAt)) ys.add(yearOf(r.createdAt));
    for (const c of cooks) if (isKnownDate(c.cookedAt)) ys.add(yearOf(c.cookedAt));
    return [...ys].sort((a, b) => b - a);
  },

  rows(view: TimeMachineView, recipes: readonly Recipe[], cooks: readonly CookAt[], now: number): TimeMachineRow[] {
    const byId = new Map(recipes.map((r) => [r.id, r]));
    switch (view.kind) {
      case 'added':
        return recipes
          .filter((r) => isKnownDate(r.createdAt) && yearOf(r.createdAt) === view.year)
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((recipe) => ({ recipe, note: `Added ${monthYear(recipe.createdAt)}` }));
      case 'cooked':
      case 'mostCooked': {
        const counts = new Map<string, { n: number; last: number }>();
        for (const c of cooks) {
          if (!isKnownDate(c.cookedAt) || yearOf(c.cookedAt) !== view.year || !byId.has(c.recipeId)) continue;
          const e = counts.get(c.recipeId) ?? { n: 0, last: 0 };
          counts.set(c.recipeId, { n: e.n + 1, last: Math.max(e.last, c.cookedAt) });
        }
        const list = [...counts].map(([id, e]) => ({ recipe: byId.get(id)!, ...e }));
        if (view.kind === 'mostCooked') {
          return list
            .sort((a, b) => b.n - a.n || b.last - a.last)
            .slice(0, 10)
            .map((e) => ({ recipe: e.recipe, note: e.n === 1 ? 'Cooked once' : `Cooked ${e.n} times` }));
        }
        return list.sort((a, b) => b.last - a.last).map((e) => ({ recipe: e.recipe, note: `Last made ${monthYear(e.last)}` }));
      }
      case 'notMade': {
        const last = new Map<string, number>();
        for (const c of cooks) if (byId.has(c.recipeId)) last.set(c.recipeId, Math.max(last.get(c.recipeId) ?? 0, c.cookedAt));
        const cutoff = now - view.years * 365 * DAY;
        return [...last]
          .filter(([, at]) => isKnownDate(at) && at < cutoff)
          .sort((a, b) => a[1] - b[1])
          .map(([id, at]) => ({ recipe: byId.get(id)!, note: `Last made ${monthYear(at)}` }));
      }
    }
  },

  label(view: TimeMachineView): string {
    switch (view.kind) {
      case 'added':
        return `Saved in ${view.year}`;
      case 'cooked':
        return `Cooked in ${view.year}`;
      case 'mostCooked':
        return `Most cooked in ${view.year}`;
      case 'notMade':
        return `Not made in ${view.years} years`;
    }
  },
};
