// Twin of coquina_flutter test/importer/recipekeeper/recipe_keeper_importer_test.dart (Kotlin RecipeKeeperImporterTest):
// same test names, inputs and expected values, over the same synthetic export (fixtures/recipekeeper).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { RecipeKeeperHtmlParser, RecipeKeeperImporter, RecipeKeeperImports, type RecipeKeeperImport, type RecipeKeeperResult } from '../../src/importer/recipekeeper/recipeKeeper';
import { ZipContents } from '../../src/importer/recipekeeper/zipContents';
import { javaZip } from './zipFixture';

const dir = join(__dirname, '..', 'fixtures', 'recipekeeper');
export const frittataId = '11111111-aaaa-4bbb-8ccc-000000000001';
export const chiliId = '22222222-aaaa-4bbb-8ccc-000000000002';
export const lemonId = '33333333-aaaa-4bbb-8ccc-000000000003';
const html = new Uint8Array(readFileSync(join(dir, 'recipes.html')));
const jpeg = (rgb: number): Uint8Array => new Uint8Array(readFileSync(join(dir, `jpeg_${rgb.toString(16).padStart(6, '0')}.jpg`)));
export const photos: Record<string, Uint8Array> = {
  [`images/${frittataId}_0.jpg`]: jpeg(0xe0a030),
  [`images/${frittataId}_1.jpg`]: jpeg(0x40a040),
  [`images/${chiliId}_0.jpg`]: jpeg(0xa03020),
};
export const files = (): Record<string, Uint8Array> => ({ 'recipes.html': html, ...photos });
export const fixtureZip = (f: Record<string, Uint8Array | string> = files()): Uint8Array => javaZip(f);

const importOk = (bytes: Uint8Array = fixtureZip(), importer = new RecipeKeeperImporter()): RecipeKeeperImport => {
  const r: RecipeKeeperResult = importer.import(bytes);
  if (r.kind !== 'Success') throw new Error(`expected success, got ${JSON.stringify(r)}`);
  return r.import;
};
const failure = (bytes: Uint8Array, importer = new RecipeKeeperImporter()) => {
  const r = importer.import(bytes);
  if (r.kind !== 'Failure') throw new Error('expected failure');
  return r;
};
const parsed = importOk();
const recipe = (id: string) => {
  const m = parsed.recipes.filter((it) => it.recipeId === id);
  expect(m.length).toBe(1);
  return m[0]!;
};

test('findsThreeRecipesAndSkipsTheBrokenOneWithAWarning', () => {
  expect(parsed.recipes.map((it) => it.recipeId)).toEqual([frittataId, chiliId, lemonId]);
  expect(parsed.recipes.map((it) => it.draft.title)).toEqual(['Test Garden Frittata', 'Test Weeknight Chili', 'Test Lemon Squares']);
  expect(parsed.warnings.some((it) => it.includes('no name'))).toBe(true);
});

test('frittataFields', () => {
  const r = recipe(frittataId);
  expect(r.favourite).toBe(true);
  expect(r.rating).toBe(4);
  expect(r.course).toBe('Breakfast');
  expect(r.categories).toEqual(['Vegetarian', 'quick eats', 'BREAKFAST']);
  expect(r.source).toBe('Test Kitchen Notebook');
  expect(r.draft.sourceName).toBe('Test Kitchen Notebook');
  expect(r.draft.servings).toBe(4);
  expect(r.draft.yieldText).toBeNull();
  expect(r.draft.prepMinutes).toBe(10);
  expect(r.draft.cookMinutes).toBe(20);
  expect(r.notes).toBe('Leftovers keep two days.');
  expect(r.nutrition.size).toBe(0);
});

test('ingredientSectionHeaderEndingInColonLabelsTheLinesAfterIt', () => {
  const r = recipe(frittataId);
  expect(r.draft.ingredients).toEqual(['8 large eggs', '1/4 cup milk', '1 tbsp olive oil', '1/2 cup grated parmesan', '2 tbsp chopped chives']);
  expect(r.ingredientSections).toEqual([null, null, null, 'For the topping', 'For the topping']);
});

test('allCapsShortLinesAreSectionHeaders', () => {
  const r = recipe(lemonId);
  expect(r.draft.ingredients.length).toBe(5);
  expect(r.ingredientSections).toEqual(['CRUST', 'CRUST', 'FILLING', 'FILLING', 'FILLING']);
  expect(r.draft.ingredients.includes('CRUST')).toBe(false);
});

test('blankParagraphsAreSkipped', () => {
  const r = recipe(chiliId);
  expect(r.draft.ingredients).toEqual(['2 lb ground beef', '1 onion, diced', '2 (15 oz) cans kidney beans, drained', '1 ½ tbsp chili powder', 'Salt & pepper to taste']);
  expect(r.draft.steps.length).toBe(4);
});

test('stepNumberingIsStripped', () => {
  expect(recipe(chiliId).draft.steps).toEqual([
    'Brown the ground beef and onion in a large pot.',
    'Stir in the kidney beans and chili powder.',
    'Simmer 1 hour, stirring now and then.',
    'Season with salt & pepper.',
  ]);
});

test('chiliYieldRatingTimesNutrition', () => {
  const r = recipe(chiliId);
  expect(r.favourite).toBe(false);
  expect(r.rating).toBe(5);
  expect(r.draft.servings).toBe(6);
  expect(r.draft.yieldText).toBe('Serves 6-8');
  expect(r.draft.prepMinutes).toBe(15);
  expect(r.draft.cookMinutes).toBe(60);
  expect(r.course).toBe('Main Dish');
  expect(r.categories).toEqual(['comfort food']);
  expect(r.source).toBe('https://example.com/test-weeknight-chili');
  expect(r.notes).toBe('');
  expect([...r.nutrition.keys()]).toEqual(['ServingSize', 'Calories', 'TotalFat', 'SaturatedFat', 'Cholesterol', 'Sodium', 'TotalCarbohydrate', 'DietaryFiber', 'Sugars', 'Protein']);
  expect(r.nutrition.get('Calories')).toBe('410');
  expect(r.nutrition.get('ServingSize')).toBe('1 bowl');
  expect(r.nutrition.get('Protein')).toBe('32g');
});

test('lemonSquaresNoPhotoNoRatingLongCookAndEntities', () => {
  const r = recipe(lemonId);
  expect(r.rating).toBe(0);
  expect(r.photoEntries).toEqual([]);
  expect(r.source).toBeNull();
  expect(r.draft.servings).toBeNull();
  expect(r.draft.yieldText).toBe('Makes 24');
  expect(r.draft.prepMinutes).toBe(20);
  expect(r.draft.cookMinutes).toBe(90);
  expect(r.course).toBe('dessert');
  expect(r.draft.steps[0]).toBe('Heat the oven to 350°F and grease a 9×13 pan.');
  expect(r.draft.steps[1]).toBe('Press the crust into the pan – bake 20 minutes.');
  expect(r.draft.steps[2]!.includes('sugar & lemon juice')).toBe(true);
  expect(r.draft.ingredients.slice(-3)).toEqual(['4 eggs', '1 ½ cups sugar', '⅓ cup lemon juice']);
  expect(r.notes).toBe('Dust with powdered sugar.\nCut when fully cool.');
  expect(recipe(frittataId).draft.steps[0]).toBe('Heat the oven to 375°F.');
});

test('photosAreFoundMainFirstAndBytesReadable', () => {
  const f = recipe(frittataId);
  expect(f.photoEntries).toEqual([`images/${frittataId}_0.jpg`, `images/${frittataId}_1.jpg`]);
  expect(RecipeKeeperImports.mainPhotoBytes(parsed, f)).toEqual(photos[`images/${frittataId}_0.jpg`]);
  expect(RecipeKeeperImports.photoBytes(parsed, f.photoEntries[1]!)).toEqual(photos[`images/${frittataId}_1.jpg`]);
  expect(recipe(chiliId).photoEntries).toEqual([`images/${chiliId}_0.jpg`]);
  expect(RecipeKeeperImports.mainPhotoBytes(parsed, recipe(lemonId))).toBeNull();
});

test('aPhotoMissingFromTheZipIsDroppedWithAWarning', () => {
  const f = files();
  delete f[`images/${chiliId}_0.jpg`];
  const imp = importOk(fixtureZip(f));
  expect(imp.recipes.find((it) => it.recipeId === chiliId)!.photoEntries).toEqual([]);
  expect(imp.warnings.some((it) => it.includes('Test Weeknight Chili') && it.includes('not in the zip'))).toBe(true);
});

test('exportInsideAFolderStillResolvesPhotos', () => {
  const f = Object.fromEntries(Object.entries(files()).map(([k, v]) => [`RecipeKeeper Export/${k}`, v]));
  const imp = importOk(fixtureZip(f));
  expect(imp.recipes.length).toBe(3);
  const main = imp.recipes[0]!.photoEntries[0]!;
  expect(main).toBe(`RecipeKeeper Export/images/${frittataId}_0.jpg`);
  expect(RecipeKeeperImports.photoBytes(imp, main)!.length > 0).toBe(true);
});

test('pathTraversalEntryRejectsTheWholeZip', () => {
  for (const bad of ['../evil.txt', 'images/../../evil.txt', '/etc/passwd', 'C:\\Windows\\evil.dll', '..\\evil.txt']) {
    expect(failure(fixtureZip({ ...files(), [bad]: 'x' })).error).toBe('UNSAFE');
  }
});

test('safeNameNormalises', () => {
  expect(ZipContents.safeName('images\\a.jpg')).toBe('images/a.jpg');
  expect(ZipContents.safeName('./images//a.jpg')).toBe('images/a.jpg');
  expect(ZipContents.safeName('a/../../b')).toBeNull();
  expect(ZipContents.safeName('')).toBeNull();
});

test('oversizedZipIsRejected', () => {
  // ~2 MB of zeros compresses to a few KB: the cap must count inflated bytes, not the file size.
  const bytes = fixtureZip({ ...files(), 'images/big.jpg': new Uint8Array(2 * 1024 * 1024) });
  expect(bytes.length < 100000).toBe(true);
  expect(failure(bytes, new RecipeKeeperImporter(1024 * 1024)).error).toBe('TOO_LARGE');
  expect(importOk(bytes).recipes.length).toBe(3);
});

test('tooManyEntriesIsRejected', () => {
  expect(failure(fixtureZip(), new RecipeKeeperImporter(undefined, 2)).error).toBe('TOO_LARGE');
});

test('garbageHtmlIsRefusedAsHoldingNoRecipes', () => {
  expect(failure(fixtureZip({ 'recipes.html': '<<<not really html &&& \u0000 lorem' })).error).toBe('NO_RECIPES');
});

test('notAZipAndNoRecipesFile', () => {
  expect(failure(new TextEncoder().encode('definitely not a zip')).error).toBe('NOT_A_ZIP');
  expect(failure(new Uint8Array(0)).error).toBe('NOT_A_ZIP');
  expect(failure(fixtureZip(photos)).error).toBe('NO_RECIPES_FILE');
});

test('oneBadRecipeNeverStopsTheRest', () => {
  const text = new TextDecoder().decode(html).replaceAll('<h2 itemprop="name">Test Weeknight Chili</h2>', '<h2 itemprop="name"></h2>');
  const imp = importOk(fixtureZip({ ...files(), 'recipes.html': text }));
  expect(imp.recipes.map((it) => it.recipeId)).toEqual([frittataId, lemonId]);
  expect(imp.warnings.length >= 2).toBe(true);
});

test('yieldParsing', () => {
  expect(RecipeKeeperHtmlParser.yieldOf('4')).toEqual([4, null]);
  expect(RecipeKeeperHtmlParser.yieldOf('Serves 4')).toEqual([4, null]);
  expect(RecipeKeeperHtmlParser.yieldOf('Serves 6-8')).toEqual([6, 'Serves 6-8']);
  expect(RecipeKeeperHtmlParser.yieldOf('Makes 24')).toEqual([null, 'Makes 24']);
  expect(RecipeKeeperHtmlParser.yieldOf('')).toEqual([null, null]);
});

test('headingRule', () => {
  expect(RecipeKeeperHtmlParser.isHeading('For the glaze:')).toBe(true);
  expect(RecipeKeeperHtmlParser.isHeading('TOPPING')).toBe(true);
  expect(RecipeKeeperHtmlParser.isHeading('2 CUPS FLOUR')).toBe(false);
  expect(RecipeKeeperHtmlParser.isHeading('Salt')).toBe(false);
  expect(RecipeKeeperHtmlParser.isHeading('OK')).toBe(false);
  expect(RecipeKeeperHtmlParser.isHeading(':')).toBe(false);
});

test('fixturePhotosAreRealJpegs', () => {
  for (const b of Object.values(photos)) expect([...b.subarray(0, 2)]).toEqual([0xff, 0xd8]);
});
