// Todd (2026-12-02): "if you have a meal planned close to breakfast lunch or dinner for the day - open the app to that
// recipe and wobble the cook mode ladle for start cooking". When Coquina opens (a cold start, or coming back to the front
// after MEALTIME_AWAY_MS away) during a meal's window, and today's plan for the place picked (Me or Family, the one place
// switcher) has a recipe in that meal, the app opens straight to it and wobbles the Cook mode ladle; a meal planned only
// by name opens the Plan on today instead. Once per meal window per day per device, never when a share, a link or a
// notification opened the app, never in the middle of something (a screen over the tabs, a sheet), and only while the
// Settings switch "Open to the meal I'm about to cook" is on (the default). The website does the same on load
// (coquina web/src/mealtime.js), per browser.
//
// This is the pure half, shared by the app and the website: the windows, the once-per-window key and the choice of
// what to open. Where the plan comes from, and the opening itself, are each side's.
import type { BoxRef } from '../library/importDestination';
import { Places } from '../library/places';
import type { MealSlot } from '../model/models';

/** A meal's window, in local minutes since midnight: [startMinute, endMinute). */
export interface MealWindow {
  readonly slot: Exclude<MealSlot, 'SNACK'>;
  readonly startMinute: number;
  readonly endMinute: number;
}

const at = (hour: number, minute = 0): number => hour * 60 + minute;

/** Breakfast 6:00-10:00, lunch 11:00-14:00, dinner 16:00-20:00, local time. Change them here (app and website). */
export const BREAKFAST_WINDOW: MealWindow = { slot: 'BREAKFAST', startMinute: at(6), endMinute: at(10) };
export const LUNCH_WINDOW: MealWindow = { slot: 'LUNCH', startMinute: at(11), endMinute: at(14) };
export const DINNER_WINDOW: MealWindow = { slot: 'DINNER', startMinute: at(16), endMinute: at(20) };
export const MEAL_WINDOWS: readonly MealWindow[] = [BREAKFAST_WINDOW, LUNCH_WINDOW, DINNER_WINDOW];

/** Coming back to the front counts as opening the app only after this long away (30 minutes). */
export const MEALTIME_AWAY_MS = 30 * 60 * 1000;

/** What opened the app: the person ('normal'), or a share, a link or a notification tap (then never). */
export type MealtimeLaunch = 'normal' | 'share' | 'link' | 'notification';

/** A plan entry as either side keeps it (the app's PlanEntry, the website's plan document). */
export interface MealtimeEntry {
  readonly epochDay: number;
  /** 'RECIPE' (or absent, on old website documents), 'NOTE' (a meal by name) or 'LEFTOVERS'. */
  readonly kind?: string | null;
  readonly recipeId?: string | null;
  readonly course?: string | null;
  readonly isDeleted?: boolean | null;
}

export interface MealtimeAsk<E extends MealtimeEntry> {
  /** Settings > "Open to the meal I'm about to cook" (default on). */
  readonly enabled: boolean;
  readonly launch: MealtimeLaunch;
  /** Something is under way: a screen over the tabs (a recipe, Cook mode, an import), a sheet, a prompt. */
  readonly midFlow: boolean;
  /** Null for a cold start; else how long the app was away (in the background) before coming back. */
  readonly awayMs: number | null;
  /** Today, local (java.time LocalDate.toEpochDay()). */
  readonly epochDay: number;
  /** Now, local minutes since midnight. */
  readonly minuteOfDay: number;
  /** The key remembered when it last opened something (Mealtime.key), or null. */
  readonly lastShown: string | null;
  /** The plan of the place picked, in its own order (any days: only today's are looked at). */
  readonly entries: readonly E[];
  /** The meal an entry is in, as the plan shows it. Default: its course, else Dinner. */
  readonly slotOf?: (e: E) => MealSlot;
  readonly windows?: readonly MealWindow[];
}

export type MealtimeSkip = 'off' | 'launch' | 'midFlow' | 'notAway' | 'noWindow' | 'shown' | 'nothingPlanned';

export type MealtimeOpen<E extends MealtimeEntry> =
  | { readonly kind: 'none'; readonly reason: MealtimeSkip }
  /** Open this recipe and invite Start cooking. [entry] is the first recipe of the meal, in plan order. */
  | { readonly kind: 'recipe'; readonly key: string; readonly slot: MealSlot; readonly recipeId: string; readonly entry: E }
  /** The meal is planned by name only: open the Plan on today. */
  | { readonly kind: 'plan'; readonly key: string; readonly slot: MealSlot; readonly epochDay: number };

const SLOT_WORD: Readonly<Record<MealSlot, string>> = { BREAKFAST: 'Breakfast', LUNCH: 'Lunch', DINNER: 'Dinner', SNACK: 'Snack' };
const SLOTS: readonly MealSlot[] = ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK'];

export const Mealtime = {
  /** The window [minuteOfDay] is in, or null. */
  windowAt(minuteOfDay: number, windows: readonly MealWindow[] = MEAL_WINDOWS): MealWindow | null {
    return windows.find((w) => minuteOfDay >= w.startMinute && minuteOfDay < w.endMinute) ?? null;
  },

  /** The once-per-window key: one meal of one day. */
  key: (epochDay: number, slot: MealSlot): string => `${epochDay}:${slot}`,

  /** Today (epoch day) and the minute of the day, in [date]'s local time. */
  localNow(date: Date): { epochDay: number; minuteOfDay: number } {
    return {
      epochDay: Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000),
      minuteOfDay: date.getHours() * 60 + date.getMinutes(),
    };
  },

  /** The meal an entry is in when nothing better is known: its course, else Dinner (what the Plan shows). */
  defaultSlotOf(e: MealtimeEntry): MealSlot {
    const c = typeof e.course === 'string' ? e.course.toUpperCase() : '';
    if (c === 'SNACKS') return 'SNACK';
    return SLOTS.find((s) => s === c) ?? 'DINNER';
  },

  /** A planned recipe: a recipe entry naming one. A meal by name (NOTE) or leftovers is not (nothing to cook). */
  isRecipe(e: MealtimeEntry): boolean {
    const kind = e.kind ?? 'RECIPE';
    return kind === 'RECIPE' && typeof e.recipeId === 'string' && e.recipeId.trim() !== '';
  },

  /** Which plan the place picked shows: the family's for Family while the family shares one, else the person's own. */
  planSide(chosen: BoxRef, familyShares: boolean): 'me' | 'family' {
    return Places.planSide(chosen) === 'family' && familyShares ? 'family' : 'me';
  },

  /** Whether to look at all (before reading the plan). */
  skip(a: Pick<MealtimeAsk<MealtimeEntry>, 'enabled' | 'launch' | 'midFlow' | 'awayMs'>): MealtimeSkip | null {
    if (!a.enabled) return 'off';
    if (a.launch !== 'normal') return 'launch';
    if (a.midFlow) return 'midFlow';
    if (a.awayMs !== null && !(a.awayMs >= MEALTIME_AWAY_MS)) return 'notAway';
    return null;
  },

  /** What to open now, if anything. The first planned recipe of the meal in plan order wins (the plan has no chooser
   * for several); a meal planned only by name opens the Plan on today. */
  decide<E extends MealtimeEntry>(a: MealtimeAsk<E>): MealtimeOpen<E> {
    const skipped = Mealtime.skip(a);
    if (skipped !== null) return { kind: 'none', reason: skipped };
    const w = Mealtime.windowAt(a.minuteOfDay, a.windows ?? MEAL_WINDOWS);
    if (w === null) return { kind: 'none', reason: 'noWindow' };
    const key = Mealtime.key(a.epochDay, w.slot);
    if (a.lastShown === key) return { kind: 'none', reason: 'shown' };
    const slotOf = a.slotOf ?? Mealtime.defaultSlotOf;
    const meal = a.entries.filter((e) => e.epochDay === a.epochDay && e.isDeleted !== true && slotOf(e) === w.slot);
    const recipe = meal.find(Mealtime.isRecipe);
    if (recipe !== undefined) return { kind: 'recipe', key, slot: w.slot, recipeId: recipe.recipeId!.trim(), entry: recipe };
    if (meal.length > 0) return { kind: 'plan', key, slot: w.slot, epochDay: a.epochDay };
    return { kind: 'none', reason: 'nothingPlanned' };
  },

  /** "Dinner" for DINNER. */
  mealWord: (slot: MealSlot): string => SLOT_WORD[slot],

  /** The Cook mode button's hint while it invites. */
  inviteHint: (slot: MealSlot): string => `${SLOT_WORD[slot]} is planned for now. Start cooking opens Cook mode.`,

  /** Said once by a screen reader when the recipe opens this way. */
  announcement: (slot: MealSlot, title: string): string => `${SLOT_WORD[slot]} on today's plan: ${title}. Start cooking is at the bottom right.`,

  /** The Settings switch. */
  SETTING_LABEL: "Open to the meal I'm about to cook",
  SETTING_NOTE: 'Around breakfast, lunch and dinner, Coquina opens on the recipe planned for that meal today, ready to start cooking.',
} as const;
