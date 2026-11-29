// Port of coquina_flutter lib/domain/mealtrain/meal_train.dart (Kotlin MealTrain.kt): the Meal Train coordinator,
// where neighbours sign up to bring a household meals on chosen days.
//
// Every day that needs a meal has a MealTrainSlot (created with the train, unclaimed); a slot is claimed when it
// carries a Claim. Private details (address, drop-off window and notes) live on MealTrain here but are synced to a
// separate private document, shown only to the organiser and to members who claimed a day (canSeePrivateDetails
// mirrors the Firestore rule). Kotlin's `mealtrain.MealSlot` is MealTrainSlot here, but its toString still prints
// `MealSlot(...)`.
import { GroceryMerger } from '../grocery/merger';
import { JavaRegex, kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinSplit, kotlinTrim, substringBefore } from '../kotlin/strings';
import { DayOfWeek, LocalDate, LocalTime, ZonedDateTime, type ZoneId } from '../kotlin/time';

/** What a volunteer brings: a home-cooked meal, or takeout / a gift card (only when the train allows it). */
export type ClaimKind = 'MEAL' | 'TAKEOUT';

export interface Claim {
  readonly volunteerUid: string;
  readonly volunteerName: string;
  /** "Beef lasagna", or for takeout "Gift card" / "Pizza from Tony's". */
  readonly dishTitle: string;
  readonly kind: ClaimKind;
  /** Coquina recipe the dish came from, if picked from the library. */
  readonly recipeId: string | null;
  readonly note: string | null;
}

export const claim = (
  volunteerUid: string,
  volunteerName: string,
  dishTitle: string,
  f: { kind?: ClaimKind; recipeId?: string | null; note?: string | null } = {},
): Claim => ({ volunteerUid, volunteerName, dishTitle, kind: f.kind ?? 'MEAL', recipeId: f.recipeId ?? null, note: f.note ?? null });

const ktStr = (v: string | null): string => (v === null ? 'null' : v);
const ktInt = (v: number | null): string => (v === null ? 'null' : String(v));

export const claimToString = (c: Claim | null): string =>
  c === null
    ? 'null'
    : `Claim(volunteerUid=${c.volunteerUid}, volunteerName=${c.volunteerName}, dishTitle=${c.dishTitle}, ` +
      `kind=${c.kind}, recipeId=${ktStr(c.recipeId)}, note=${ktStr(c.note)})`;

/** Kotlin `mealtrain.MealSlot`: one day of a train, open until it carries a claim. */
export interface MealTrainSlot {
  readonly id: string;
  readonly trainId: string;
  readonly day: LocalDate;
  readonly claim: Claim | null;
  readonly updatedAt: number;
}

export const mealTrainSlot = (id: string, trainId: string, day: LocalDate, f: { claim?: Claim | null; updatedAt?: number } = {}): MealTrainSlot => ({
  id, trainId, day, claim: f.claim ?? null, updatedAt: f.updatedAt ?? 0,
});

export const slotIsOpen = (s: MealTrainSlot): boolean => s.claim === null;

/** Kotlin's text, so the class name is `MealSlot`. */
export const mealTrainSlotToString = (s: MealTrainSlot): string =>
  `MealSlot(id=${s.id}, trainId=${s.trainId}, day=${s.day}, claim=${claimToString(s.claim)}, updatedAt=${s.updatedAt})`;

/** Kotlin `MealTrain.ALL_DAYS`. */
export const ALL_DAYS = 0x7f;

export interface MealTrain {
  readonly id: string;
  readonly groupId: string;
  readonly organizerUid: string;
  readonly recipientName: string;
  readonly start: LocalDate;
  readonly end: LocalDate;
  /** Weekdays that need meals (fallback when no slots are known yet). Bit 0 = Monday ... bit 6 = Sunday. */
  readonly daysNeededMask: number;
  /** Volunteers may bring takeout or a gift card instead of cooking. */
  readonly takeoutOk: boolean;
  readonly householdSize: number | null;
  /** Allergies and dislikes. Shared with the group (people need it to cook). */
  readonly allergies: string | null;
  // ---- private (organiser + claimers only) ----
  readonly address: string | null;
  readonly dropoffWindow: string | null;
  readonly dropoffNotes: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const mealTrain = (
  id: string,
  groupId: string,
  organizerUid: string,
  recipientName: string,
  start: LocalDate,
  end: LocalDate,
  f: Partial<Omit<MealTrain, 'id' | 'groupId' | 'organizerUid' | 'recipientName' | 'start' | 'end'>> = {},
): MealTrain => ({
  id, groupId, organizerUid, recipientName, start, end,
  daysNeededMask: f.daysNeededMask ?? ALL_DAYS,
  takeoutOk: f.takeoutOk ?? false,
  householdSize: f.householdSize ?? null,
  allergies: f.allergies ?? null,
  address: f.address ?? null,
  dropoffWindow: f.dropoffWindow ?? null,
  dropoffNotes: f.dropoffNotes ?? null,
  createdAt: f.createdAt ?? 0,
  updatedAt: f.updatedAt ?? 0,
});

export const mealTrainToString = (t: MealTrain): string =>
  `MealTrain(id=${t.id}, groupId=${t.groupId}, organizerUid=${t.organizerUid}, recipientName=${t.recipientName}, ` +
  `start=${t.start}, end=${t.end}, daysNeededMask=${t.daysNeededMask}, takeoutOk=${t.takeoutOk}, ` +
  `householdSize=${ktInt(t.householdSize)}, allergies=${ktStr(t.allergies)}, address=${ktStr(t.address)}, ` +
  `dropoffWindow=${ktStr(t.dropoffWindow)}, dropoffNotes=${ktStr(t.dropoffNotes)}, createdAt=${t.createdAt}, updatedAt=${t.updatedAt})`;

/** Kotlin `sealed interface ClaimResult`. */
export type ClaimResult =
  | { readonly kind: 'Claimed'; readonly slot: MealTrainSlot }
  | { readonly kind: 'OutsideRange' }
  | { readonly kind: 'NotNeeded' }
  | { readonly kind: 'PastDay' }
  | { readonly kind: 'AlreadyClaimed'; readonly by: string }
  | { readonly kind: 'TakeoutNotAllowed' }
  | { readonly kind: 'MissingDish' }
  /** The day has no slot yet; only the organiser creates slots. */
  | { readonly kind: 'NoSlot' };

export function claimResultToString(r: ClaimResult): string {
  switch (r.kind) {
    case 'Claimed':
      return `Claimed(slot=${mealTrainSlotToString(r.slot)})`;
    case 'AlreadyClaimed':
      return `AlreadyClaimed(by=${r.by})`;
    default:
      return r.kind;
  }
}

/** "Lasagna already on Tue": the clashing day and the dish title as the other volunteer wrote it. */
export interface DuplicateWarning {
  readonly day: LocalDate;
  readonly title: string;
}
export const duplicateWarningMessage = (w: DuplicateWarning): string => `${w.title} already on ${MealTrainLogic.shortDay(w.day)}`;
export const duplicateWarningToString = (w: DuplicateWarning): string => `DuplicateWarning(day=${w.day}, title=${w.title})`;

/** Kotlin `MealReminder.Kind`; the app's notification names use it: `mealtrain-<slotId>-<wire>`. */
export type MealReminderKind = 'DAY_BEFORE' | 'MORNING_OF';

/** A reminder notification for a volunteer's claim. */
export interface MealReminder {
  readonly kind: MealReminderKind;
  readonly at: ZonedDateTime;
}
export const reminderEpochMillis = (r: MealReminder): number => r.at.toEpochMilli();
export const mealReminderToString = (r: MealReminder): string => `MealReminder(kind=${r.kind}, at=${r.at})`;

const TAKEOUT_LABEL = 'Takeout or gift card';
const FILLER = new Set([
  'homemade', 'home', 'made', 'easy', 'simple', 'classic', 'best', 'my', 'mom', "mom's", 'moms', 'grandma',
  "grandma's", 'famous', 'quick', 'healthy', 'with', 'and', 'style', 'dinner', 'meal', 'the', 'a', 'an',
]);
const SPACES = new RegExp(`${JavaRegex.whitespace}+`);
const SEP = `[${JavaRegex.whitespaceChars}.-]`;
const PHONE = new RegExp(`(?<!\\d)(\\+?1${SEP}?)?\\(?\\d{3}\\)?${SEP}?\\d{3}${SEP}?\\d{4}(?!\\d)`, 'g');

const dayKey = (d: LocalDate): number => d.toEpochDay();

function firstName(name: string): string {
  const first = substringBefore(kotlinTrim(name), ' ');
  return first === '' ? 'Someone' : first;
}

function what(c: Claim | null): string {
  if (c === null) return 'still open';
  if (c.kind === 'TAKEOUT') return `${firstName(c.volunteerName)}: ${c.dishTitle}`;
  const n = firstName(c.volunteerName);
  return kotlinEqualsIgnoreCase(n, 'You') ? `You're bringing ${c.dishTitle}` : `${n} is bringing ${c.dishTitle}`;
}

export const MealTrainLogic = {
  /** Kotlin DAY_BEFORE_TIME: 6 pm the evening before. */
  dayBeforeTime: LocalTime.of(18, 0),
  /** Kotlin MORNING_OF_TIME: 8 am on the day. */
  morningOfTime: LocalTime.of(8, 0),
  takeoutLabel: TAKEOUT_LABEL,

  maskBit: (day: DayOfWeek): number => 1 << (day.value - 1),

  /** Weekday mask covering days (what the train row stores alongside the explicit slots). */
  maskOf: (days: Iterable<LocalDate>): number => {
    let acc = 0;
    for (const d of days) acc |= MealTrainLogic.maskBit(d.dayOfWeek);
    return acc;
  },

  inRange: (t: MealTrain, day: LocalDate): boolean => !day.isBefore(t.start) && !day.isAfter(t.end),

  datesInRange(t: MealTrain): LocalDate[] {
    if (t.end.isBefore(t.start)) return [];
    const out: LocalDate[] = [];
    for (let d = t.start; !d.isAfter(t.end); d = d.plusDays(1)) out.push(d);
    return out;
  },

  /** Days that need a meal: the slot days inside the range; if no slots are known yet, every day in range on a
   * weekday from daysNeededMask. */
  neededDays(t: MealTrain, slots: readonly MealTrainSlot[]): LocalDate[] {
    const own = slots.filter((s) => s.trainId === t.id);
    if (own.length > 0) {
      const days = new Map<number, LocalDate>();
      for (const s of own) if (MealTrainLogic.inRange(t, s.day) && !days.has(dayKey(s.day))) days.set(dayKey(s.day), s.day);
      return [...days.values()].sort((a, b) => a.compareTo(b));
    }
    return MealTrainLogic.datesInRange(t).filter((d) => (t.daysNeededMask & MealTrainLogic.maskBit(d.dayOfWeek)) !== 0);
  },

  /** Needed days nobody has claimed, in date order. */
  openDays(t: MealTrain, slots: readonly MealTrainSlot[]): LocalDate[] {
    const claimed = new Set(slots.filter((s) => s.trainId === t.id && s.claim !== null).map((s) => dayKey(s.day)));
    return MealTrainLogic.neededDays(t, slots).filter((d) => !claimed.has(dayKey(d)));
  },

  /** Open days from today on (what "Nudge the group" lists). */
  upcomingOpenDays: (t: MealTrain, slots: readonly MealTrainSlot[], today: LocalDate): LocalDate[] =>
    MealTrainLogic.openDays(t, slots).filter((d) => !d.isBefore(today)),

  /** Claim day for volunteer. On success returns the existing slot for that day with the claim on it. With today
   * given, a day before it is PastDay (checked after the range). */
  claim(t: MealTrain, slots: readonly MealTrainSlot[], day: LocalDate, volunteer: Claim, now = 0, today: LocalDate | null = null): ClaimResult {
    if (!MealTrainLogic.inRange(t, day)) return { kind: 'OutsideRange' };
    if (today !== null && day.isBefore(today)) return { kind: 'PastDay' };
    if (!MealTrainLogic.neededDays(t, slots).some((d) => d.equals(day))) return { kind: 'NotNeeded' };
    const existing = slots.find((s) => s.trainId === t.id && s.day.equals(day));
    if (existing === undefined) return { kind: 'NoSlot' };
    if (existing.claim !== null) return { kind: 'AlreadyClaimed', by: existing.claim.volunteerName };
    if (volunteer.kind === 'TAKEOUT' && !t.takeoutOk) return { kind: 'TakeoutNotAllowed' };
    const dish = kotlinTrim(volunteer.dishTitle);
    let finalDish: string;
    if (dish !== '') finalDish = dish;
    else if (volunteer.kind === 'TAKEOUT') finalDish = TAKEOUT_LABEL;
    else return { kind: 'MissingDish' };
    const name = kotlinTrim(volunteer.volunteerName);
    const c: Claim = { ...volunteer, dishTitle: finalDish, volunteerName: name === '' ? 'A neighbour' : name };
    return { kind: 'Claimed', slot: { ...existing, claim: c, updatedAt: now } };
  },

  /** Release a claim. Only the volunteer or the organiser may do it. */
  canUnclaim: (t: MealTrain, slot: MealTrainSlot, uid: string): boolean =>
    slot.claim !== null && (slot.claim.volunteerUid === uid || t.organizerUid === uid),

  /** Dish key: grocery-style normalisation ("Beef Lasagnas" -> "beef lasagna") minus recipe-name filler words, in
   * first-occurrence order. */
  dishKey(title: string): Set<string> {
    const words = kotlinSplit(kotlinLowercase(title).replaceAll("'s", ''), SPACES).filter((w) => !kotlinIsBlank(w) && !FILLER.has(w));
    if (words.length === 0) return new Set();
    return new Set(GroceryMerger.keyOf(words.join(' ')).split(' ').filter((w) => !kotlinIsBlank(w) && !FILLER.has(w)));
  },

  /** Claimed home-cooked dishes that look like dishTitle: the same dish key, or one key wholly inside the other.
   * Takeout claims never clash. ignoreDay skips the slot being edited. */
  duplicateWarnings(slots: readonly MealTrainSlot[], dishTitle: string, ignoreDay: LocalDate | null = null): DuplicateWarning[] {
    const key = MealTrainLogic.dishKey(dishTitle);
    if (key.size === 0) return [];
    const containsAll = (a: Set<string>, b: Set<string>): boolean => [...b].every((x) => a.has(x));
    const hits: DuplicateWarning[] = [];
    for (const s of slots) {
      if (ignoreDay !== null && s.day.equals(ignoreDay)) continue;
      const c = s.claim;
      if (c === null || c.kind !== 'MEAL') continue;
      const ok = MealTrainLogic.dishKey(c.dishTitle);
      if (ok.size > 0 && (containsAll(ok, key) || containsAll(key, ok))) hits.push({ day: s.day, title: c.dishTitle });
    }
    return hits.sort((a, b) => a.day.compareTo(b.day)); // stable, like Kotlin sortedBy
  },

  /** Organiser, or a member who claimed a day: may see address / drop-off window / drop-off notes. */
  canSeePrivateDetails(t: MealTrain, slots: readonly MealTrainSlot[], uid: string | null): boolean {
    if (uid === null || kotlinIsBlank(uid)) return false;
    if (t.organizerUid === uid) return true;
    return slots.some((s) => s.trainId === t.id && s.claim?.volunteerUid === uid);
  },

  /** The train with the private fields blanked unless uid may see them. */
  visibleTo: (t: MealTrain, slots: readonly MealTrainSlot[], uid: string | null): MealTrain =>
    MealTrainLogic.canSeePrivateDetails(t, slots, uid) ? t : { ...t, address: null, dropoffWindow: null, dropoffNotes: null },

  /** Text for the recipient's family: who brings what, when. Never includes the private details or anything that
   * looks like a phone number. */
  recipientSummary(t: MealTrain, slots: readonly MealTrainSlot[]): string {
    const byDay = new Map<number, MealTrainSlot>(); // associateBy: the last slot for a day wins
    for (const s of slots) if (s.trainId === t.id) byDay.set(dayKey(s.day), s);
    const lines = MealTrainLogic.neededDays(t, slots).map((day) => `${MealTrainLogic.longDay(day)}: ${what(byDay.get(dayKey(day))?.claim ?? null)}`);
    let body = `Meals for ${t.recipientName}\n${MealTrainLogic.longDay(t.start)} to ${MealTrainLogic.longDay(t.end)}\n\n`;
    if (lines.length === 0) body += 'No meal days picked yet.\n';
    else for (const line of lines) body += `${line}\n`;
    body += '\nSent with love from your friends, via Coquina.';
    return MealTrainLogic.stripPhoneNumbers(body);
  },

  /** "Nudge the group" text: the open days, plus allergies so people can plan. No private details. */
  nudgeText(t: MealTrain, slots: readonly MealTrainSlot[], today: LocalDate): string {
    const open = MealTrainLogic.upcomingOpenDays(t, slots, today);
    let b = `Meal train for ${t.recipientName}: `;
    if (open.length === 0) b += 'every day is covered. Thank you!';
    else {
      b += 'we still need meals on\n';
      for (const d of open) b += `- ${MealTrainLogic.longDay(d)}\n`;
      if (t.householdSize !== null) b += `Cooking for ${t.householdSize}.\n`;
      if (t.allergies !== null && !kotlinIsBlank(t.allergies)) b += `Allergies / dislikes: ${t.allergies}\n`;
      b += 'Open Coquina > Groups > Meal trains to sign up.';
    }
    return MealTrainLogic.stripPhoneNumbers(b);
  },

  /** Reminder times for a claimed slot: the evening before (6 pm) and the morning of (8 am), in zone. */
  reminderTimes(slot: MealTrainSlot, zone: ZoneId): MealReminder[] {
    if (slot.claim === null) return [];
    return [
      { kind: 'DAY_BEFORE', at: ZonedDateTime.of(slot.day.minusDays(1), MealTrainLogic.dayBeforeTime, zone) },
      { kind: 'MORNING_OF', at: ZonedDateTime.of(slot.day, MealTrainLogic.morningOfTime, zone) },
    ];
  },

  /** Only reminders still in the future. */
  upcomingReminders: (slot: MealTrainSlot, zone: ZoneId, nowMillis: number): MealReminder[] =>
    MealTrainLogic.reminderTimes(slot, zone).filter((r) => reminderEpochMillis(r) > nowMillis),

  /** Free-text fields (dish names, notes) could carry a phone number; the shared texts never do. */
  stripPhoneNumbers: (text: string): string => text.replace(PHONE, '[number removed]'),

  /** getDisplayName(TextStyle.SHORT, Locale.US): "Tue". */
  shortDay: (day: LocalDate): string => day.dayOfWeek.shortName,

  /** "Tue Mar 4" */
  longDay: (day: LocalDate): string => `${MealTrainLogic.shortDay(day)} ${day.monthShortName} ${day.dayOfMonth}`,
};
