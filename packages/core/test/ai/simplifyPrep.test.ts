// Todd 2026-12-01 (item 7): Simplify on the recipe page reads a cleaned copy (free), and links back to the real recipe.
import { expect, test } from 'vitest';
import { SimplifyPrep } from '../../src/ai/aiBackedRecipeAi';
import { recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

test('the copy for Simplify drops imported junk and keeps sections; the recipe is unchanged', () => {
  const r = recipe('r', '  Apple   pie ', {
    ingredients: [IngredientParser.parse('Advertisement'), IngredientParser.parse('2 apples'), IngredientParser.parse('1 cup sugar')],
    steps: [step('Jump to recipe'), step('peel the  apples.', { section: 'For the filling' }), step('Advertisement'), step('Bake with the sugar.')],
  });
  const c = SimplifyPrep.forAi(r);
  expect(c.title).toBe('Apple pie');
  expect(c.steps.map((s) => s.text)).toEqual(['Peel the apples.', 'Bake with the sugar.']);
  expect(c.steps[0]!.section).toBe('For the filling');
  expect(c.ingredients.map((i) => i.name)).not.toContain('Advertisement');
  expect(r.steps.length).toBe(4);
  // Links count by position in the recipe's own list, which still has the junk line first.
  const linked = SimplifyPrep.relink(r, [step('Peel the apples and bake with the sugar.')]);
  expect(linked[0]!.ingredientRefs).toEqual([1, 2]);
});

test('a recipe whose steps are all junk sends its own steps', () => {
  const r = recipe('r', 'x', { steps: [step('Print'), step('Save')] });
  expect(SimplifyPrep.forAi(r).steps.map((s) => s.text)).toEqual(['Print', 'Save']);
});

test('audit item 7: a simplified step with no detail gets its ingredient names from the links; a given detail stays', () => {
  const r = recipe('r', 'Apple pie', {
    ingredients: [IngredientParser.parse('Advertisement'), IngredientParser.parse('2 apples'), IngredientParser.parse('1 cup sugar')],
  });
  const [a, b, c] = SimplifyPrep.relink(r, [step('Peel the apples and bake with the sugar.'), step('Cool.'), step('Serve the apples.', { detail: 'kept as given' })]);
  expect(a!.detail).toBe(`${r.ingredients[1]!.name.toLowerCase()}, ${r.ingredients[2]!.name.toLowerCase()}`);
  expect(b!.detail).toBeNull();
  expect(c!.detail).toBe('kept as given');
});
