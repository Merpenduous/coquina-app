// Optional ingredients (Todd, 2026-12-07): "recipes support optional ingredients that can be toggled on and off, and
// import separates optional items into that section automatically".
//
// Stored on the ingredient itself, inside the recipe's own `ingredients` (so it syncs, backs up, exports and copies
// exactly as the rest of the recipe does, and needs no new store or table): `optional: true` puts it in the recipe's
// Optional section, and `off: true` (only ever with optional) means "leave it out this time". Both keys are written
// only when true, so a recipe with no optional ingredients is byte for byte what it was, and an app or website that
// doesn't know them still reads the ingredient as an ordinary one.
//
// The array keeps its order: steps point at ingredients by index (Step.ingredientRefs). The Optional section is a way
// of SHOWING the list (main ones first, optional ones under their own heading), never a reorder of the stored list.
//
// What "off" changes: the grocery list a planned meal adds, the pantry drawn down by "I made this", and hands-free
// reading. What it doesn't: the recipe as printed or shared (optional ones print under "Optional"), or "what can I
// make" (an optional ingredient, on or off, never makes a recipe count as missing something).
import { kotlinTrim } from '../kotlin/strings';
import type { Ingredient } from './units';

/** Words that mark an ingredient line as optional. "to taste" and "for serving" are deliberately NOT here: salt to
 * taste and "tortillas, for serving" are part of the dish, and should stay on the grocery list. */
const LINE_RX = /\b(?:optional(?:ly)?|if desired|if you like|if you'd like|if using|if preferred|for garnish(?:ing)?|to garnish|garnish(?:es)?|for decorat(?:ion|ing))\b/i;
/** A section heading that means "everything below is optional" ("Optional", "Optional toppings", "To garnish"). */
const SECTION_RX = /\b(?:optional|garnish(?:es)?|for garnish(?:ing)?|to garnish)\b/i;

export interface IngredientRow {
  readonly ingredient: Ingredient;
  /** Its index in the recipe's stored list (what toggles and steps use). */
  readonly index: number;
}

export const OptionalIngredients = {
  /** The heading shown above the section. */
  heading: 'Optional',

  isOptional: (i: Ingredient): boolean => i.optional === true,

  /** False only for an optional ingredient switched off. Everything else is used. */
  isOn: (i: Ingredient): boolean => i.optional !== true || i.off !== true,

  /** The ingredients the cook is using this time (off ones left out). The result is NOT index-aligned with the stored
   * list: use it for the grocery list and pantry, never with step references. */
  used: (list: readonly Ingredient[]): Ingredient[] => list.filter(OptionalIngredients.isOn),

  /** True when the line or its section heading says it is optional. */
  looksOptional(i: Ingredient): boolean {
    if (i.section !== null && SECTION_RX.test(i.section)) return true;
    return LINE_RX.test(i.raw) || (i.note !== null && LINE_RX.test(i.note));
  },

  /** [i] marked optional or not. Leaving the section turns it back on (no hidden "off" on a main ingredient). */
  withOptional(i: Ingredient, optional: boolean): Ingredient {
    if (optional === (i.optional === true) && (optional || i.off === undefined)) return i; // nothing to change
    const { optional: _o, off: _x, ...rest } = i;
    void _o;
    void _x;
    return optional ? { ...rest, optional: true, ...(i.off === true ? { off: true } : {}) } : rest;
  },

  /** [i] switched on or off (only an optional one can be off). */
  withOn(i: Ingredient, on: boolean): Ingredient {
    if (i.optional !== true || on === (i.off !== true)) return i;
    const { off: _x, ...rest } = i;
    void _x;
    return on ? rest : { ...rest, off: true };
  },

  /** A re-read line ([next]) keeps the old line's Optional flags (Standardize, Clean up rewrite the words only). */
  keepFlags: (old: Ingredient, next: Ingredient): Ingredient =>
    old.optional === true ? { ...next, optional: true, ...(old.off === true ? { off: true } : {}) } : next,

  /** The list with ingredient [index] switched on or off. */
  setOn: (list: readonly Ingredient[], index: number, on: boolean): Ingredient[] =>
    list.map((i, k) => (k === index ? OptionalIngredients.withOn(i, on) : i)),

  /** An import's list with the lines that say they are optional moved to the Optional section (on). Lines already
   * marked either way are left as they are. */
  markFound: (list: readonly Ingredient[]): Ingredient[] =>
    list.map((i) => (i.optional === undefined && OptionalIngredients.looksOptional(i) ? { ...i, optional: true } : i)),

  /** [r] with markFound on its ingredients (same order, so its steps' links still hold). */
  markRecipe: <R extends { readonly ingredients: readonly Ingredient[] }>(r: R): R => {
    const ingredients = OptionalIngredients.markFound(r.ingredients);
    return ingredients.some((i, k) => i !== r.ingredients[k]) ? { ...r, ingredients } : r;
  },

  /** True when any ingredient is optional (the page shows the section). */
  any: (list: readonly Ingredient[]): boolean => list.some(OptionalIngredients.isOptional),

  /** The list as shown: main ingredients in order, then the optional ones, each with its stored index. */
  split(list: readonly Ingredient[]): { main: IngredientRow[]; optional: IngredientRow[] } {
    const main: IngredientRow[] = [];
    const optional: IngredientRow[] = [];
    list.forEach((ingredient, index) => (ingredient.optional === true ? optional : main).push({ ingredient, index }));
    return { main, optional };
  },

  /** Plain text lines for the share sheet and the printed cookbook: main lines, then "Optional" and its lines. */
  textLines(list: readonly Ingredient[], line: (i: Ingredient) => string = (i) => kotlinTrim(i.raw)): { main: string[]; optional: string[] } {
    const { main, optional } = OptionalIngredients.split(list);
    return { main: main.map((r) => line(r.ingredient)), optional: optional.map((r) => line(r.ingredient)) };
  },
};
