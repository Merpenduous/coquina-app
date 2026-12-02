// Port of coquina_flutter lib/domain/search/recipe_search.dart (Kotlin RecipeSearch.kt): the one search + filter
// engine, for the recipe box and the plan's add-meal picker. SearchText (fold, words) lives in dietTags.ts.
//
// A RecipeFilter is a `{kind}` union; two filters are the same filter when filterToString gives the same text (Kotlin's
// data-class equality: a Diet compares by its DietTags key). Query sets keep insertion order, as Kotlin's do.
import { effectiveTotalMinutes } from '../ai/fakeRecipeAi';
import { GroceryMerger } from '../grocery/merger';
import { kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinTrim, removePrefix, substringBefore } from '../kotlin/strings';
import { COURSE_LABELS, COURSES, type Course, type Recipe } from '../model/models';
import { ALWAYS_ASSUMED } from '../pantry/names';
import { substringAfter } from '../tidy/duplicates';
import { DietTags, SearchText } from './dietTags';
import { EaseLevels, ProteinGuess, TimeBuckets, type EaseLevel, type TimeBucket } from './libraryFilters';

/** The two ticks under the search field. None ticked = search everything; ticked = only those fields. */
export type SearchField = 'INGREDIENTS' | 'NAME';
export const SEARCH_FIELDS: readonly SearchField[] = ['INGREDIENTS', 'NAME'];
export const searchFieldLabel = (f: SearchField): string => (f === 'INGREDIENTS' ? 'Ingredients' : 'Meal name');

/** Todd's change (1.0.19): an ingredient as the Ingredient filter sees it, the grocery list's merge key. */
export const IngredientKeys = {
  /** The distinct keys of the recipe's ingredients, without water and ice. */
  of(r: Recipe): Set<string> {
    const out = new Set<string>();
    for (const i of r.ingredients) {
      if (kotlinIsBlank(i.name)) continue;
      const key = GroceryMerger.keyOf(i.name);
      if (!kotlinIsBlank(key) && !ALWAYS_ASSUMED.has(key)) out.add(key);
    }
    return out;
  },
  keyOf: (name: string): string => GroceryMerger.keyOf(name),
  /** "roma tomato" -> "Roma tomato". */
  label: (key: string): string => (key === '' ? key : `${key[0]!.toUpperCase()}${key.substring(1)}`),
};

interface DocText {
  readonly name: string;
  readonly ingredients: string;
  readonly rest: string;
}

interface Doc {
  readonly recipe: Recipe;
  /** Null until a search with words first needs it. */
  text: DocText | null;
  keys: Set<string> | null;
}

const joinFolded = (parts: readonly string[]): string => parts.filter((p) => !kotlinIsBlank(p)).map((p) => `${SearchText.fold(p)}\n`).join('');
/** "https://www.example.com/a/b" -> "example.com". */
const host = (url: string): string => removePrefix(substringBefore(substringBefore(substringAfter(url, '://'), '/'), '?'), 'www.');

/** Each recipe's searchable text, folded once and reused until that recipe changes (a reference check: recipes are
 * immutable). One per app. The text is folded when a search with words first asks for it, not for the filter chips:
 * they need only the ingredient keys, and folding every step of a box of 951 recipes took the recipe list half a
 * second of its first draw. */
export class RecipeSearchIndex {
  private readonly docs = new Map<string, Doc>();
  private builds = 0;

  /** How many times a recipe's text has been worked out (tests). */
  get buildCount(): number {
    return this.builds;
  }

  /** Works out the text ahead of the first search. */
  warm(recipes: readonly Recipe[]): void {
    if (this.docs.size > recipes.length + 2000) this.docs.clear();
    for (const r of recipes) this.text(r);
  }

  /** warm in small steps, for a screen to run between frames: works out the text of up to max recipes from index
   * `from` on that do not have it yet, and answers where to go on from (recipes.length = all done). */
  warmFrom(recipes: readonly Recipe[], from: number, max: number): number {
    let built = 0;
    let i = Math.max(0, from);
    for (; i < recipes.length && built < max; i++) {
      const d = this.doc(recipes[i]!);
      if (d.text !== null) continue;
      this.text(recipes[i]!);
      built++;
    }
    return i;
  }

  /** Every one of words (from SearchText.words) is found in fields (empty = everything). */
  matches(r: Recipe, words: readonly string[], fields: ReadonlySet<SearchField> | readonly SearchField[]): boolean {
    if (words.length === 0) return true;
    const f = new Set(fields);
    const d = this.text(r);
    const name = f.size === 0 || f.has('NAME');
    const ingredients = f.size === 0 || f.has('INGREDIENTS');
    return words.every((w) => (name && d.name.includes(w)) || (ingredients && d.ingredients.includes(w)) || (f.size === 0 && d.rest.includes(w)));
  }

  /** Todd's change (1.0.19): IngredientKeys.of, kept with the recipe's search text. */
  ingredientKeys(r: Recipe): Set<string> {
    const d = this.doc(r);
    return (d.keys ??= IngredientKeys.of(r));
  }

  private doc(r: Recipe): Doc {
    const key = `${r.boxId}|${r.id}`;
    const cached = this.docs.get(key);
    if (cached !== undefined && cached.recipe === r) return cached;
    const d: Doc = { recipe: r, text: null, keys: null };
    this.docs.set(key, d);
    return d;
  }

  private text(r: Recipe): DocText {
    const d = this.doc(r);
    if (d.text !== null) return d.text;
    this.builds++;
    const ingredients = r.ingredients.flatMap((i) => [
      i.raw,
      ...(i.name !== i.raw ? [i.name] : []),
      ...(i.note !== null ? [i.note] : []),
      ...(i.section !== null ? [i.section] : []),
    ]);
    // There is no cuisine field: a cuisine is a tag.
    const rest = [
      ...r.tags,
      ...r.courses.map((c) => COURSE_LABELS[c]),
      ...[...r.steps, ...(r.simplifiedSteps ?? [])].flatMap((s) => [s.text, ...(s.section !== null ? [s.section] : []), ...(s.detail !== null ? [s.detail] : [])]),
      r.description,
      r.notes,
      ...(r.sourceName !== null ? [r.sourceName] : []),
      ...(r.sourceUrl !== null ? [host(r.sourceUrl)] : []),
    ];
    return (d.text = { name: SearchText.fold(r.title), ingredients: joinFolded(ingredients), rest: joinFolded(rest) });
  }
}

/** A filter chip. Filters combine with AND, except that several of one kind (courses, diets, ingredients, tags) mean
 * "any of these", and that group is then ANDed with the rest. */
export type RecipeFilter =
  | { readonly kind: 'Favorites' }
  | { readonly kind: 'Under30' }
  | { readonly kind: 'Tag'; readonly name: string }
  | { readonly kind: 'ByCourse'; readonly course: Course }
  /** Todd's change (1.0.19): name is how it is shown; key (DietTags.key) is what it compares by. */
  | { readonly kind: 'Diet'; readonly name: string; readonly key: string }
  /** Todd's change (1.0.19): key is an IngredientKeys key. */
  | { readonly kind: 'Ingredient'; readonly key: string }
  /** Todd's change (1.0.39): one of each at a time, and for this visit only (never saved). Protein can be several at
   * once from the Filters sheet (Todd's ask, 2026-11-30), and several then mean "any of these" like courses. */
  | { readonly kind: 'Ease'; readonly level: EaseLevel }
  | { readonly kind: 'Time'; readonly bucket: TimeBucket }
  | { readonly kind: 'Protein'; readonly name: string }
  /** Todd (2026-12-02): "sounds good filter by people in family or group". A recipe someone said Sounds good on: uid is
   * theirs (SOUNDS_GOOD_ANYONE = anyone), name how the chip reads. Several mean "any of these". For this visit only,
   * and only for the box it was picked in (the screen drops them on a box switch). */
  | { readonly kind: 'SoundsGood'; readonly uid: string; readonly name: string };

export const RecipeFilters = {
  favorites: { kind: 'Favorites' } as RecipeFilter,
  under30: { kind: 'Under30' } as RecipeFilter,
  tag: (name: string): RecipeFilter => ({ kind: 'Tag', name }),
  byCourse: (course: Course): RecipeFilter => ({ kind: 'ByCourse', course }),
  diet: (name: string): RecipeFilter => ({ kind: 'Diet', name, key: DietTags.key(name) }),
  ingredient: (key: string): RecipeFilter => ({ kind: 'Ingredient', key }),
  ease: (level: EaseLevel): RecipeFilter => ({ kind: 'Ease', level }),
  time: (bucket: TimeBucket): RecipeFilter => ({ kind: 'Time', bucket }),
  protein: (name: string): RecipeFilter => ({ kind: 'Protein', name }),
  soundsGood: (uid: string, name: string): RecipeFilter => ({ kind: 'SoundsGood', uid, name }),

  sessionOnly: (f: RecipeFilter): boolean => f.kind === 'Ease' || f.kind === 'Time' || f.kind === 'Protein' || f.kind === 'SoundsGood',

  /** Kotlin's toString ("Favorites", "Tag(name=x)", "ByCourse(course=LUNCH)"); also each filter's identity. */
  toString(f: RecipeFilter): string {
    switch (f.kind) {
      case 'Favorites': case 'Under30': return f.kind;
      case 'Tag': return `Tag(name=${f.name})`;
      case 'ByCourse': return `ByCourse(course=${f.course})`;
      case 'Diet': return `Diet(name=${f.key})`;
      case 'Ingredient': return `Ingredient(key=${f.key})`;
      case 'Ease': return `Ease(level=${f.level})`;
      case 'Time': return `Time(bucket=${f.bucket})`;
      case 'Protein': return `Protein(name=${f.name})`;
      case 'SoundsGood': return `SoundsGood(uid=${f.uid})`;
    }
  },

  equals: (a: RecipeFilter, b: RecipeFilter): boolean => RecipeFilters.toString(a) === RecipeFilters.toString(b),

  /** How a filter is remembered in settings ("course:LUNCH", "diet:Gluten-free", ...). */
  toWire(f: RecipeFilter): string {
    switch (f.kind) {
      case 'Favorites': return 'favorites';
      case 'Under30': return 'under30';
      case 'Tag': return `tag:${f.name}`;
      case 'ByCourse': return `course:${f.course}`;
      case 'Diet': return `diet:${f.name}`;
      case 'Ingredient': return `ingredient:${f.key}`;
      case 'Ease': return `ease:${f.level}`;
      case 'Time': return `time:${f.bucket}`;
      case 'Protein': return `protein:${f.name}`;
      case 'SoundsGood': return `soundsgood:${f.uid}`;
    }
  },

  /** Null for anything this version does not know. */
  fromWire(wire: string): RecipeFilter | null {
    if (wire === 'favorites') return RecipeFilters.favorites;
    if (wire === 'under30') return RecipeFilters.under30;
    const colon = wire.indexOf(':');
    if (colon <= 0) return null;
    const kind = wire.substring(0, colon);
    const value = wire.substring(colon + 1);
    if (kotlinIsBlank(value)) return null;
    switch (kind) {
      case 'tag': return RecipeFilters.tag(value);
      case 'course': return (COURSES as readonly string[]).includes(value) ? RecipeFilters.byCourse(value as Course) : null;
      case 'diet': return DietTags.key(value) === '' ? null : RecipeFilters.diet(value);
      case 'ingredient': return RecipeFilters.ingredient(value);
      default: return null;
    }
  },

  /** A JSON list of toWire strings (session-only filters left out). */
  encodeAll: (filters: Iterable<RecipeFilter>): string =>
    JSON.stringify([...filters].filter((f) => !RecipeFilters.sessionOnly(f)).map(RecipeFilters.toWire)),

  /** encodeAll read back; anything unreadable is left out (never an error). */
  decodeAll(saved: string | null): RecipeFilter[] {
    if (saved === null || kotlinIsBlank(saved)) return [];
    let list: unknown;
    try {
      list = JSON.parse(saved);
    } catch {
      return [];
    }
    if (!Array.isArray(list)) return [];
    return distinctFilters(list.flatMap((w) => {
      if (typeof w !== 'string') return [];
      const f = RecipeFilters.fromWire(w);
      return f === null ? [] : [f];
    }));
  },
};

/** Kotlin `toSet()` of filters: the first of each identity, in order. */
function distinctFilters(fs: readonly RecipeFilter[]): RecipeFilter[] {
  const seen = new Set<string>();
  return fs.filter((f) => {
    const k = RecipeFilters.toString(f);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface FilterChipUi {
  readonly filter: RecipeFilter;
  readonly label: string;
  readonly selected: boolean;
}

/** What is typed, ticked and filtered. */
export interface RecipeSearchQuery {
  readonly text: string;
  readonly fields: readonly SearchField[];
  readonly filters: readonly RecipeFilter[];
}

const ktList = (xs: readonly string[]): string => `[${xs.join(', ')}]`;

export const RecipeSearchQueries = {
  empty: { text: '', fields: [], filters: [] } as RecipeSearchQuery,

  /** A different key = a different list: the screen goes back to its top. */
  listKey: (q: RecipeSearchQuery): string =>
    ktList(SearchText.words(q.text)) +
    ktList([...q.fields].sort((a, b) => SEARCH_FIELDS.indexOf(a) - SEARCH_FIELDS.indexOf(b))) +
    ktList(q.filters.map(RecipeFilters.toString).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))),

  /** What the Filters button counts: everything picked in the Filters sheet, Ease, Time and Protein included (they
   * moved into the sheet, Todd's ask 2026-11-30). Favorites is the heart beside it and is not counted. */
  filterCount: (q: RecipeSearchQuery): number => q.filters.filter((f) => f.kind !== 'Favorites').length,

  /** The main row's dropdowns hold one choice each: filter replaces any of kind; null clears that kind. */
  setOne: (q: RecipeSearchQuery, kind: RecipeFilter['kind'], filter: RecipeFilter | null): RecipeSearchQuery => ({
    ...q,
    filters: distinctFilters([...q.filters.filter((f) => f.kind !== kind), ...(filter === null ? [] : [filter])]),
  }),

  toggle: (q: RecipeSearchQuery, filter: RecipeFilter): RecipeSearchQuery => ({
    ...q,
    filters: q.filters.some((f) => RecipeFilters.equals(f, filter)) ? q.filters.filter((f) => !RecipeFilters.equals(f, filter)) : [...q.filters, filter],
  }),

  toggleField: (q: RecipeSearchQuery, field: SearchField): RecipeSearchQuery => ({
    ...q,
    fields: q.fields.includes(field) ? q.fields.filter((f) => f !== field) : [...q.fields, field],
  }),

  has: (q: RecipeSearchQuery, filter: RecipeFilter): boolean => q.filters.some((f) => RecipeFilters.equals(f, filter)),
};

export interface RecipeSearchResult {
  readonly query: RecipeSearchQuery;
  /** Favorites, the box's most common tags, Under 30 (a tag that reads as a diet is offered under dietChips). */
  readonly chips: readonly FilterChipUi[];
  /** One per Course, always shown. */
  readonly courseChips: readonly FilterChipUi[];
  /** DietTags.builtIn, then the box's other diet tags (most used first), then any selected one the box no longer has. */
  readonly dietChips: readonly FilterChipUi[];
  /** Every ingredient in the box, in the most recipes first, then any selected one it no longer has. */
  readonly ingredientChips: readonly FilterChipUi[];
  /** Null until the box has been read. */
  readonly all: readonly Recipe[] | null;
  /** Matches, in the box's order. */
  readonly visible: readonly Recipe[];
}

interface BoxOffers {
  readonly tags: readonly string[];
  readonly diets: readonly string[];
  readonly dietKeys: ReadonlySet<string>;
  readonly ingredients: readonly string[];
  readonly ingredientKeys: ReadonlySet<string>;
}

const MAX_TAG_CHIPS = 6;

// Todd (2026-12-01): "when I hit the filter and 'lunch' it doesn't find anything". Imports from a web page or a file put the
// site's category ("Lunch", "Lunch Recipes", "Dinner Ideas") in the tags and leave courses empty, so a recipe counts for a
// course when it is saved with it or a tag names only that course (ignoring case, plurals and filler such as "recipes").
const COURSE_TAG_WORDS: ReadonlyMap<string, Course> = new Map<string, Course>([
  ['breakfast', 'BREAKFAST'], ['breakfasts', 'BREAKFAST'], ['brunch', 'BREAKFAST'],
  ['lunch', 'LUNCH'], ['lunches', 'LUNCH'], ['luncheon', 'LUNCH'],
  ['dinner', 'DINNER'], ['dinners', 'DINNER'], ['supper', 'DINNER'], ['suppers', 'DINNER'], ['entree', 'DINNER'], ['entrees', 'DINNER'],
  ['snack', 'SNACKS'], ['snacks', 'SNACKS'], ['appetizer', 'SNACKS'], ['appetizers', 'SNACKS'], ['starter', 'SNACKS'], ['starters', 'SNACKS'],
]);
const COURSE_TAG_FILLER = new Set([
  'recipe', 'recipes', 'idea', 'ideas', 'meal', 'meals', 'food', 'foods', 'dish', 'dishes', 'course', 'courses', 'menu',
  'easy', 'quick', 'simple', 'healthy',
]);
const COURSE_TAG_PHRASES = new Map<string, Course>([['main', 'DINNER'], ['main dish', 'DINNER'], ['main course', 'DINNER'], ['main dishes', 'DINNER'], ['mains', 'DINNER']]);

/** The course a tag names, or null. "Lunch Recipes" is Lunch; "Dinner Party" and "Breakfast for Dinner" are neither. */
export function courseOfTag(tag: string): Course | null {
  const words = kotlinLowercase(tag).split(/[^a-z0-9à-ÿ]+/).filter((w) => w !== '');
  const phrase = COURSE_TAG_PHRASES.get(words.filter((w) => !COURSE_TAG_FILLER.has(w) || w === 'dish' || w === 'dishes' || w === 'course').join(' '));
  if (phrase !== undefined) return phrase;
  const named = words.filter((w) => COURSE_TAG_WORDS.has(w));
  if (named.length !== 1 || !words.every((w) => w === named[0] || COURSE_TAG_FILLER.has(w))) return null;
  return COURSE_TAG_WORDS.get(named[0]!) ?? null;
}

/** True when the recipe is saved with the course or a tag names it. */
export const recipeHasCourse = (r: Recipe, c: Course): boolean => r.courses.includes(c) || r.tags.some((t) => courseOfTag(t) === c);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const hasTag = (r: Recipe, name: string): boolean => r.tags.some((t) => kotlinEqualsIgnoreCase(kotlinTrim(t), name));
const under30 = (minutes: number | null): boolean => minutes !== null && minutes <= 30;

function matchesFilter(r: Recipe, f: RecipeFilter): boolean {
  switch (f.kind) {
    case 'Favorites': return r.favorite;
    case 'Under30': return under30(effectiveTotalMinutes(r));
    case 'Tag': return hasTag(r, f.name);
    case 'ByCourse': return recipeHasCourse(r, f.course);
    case 'Diet': return r.tags.some((t) => DietTags.key(t) === f.key);
    case 'Ingredient': return IngredientKeys.of(r).has(f.key);
    case 'Ease': return EaseLevels.of(r.easeRating) === f.level;
    case 'Time': return TimeBuckets.of(r) === f.bucket;
    case 'Protein': return ProteinGuess.of(r) === f.name;
    case 'SoundsGood': return false; // matched in RecipeFinder.find, which has who said it
  }
}

function mostCommonTags(recipes: readonly Recipe[]): string[] {
  // Count case-insensitively; show the most common spelling's first-seen form.
  const counts = new Map<string, [string, number]>();
  for (const r of recipes) {
    const seen = new Set<string>();
    for (const raw of r.tags) {
      const t = kotlinTrim(raw);
      if (t === '' || DietTags.isDiet(t)) continue;
      const key = kotlinLowercase(t);
      if (seen.has(key)) continue;
      seen.add(key);
      const [label, n] = counts.get(key) ?? [t, 0];
      counts.set(key, [label, n + 1]);
    }
  }
  return [...counts.values()]
    .sort((a, b) => b[1] - a[1] || cmp(kotlinLowercase(a[0]), kotlinLowercase(b[0])))
    .slice(0, MAX_TAG_CHIPS)
    .map(([label]) => label);
}

/** The Sounds good filter's "Anyone" chip: a recipe anyone (not blocked) said Sounds good on. */
export const SOUNDS_GOOD_ANYONE = '*';

const NO_WHO: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** The one search + filter engine, for the recipe box and the plan's add-meal picker. */
export class RecipeFinder {
  private lastList: readonly Recipe[] | null = null;
  private lastSnapshot: readonly Recipe[] | null = null;
  private lastOffers: BoxOffers | null = null;

  constructor(private readonly index: RecipeSearchIndex) {}

  /** [soundsGood]: who said Sounds good on each recipe of this box (by recipe id), for the SoundsGood filter; without
   * it a SoundsGood filter lets nothing through. */
  find(recipes: readonly Recipe[] | null, query: RecipeSearchQuery, soundsGood: ReadonlyMap<string, ReadonlySet<string>> = NO_WHO): RecipeSearchResult {
    const all = recipes ?? [];
    const offers = this.cachedOffers(all) ?? this.remember(all, this.offersOf(all));
    const topTags = offers.tags;
    const selectedTags = query.filters.flatMap((f) => (f.kind === 'Tag' ? [f.name] : []));
    const tagLabels = [...topTags, ...selectedTags.filter((s) => !topTags.some((t) => kotlinEqualsIgnoreCase(t, s)))];
    const chip = (f: RecipeFilter, label: string): FilterChipUi => ({ filter: f, label, selected: RecipeSearchQueries.has(query, f) });

    const words = SearchText.words(query.text);
    const wantedCourses = new Set(query.filters.flatMap((f) => (f.kind === 'ByCourse' ? [f.course] : [])));
    // Todd's change (1.0.19): within one kind any of them will do; the kinds and Favorites / Under 30 must all hold.
    const wantedDiets = new Set(query.filters.flatMap((f) => (f.kind === 'Diet' ? [f.key] : [])));
    const wantedIngredients = new Set(query.filters.flatMap((f) => (f.kind === 'Ingredient' ? [f.key] : [])));
    const wantedProteins = new Set(query.filters.flatMap((f) => (f.kind === 'Protein' ? [f.name] : [])));
    const wantedPeople = new Set(query.filters.flatMap((f) => (f.kind === 'SoundsGood' ? [f.uid] : [])));
    const saidBy = (r: Recipe): boolean => {
      const who = soundsGood.get(r.id);
      if (who === undefined || who.size === 0) return false;
      if (wantedPeople.has(SOUNDS_GOOD_ANYONE)) return true;
      for (const u of who) if (wantedPeople.has(u)) return true;
      return false;
    };
    const others = query.filters.filter((f) => f.kind === 'Favorites' || f.kind === 'Under30' || (RecipeFilters.sessionOnly(f) && f.kind !== 'Protein' && f.kind !== 'SoundsGood'));
    return {
      query,
      chips: [chip(RecipeFilters.favorites, 'Favorites'), ...tagLabels.map((t) => chip(RecipeFilters.tag(t), t)), chip(RecipeFilters.under30, 'Under 30')],
      courseChips: COURSES.map((c) => chip(RecipeFilters.byCourse(c), COURSE_LABELS[c])),
      dietChips: [
        ...offers.diets.map((d) => chip(RecipeFilters.diet(d), d)),
        ...query.filters.flatMap((f) => (f.kind === 'Diet' && !offers.dietKeys.has(f.key) ? [{ filter: f, label: f.name, selected: true }] : [])),
      ],
      ingredientChips: [
        ...offers.ingredients.map((k) => ({ filter: RecipeFilters.ingredient(k), label: IngredientKeys.label(k), selected: wantedIngredients.has(k) })),
        ...query.filters.flatMap((f) => (f.kind === 'Ingredient' && !offers.ingredientKeys.has(f.key) ? [{ filter: f, label: IngredientKeys.label(f.key), selected: true }] : [])),
      ],
      all: recipes,
      visible: all.filter(
        (r) =>
          (wantedCourses.size === 0 || [...wantedCourses].some((c) => recipeHasCourse(r, c))) &&
          (wantedDiets.size === 0 || r.tags.some((t) => wantedDiets.has(DietTags.key(t)))) &&
          (wantedIngredients.size === 0 || [...this.index.ingredientKeys(r)].some((k) => wantedIngredients.has(k))) &&
          (selectedTags.length === 0 || selectedTags.some((name) => hasTag(r, name))) &&
          (wantedProteins.size === 0 || wantedProteins.has(ProteinGuess.of(r))) &&
          (wantedPeople.size === 0 || saidBy(r)) &&
          others.every((f) => matchesFilter(r, f)) &&
          this.index.matches(r, words, query.fields),
      ),
    };
  }

  private cachedOffers(all: readonly Recipe[]): BoxOffers | null {
    const snap = this.lastSnapshot;
    if (this.lastList !== all || snap === null || snap.length !== all.length) return null;
    for (let i = 0; i < all.length; i++) if (snap[i] !== all[i]) return null;
    return this.lastOffers;
  }

  private remember(all: readonly Recipe[], offers: BoxOffers): BoxOffers {
    this.lastList = all;
    this.lastSnapshot = [...all];
    this.lastOffers = offers;
    return offers;
  }

  private offersOf(recipes: readonly Recipe[]): BoxOffers {
    const tags = mostCommonTags(recipes);
    // Diets: the built-in ones, then the box's other diet tags by use (first-seen spelling).
    const diets = new Map<string, [string, number]>();
    const ingredients = new Map<string, number>();
    for (const r of recipes) {
      const seen = new Set<string>();
      for (const raw of r.tags) {
        const t = kotlinTrim(raw);
        if (!DietTags.isDiet(t)) continue;
        const k = DietTags.key(t);
        if (seen.has(k)) continue;
        seen.add(k);
        const [label, n] = diets.get(k) ?? [t, 0];
        diets.set(k, [label, n + 1]);
      }
      for (const k of this.index.ingredientKeys(r)) ingredients.set(k, (ingredients.get(k) ?? 0) + 1);
    }
    const builtInKeys = new Set(DietTags.builtIn.map((d) => DietTags.key(d)));
    const dietLabels = [
      ...DietTags.builtIn,
      ...[...diets.entries()]
        .filter(([k]) => !builtInKeys.has(k))
        .map(([k, [label, n]]) => [k, label, n] as const)
        .sort((a, b) => b[2] - a[2] || cmp(a[0], b[0]))
        .map(([, label]) => label),
    ];
    const ingredientKeys = [...ingredients.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([k]) => k);
    return {
      tags,
      diets: dietLabels,
      dietKeys: new Set(dietLabels.map((d) => DietTags.key(d))),
      ingredients: ingredientKeys,
      ingredientKeys: new Set(ingredientKeys),
    };
  }
}
