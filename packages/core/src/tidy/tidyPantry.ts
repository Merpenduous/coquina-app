// Tidy up's pantry (Todd 2026-12-02: "make the app's Tidy up include the full pantry clean-up"). Tidy up > Tidy pantry
// used to merge the same item listed twice and nothing else (tidy/pantryTidy.ts); it now opens Clean up pantry, the
// same planner (pantry/pantryCleanUp.ts planPantryCleanUp: brands out of names, sizes to Size, the right shelf, the
// same thing listed twice combined as containers) and preview as Pantry > Clean up pantry, as on the website. Tidy
// everything ends with the same preview for the pantry on screen (Me or Family) when it has anything to change: free,
// no advanced feature uses, with its own Undo (the recipes' "Undo all of it" never touches the pantry).
//
// Writes go the Pantry tab's way: your own pantry through Tidy (one batch: Undo, and Tidy up > Recent changes), the
// family's through its own upsert / delete with its own Undo.
import type { DataContainer } from '../data/dataContainer';
import type { PantryRepository } from '../data/repositories';
import type { UndoResult } from '../data/tidyRepository';
import type { PantryItem } from '../model/models';
import type { PantrySide } from '../pantry/familyPantry';
import { applyPantryCleanUp, planPantryCleanUp, undoPantryCleanUp, type PantryCleanUpPlan, type PantryCleanUpResult } from '../pantry/pantryCleanUp';
import { EverythingPlans, EverythingStates, type EverythingState } from './tidyEverything';

/** Clean up pantry, applied: what was written, the Tidy batch (your own pantry only; null on the family's), and Undo. */
export interface PantryCleanUpApplied extends PantryCleanUpResult {
  readonly side: PantrySide;
  /** Your own pantry's Tidy batch (Undo here, or Tidy up > Recent changes); null for the family's or nothing written. */
  readonly batchId: string | null;
  /** Puts back every row still as the clean-up left it (a row changed since is left alone). */
  undo(): UndoResult;
}

/** The pantry Tidy up works on: the one the Pantry tab shows (Me, or Family while the family's pantry syncs). */
export function shownPantry(data: DataContainer): { readonly side: PantrySide; readonly pantry: PantryRepository } {
  const side = data.pantryPlaces.place.value.side;
  return { side, pantry: data.pantryPlaces.pantryFor(side) };
}

/**
 * Applies the ticked changes of a Clean up pantry preview to [side]'s pantry, exactly as Pantry > Clean up pantry does.
 * Stale (a row changed since the preview): nothing is written; show the preview again.
 */
export function applyPantryCleanUpOn(data: DataContainer, side: PantrySide, plan: PantryCleanUpPlan, off: ReadonlySet<string>): PantryCleanUpApplied {
  const pantry = data.pantryPlaces.pantryFor(side);
  if (pantry === data.pantry) {
    const r = data.tidy.cleanUpPantry(plan, off);
    const batchId = r.batchId;
    return { ...r, side, undo: () => (batchId === null ? { restored: 0, leftAlone: 0 } : data.tidy.undo(batchId)) };
  }
  const r = applyPantryCleanUp(pantry, plan, off);
  return {
    ...r,
    side,
    batchId: null,
    undo: () => {
      const restored = undoPantryCleanUp(pantry, r.changes);
      return { restored, leftAlone: r.changes.length - restored };
    },
  };
}

/**
 * Tidy everything's pantry step: Clean up pantry's plan for the pantry on screen when it has any change, else null (the
 * step is skipped without a word). [pantry] null = no pantry here (Tidy up on a family or group box).
 */
export function everythingPantryStep(pantry: readonly PantryItem[] | null): PantryCleanUpPlan | null {
  if (pantry === null) return null;
  const plan = planPantryCleanUp(pantry);
  return plan.edits.length + plan.merges.length === 0 ? null : plan;
}

/**
 * When Tidy everything's pantry step comes: once the recipe steps are over (applied, or nothing came back to apply), or
 * straight away when no recipe needs tidying. Never while recipes are being sent or a review is waiting.
 */
export function everythingPantryStepDue(s: EverythingState): boolean {
  if (s.busy) return false;
  if (s.stage === 'DONE') return true;
  if (s.stage === 'REVIEW') return !EverythingStates.hasRows(s);
  return s.stage === 'PICK' && s.loaded && EverythingPlans.recipes(s.plan) === 0;
}

/** Tidy everything's words for the pantry step. */
export const EverythingPantryWords = {
  heading: 'Pantry',
  /** The step's line, in the run summary and its card: "Pantry: 4 changes, free". */
  line: (n: number): string => `Pantry: ${n} change${n === 1 ? '' : 's'}, free`,
  note: 'Clean up pantry, the last step: brands out of names, sizes in Size, the right shelf, anything listed twice as one item. No advanced feature uses.',
  review: 'Review pantry changes',
  undo: 'Undo the pantry changes',
};
