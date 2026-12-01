// Twin of the SnapText group in coquina_flutter test/features/add/snap_test.dart (the screen tests come with the app;
// prepareJpeg is image code and lives in the app too).
import { expect, test } from 'vitest';
import { SnapModes, SnapText } from '../../src/snap/snap';

const cleanPage =
  'Lemon Bars\nServes 12\nIngredients\n1 cup flour\n1/2 cup butter\n2 eggs\n1 cup sugar\n' +
  'Instructions\nHeat the oven to 350F.\nPress the crust into the pan and bake 20 minutes.';

const handAnswer =
  '{"kind":"scan","title":"Gran\'s Pie","servings":"8","ingredients":' +
  '[{"text":"2 cups flour","unsure":false},{"text":"1 cup lard","unsure":true}],' +
  '"steps":[{"text":"Bake 40 minutes.","unsure":false}],"notes":"Best warm.","unclear":["the oven temperature"]}';

test('clean printed text is laid out on the phone', () => {
  const r = SnapText.local(cleanPage);
  expect(r).not.toBeNull();
  expect(r!.local).toBe(true);
  expect(r!.draft.title).toBe('Lemon Bars');
  expect(r!.draft.ingredients).toHaveLength(4);
  expect(r!.draft.steps.length).toBeGreaterThan(0);
});

test('messy or thin text is left to advanced features', () => {
  expect(SnapText.local('L3m0n ~~ b@rs\n%%% ^^ !!\n1 c fl#ur\n$$ 2 eg')).toBeNull();
  expect(SnapText.local('Lemon Bars\n1 cup flour')).toBeNull();
  expect(SnapText.local('')).toBeNull();
});

test('an answer keeps every amount as written, marks unsure lines and names what to check', () => {
  const r = SnapText.fromAnswer(handAnswer);
  expect(r.draft.title).toBe("Gran's Pie");
  expect(r.draft.servings).toBe(8);
  expect(r.draft.ingredients).toEqual(['2 cups flour', '1 cup lard [?]']);
  expect(r.unsure).toBe(1);
  expect(r.notes).toContain('Best warm.');
  expect(r.notes).toContain('Check: the oven temperature; the line marked [?].');
  expect(() => SnapText.fromAnswer('[]')).toThrow(/not an object/);
});

test('the payload carries mode, text and photos', () => {
  const p = JSON.parse(SnapText.payload('handwritten', 'hi', ['QUJD'])) as Record<string, unknown>;
  expect(p['mode']).toBe('handwritten');
  expect(p['images']).toEqual([{ mediaType: 'image/jpeg', data: 'QUJD' }]);
});

// Extras (not in the Dart test): the rest of fromAnswer's rules.
test('servings text that is not a number is kept as the yield; two unsure lines are counted', () => {
  const r = SnapText.fromAnswer(
    '{"title":"  ","servings":"one loaf","ingredients":[{"text":"x [?]","unsure":true},{"text":" ","unsure":true}],' +
      '"steps":[{"text":"Bake","unsure":true}]}',
  );
  expect(r.draft.title).toBe('Scanned recipe');
  expect(r.draft.servings).toBeNull();
  expect(r.draft.yieldText).toBe('one loaf');
  expect(r.draft.ingredients).toEqual(['x [?]']);
  expect(r.draft.steps).toEqual(['Bake [?]']);
  expect(r.unsure).toBe(2);
  expect(r.notes).toBe('Check: the 2 lines marked [?].');
  expect(SnapText.fromAnswer('{"servings":"Serves: 6"}').draft.servings).toBe(6);
  expect(() => SnapText.fromAnswer('nope')).toThrow();
  expect(SnapText.payload('cookbook', 'x'.repeat(9000), []).length).toBe(JSON.stringify({ mode: 'cookbook', text: 'x'.repeat(8000), images: [] }).length);
  expect(SnapModes.fromWire('x')).toBe('cookbook');
  expect(SnapModes.label('handwritten')).toBe('Handwritten card');
});

// Todd 2026-12-01: a photographed cookbook page ("Elote") lost its cook time, servings, credit and headnote. The
// phone reads a printed page as blocks: these are the shapes ML Kit gives for it.
const eloteBody =
  'A family favorite at every outdoor get-together, this corn is\nsweet, smoky and tangy all at once.\n' +
  '3-4 ears of corn\n3 tablespoons honey\n1 tablespoon cumin\n1/4 teaspoon pepper\n1 tablespoon salt\n' +
  '2 cloves garlic, minced\n1 lime, sliced into equal sections\n3 tablespoons adobo sauce\n' +
  '1/2 stick of butter, melted\n3 tablespoons of cilantro, diced\n1 cup of mozzarella\n' +
  '1. Heat the grill to 500 F or oven to 400 F.\n' +
  '2. Make a tinfoil bag for each cob, and place a cob in each. Brush melted butter on each.\n' +
  '3. In a bowl, whisk together pepper, salt, cumin, garlic, 1 slice of lime (juice only), adobo sauce, cilantro, and honey. Brush this mixture on the corn, and marinate for 1 hour.\n' +
  '4. Top corn with cheese, then close up the bags and grill for 7 minutes on each side (2 sides) or cook in oven for 10 minutes each side. Enjoy!\n' +
  'Appetizers, Snacks, and Sides\n23';

const checkElote = (text: string): void => {
  const r = SnapText.local(text);
  expect(r).not.toBeNull();
  const d = r!.draft;
  expect(d.title).toBe('Elote (Mexican Corn on the Cob)');
  expect(d.prepMinutes).toBe(60);
  expect(d.cookMinutes).toBe(15);
  expect(d.servings).toBe(4);
  expect(d.yieldText).toBeNull();
  expect(r!.sourceName).toBe('Sara Lundberg, West Linn, OR');
  expect(d.description).toMatch(/^A family favorite at every outdoor get-together/);
  expect(d.ingredients).toHaveLength(11);
  expect(d.ingredients[0]).toBe('3-4 ears of corn');
  expect(d.ingredients[10]).toBe('1 cup of mozzarella');
  expect(d.steps).toHaveLength(4);
  expect(d.steps[0]).toBe('Heat the grill to 500 F or oven to 400 F.');
  expect(d.steps[3]).toMatch(/Enjoy!$/);
  expect(r!.tags).toEqual(['Vegetarian', 'Appetizers', 'Snacks', 'Sides']);
  expect(r!.courses).toEqual(['SNACKS']);
};

test('a cookbook page with its facts on one line, no headings, a diet mark and a footer', () => {
  checkElote(
    'Elote (Mexican Corn on the Cob)\nV\nRecipe by: Sara Lundberg, West Linn, OR\n' +
      'Prep time: 1 hour Cook time: 15 minutes Makes 4 servings\n' + eloteBody,
  );
});

test('a cookbook page with each fact in its own block, headings, and scraps of the facing page', () => {
  checkElote(
    'ed\nElote (Mexican Corn on the Cob)\nRecipe by: Sara Lundberg, West Linn, OR\nPrep time: 1 hour\n' +
      'Cook time: 15 minutes\nMakes 4 servings\n(V)\n' +
      eloteBody.replace('3-4 ears', 'Ingredients\n3-4 ears').replace('1. Heat', 'Directions\n1. Heat'),
  );
});

test('a cookbook page with the labels in one block and the values in the next', () => {
  checkElote(
    'Elote (Mexican Corn on the Cob)\nRecipe by: Sara Lundberg, West Linn, OR\nPREP TIME\nCOOK TIME\nMAKES\n' +
      '1 hour\n15 minutes\n4 servings\nV\n' + eloteBody,
  );
});

test('"Makes 12 cookies" stays a yield; a plain page is laid out as before', () => {
  const r = SnapText.local('Oat Cookies\nMakes 12 cookies\nIngredients\n1 cup oats\n1 cup flour\nDirections\nMix and bake 12 minutes.');
  expect(r!.draft.servings).toBeNull();
  expect(r!.draft.yieldText).toBe('Makes 12 cookies');
  expect(r!.sourceName).toBeNull();
  expect(r!.tags).toEqual([]);
});

test("an answer carries the page's times, credit, headnote and tags", () => {
  const r = SnapText.fromAnswer(
    JSON.stringify({
      title: 'Elote (Mexican Corn on the Cob)', servings: 'Makes 4 servings', prepTime: '1 hour', cookTime: '15 minutes',
      totalTime: '', description: 'A family favorite at outdoor get-togethers.', source: 'Recipe by: Sara Lundberg, West Linn, OR',
      tags: ['Vegetarian', 'Appetizers, Snacks, and Sides'],
      ingredients: [{ text: '3-4 ears of corn', unsure: false }, { text: '3 tablespoons honey', unsure: false }],
      steps: [{ text: 'Heat the grill to 500 F or oven to 400 F.', unsure: false }], notes: '', unclear: [],
    }),
  );
  expect(r.draft.servings).toBe(4);
  expect(r.draft.yieldText).toBeNull();
  expect(r.draft.prepMinutes).toBe(60);
  expect(r.draft.cookMinutes).toBe(15);
  expect(r.draft.totalMinutes).toBeNull();
  expect(r.draft.description).toBe('A family favorite at outdoor get-togethers.');
  expect(r.sourceName).toBe('Sara Lundberg, West Linn, OR');
  expect(r.tags).toEqual(['Vegetarian', 'Appetizers', 'Snacks', 'Sides']);
  expect(r.courses).toEqual(['SNACKS']);
  // An older server's answer has none of these and still reads.
  const old = SnapText.fromAnswer(handAnswer);
  expect(old.draft.prepMinutes).toBeNull();
  expect(old.sourceName).toBeNull();
  expect(old.tags).toEqual([]);
});

// What the phone reads from Todd's actual photo (taken in a shop): the book covers behind the page come first, the
// facing page's diet icons and cut-off line ends are mixed in, the facts sit in their own blocks, the credit uses a
// bar, and two directions wrap onto lines of their own.
const shopPhoto = [
  'egan', 'holesome', 'ABSOLUT', 'COCKTAILS', 'GF DF',
  'ELOTE (MEXICAN CORN ON THE COB)', 'V', 'RVINGS',
  'RECIPE BY: Sara Lundberg | West Linn, OR',
  'MAKES 4 SERVINGS', 'PREP TIME:', '1 hour', 'COOK TIME:', '15 minutes',
  'Elote has been a family favorite in our home for years, especially during',
  "outdoor get-togethers! There's nothing better than biting into sweet, smoky",
  'corn on the cob while cheering on a fun game of cornhole. This delicious',
  'Mexican street corn is the perfect addition to any backyard hangout!',
  'INGREDIENTS', '3–4 ears of corn', '3 tablespoons honey', '1 tablespoon cumin', '¼ teaspoon pepper', '1 tablespoon salt',
  '2 cloves garlic, minced', '1 lime, sliced into equal sections', '3 tablespoons adobo sauce', 'rnt', 'bite',
  '½ stick of butter, melted', '3 tablespoons of cilantro, diced', '1 cup of mozzarella',
  'DIRECTIONS', '1. Heat the grill to 500°F or oven to 400°F.',
  '2. Make a tinfoil bag for each cob, and place a cob in each. Brush melted butter on each.',
  '3. In a bowl, whisk together pepper, salt, cumin, garlic, 1 slice of lime (juice only), adobo sauce, cilantro, and honey.',
  'Brush this mixture on the corn, and marinate for 1 hour.',
  'back', 'oker,',
  '4. Top corn with cheese, then close up the bags and grill for 7 minutes on each side (2 sides) or cook in oven for',
  '10 minutes each side. Enjoy!',
  'Appetizers, Snacks, and Sides', '23',
].join('\n');

test("Todd's shop photo of the Elote page", () => {
  const r = SnapText.local(shopPhoto);
  expect(r).not.toBeNull();
  const d = r!.draft;
  expect(d.title).toBe('Elote (Mexican Corn on the Cob)');
  expect([d.prepMinutes, d.cookMinutes, d.servings, d.yieldText]).toEqual([60, 15, 4, null]);
  expect(r!.sourceName).toBe('Sara Lundberg, West Linn, OR');
  expect(d.description).toMatch(/^Elote has been a family favorite.*backyard hangout!$/);
  expect(d.ingredients).toEqual([
    '3–4 ears of corn', '3 tablespoons honey', '1 tablespoon cumin', '¼ teaspoon pepper', '1 tablespoon salt',
    '2 cloves garlic, minced', '1 lime, sliced into equal sections', '3 tablespoons adobo sauce',
    '½ stick of butter, melted', '3 tablespoons of cilantro, diced', '1 cup of mozzarella',
  ]);
  expect(d.steps).toHaveLength(4);
  expect(d.steps[2]).toMatch(/and honey\. Brush this mixture on the corn, and marinate for 1 hour\.$/);
  expect(d.steps[3]).toMatch(/cook in oven for 10 minutes each side\. Enjoy!$/);
  // The facing page's GF/DF icons and the covers' words are not this recipe's.
  expect(r!.tags).toEqual(['Vegetarian', 'Appetizers', 'Snacks', 'Sides']);
  expect(r!.courses).toEqual(['SNACKS']);
});
