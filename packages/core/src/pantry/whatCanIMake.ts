// Port of coquina_flutter lib/domain/pantry/what_can_i_make.dart. Todd's feedback (1.0.4): "show the recipes you can
// make with what's in the pantry", and the ones a thing or two short, saying what. Same matching as PantryLogic.canMake
// (a pantry mark per ingredient), so the count on the card and the "Ready to cook" list always agree.
import { kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import { OptionalIngredients } from '../model/optionalIngredients';
import type { PantryItem, Recipe } from '../model/models';
import { MarkingPantryIndex } from './logic';

/** One recipe measured against the pantry. */
export interface PantryMatch {
  readonly recipe: Recipe;
  /** Ingredient names the pantry does not have (or has run out of), in recipe order, each once. */
  readonly missing: readonly string[];
  /** Ingredient names the pantry has, but low. */
  readonly low: readonly string[];
}

export const pantryMatchReady = (m: PantryMatch): boolean => m.missing.length === 0;

function match(r: Recipe, index: MarkingPantryIndex, maxMissing: number): PantryMatch | null {
  let real = 0;
  const missing: string[] = [];
  const low: string[] = [];
  const seen = new Set<string>();
  for (const ing of r.ingredients) {
    const name = kotlinTrim(ing.name);
    if (name === '') continue;
    if (OptionalIngredients.isOptional(ing)) continue; // never "missing" (2026-12-07)
    real++;
    const mark = index.mark(ing.name);
    if (mark !== 'NEED' && mark !== 'LOW') continue;
    const key = kotlinLowercase(name);
    if (seen.has(key)) continue;
    seen.add(key);
    if (mark === 'LOW') low.push(name);
    else {
      missing.push(name);
      if (missing.length > maxMissing) return null;
    }
  }
  return real === 0 ? null : { recipe: r, missing, low };
}

export const WhatCanIMake = {
  /** How many missing things still count as "almost". */
  almostMissing: 2,

  /** Every recipe the pantry covers with at most maxMissing things short: ready ones first (fewest low first), then by
   * how many are missing, then by title. A recipe with no real ingredient is never listed. keepGoing runs once per
   * recipe and may throw to cancel. */
  of(recipes: readonly Recipe[], pantry: readonly PantryItem[], maxMissing = 2, keepGoing: () => void = () => {}): PantryMatch[] {
    if (pantry.length === 0) return [];
    const index = new MarkingPantryIndex(pantry);
    const out: PantryMatch[] = [];
    for (const r of recipes) {
      keepGoing();
      const m = match(r, index, maxMissing);
      if (m !== null) out.push(m);
    }
    const title = (m: PantryMatch): string => kotlinLowercase(m.recipe.title);
    return out.sort((a, b) => a.missing.length - b.missing.length || a.low.length - b.low.length || (title(a) < title(b) ? -1 : title(a) > title(b) ? 1 : 0));
  },
};
