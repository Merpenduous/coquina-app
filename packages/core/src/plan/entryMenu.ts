// The Plan tab's hold menu (Todd, 2026-12-02, "put all in"): a long press on a planned meal used to delete it at once.
// Now it opens a small menu: Open recipe (not for a meal planned by name only), Move to another day (the Add to a day
// picker, moving the entry), Remove (with "Removed Tuesday dinner · Undo" for a few seconds). The repository side is
// PlanRepository.remove / move / restore. The website has the same menu on a meal (long press, right-click, the menu
// key or Shift+F10).
import { MealSlots, type PlanEntry } from '../model/plan';
import type { MealSlot } from '../model/models';

export type PlanEntryAction = 'open' | 'move' | 'remove';

export interface PlanEntryChoice {
  readonly action: PlanEntryAction;
  readonly label: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const PlanEntryMenu = {
  /** The menu's rows, in order. Open recipe only when the meal names a recipe. */
  choices(entry: Pick<PlanEntry, 'recipeId'>): readonly PlanEntryChoice[] {
    return [
      ...(entry.recipeId !== null ? [{ action: 'open', label: 'Open recipe' } as const] : []),
      { action: 'move', label: 'Move to another day' },
      { action: 'remove', label: 'Remove' },
    ];
  },

  /** "Tuesday" for an epoch day (1970-01-01 was a Thursday). */
  weekday: (epochDay: number): string => WEEKDAYS[(((epochDay + 4) % 7) + 7) % 7]!,

  /** The meal's slot as shown (an entry with none is Dinner, as the Plan tab shows it). */
  slotOf: (entry: Pick<PlanEntry, 'course'>): MealSlot => entry.course ?? MealSlots.defaultSlot,

  /** "Removed Tuesday dinner": what the Undo line says after Remove. */
  removedText: (entry: Pick<PlanEntry, 'epochDay' | 'course'>): string =>
    `Removed ${PlanEntryMenu.weekday(entry.epochDay)} ${MealSlots.label(PlanEntryMenu.slotOf(entry)).toLowerCase()}`,

  /** "Moved to Thursday lunch": what the Undo line says after Move to another day. */
  movedText: (day: number, slot: MealSlot): string => `Moved to ${PlanEntryMenu.weekday(day)} ${MealSlots.label(slot).toLowerCase()}`,

  /** The hold menu's title: "Tuesday dinner: Chicken soup". */
  title: (entry: Pick<PlanEntry, 'epochDay' | 'course' | 'title'>): string =>
    `${PlanEntryMenu.weekday(entry.epochDay)} ${MealSlots.label(PlanEntryMenu.slotOf(entry)).toLowerCase()}: ${entry.title}`,
} as const;
