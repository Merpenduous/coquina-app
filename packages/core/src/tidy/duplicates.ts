// Port of coquina_flutter lib/domain/tidy/duplicates.dart (Kotlin Duplicates.kt): "Find duplicates" (on the phone,
// free) and merging a group of copies. Also the DuplicateChecker of misc.dart (Kotlin DuplicateChecker.kt) and the
// part of RecipePhotos (RecipePhotos.kt) that decides whether a photo can be shown.
import { GroceryMerger } from '../grocery/merger';
import { JavaRegexExt, kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinMatches, kotlinTrim, removePrefix, substringBefore, trimEndChars } from '../kotlin/strings';
import { copyRecipe, CourseLogic, recipeEquals, ingredientsEqual, stepsEqual, recipeToString, type Recipe } from '../model/models';
import { StepLinker } from '../parse/parsing';
import { photoFilePath } from '../photo/photoPath';

// ------------------------------------------------------------------------------------------------ small Kotlin helpers

/** Kotlin String.compareTo: UTF-16 code units. */
export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const compareNumbers = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/** Kotlin `sorted()` of strings (stable, UTF-16 order). */
export const sortedNatural = (xs: readonly string[]): string[] => [...xs].sort(compareStrings);

/** Kotlin `startsWith(prefix, ignoreCase = true)`. */
export const startsWithIgnoreCase = (s: string, prefix: string): boolean =>
  prefix.length <= s.length && kotlinEqualsIgnoreCase(s.substring(0, prefix.length), prefix);

/** Kotlin `substringAfter(delimiter, missing)`. */
export function substringAfter(s: string, delimiter: string, missing: string = s): string {
  const i = s.indexOf(delimiter);
  return i < 0 ? missing : s.substring(i + delimiter.length);
}

// ------------------------------------------------------------------------------------------------ RecipePhotos

const DRIVE = new RegExp(`^[A-Za-z]:[\\\\/]${JavaRegexExt.dot}*`);

/** Where a Recipe.photo lives. A local photo is a file this app copied into its own storage on ONE phone. */
export const RecipePhotos = {
  /** Asked for a local photo that is not a content uri: is its file on this phone (a file with bytes)? The app sets
   * this; without it every such photo counts as missing (as it is on any machine but the phone that wrote it). */
  localFileOk: (photo: string): boolean => {
    const path = photoFilePath(photo);
    return path !== null && RecipePhotos.fileOk(path);
  },

  /** Is there a file with bytes at this path (java.io.File.isFile && length > 0)? The app sets this from its own file
   * system; the default says no. */
  fileOk: (_path: string): boolean => false,

  /** The file a local photo names (java.io.File.getPath on Android/iOS), or null. */
  fileOf: (photo: string | null): string | null => photoFilePath(photo),

  /** A path or uri that only means something on the phone that wrote it. Web links and bundled samples are not. */
  isLocal(photo: string | null): boolean {
    const p = kotlinTrim(photo ?? '');
    return p.startsWith('/') || startsWithIgnoreCase(p, 'file:') || startsWithIgnoreCase(p, 'content:') || kotlinMatches(p, DRIVE);
  },

  /** True for a local photo that cannot be shown on this phone. A content uri is trusted (its provider decides). */
  isMissing(photo: string | null): boolean {
    if (!RecipePhotos.isLocal(photo) || startsWithIgnoreCase(kotlinTrim(photo!), 'content:')) return false;
    return !RecipePhotos.localFileOk(photo!);
  },

  /** photo when there is something to show, otherwise null (the letter tile). */
  usable: (photo: string | null): string | null =>
    photo !== null && !kotlinIsBlank(photo) && !RecipePhotos.isMissing(photo) ? photo : null,

  /** A local photo whose file is on this phone. */
  isWorkingLocal: (photo: string | null): boolean => RecipePhotos.isLocal(photo) && !RecipePhotos.isMissing(photo),

  /** Which photo to keep when a synced copy arrives. A photo file that works on this phone is never replaced, and
   * another phone's file path never replaces a photo that can be shown here. */
  afterSync(here: string | null, incoming: string | null): string | null {
    if (RecipePhotos.isWorkingLocal(here)) return here;
    if (RecipePhotos.isMissing(incoming) && RecipePhotos.usable(here) !== null) return here;
    return incoming;
  },
};

// ------------------------------------------------------------------------------------------------ DuplicateChecker

export type DuplicateMatchReason = 'SAME_SOURCE_URL' | 'SAME_TITLE' | 'SIMILAR_TITLE_AND_INGREDIENTS';
const REASONS: readonly DuplicateMatchReason[] = ['SAME_SOURCE_URL', 'SAME_TITLE', 'SIMILAR_TITLE_AND_INGREDIENTS'];

export interface DuplicateMatch {
  readonly existing: Recipe;
  readonly reason: DuplicateMatchReason;
}

/** Kotlin DuplicateChecker.Print: what a recipe is compared by. */
export interface DuplicateCheckerPrint {
  readonly url: string | null;
  /** The link's own query: normaliseUrl drops it, but "/recipe?id=1" and "/recipe?id=2" are different pages. */
  readonly query: string;
  readonly title: string;
  readonly titleTokens: ReadonlySet<string>;
  readonly keys: ReadonlySet<string>;
}

const SIMILAR = 0.6;
const NOT_WORD = /[^a-z0-9à-ÿ]+/g;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

const tokens = (title: string): Set<string> => new Set(title.split(' ').filter((it) => it !== ''));
const ingredientKeys = (r: Recipe): Set<string> =>
  new Set(r.ingredients.map((it) => GroceryMerger.keyOf(it.name)).filter((it) => !kotlinIsBlank(it)));
const intersectionSize = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => [...a].filter((x) => b.has(x)).length;
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0.0 : intersectionSize(a, b) / union;
}

export const DuplicateChecker = {
  /** Same source URL (ignoring scheme, www, query, trailing slash), same normalised title, or similar title plus
   * mostly the same ingredients. */
  find(candidate: Recipe, existing: readonly Recipe[]): DuplicateMatch | null {
    const others = existing.filter((it) => !(!kotlinIsBlank(candidate.id) && it.id === candidate.id));
    // The pair rule (compare): a bare home page names no recipe, and links that differ only in their query
    // ("recipe.php?id=1" and "?id=2") are the same page only when the titles match too.
    const mine = DuplicateChecker.print(candidate);
    if (mine.url !== null) {
      for (const it of others) {
        const theirs = DuplicateChecker.print(it);
        if (mine.url === theirs.url && (mine.query === theirs.query || (mine.title !== '' && mine.title === theirs.title))) {
          return { existing: it, reason: 'SAME_SOURCE_URL' };
        }
      }
    }
    const title = DuplicateChecker.normaliseTitle(candidate.title);
    if (title !== '') {
      for (const it of others) if (DuplicateChecker.normaliseTitle(it.title) === title) return { existing: it, reason: 'SAME_TITLE' };
    }
    const titleTokens = tokens(title);
    const keys = ingredientKeys(candidate);
    if (titleTokens.size === 0 || keys.size === 0) return null;
    for (const other of others) {
      const ot = tokens(DuplicateChecker.normaliseTitle(other.title));
      const ok = ingredientKeys(other);
      if (ot.size > 0 && ok.size > 0 && jaccard(titleTokens, ot) >= SIMILAR && intersectionSize(keys, ok) / Math.max(keys.size, ok.size) >= SIMILAR) {
        return { existing: other, reason: 'SIMILAR_TITLE_AND_INGREDIENTS' };
      }
    }
    return null;
  },

  print(r: Recipe): DuplicateCheckerPrint {
    const title = DuplicateChecker.normaliseTitle(r.title);
    // A bare home page ("site.com") says nothing about which recipe it is.
    const normalised = DuplicateChecker.normaliseUrl(r.sourceUrl);
    const url = normalised !== null && (normalised.includes('/') || normalised.startsWith('recipekeeper:')) ? normalised : null;
    return { url, query: substringAfter(substringBefore(r.sourceUrl ?? '', '#'), '?', ''), title, titleTokens: tokens(title), keys: ingredientKeys(r) };
  },

  /** The same three rules as find, for one pair; links that differ only in their query need a matching title too. */
  compare(a: DuplicateCheckerPrint, b: DuplicateCheckerPrint): DuplicateMatchReason | null {
    if (a.url !== null && a.url === b.url && (a.query === b.query || (a.title !== '' && a.title === b.title))) return 'SAME_SOURCE_URL';
    if (a.title !== '' && a.title === b.title) return 'SAME_TITLE';
    if (a.titleTokens.size === 0 || b.titleTokens.size === 0 || a.keys.size === 0 || b.keys.size === 0) return null;
    return jaccard(a.titleTokens, b.titleTokens) >= SIMILAR && DuplicateChecker.overlap(a.keys, b.keys) >= SIMILAR ? 'SIMILAR_TITLE_AND_INGREDIENTS' : null;
  },

  /** Shared ingredients over the longer list, 0.0..1.0. */
  overlap: (a: ReadonlySet<string>, b: ReadonlySet<string>): number =>
    a.size === 0 || b.size === 0 ? 0.0 : intersectionSize(a, b) / Math.max(a.size, b.size),

  normaliseTitle: (title: string): string => kotlinTrim(kotlinLowercase(title).replace(NOT_WORD, ' ')),

  normaliseUrl(url: string | null): string | null {
    let u = kotlinTrim(url ?? '');
    if (u === '') return null;
    u = u.replace(SCHEME, '');
    u = substringBefore(substringBefore(u, '#'), '?');
    const slash = u.indexOf('/');
    let host = slash >= 0 ? u.substring(0, slash) : u;
    const path = slash >= 0 ? u.substring(slash) : '';
    host = removePrefix(kotlinLowercase(host), 'www.');
    const result = trimEndChars(host + path, '/');
    return result === '' ? null : result;
  },
};

// ------------------------------------------------------------------------------------------------ DuplicateFinder

/** Recipes that look like copies of each other: best copy first; reason is the strongest match in the group. */
export interface DuplicateGroup {
  readonly recipes: readonly Recipe[];
  readonly reason: DuplicateMatchReason;
}

export const duplicateGroupKey = (g: DuplicateGroup): string => sortedNatural(g.recipes.map((it) => it.id)).join('|');
export const duplicateGroupToString = (g: DuplicateGroup): string =>
  `DuplicateGroup(recipes=[${g.recipes.map(recipeToString).join(', ')}], reason=${g.reason})`;

const flag = (b: boolean): number => (b ? 1 : 0);
const hasPhoto = (r: Recipe): boolean => RecipePhotos.usable(r.photo) !== null || r.photoRef !== null;
const textLength = (r: Recipe): number =>
  (r.ingredients.reduce((s, it) => s + it.raw.length, 0) + r.steps.reduce((s, it) => s + it.text.length, 0)) | 0;

/** Kotlin compareByDescending { has ingredients and steps }.thenByDescending { text length }.thenByDescending { has a
 * photo }.thenBy { createdAt }.thenBy { id }. */
const bestFirst = (a: Recipe, b: Recipe): number =>
  compareNumbers(flag(b.ingredients.length > 0 && b.steps.length > 0), flag(a.ingredients.length > 0 && a.steps.length > 0)) ||
  compareNumbers(textLength(b), textLength(a)) ||
  compareNumbers(flag(hasPhoto(b)), flag(hasPhoto(a))) ||
  compareNumbers(a.createdAt, b.createdAt) ||
  compareStrings(a.id, b.id);

/** How :importer stores an id without a link; with one it is `<link>#recipekeeper=<id>` or `<link>#coquina-import=<id>`. */
const MARKERS = ['recipekeeper:', 'coquina-import:'];

/** The first one; but when that is only another app's id (no link), the first real link with that id kept behind its "#". */
function mergedLink(urls: readonly string[]): string | null {
  const first = urls[0];
  if (first === undefined) return null;
  const marker = MARKERS.find((m) => startsWithIgnoreCase(first, m));
  if (marker === undefined) return first;
  const link = urls.find((it) => startsWithIgnoreCase(it, 'http://') || startsWithIgnoreCase(it, 'https://'));
  if (link === undefined) return first;
  const id = `${marker.substring(0, marker.length - 1)}=${first.substring(marker.length)}`;
  const rest = substringAfter(link, '#', '').split('&').filter((it) => it !== '' && it !== id);
  return `${substringBefore(link, '#')}#${[id, ...rest].join('&')}`;
}

/** "Find duplicates": on the phone, free. */
export const DuplicateFinder = {
  /** "Not duplicates" is remembered per pair, so a third copy added later is still found. */
  pairKey: (a: string, b: string): string => sortedNatural([a, b]).join('|'),

  groups(recipes: readonly Recipe[], notDuplicates: ReadonlySet<string> = new Set()): DuplicateGroup[] {
    const prints = recipes.map(DuplicateChecker.print);
    const groups: number[][] = [];
    const reasons: DuplicateMatchReason[] = [];
    // A recipe joins a group only when it matches EVERY member: A~B and B~C must not drag unlike A and C together.
    for (let i = 0; i < prints.length; i++) {
      let placed = false;
      for (let g = 0; g < groups.length; g++) {
        const members = groups[g]!;
        const found = members.map((j) =>
          notDuplicates.has(DuplicateFinder.pairKey(recipes[i]!.id, recipes[j]!.id)) ? null : DuplicateChecker.compare(prints[i]!, prints[j]!),
        );
        if (found.every((it) => it !== null)) {
          const all = [...(found as DuplicateMatchReason[]), reasons[g]!];
          reasons[g] = all.reduce((best, it) => (REASONS.indexOf(it) < REASONS.indexOf(best) ? it : best));
          members.push(i);
          placed = true;
          break;
        }
      }
      if (!placed) {
        groups.push([i]);
        reasons.push('SIMILAR_TITLE_AND_INGREDIENTS');
      }
    }
    return groups.flatMap((members, g) =>
      members.length >= 2 ? [{ recipes: members.map((it) => recipes[it]!).sort(bestFirst), reason: reasons[g]! }] : [],
    );
  },

  /** keep's own words, plus everything personal from others: nothing rated, noted, tagged or photographed is lost. */
  merge(keep: Recipe, others: readonly Recipe[]): Recipe {
    const all = [keep, ...others];
    const ingredients = all.find((it) => it.ingredients.length > 0)?.ingredients ?? [];
    const steps = all.find((it) => it.steps.length > 0)?.steps ?? [];
    const borrowed = !ingredientsEqual(ingredients, keep.ingredients) || !stepsEqual(steps, keep.steps);
    // The kept copy's photo if it has one (on this phone or backed up); otherwise the first copy that does.
    const photoFrom = all.find(hasPhoto) ?? null;
    let tags: string[] = [];
    for (const r of all) {
      const acc = tags;
      tags = [...acc, ...r.tags.filter((t) => !acc.some((it) => kotlinEqualsIgnoreCase(it, t)))];
    }
    const ratings = others.flatMap((it) => (it.rating === null ? [] : [it.rating]));
    const created = all.filter((it) => it.createdAt > 0).map((it) => it.createdAt);
    const firstNonNull = (xs: (number | null)[]): number | null => xs.find((x) => x !== null) ?? null;
    return copyRecipe(keep, {
      description: all.map((it) => it.description).find((d) => !kotlinIsBlank(d)) ?? '',
      photo: photoFrom === null ? keep.photo : photoFrom.photo,
      photoRef: photoFrom === null ? null : photoFrom.photoRef,
      prepMinutes: firstNonNull(all.map((it) => it.prepMinutes)),
      cookMinutes: firstNonNull(all.map((it) => it.cookMinutes)),
      totalMinutes: firstNonNull(all.map((it) => it.totalMinutes)),
      // Servings go with the amounts, so they are only borrowed along with the ingredients.
      servings: keep.servings ?? others.find((it) => it.ingredients.length > 0 && keep.ingredients.length === 0)?.servings ?? null,
      sourceUrl: mergedLink(all.flatMap((it) => {
        const u = it.sourceUrl === null ? null : kotlinTrim(it.sourceUrl);
        return u === null || u === '' ? [] : [u];
      })),
      sourceName: all.map((it) => it.sourceName).find((n) => n !== null && !kotlinIsBlank(n)) ?? null,
      ingredients,
      steps: borrowed ? StepLinker.link(ingredients, steps) : steps,
      tags,
      courses: CourseLogic.normalize(all.flatMap((it) => it.courses)),
      favorite: all.some((it) => it.favorite),
      rating: keep.rating ?? (ratings.length === 0 ? null : ratings.reduce((a, b) => (a >= b ? a : b))),
      notes: [...new Set(all.map((it) => kotlinTrim(it.notes)).filter((n) => n !== ''))].join('\n\n'),
      cookedCount: all.reduce((s, it) => s + it.cookedCount, 0) | 0,
      createdAt: created.length === 0 ? keep.createdAt : created.reduce((a, b) => (a <= b ? a : b)),
    });
  },

  /** Unchanged since the review? Timestamps alone, or a photo backed up meanwhile, don't count. */
  sameContent: (a: Recipe, b: Recipe): boolean =>
    recipeEquals(copyRecipe(a, { updatedAt: 0, photoRef: null }), copyRecipe(b, { updatedAt: 0, photoRef: null })),
};
