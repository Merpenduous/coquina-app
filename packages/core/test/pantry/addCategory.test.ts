// Bug hunt 2026-12-03 (#22): the pantry's Add dialog left every new item on Other ("Butter", "Maple syrup"). It now
// follows the shelf guess as the name is typed, until a category is picked by hand; and the guess knows more of what
// people keep.
import { expect, test } from 'vitest';
import { SpiceStarter } from '../../src/pantry/logic';
import { pantryAddCategory } from '../../src/pantry/pantryScreen';

test('the Add dialog guesses the shelf from the name until one is picked', () => {
  expect(pantryAddCategory('', null)).toBe('OTHER');
  expect(pantryAddCategory('   ', null)).toBe('OTHER');
  expect(pantryAddCategory('Butter', null)).toBe('FRIDGE'); // the dairy shelf
  expect(pantryAddCategory('Maple syrup', null)).toBe('PANTRY');
  expect(pantryAddCategory('Eggs', null)).toBe('FRIDGE');
  expect(pantryAddCategory('Frozen peas', null)).toBe('FREEZER');
  expect(pantryAddCategory('Onions', null)).toBe('PRODUCE');
  expect(pantryAddCategory('Smoked paprika', null)).toBe('SPICES');
  expect(pantryAddCategory('All-purpose flour', null)).toBe('BAKING');
  // Picked by hand: that, whatever is typed.
  expect(pantryAddCategory('Butter', 'PANTRY')).toBe('PANTRY');
  expect(pantryAddCategory('', 'FREEZER')).toBe('FREEZER');
});

test('common things the aisle guess left on Other, or on the wrong shelf', () => {
  const cases: [string, string][] = [
    ['Tofu', 'FRIDGE'], ['Hummus', 'FRIDGE'], ['Margarine', 'FRIDGE'], ['Half and half', 'FRIDGE'], ['Half & half', 'FRIDGE'],
    ['Orange juice', 'FRIDGE'], ['Coffee creamer', 'FRIDGE'], ['Pie crust', 'FRIDGE'], ['Cheese tortellini', 'FRIDGE'],
    ['Cereal', 'PANTRY'], ['Ghee', 'PANTRY'], ['Pickles', 'PANTRY'], ['Dill pickles', 'PANTRY'], ['Granola bars', 'PANTRY'],
    ['Red lentils', 'PANTRY'], ['Mac and cheese', 'PANTRY'], ['Frozen waffles', 'FREEZER'],
  ];
  for (const [name, shelf] of cases) expect([name, SpiceStarter.categoryOf(name)]).toEqual([name, shelf]);
});

test('what was right stays right', () => {
  const cases: [string, string][] = [
    ['Milk', 'FRIDGE'], ['Heavy cream', 'FRIDGE'], ['Cream cheese', 'FRIDGE'], ['Bacon', 'FRIDGE'], ['Chocolate chips', 'BAKING'],
    ['Peanut butter', 'PANTRY'], ['Black beans', 'PANTRY'], ['Ice cream', 'FREEZER'], ['Bell peppers', 'PRODUCE'],
    ['Vanilla extract', 'BASICS'], ['Montreal chicken seasoning', 'SPICES'], ['Chicken broth', 'PANTRY'],
  ];
  for (const [name, shelf] of cases) expect([name, SpiceStarter.categoryOf(name)]).toEqual([name, shelf]);
});
