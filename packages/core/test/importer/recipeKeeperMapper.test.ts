// Twin of coquina_flutter test/importer/recipekeeper/recipe_keeper_mapper_test.dart (Kotlin RecipeKeeperMapperTest).
import { expect, test } from 'vitest';
import { effectiveTotalMinutes } from '../../src/ai/fakeRecipeAi';
import { RecipeKeeperImporter, type RecipeKeeperRecipe } from '../../src/importer/recipekeeper/recipeKeeper';
import { RecipeKeeperMapper } from '../../src/importer/recipekeeper/recipeKeeperMapper';
import { copyRecipe, recipe, type Course, type Recipe } from '../../src/model/models';
import { DuplicateChecker } from '../../src/tidy/duplicates';
import { chiliId, fixtureZip, frittataId, lemonId } from './recipeKeeperFixture';

const result = new RecipeKeeperImporter().import(fixtureZip());
if (result.kind !== 'Success') throw new Error('fixture did not import');
const rk = (id: string): RecipeKeeperRecipe => result.import.recipes.find((it) => it.recipeId === id)!;
const mapped = (id: string, photo: string | null = null): Recipe => RecipeKeeperMapper.toRecipe(rk(id), { photo });

test('linkOfHidesTheMarkerAndStripsTheFragment', () => {
  expect(RecipeKeeperMapper.linkOf(null)).toBeNull();
  expect(RecipeKeeperMapper.linkOf('  ')).toBeNull();
  expect(RecipeKeeperMapper.linkOf('recipekeeper:abc-123')).toBeNull();
  expect(RecipeKeeperMapper.linkOf('RecipeKeeper:abc-123')).toBeNull();
  expect(RecipeKeeperMapper.linkOf('https://example.com/soup#recipekeeper=abc-123')).toBe('https://example.com/soup');
  expect(RecipeKeeperMapper.linkOf(RecipeKeeperMapper.marker('abc', 'https://example.com/soup'))).toBe('https://example.com/soup');
  expect(RecipeKeeperMapper.linkOf('https://example.com/soup#step-2&recipekeeper=abc')).toBe('https://example.com/soup#step-2');
  expect(RecipeKeeperMapper.linkOf('https://example.com/soup#top')).toBe('https://example.com/soup#top');
  expect(RecipeKeeperMapper.linkOf('https://example.com/soup')).toBe('https://example.com/soup');
});

test('frittataMapsEveryField', () => {
  const r = mapped(frittataId, '/data/files/recipe-photos/x.jpg');
  expect(r.id).toBe('');
  expect(r.title).toBe('Test Garden Frittata');
  expect(r.favorite).toBe(true);
  expect(r.rating).toBe(4);
  expect(r.tags).toEqual(['Vegetarian', 'Quick Eats']);
  expect(r.courses).toEqual(['BREAKFAST']);
  expect(r.sourceName).toBe('Test Kitchen Notebook');
  expect(r.sourceUrl).toBe(`recipekeeper:${frittataId}`);
  expect(r.notes).toBe('Leftovers keep two days.');
  expect(r.photo).toBe('/data/files/recipe-photos/x.jpg');
  expect(r.servings).toBe(4);
  expect(r.prepMinutes).toBe(10);
  expect(r.cookMinutes).toBe(20);
  expect(effectiveTotalMinutes(r)).toBe(30);
});

test('ingredientsAreParsedWithSections', () => {
  const r = mapped(frittataId);
  expect(r.ingredients.length).toBe(5);
  const milk = r.ingredients[1]!;
  expect(milk.amount!.min).toBeCloseTo(0.25, 9);
  expect(milk.unit).toBe('CUP');
  expect(milk.name).toBe('milk');
  expect(milk.section).toBeNull();
  expect(r.ingredients[3]!.section).toBe('For the topping');
  expect(r.ingredients[4]!.section).toBe('For the topping');
  expect(mapped(lemonId).ingredients.map((it) => it.section)).toEqual(['CRUST', 'CRUST', 'FILLING', 'FILLING', 'FILLING']);
});

test('stepsAreLinkedToIngredients', () => {
  const r = mapped(frittataId);
  expect(r.steps.length).toBe(4);
  expect(r.steps[1]!.ingredientRefs).toEqual([0, 1]);
});

test('ratingZeroBecomesNullAndCourseIsTitleCased', () => {
  const r = mapped(lemonId);
  expect(r.rating).toBeNull();
  expect(r.favorite).toBe(false);
  expect(r.tags).toEqual(['Dessert']);
  expect(r.courses).toEqual([]);
  expect(r.sourceName).toBeNull();
  expect(r.sourceUrl).toBe(`recipekeeper:${lemonId}`);
  expect(r.yieldText).toBe('Makes 24');
  expect(r.photo).toBeNull();
});

test('linkSourceKeepsAWorkingUrlWithTheIdInTheFragment', () => {
  const r = mapped(chiliId);
  expect(r.sourceUrl).toBe(`https://example.com/test-weeknight-chili#recipekeeper=${chiliId}`);
  expect(r.sourceName).toBe('example.com');
  expect(r.tags).toEqual(['Comfort Food']);
  expect(r.courses).toEqual(['DINNER']);
  expect(r.rating).toBe(5);
  expect(r.notes.startsWith('Nutrition (from Recipe Keeper): Serving size 1 bowl · Calories 410')).toBe(true);
  expect(r.notes.includes('Protein 32g')).toBe(true);
});

test('recipeIdRoundTrips', () => {
  for (const id of [frittataId, chiliId, lemonId]) expect(RecipeKeeperMapper.recipeIdOf(mapped(id))).toBe(id);
  expect(RecipeKeeperMapper.recipeIdOf(recipe('a', 'x', { sourceUrl: 'https://example.com/a' }))).toBeNull();
  expect(RecipeKeeperMapper.recipeIdOf(recipe('a', 'x'))).toBeNull();
});

test('duplicateBySameRecipeKeeperIdEvenWhenRenamed', () => {
  const existing = copyRecipe(mapped(frittataId), { id: 'old-1', title: 'Frittata (renamed by me)' });
  const dup = RecipeKeeperMapper.findDuplicate(rk(frittataId), [existing])!;
  expect(dup.reason).toBe('SAME_RECIPE_KEEPER_ID');
  expect(dup.existing.id).toBe('old-1');
});

test('duplicateBySameNormalisedTitle', () => {
  expect(RecipeKeeperMapper.findDuplicate(rk(lemonId), [recipe('hand-1', '  test lemon SQUARES! ')])!.reason).toBe('SAME_TITLE');
});

test('noDuplicateForUnrelatedRecipes', () => {
  const others = [recipe('1', 'Pancakes'), recipe('2', 'Chili', { sourceUrl: 'recipekeeper:someone-else' })];
  expect(RecipeKeeperMapper.findDuplicate(rk(chiliId), others)).toBeNull();
  expect(RecipeKeeperMapper.findDuplicate(rk(chiliId), [])).toBeNull();
});

test('theAppsOwnDuplicateCheckerStillMatchesTheSamePageFromTheWeb', () => {
  const fromWeb = recipe('web-1', 'Weeknight Chili (site title)', { sourceUrl: 'https://www.example.com/test-weeknight-chili/' });
  expect(DuplicateChecker.find(mapped(chiliId), [fromWeb])?.reason).toBe('SAME_SOURCE_URL');
});

test('titleCaseAndDedupe', () => {
  expect(RecipeKeeperMapper.titleCase('quick   EATS')).toBe('Quick Eats');
  expect(RecipeKeeperMapper.titleCase('gluten-free')).toBe('Gluten-Free');
  const r = { ...rk(frittataId), course: 'breakfast', categories: ['Breakfast', ' ', 'BREAKFAST', 'brunch'] };
  expect(RecipeKeeperMapper.tagsOf(r)).toEqual(['Brunch']);
  expect(RecipeKeeperMapper.coursesOf(r)).toEqual(['BREAKFAST']);
});

test('courseMappingTable', () => {
  const table: Record<string, Course> = {
    breakfast: 'BREAKFAST', BREAKFAST: 'BREAKFAST', ' Breakfast ': 'BREAKFAST', lunch: 'LUNCH', Lunch: 'LUNCH', dinner: 'DINNER', Main: 'DINNER',
    'main dish': 'DINNER', 'Main  Dish': 'DINNER', 'MAIN COURSE': 'DINNER', entree: 'DINNER', Entrée: 'DINNER', ENTRÉE: 'DINNER',
    snack: 'SNACKS', Snacks: 'SNACKS', appetizer: 'SNACKS', Appetizers: 'SNACKS',
  };
  for (const [text, course] of Object.entries(table)) expect(RecipeKeeperMapper.courseOf(text), text).toBe(course);
  for (const other of ['dessert', 'side dish', 'brunch', 'soup', 'drinks', '', 'mains', 'dinner party']) expect(RecipeKeeperMapper.courseOf(other), other).toBeNull();
});

test('courseFromCourseAndCategoriesIsMultiSelectAndNotDuplicatedAsTags', () => {
  const m = RecipeKeeperMapper.toRecipe({ ...rk(frittataId), course: 'Main Dish', categories: ['lunch', 'Appetizers', 'dessert', 'Entree', 'Picnic'] });
  expect(m.courses).toEqual(['LUNCH', 'DINNER', 'SNACKS']);
  expect(m.tags).toEqual(['Dessert', 'Picnic']);
  const none = RecipeKeeperMapper.toRecipe({ ...rk(frittataId), course: null, categories: ['Side Dish'] });
  expect(none.courses).toEqual([]);
  expect(none.tags).toEqual(['Side Dish']);
});
