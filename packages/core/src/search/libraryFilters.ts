// Port of coquina_flutter lib/domain/search/library_filters.dart and library_sort.dart.
//
// Todd's change (1.0.39, "Library filters"): Ease, Time and Protein beside Favorites. Ease folds the stored 1..5
// easeRating into three levels (4-5 Easy, 3 Medium, 1-2 Takes effort; a pick writes 5, 3 or 1). Time is Quick under
// 30 minutes, Average 30-60, Long over 60. Protein is the cook's pick or else guessed from the title and ingredients.
// Todd's change (1.0.2): the recipe box's sort choice ("sort by stars or cook time or alphabetical").
import { effectiveTotalMinutes } from '../ai/fakeRecipeAi';
import { kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import type { Recipe } from '../model/models';
import { SearchText } from './dietTags';

export type EaseLevel = 'effort' | 'medium' | 'easy';
export const EASE_LEVELS: readonly EaseLevel[] = ['effort', 'medium', 'easy'];
export const EaseLevels = {
  /** How many smiling faces show (3 = easiest). */
  faces: (l: EaseLevel): number => (l === 'effort' ? 1 : l === 'medium' ? 2 : 3),
  label: (l: EaseLevel): string => (l === 'effort' ? 'Takes effort' : l === 'medium' ? 'Medium' : 'Easy'),
  /** What a pick writes to easeRating (1..5 scale). */
  stored: (l: EaseLevel): number => (l === 'effort' ? 1 : l === 'medium' ? 3 : 5),
  of(easeRating: number | null): EaseLevel | null {
    if (easeRating === null) return null;
    if (easeRating >= 4) return 'easy';
    if (easeRating === 3) return 'medium';
    return 'effort';
  },
};

export type TimeBucket = 'quick' | 'average' | 'long';
export const TIME_BUCKETS: readonly TimeBucket[] = ['quick', 'average', 'long'];
export const TimeBuckets = {
  label: (b: TimeBucket): string => (b === 'quick' ? 'Quick' : b === 'average' ? 'Average' : 'Long'),
  note: (b: TimeBucket): string => (b === 'quick' ? 'Under 30 min' : b === 'average' ? '30 to 60 min' : 'Over an hour'),
  of(r: Recipe): TimeBucket | null {
    const m = effectiveTotalMinutes(r);
    if (m === null || m <= 0) return null;
    if (m < 30) return 'quick';
    if (m <= 60) return 'average';
    return 'long';
  },
};

const PROTEIN_WORDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['Chicken', ['chicken', 'poultry', 'drumstick', 'drumsticks', 'chicken thigh', 'chicken thighs']],
  ['Beef', ['beef', 'steak', 'brisket', 'sirloin', 'ground chuck', 'chuck roast', 'short ribs', 'veal', 'oxtail']],
  ['Pork', ['pork', 'bacon', 'ham', 'sausage', 'sausages', 'chorizo', 'prosciutto', 'pancetta', 'pork chop']],
  ['Turkey', ['turkey']],
  ['Seafood', ['shrimp', 'prawn', 'prawns', 'crab', 'lobster', 'scallop', 'scallops', 'mussels', 'clams', 'oysters', 'squid', 'calamari']],
  ['Fish', ['fish', 'salmon', 'tuna', 'cod', 'tilapia', 'halibut', 'trout', 'catfish', 'haddock', 'mahi', 'sardines', 'anchovies', 'snapper']],
  ['Eggs', ['egg', 'eggs', 'frittata', 'omelet', 'omelette', 'quiche']],
  ['Beans and lentils', ['beans', 'bean', 'lentils', 'lentil', 'chickpeas', 'chickpea', 'garbanzo', 'black beans', 'kidney beans', 'pinto beans', 'split peas']],
  ['Tofu', ['tofu', 'tempeh', 'seitan']],
]);

export const ProteinGuess = {
  /** In the order they are offered; the first that matches wins (seafood before fish words, turkey before poultry). */
  names: ['Chicken', 'Beef', 'Pork', 'Turkey', 'Seafood', 'Fish', 'Eggs', 'Beans and lentils', 'Tofu', 'Vegetarian', 'Other'] as readonly string[],

  /** The cook's own pick wins over the guess. */
  of(r: Recipe): string {
    if (r.protein !== null && ProteinGuess.names.includes(r.protein)) return r.protein;
    return ProteinGuess.guess(r);
  },

  /** From the title and ingredient names only; eggs count when the title says so, or in a recipe that is not baking. */
  guess(r: Recipe): string {
    const title = ` ${SearchText.fold(r.title)} `;
    const all = ` ${SearchText.fold([r.title, ...r.ingredients.map((i) => i.name)].join(' '))} `;
    const has = (hay: string, w: string): boolean => hay.includes(` ${w} `);
    for (const n of ProteinGuess.names) {
      const ws = PROTEIN_WORDS.get(n);
      if (ws === undefined || n === 'Eggs') continue;
      if (ws.some((w) => has(all, w))) return n;
    }
    const eggs = PROTEIN_WORDS.get('Eggs')!;
    const baking = has(all, 'flour') || has(all, 'sugar');
    if (eggs.some((w) => has(title, w)) || (!baking && eggs.some((w) => has(all, w)))) return 'Eggs';
    if (r.ingredients.length === 0) return 'Other';
    return 'Vegetarian';
  },
};

// ------------------------------------------------------------------------------------------------ sort

export type LibrarySort = 'recent' | 'alphabetical' | 'stars' | 'cookTime';
export const LIBRARY_SORTS: readonly LibrarySort[] = ['recent', 'alphabetical', 'stars', 'cookTime'];
export const LibrarySorts = {
  /** Stored in settings under `library_sort`. */
  wire: (s: LibrarySort): string => ({ recent: 'recent', alphabetical: 'az', stars: 'stars', cookTime: 'time' })[s],
  label: (s: LibrarySort): string =>
    ({ recent: 'Recently changed', alphabetical: 'A–Z', stars: 'Rating, best first', cookTime: 'Cook time, short to long' })[s],
  fromWire: (wire: string | null | undefined): LibrarySort => LIBRARY_SORTS.find((s) => LibrarySorts.wire(s) === wire) ?? 'recent',
};

/** recipes in sort order. Stable: ties keep the box's order. A recipe without stars or a time goes last. starsOf
 * defaults to your own rating (a group box passes the group's average). */
export function sortRecipes(recipes: readonly Recipe[], sort: LibrarySort, starsOf?: (r: Recipe) => number | null): readonly Recipe[] {
  if (sort === 'recent' || recipes.length < 2) return recipes;
  const stars = starsOf ?? ((r: Recipe): number | null => r.rating);
  const minutes = (r: Recipe): number | null => {
    const m = effectiveTotalMinutes(r);
    return m !== null && m > 0 ? m : null;
  };
  const nullsLast = (a: number | null, b: number | null, descending = false): number => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    const c = a < b ? -1 : a > b ? 1 : 0;
    return descending ? -c : c;
  };
  const key = (r: Recipe): string => kotlinLowercase(kotlinTrim(r.title));
  const by =
    sort === 'alphabetical'
      ? (a: Recipe, b: Recipe): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
      : sort === 'stars'
        ? (a: Recipe, b: Recipe): number => nullsLast(stars(a), stars(b), true)
        : (a: Recipe, b: Recipe): number => nullsLast(minutes(a), minutes(b));
  return [...recipes].sort(by);
}
