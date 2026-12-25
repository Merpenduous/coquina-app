// The add / edit rules (coquina_flutter features/add: drafts.dart, add_controllers.dart): paste and type become a
// recipe, the check screen's save keeps what an edit should, and unchanged lines keep their parsed form.
import { expect, test } from 'vitest';
import { checkedRecipe, checkFieldsOf, digitsOnly, draftToRecipe, intOrNull, isNameOnly, lineItems, memoryToRecipe, missingContent, rebuildIngredients, splitPaste, typedToRecipe, writtenToRecipe } from '../../src/add/recipeEditor';
import { copyRecipe, recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

const page = 'Lemon Bars\nServes 12\nIngredients\n1 cup flour\n1/2 cup butter\n2 eggs\nInstructions\nHeat the oven to 350F.\nBake 20 minutes.';

test('paste it all splits the text; blank text is an error, not a recipe', () => {
  const r = splitPaste(page);
  expect('recipe' in r && r.recipe.title).toBe('Lemon Bars');
  expect('recipe' in r && r.recipe.servings).toBe(12);
  expect('recipe' in r && r.recipe.ingredients.map((i) => i.name)).toEqual(['flour', 'butter', 'eggs']);
  expect('recipe' in r && r.recipe.steps.length).toBe(2);
  expect('error' in splitPaste('   ')).toBe(true);
});

test('meals from memory: the name alone is the recipe; blank is nothing', () => {
  const r = memoryToRecipe("  Grandma's   meatloaf ")!;
  expect(r.title).toBe("Grandma's meatloaf");
  expect(r.ingredients).toEqual([]);
  expect(r.steps).toEqual([]);
  expect(isNameOnly(r)).toBe(true);
  expect(memoryToRecipe('  \n ')).toBeNull();
});

test('the check screen: a meal from memory can be edited and stay a name; anything else needs an ingredient or a step', () => {
  const memory = copyRecipe(memoryToRecipe('Meatloaf')!, { id: 'm' });
  expect(missingContent(memory, { ...checkFieldsOf(memory), title: 'Turkey meatloaf' }, 'm')).toBe(false);
  expect(missingContent(memory, checkFieldsOf(memory), null)).toBe(true); // a new recipe (Write my own) still does
  const full = draftToRecipe({ title: 'Bars', description: '', servings: null, yieldText: null, prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['1 egg'], steps: [] });
  expect(missingContent(full, { ...checkFieldsOf(full), ingredients: '' }, 'f')).toBe(true); // emptied by the edit
  expect(missingContent(full, checkFieldsOf(full), 'f')).toBe(false);
});

test('write my own: one box, a whole recipe or a title alone; blank is a message', () => {
  const r = writtenToRecipe(page);
  expect('recipe' in r && r.recipe.title).toBe('Lemon Bars');
  expect('recipe' in r && r.recipe.ingredients.length).toBe(3);
  const t = writtenToRecipe('  Waffles  ');
  expect('recipe' in t && t.recipe.title).toBe('Waffles');
  expect('recipe' in t && t.recipe.ingredients.length).toBe(0);
  expect('error' in writtenToRecipe(' \n ')).toBe(true);
});

test('type it in needs a title; numbers are digits; courses are normalized', () => {
  const fields = { title: '', serves: '4', prep: '10', cook: '', total: '', ingredients: '2 eggs\n\n1 cup milk', steps: 'Whisk.\nCook.', courses: ['DINNER', 'BREAKFAST'] as const };
  expect(typedToRecipe({ ...fields, courses: [...fields.courses] })).toBeNull();
  const r = typedToRecipe({ ...fields, title: '  Omelette ', courses: [...fields.courses] })!;
  expect(r.title).toBe('Omelette');
  expect(r.servings).toBe(4);
  expect(r.prepMinutes).toBe(10);
  expect(r.cookMinutes).toBeNull();
  expect(r.ingredients.map((i) => i.raw)).toEqual(['2 eggs', '1 cup milk']);
  expect(r.courses).toEqual(['BREAKFAST', 'DINNER']);
  expect(digitsOnly('1a2 ')).toBe('12');
  expect(intOrNull('99999999999')).toBeNull();
  expect(lineItems(' a \n\n b\r\n')).toEqual(['a', 'b']);
});

test('an edit keeps id, box, favourite, rating and the parsed form of unchanged lines; a new line joins the section above', () => {
  const eggs = IngredientParser.parse('2 eggs', 'Filling');
  const base = recipe('r1', 'Quiche', {
    boxId: 'group-1',
    favorite: true,
    rating: 5,
    ingredients: [eggs],
    steps: [step('Bake.', { detail: 'At 350F' })],
    simplifiedSteps: [step('Bake it.')],
    createdAt: 7,
  });
  const f = { ...checkFieldsOf(base), title: 'Quiche Lorraine', ingredients: '2 eggs\n1 cup cream' };
  const saved = checkedRecipe(base, f, 'r1');
  expect(saved.id).toBe('r1');
  expect(saved.boxId).toBe('group-1');
  expect(saved.favorite).toBe(true);
  expect(saved.rating).toBe(5);
  expect(saved.createdAt).toBe(7);
  expect(saved.ingredients[0]).toBe(eggs);
  expect(saved.ingredients[1]!.section).toBe('Filling');
  expect(saved.steps[0]!.detail).toBe('At 350F');
  expect(saved.simplifiedSteps).not.toBeNull(); // steps untouched
  const restepped = checkedRecipe(base, { ...f, steps: 'Bake longer.' }, 'r1');
  expect(restepped.simplifiedSteps).toBeNull();
  const added = checkedRecipe(copyRecipe(base, { id: '' }), f, null);
  expect([added.id, added.boxId, added.createdAt]).toEqual(['', 'my-box', 0]);
  expect(rebuildIngredients([], ['salt'])[0]!.section).toBeNull();
});

test('the check screen edits and clears the source, intro and notes (Todd 2026-12-01)', () => {
  const base = { ...draftToRecipe({ title: 'Elote', description: 'A long intro', servings: 4, yieldText: null, prepMinutes: 60, cookMinutes: 15, totalMinutes: null, ingredients: ['1 cup corn'], steps: ['Grill.'] }, { sourceName: 'Sara Lundberg' }), notes: 'Check: the oven.' };
  const f = checkFieldsOf(base);
  expect([f.source, f.description, f.notes]).toEqual(['Sara Lundberg', 'A long intro', 'Check: the oven.']);
  const cleared = checkedRecipe(base, { ...f, source: '  ', description: '', notes: '' }, null);
  expect([cleared.sourceName, cleared.description, cleared.notes]).toEqual([null, '', '']);
  const edited = checkedRecipe(base, { ...f, source: ' Sara L. ', description: 'Short. ' }, null);
  expect([edited.sourceName, edited.description, edited.notes]).toEqual(['Sara L.', 'Short.', 'Check: the oven.']);
});
