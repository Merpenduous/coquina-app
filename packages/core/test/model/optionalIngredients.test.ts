// Optional ingredients (Todd, 2026-12-07): found on import, kept in their own section, switched on and off, and left
// off the grocery list and pantry draw-down only while off.
import { expect, test } from 'vitest';
import { checkedRecipe, checkFieldsOf, draftToRecipe } from '../../src/add/recipeEditor';
import { Cookbook } from '../../src/export/cookbook';
import { GroceryLists } from '../../src/grocery/merger';
import { ingredientFromJson, ingredientToJson, ingredientToString, recipe, recipeFromJson, recipeToJson } from '../../src/model/models';
import { OptionalIngredients } from '../../src/model/optionalIngredients';
import { IngredientParser } from '../../src/parse/parsing';

const draft = (ingredients: string[], sections: (string | null)[] = []) =>
  draftToRecipe(
    { title: 'Tacos', description: '', servings: 4, yieldText: null, prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients, steps: ['Warm the tortillas.', 'Top with cilantro.'] },
    { ingredientSections: sections },
  );

test('an import finds optional lines and keeps the list in order', () => {
  const r = draft(['1 lb beef', 'Salt to taste', '8 tortillas, for serving', 'Cilantro, for garnish', '1 jalapeño (optional)', 'Sour cream, if desired', '1 lime']);
  expect(r.ingredients.map((i) => i.optional === true)).toEqual([false, false, false, true, true, true, false]);
  expect(r.ingredients.every((i) => i.off === undefined)).toBe(true); // on by default
  // The heading of a section counts too.
  const h = draft(['2 cups flour', 'Sprinkles', 'Mint leaves'], [null, 'Optional toppings', 'To garnish']);
  expect(h.ingredients.map((i) => i.optional === true)).toEqual([false, true, true]);
});

test('nothing optional: the stored JSON is exactly what it was', () => {
  const plain = IngredientParser.parse('1 cup flour');
  expect(plain.optional).toBeUndefined();
  expect(ingredientToJson(plain, true)).not.toHaveProperty('optional');
  expect(ingredientToJson(plain, true)).not.toHaveProperty('off');
  expect(ingredientToString(plain)).toBe('Ingredient(raw=1 cup flour, amount=Amount(min=1.0, max=null), unit=CUP, unitText=null, name=flour, note=null, section=null)');
  const r = draft(['1 lb beef', '1 lime']);
  expect(r.ingredients.some((i) => 'optional' in i)).toBe(false);
});

test('optional and off survive JSON both ways (Room and sync)', () => {
  const r = draft(['1 lb beef', 'Cilantro, for garnish']);
  const off = { ...r, id: 'r1', ingredients: OptionalIngredients.setOn(r.ingredients, 1, false) };
  for (const d of [false, true]) {
    const back = recipeFromJson(recipeToJson(off, d));
    expect(back.ingredients[1]!.optional).toBe(true);
    expect(back.ingredients[1]!.off).toBe(true);
    expect(back.ingredients[0]!.optional).toBeUndefined();
  }
  // An older writer's false / missing keys read as an ordinary ingredient; "off" without optional means nothing.
  expect(ingredientFromJson({ raw: 'x', optional: false, off: true }).optional).toBeUndefined();
  expect(ingredientFromJson({ raw: 'x', off: true }).off).toBeUndefined();
});

test('switching: only an optional one can be off; leaving the section turns it back on', () => {
  const [beef, cilantro] = draft(['1 lb beef', 'Cilantro, for garnish']).ingredients;
  expect(OptionalIngredients.withOn(beef!, false)).toBe(beef);
  const off = OptionalIngredients.withOn(cilantro!, false);
  expect(OptionalIngredients.isOn(off)).toBe(false);
  expect(OptionalIngredients.isOn(OptionalIngredients.withOn(off, true))).toBe(true);
  const main = OptionalIngredients.withOptional(off, false);
  expect(main.optional).toBeUndefined();
  expect(main.off).toBeUndefined();
});

test('the grocery list leaves out only the ones switched off', () => {
  const r = recipe('r1', 'Tacos', { ingredients: draft(['1 lb beef', 'Cilantro, for garnish', 'Sour cream, if desired']).ingredients });
  expect(GroceryLists.fromRecipe(r, 1, null, () => 'id').map((g) => g.name)).toEqual(['Beef', 'Cilantro', 'Sour cream']);
  const off = { ...r, ingredients: OptionalIngredients.setOn(r.ingredients, 1, false) };
  expect(GroceryLists.fromRecipe(off, 1, null, () => 'id').map((g) => g.name)).toEqual(['Beef', 'Sour cream']);
});

test('the editor shows an Optional box and saves moves between the boxes', () => {
  const r0 = draft(['1 lb beef', 'Cilantro, for garnish', '1 lime']);
  const r = { ...r0, id: 'r1', ingredients: OptionalIngredients.setOn(r0.ingredients, 1, false) };
  const f = checkFieldsOf(r);
  expect(f.ingredients).toBe('1 lb beef\n1 lime');
  expect(f.optional).toBe('Cilantro, for garnish');
  // Unchanged: the off switch is kept.
  const same = checkedRecipe(r, f, 'r1');
  expect(same.ingredients.map((i) => [i.raw, i.optional === true, i.off === true])).toEqual([
    ['1 lb beef', false, false], ['1 lime', false, false], ['Cilantro, for garnish', true, true],
  ]);
  // The lime moves to Optional, the cilantro back to the main list (on), and a new optional line arrives.
  const moved = checkedRecipe(r, { ...f, ingredients: '1 lb beef\nCilantro, for garnish', optional: '1 lime\nHot sauce' }, 'r1');
  expect(moved.ingredients.map((i) => [i.raw, i.optional === true, i.off === true])).toEqual([
    ['1 lb beef', false, false], ['Cilantro, for garnish', false, false], ['1 lime', true, false], ['Hot sauce', true, false],
  ]);
  // Steps are re-linked to the new order.
  expect(moved.steps[1]!.ingredientRefs).toEqual([1]);
});

test('the printed cookbook puts optional ones under their own heading', () => {
  const r = recipe('r1', 'Tacos', { ingredients: draft(['1 lb beef', 'Cilantro, for garnish', '1 lime']).ingredients });
  const html = Cookbook.html([r], { title: 'Book', photos: false } as never, new Date(0));
  const at = (s: string) => html.indexOf(s);
  expect(at('1 lime')).toBeLessThan(at('<h4>Optional</h4>'));
  expect(at('<h4>Optional</h4>')).toBeLessThan(at('Cilantro, for garnish'));
});
