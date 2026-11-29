// Port of coquina_flutter lib/importer/recipekeeper/recipe_keeper_mapper.dart (Kotlin RecipeKeeperMapper.kt):
// RecipeKeeperRecipe -> domain Recipe, and re-import detection.
//
// Where the Recipe Keeper id lives: Recipe has no "external id", so it rides in Recipe.sourceUrl:
// - source is an http(s) link -> `https://site/page#recipekeeper=<id>` (the link still opens; DuplicateChecker strips
//   `#...` so the same page imported from the web still matches);
// - otherwise -> `recipekeeper:<id>` (the detail screen does not offer that as a link).
// recipeIdOf reads both forms back. A stored, synced contract: keep it byte for byte.
//
// Nutrition has no field: it is appended to Recipe.notes as one "Nutrition (from Recipe Keeper)" block. Only the first
// photo becomes Recipe.photo; the caller copies the bytes and passes the stored path.
import { JavaRegex, kotlinIsBlank, kotlinLowercase, kotlinMatches, kotlinSplit, kotlinTrim, removePrefix, substringBefore } from '../../kotlin/strings';
import { CourseLogic, MY_BOX, recipe, type Course, type Recipe } from '../../model/models';
import { step, type Ingredient, type Step } from '../../model/units';
import { IngredientParser, StepLinker } from '../../parse/parsing';
import { ImportMarkers } from '../file/importMarkers';
import { TextUtils } from '../textUtils';
import type { RecipeKeeperRecipe } from './recipeKeeper';

export type RecipeKeeperDuplicateReason = 'SAME_RECIPE_KEEPER_ID' | 'SAME_TITLE';
export interface RecipeKeeperDuplicate {
  readonly existing: Recipe;
  readonly reason: RecipeKeeperDuplicateReason;
}

const MARKER_SCHEME = 'recipekeeper:';
const FRAGMENT_KEY = 'recipekeeper=';
const WEB_LINK = new RegExp(`^[hH][tT][tT][pP][sS]?://${JavaRegex.nonWhitespace}+$`);
const SPACES = new RegExp(`${JavaRegex.whitespace}+`);
const NOT_WORD = /[^a-z0-9à-ÿ]+/g;

const COURSE_WORDS = new Map<string, Course>([
  ['breakfast', 'BREAKFAST'],
  ['lunch', 'LUNCH'],
  ...['dinner', 'main', 'main dish', 'main course', 'entree', 'entrée'].map((it): [string, Course] => [it, 'DINNER']),
  ...['snack', 'snacks', 'appetizer', 'appetizers'].map((it): [string, Course] => [it, 'SNACKS']),
]);

const NUTRITION_LABELS: readonly [string, string][] = [
  ['ServingSize', 'Serving size'],
  ['Calories', 'Calories'],
  ['TotalFat', 'Total fat'],
  ['SaturatedFat', 'Saturated fat'],
  ['Cholesterol', 'Cholesterol'],
  ['Sodium', 'Sodium'],
  ['TotalCarbohydrate', 'Carbohydrate'],
  ['DietaryFiber', 'Fiber'],
  ['Sugars', 'Sugars'],
  ['Protein', 'Protein'],
];

const startsWithIgnoreCase = (s: string, prefix: string): boolean => s.substring(0, prefix.length).toLowerCase() === prefix.toLowerCase();

function hostOf(url: string): string | null {
  let h = kotlinTrim(url);
  const i = h.indexOf('://');
  if (i >= 0) h = h.substring(i + 3);
  h = substringBefore(substringBefore(substringBefore(h, '/'), '?'), '#');
  const at = h.lastIndexOf('@');
  if (at >= 0) h = h.substring(at + 1);
  h = removePrefix(kotlinLowercase(substringBefore(h, ':')), 'www.');
  return h === '' ? null : h;
}

export const RecipeKeeperMapper = {
  markerScheme: MARKER_SCHEME,
  fragmentKey: FRAGMENT_KEY,

  marker(recipeId: string, source: string | null = null): string {
    const s = kotlinTrim(source ?? '');
    return kotlinMatches(s, WEB_LINK) ? `${substringBefore(s, '#')}#${FRAGMENT_KEY}${recipeId}` : `${MARKER_SCHEME}${recipeId}`;
  },

  /** The Recipe Keeper id stored by toRecipe, or null for recipes from anywhere else. */
  recipeIdOf(r: Pick<Recipe, 'sourceUrl'>): string | null {
    const url = kotlinTrim(r.sourceUrl ?? '');
    if (startsWithIgnoreCase(url, MARKER_SCHEME)) {
      const rest = url.substring(MARKER_SCHEME.length);
      return rest === '' ? null : rest;
    }
    const hash = url.indexOf('#');
    const frag = hash < 0 ? '' : url.substring(hash + 1);
    for (const part of frag.split('&')) {
      if (part.startsWith(FRAGMENT_KEY)) {
        const id = removePrefix(part, FRAGMENT_KEY);
        return id === '' ? null : id;
      }
    }
    return null;
  },

  /** What the detail screen may open or share: null for blank and for the `recipekeeper:<id>` marker, otherwise the
   * url without a `#recipekeeper=<id>` fragment (other fragments kept). */
  linkOf(sourceUrl: string | null | undefined): string | null {
    const raw = ImportMarkers.withoutMarker(sourceUrl);
    const url = raw === null ? null : kotlinTrim(raw);
    if (url === null || url === '') return null;
    if (startsWithIgnoreCase(url, MARKER_SCHEME)) return null;
    const hash = url.indexOf('#');
    if (hash < 0) return url;
    const kept = url
      .substring(hash + 1)
      .split('&')
      .filter((it) => !it.startsWith(FRAGMENT_KEY))
      .filter((it) => it !== '');
    const base = url.substring(0, hash);
    return kept.length === 0 ? base : `${base}#${kept.join('&')}`;
  },

  /** photo is a local file path the caller already wrote, or null for a letter tile. */
  toRecipe(rk: RecipeKeeperRecipe, o: { id?: string; photo?: string | null; boxId?: string } = {}): Recipe {
    const d = rk.draft;
    const ingredients: Ingredient[] = d.ingredients.map((line, i) => IngredientParser.parse(line, rk.ingredientSections[i] ?? null));
    const steps: Step[] = d.steps.map((text, i) => step(text, { section: rk.stepSections[i] ?? null }));
    const trimmed = rk.source === null ? null : kotlinTrim(rk.source);
    const sourceIsLink = trimmed !== null && kotlinMatches(trimmed, WEB_LINK);
    return recipe(o.id ?? '', d.title, {
      photo: o.photo ?? null,
      prepMinutes: d.prepMinutes,
      cookMinutes: d.cookMinutes,
      totalMinutes: d.totalMinutes,
      servings: d.servings,
      yieldText: d.yieldText,
      sourceUrl: RecipeKeeperMapper.marker(rk.recipeId, rk.source),
      // A named source ("Grandma", "Joy of Cooking") is kept as is; a link source shows as its host name.
      sourceName: sourceIsLink ? hostOf(rk.source!) : rk.source !== null && !kotlinIsBlank(rk.source) ? rk.source : null,
      ingredients,
      steps: StepLinker.link(ingredients, steps),
      tags: RecipeKeeperMapper.tagsOf(rk),
      courses: RecipeKeeperMapper.coursesOf(rk),
      favorite: rk.favourite,
      rating: rk.rating >= 1 && rk.rating <= 5 ? rk.rating : null,
      notes: RecipeKeeperMapper.notesOf(rk),
      boxId: o.boxId ?? MY_BOX,
    });
  },

  /** Course then categories, title case, no blanks, no repeats (ignoring case); our courses go to coursesOf. */
  tagsOf(rk: Pick<RecipeKeeperRecipe, 'course' | 'categories'>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const it of [...(rk.course === null ? [] : [rk.course]), ...rk.categories]) {
      if (RecipeKeeperMapper.courseOf(it) !== null) continue;
      const t = RecipeKeeperMapper.titleCase(kotlinTrim(it));
      if (t !== '' && !seen.has(kotlinLowercase(t))) {
        seen.add(kotlinLowercase(t));
        out.push(t);
      }
    }
    return out;
  },

  /** recipeCourse + recipeCategory values that name one of our courses, in Course order. */
  coursesOf(rk: Pick<RecipeKeeperRecipe, 'course' | 'categories'>): Course[] {
    const found: Course[] = [];
    for (const it of [...(rk.course === null ? [] : [rk.course]), ...rk.categories]) {
      const c = RecipeKeeperMapper.courseOf(it);
      if (c !== null) found.push(c);
    }
    return CourseLogic.normalize(found);
  },

  /** Recipe Keeper's course / category text -> our Course, ignoring case and extra spaces. */
  courseOf(value: string): Course | null {
    return COURSE_WORDS.get(kotlinLowercase(kotlinSplit(kotlinTrim(value), SPACES).join(' '))) ?? null;
  },

  titleCase(text: string): string {
    return kotlinSplit(text, SPACES)
      .filter((it) => it !== '')
      .map((word) => word.split('-').map((part) => TextUtils.replaceFirstCharTitlecase(kotlinLowercase(part))).join('-'))
      .join(' ');
  },

  notesOf(rk: Pick<RecipeKeeperRecipe, 'notes' | 'nutrition'>): string {
    const n = RecipeKeeperMapper.nutritionLine(rk.nutrition);
    return [kotlinTrim(rk.notes), n ?? ''].filter((it) => it !== '').join('\n\n');
  },

  nutritionLine(nutrition: ReadonlyMap<string, string>): string | null {
    if (nutrition.size === 0) return null;
    const known = NUTRITION_LABELS.filter(([k]) => nutrition.has(k)).map(([k, label]) => `${label} ${nutrition.get(k)}`);
    const labels = new Set(NUTRITION_LABELS.map(([k]) => k));
    const other = [...nutrition].filter(([k]) => !labels.has(k)).map(([k, v]) => `${k} ${v}`);
    const parts = [...known, ...other].filter((it) => !kotlinIsBlank(it));
    return parts.length === 0 ? null : `Nutrition (from Recipe Keeper): ${parts.join(' · ')}`;
  },

  /** Same Recipe Keeper id first (a re-import), then the same normalised title. */
  findDuplicate(rk: RecipeKeeperRecipe, existing: readonly Recipe[]): RecipeKeeperDuplicate | null {
    for (const it of existing) if (RecipeKeeperMapper.recipeIdOf(it) === rk.recipeId) return { existing: it, reason: 'SAME_RECIPE_KEEPER_ID' };
    const title = RecipeKeeperMapper.normaliseTitle(rk.draft.title);
    if (title === '') return null;
    for (const it of existing) if (RecipeKeeperMapper.normaliseTitle(it.title) === title) return { existing: it, reason: 'SAME_TITLE' };
    return null;
  },

  /** DuplicateChecker.normaliseTitle's rule: lower case, punctuation to spaces. */
  normaliseTitle: (title: string): string => kotlinTrim(kotlinLowercase(title).replace(NOT_WORD, ' ')),
};
