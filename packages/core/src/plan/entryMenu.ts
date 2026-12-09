// The Plan tab's hold menu (Todd, 2026-12-02, "put all in"): a long press on a planned meal used to delete it at once.
// Now it opens a small menu: Open recipe (not for a meal planned by name only), Move to another day (the Add to a day
// picker, moving the entry), Remove (with "Removed Tuesday dinner · Undo" for a few seconds). The repository side is
// PlanRepository.remove / move / restore. The website has the same menu on a meal (long press, right-click, the menu
// key or Shift+F10).
//
// Todd (2026-12-08): a meal you made ("I made this" on its day, plan/madeMeals.ts) stays on its day: the menu offers
// Add to another day (the same meal planned again, the made one left where it is) in place of Move to another day.
// And any meal can have its leftovers planned: Leftovers on another day puts "Leftover <title>" (kind LEFTOVERS, the
// same recipe) on the day and meal picked, as Flutter's Plan did (PlanViewModel.addLeftovers).
import { MealSlots, type PlanEntry } from '../model/plan';
import type { MealSlot } from '../model/models';

export type PlanEntryAction = 'open' | 'move' | 'again' | 'leftovers' | 'remove';

/** What the day and meal picker does with the meal held: move it, plan it again, or plan its leftovers. */
export type PlanPickMode = 'move' | 'again' | 'leftovers';

export interface PlanEntryChoice {
  readonly action: PlanEntryAction;
  readonly label: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const PlanEntryMenu = {
  /** The menu's rows, in order. Open recipe only when the meal names a recipe. A made meal can't be moved: Add to
   * another day takes Move's place. */
  choices(entry: Pick<PlanEntry, 'recipeId'>, made = false): readonly PlanEntryChoice[] {
    return [
      ...(entry.recipeId !== null ? [{ action: 'open', label: 'Open recipe' } as const] : []),
      made ? { action: 'again', label: 'Add to another day' } : { action: 'move', label: 'Move to another day' },
      { action: 'leftovers', label: 'Leftovers on another day' },
      { action: 'remove', label: 'Remove' },
    ];
  },

  /** The menu's line under the title for a made meal; nothing for one that isn't. */
  madeNote: (entry: Pick<PlanEntry, 'epochDay'>, made: boolean): string | undefined =>
    made ? `You made this on ${PlanEntryMenu.weekday(entry.epochDay)}, so it stays on that day.` : undefined,

  /** "Leftover Chicken soup" (Flutter's words); a leftovers meal's leftovers keep its title. */
  leftoversTitle: (entry: Pick<PlanEntry, 'kind' | 'title'>): string => (entry.kind === 'LEFTOVERS' ? entry.title : `Leftover ${entry.title}`),

  /** The picker's title and its confirm button. */
  pickTitle: (mode: PlanPickMode): string => ({ move: 'Move to another day', again: 'Add to another day', leftovers: 'Leftovers on another day' })[mode],
  pickConfirm: (mode: PlanPickMode): string => (mode === 'move' ? 'Move' : 'Add'),

  /** "Added to Thursday lunch": the Undo line after Add to another day. */
  addedText: (day: number, slot: MealSlot): string => `Added to ${PlanEntryMenu.weekday(day)} ${MealSlots.label(slot).toLowerCase()}`,

  /** "Leftovers on Thursday lunch": the Undo line after Leftovers on another day. */
  leftoversText: (day: number, slot: MealSlot): string => `Leftovers on ${PlanEntryMenu.weekday(day)} ${MealSlots.label(slot).toLowerCase()}`,

  /** "Tuesday" for an epoch day (1970-01-01 was a Thursday). */
  weekday: (epochDay: number): string => WEEKDAYS[(((epochDay + 4) % 7) + 7) % 7]!,

  /** The meal's slot as shown (an entry with none is Dinner, as the Plan tab shows it). */
  slotOf: (entry: Pick<PlanEntry, 'course'>): MealSlot => entry.course ?? MealSlots.defaultSlot,

  /** "Removed Tuesday dinner": what the Undo line says after Remove. */
  removedText: (entry: Pick<PlanEntry, 'epochDay' | 'course'>): string =>
    `Removed ${PlanEntryMenu.weekday(entry.epochDay)} ${MealSlots.label(PlanEntryMenu.slotOf(entry)).toLowerCase()}`,

  /** "Moved to Thursday lunch": what the Undo line says after Move to another day. */
  movedText: (day: number, slot: MealSlot): string => `Moved to ${PlanEntryMenu.weekday(day)} ${MealSlots.label(slot).toLowerCase()}`,

  /**
   * Move to another day's picker (bug hunt 2026-12-03): it opens on the meal's own day and meal, selected and scrolled
   * into view, not on Today with the meal's day somewhere off to the right. The strip of days is Add to a day's (today
   * and the [pickDays] - 1 after), stretched to take in a meal planned before today or further ahead.
   */
  moveStart(entry: Pick<PlanEntry, 'epochDay' | 'course'>, today: number, pickDays: number): { readonly first: number; readonly count: number; readonly day: number; readonly slot: MealSlot } {
    const first = Math.min(today, entry.epochDay);
    const last = Math.max(today + pickDays - 1, entry.epochDay + 6);
    return { first, count: last - first + 1, day: entry.epochDay, slot: PlanEntryMenu.slotOf(entry) };
  },

  /** Where the picker opens. Move: on the meal's own day and meal (moveStart). Add to another day and Leftovers: the
   * meal's meal, on the day after it (today, for a meal before yesterday), in a strip from today stretched to a week
   * past that day. */
  pickStart(mode: PlanPickMode, entry: Pick<PlanEntry, 'epochDay' | 'course'>, today: number, pickDays: number): { readonly first: number; readonly count: number; readonly day: number; readonly slot: MealSlot } {
    if (mode === 'move') return PlanEntryMenu.moveStart(entry, today, pickDays);
    const day = Math.max(today, entry.epochDay + 1);
    const last = Math.max(today + pickDays - 1, day + 6);
    return { first: today, count: last - today + 1, day, slot: PlanEntryMenu.slotOf(entry) };
  },

  /** Can the picker's button go ahead: anywhere but the meal's own day and meal (moving there changes nothing; planning
   * it again or its leftovers there would put a second copy on the same meal). */
  pickOk: (entry: Pick<PlanEntry, 'epochDay' | 'course'>, day: number, slot: MealSlot): boolean =>
    !(day === entry.epochDay && slot === PlanEntryMenu.slotOf(entry)),

  /** The hold menu's title: "Tuesday dinner: Chicken soup". */
  title: (entry: Pick<PlanEntry, 'epochDay' | 'course' | 'title'>): string =>
    `${PlanEntryMenu.weekday(entry.epochDay)} ${MealSlots.label(PlanEntryMenu.slotOf(entry)).toLowerCase()}: ${entry.title}`,
} as const;
