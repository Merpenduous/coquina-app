// Twin of coquina_flutter test/importer/recipekeeper/recipe_keeper_photo_matcher_test.dart (Kotlin
// RecipeKeeperPhotoMatcherTest): same names, inputs and expected values.
import { expect, test } from 'vitest';
import type { RecipeKeeperRecipe } from '../../src/importer/recipekeeper/recipeKeeper';
import { RecipeKeeperMapper } from '../../src/importer/recipekeeper/recipeKeeperMapper';
import { RecipeKeeperPhotoMatcher } from '../../src/importer/recipekeeper/recipeKeeperPhotoMatcher';
import { copyRecipe, recipe, type Recipe } from '../../src/model/models';

const rk = (id: string, title: string, o: { source?: string; photo?: boolean; lines?: string[] } = {}): RecipeKeeperRecipe => ({
  recipeId: id,
  draft: {
    title, description: '', servings: null, yieldText: null, prepMinutes: null, cookMinutes: null, totalMinutes: null,
    ingredients: o.lines ?? ['2 eggs', '1 cup milk'], steps: [], sourceUrl: null, sourceName: null, photo: null, tags: [],
  },
  ingredientSections: [],
  stepSections: [],
  favourite: false,
  rating: 0,
  course: null,
  categories: [],
  source: o.source ?? null,
  notes: '',
  nutrition: new Map(),
  photoEntries: o.photo === false ? [] : [`images/${id}.jpg`],
});
/** Kotlin `ours(from, id, photo = "/gone/$id.jpg")`: a missing photo path unless one is given. */
const ours = (from: RecipeKeeperRecipe, id: string, photo: string | null | undefined = undefined): Recipe =>
  RecipeKeeperMapper.toRecipe(from, { id, photo: photo === undefined ? `/gone/${id}.jpg` : photo });
const pairs = (exported: RecipeKeeperRecipe[], box: Recipe[]): Record<string, string> =>
  Object.fromEntries(RecipeKeeperPhotoMatcher.plan(exported, box).matches.map((it) => [it.recipe.id, it.from.recipeId]));

test('matchesById_evenWhenRenamed', () => {
  const e = rk('k1', 'Frittata');
  expect(pairs([e], [copyRecipe(ours(e, 'a'), { title: 'Sunday eggs' }), recipe('z', 'Frittata')])).toEqual({ a: 'k1' });
});

test('matchesBySourceLinkThenByTitleAndIngredients', () => {
  const e = rk('k1', 'Frittata', { source: 'https://www.site.com/frittata' });
  expect(pairs([e], [recipe('a', 'Other name', { sourceUrl: 'http://site.com/frittata/' })])).toEqual({ a: 'k1' });
  const plain = rk('k2', 'Milk  Pancakes!');
  const mine = copyRecipe(ours(plain, 'b'), { title: 'milk pancakes', sourceUrl: null });
  expect(pairs([plain], [mine])).toEqual({ b: 'k2' });
  // Same name, different food: not a match.
  expect(pairs([plain], [recipe('c', 'Milk Pancakes', { ingredients: ours(rk('x', 'x', { lines: ['1 lb beef'] }), 'x').ingredients })])).toEqual({});
});

test('workingPhotosAndPhotolessExportsAreLeftAlone', () => {
  const e = rk('k1', 'Frittata');
  expect(pairs([e], [ours(e, 'a', 'https://site.com/x.jpg')])).toEqual({});
  const none = rk('k2', 'Toast', { photo: false });
  expect(pairs([none], [ours(none, 'b', null)])).toEqual({});
});

test('anotherRecipeKeeperRecipeNeverGetsThePhoto', () => {
  const cake = rk('222', 'Cake', { source: 'https://site.com/x' });
  const frosting = rk('111', 'Frosting', { source: 'https://site.com/x', photo: false });
  const ourFrosting = ours(frosting, 'f', null);
  expect(pairs([cake, frosting], [ourFrosting])).toEqual({});
  expect(pairs([cake], [ourFrosting])).toEqual({});
  const chili = rk('333', 'Chili');
  expect(pairs([chili], [ours(rk('444', 'Chili'), 'c', null)])).toEqual({});
  // No id stored on ours, and a photoless export recipe fits as well: listed, not guessed.
  const plan = RecipeKeeperPhotoMatcher.plan([chili, rk('444', 'Chili', { photo: false })], [copyRecipe(ours(chili, 'c', null), { sourceUrl: null })]);
  expect(plan.matches).toEqual([]);
  expect(plan.unsure).toEqual(['Chili']);
});

test('ambiguousIsListedNotGuessed', () => {
  const e = rk('k1', 'Frittata');
  const twoOfOurs = RecipeKeeperPhotoMatcher.plan([e], [copyRecipe(ours(e, 'a'), { sourceUrl: null }), copyRecipe(ours(e, 'b'), { sourceUrl: null })]);
  expect(twoOfOurs.matches).toEqual([]);
  expect(twoOfOurs.unsure).toEqual(['Frittata']);
  const twoOfTheirs = RecipeKeeperPhotoMatcher.plan([e, rk('k2', 'Frittata')], [copyRecipe(ours(e, 'a'), { sourceUrl: null })]);
  expect(twoOfTheirs.matches).toEqual([]);
  expect(twoOfTheirs.unsure).toEqual(['Frittata']);
  // The id our own import stored decides between two exported namesakes.
  expect(pairs([e, rk('k2', 'Frittata')], [ours(e, 'a')])).toEqual({ a: 'k1' });
});
