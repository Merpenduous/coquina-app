// Twin of coquina_flutter test/domain/ai/fake_recipe_ai_test.dart (the port of Kotlin FakeRecipeAiTest.kt, 6 tests).
import { expect, test } from 'vitest';
import { fakeRecipeAi as ai, Simplifier } from '../../src/ai/fakeRecipeAi';
import { copyRecipe, ingredient, recipe, recipeEquals, stepsEqual } from '../../src/index';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

const cookies = recipe('oat', 'Chewy Oatmeal Cookies', {
  servings: 24,
  ingredients: [
    '1½ cups all-purpose flour', '3 cups old-fashioned rolled oats', '1 tsp baking soda', '1 tsp ground cinnamon',
    '½ tsp salt', '1 cup unsalted butter, softened', '¾ cup brown sugar', '½ cup granulated sugar', '2 large eggs',
    '2 tsp vanilla extract',
  ].map((it) => IngredientParser.parse(it)),
  steps: [
    'Preheat the oven to 350°F.',
    'Cream the butter and both sugars until light and fluffy.',
    'Beat in the eggs one at a time.',
    'Stir in the vanilla.',
    'In another bowl, whisk the flour.',
    'Add the baking soda, cinnamon and salt.',
    'Stir in the oats.',
    'Add the flour mixture to the butter mixture and stir until just combined.',
    'Drop spoonfuls onto a lined baking sheet and bake for 10 to 12 min, until golden at the edges.',
  ].map((it) => step(it)),
});

test('simplifiesOatmealCookiesIntoFewerSeparateSteps', async () => {
  const snapshot = copyRecipe(cookies, { ingredients: [...cookies.ingredients], steps: [...cookies.steps] });
  const steps = await ai.simplify(cookies);
  expect(steps).toHaveLength(Simplifier.targetCount(9));
  const all = steps.map((it) => it.text).join(' ');
  expect(all).toContain('350°F');
  expect(all).toContain('10 to 12 min');
  const bake = steps.filter((it) => it.text.includes('10 to 12 min'));
  expect(bake).toHaveLength(1);
  expect(bake[0]!.highlights).toContain('10 to 12 min');
  expect(all.indexOf('eggs') < all.indexOf('vanilla')).toBe(true);
  expect(steps.some((it) => it.ingredientRefs.includes(1))).toBe(true);
  expect(recipeEquals(cookies, snapshot)).toBe(true);
  expect(cookies.steps).toHaveLength(9);
  expect(cookies.simplifiedSteps).toBeNull();
});

test('simplifyIsDeterministicAndNeverGrows', async () => {
  expect(stepsEqual(await ai.simplify(cookies), await ai.simplify(cookies))).toBe(true);
  const plain = recipe('p', 'Toast', {
    steps: [step('Toast the bread until deep golden brown and crisp all the way through.'), step('Butter it generously while it is still hot from the toaster.')],
  });
  expect(await ai.simplify(plain)).toHaveLength(2);
  expect(await ai.simplify(recipe('e', 'Empty'))).toEqual([]);
});

test('preheatMergesWithNextPrepStep', async () => {
  const r = recipe('b', 'Brownies', {
    ingredients: [IngredientParser.parse('1 cup sugar')],
    steps: [
      step('Preheat the oven to 325°F.'),
      step('Line a 9x13 pan with parchment paper and grease it lightly.'),
      step('Melt the chocolate and sugar together over low heat, stirring constantly, until completely smooth and glossy.'),
    ],
  });
  const steps = await ai.simplify(r);
  expect(steps).toHaveLength(2);
  expect(steps[0]!.text).toBe('Preheat the oven to 325°F, then line a 9x13 pan with parchment paper and grease it lightly.');
});

test('cleanUpDropsJunk', async () => {
  const r = recipe('c', '  Pasta   Night ', {
    ingredients: [
      ingredient('1 lb spaghetti', { name: 'spaghetti.' }),
      ingredient('Advertisement', { name: 'Advertisement' }),
      ingredient('2  cups   tomato sauce', { name: 'tomato   sauce' }),
    ],
    steps: [step('Jump to Recipe'), step('boil the   spaghetti for 10 minutes.'), step('ADVERTISEMENT'), step('Toss with the tomato sauce.'), step('')],
  });
  const result = await ai.cleanUp(r);
  expect(result.removedLines).toBe(4);
  expect(result.summary).toBe('Skipped 4 lines of ads and clutter. Found 2 ingredients and 2 steps.');
  expect(result.recipe.title).toBe('Pasta Night');
  expect(result.recipe.ingredients.map((it) => it.name)).toEqual(['spaghetti', 'tomato sauce']);
  expect(result.recipe.steps[0]!.text).toBe('Boil the spaghetti for 10 minutes.');
  expect(result.recipe.steps[0]!.ingredientRefs).toEqual([0]);
  const clean = await ai.cleanUp(result.recipe);
  expect(clean.removedLines).toBe(0);
  expect(clean.summary).toBe('Found 2 ingredients and 2 steps.');
});

test('suggestsTags', async () => {
  expect(await ai.suggestTags(cookies)).toEqual(['Baking', 'Dessert', 'Vegetarian']);
  expect(await ai.suggestTags(copyRecipe(cookies, { tags: ['baking'] }))).toEqual(['Dessert', 'Vegetarian']);
  const soup = recipe('s', 'Chicken Noodle Soup', {
    totalMinutes: 25,
    ingredients: [IngredientParser.parse('1 lb chicken thighs'), IngredientParser.parse('8 oz egg noodles')],
  });
  expect(await ai.suggestTags(soup)).toEqual(['Soups', 'Under 30', 'Dinner']);
  expect(await ai.suggestTags(recipe('x', 'Veggie Omelette', { prepMinutes: 5, cookMinutes: 5, ingredients: [IngredientParser.parse('3 eggs')] })))
    .toEqual(['Under 30', 'Vegetarian', 'Breakfast']);
  expect(await ai.suggestTags(recipe('y', 'Thing'))).toEqual([]);
});

test('substitutions', async () => {
  expect(await ai.substitute('brown sugar')).toBe('Use 1 cup white sugar plus 1 tbsp molasses for each cup.');
  expect(await ai.substitute('Buttermilk')).toBe('Stir 1 tbsp lemon juice into 1 cup milk and let it stand 5 minutes.');
  for (const n of ['heavy cream', 'unsalted butter', 'self-rising flour', 'cake flour', 'baking powder', 'honey', 'dry white wine']) {
    expect(await ai.substitute(n), n).not.toBeNull();
  }
  expect(await ai.substitute('large eggs')).toContain('flax');
  expect(await ai.substitute('sour cream')).toContain('yogurt');
  expect(await ai.substitute('fresh basil')).toContain('dried');
  for (const n of ['peanut butter', 'sugar', 'quinoa']) expect(await ai.substitute(n), n).toBeNull();
  expect(await ai.substitute('buttermilk')).not.toContain('oil');
});
