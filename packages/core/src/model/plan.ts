// Port of PlanEntry (coquina_flutter lib/domain/model/models.dart) and lib/domain/model/meal_slot.dart (Kotlin
// MealSlot.kt): the four meal slots of a plan day, plan entries, and the course rules of the meal plan (0.2.5).
//
// A slot is stored by name (Room column `plan.course`, Firestore field `course`): 'SNACK' here, singular, while the
// course is 'SNACKS'. An entry with no course (a 0.2.4 or older phone, or a name this version doesn't know) gets
// PlanCourses.defaultSlot when it is read. Not to be confused with the meal train's MealTrainSlot.
import { kotlinEqualsIgnoreCase, kotlinTrim } from '../kotlin/strings';
import { copyRecipe, CourseLogic, SerializationError, type Course, type MealSlot, type PlanKind, type Recipe } from './models';

export const MEAL_SLOTS: readonly MealSlot[] = ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK'];

const SLOT_COURSE: Readonly<Record<MealSlot, Course>> = { BREAKFAST: 'BREAKFAST', LUNCH: 'LUNCH', DINNER: 'DINNER', SNACK: 'SNACKS' };
const SLOT_LABEL: Readonly<Record<MealSlot, string>> = { BREAKFAST: 'Breakfast', LUNCH: 'Lunch', DINNER: 'Dinner', SNACK: 'Snack' };

export const MealSlots = {
  /** Kotlin `MealSlot.DEFAULT`: the slot used when nothing better is known. */
  defaultSlot: 'DINNER' as MealSlot,
  course: (s: MealSlot): Course => SLOT_COURSE[s],
  label: (s: MealSlot): string => SLOT_LABEL[s],
  index: (s: MealSlot): number => MEAL_SLOTS.indexOf(s),
  /** By slot or course name, ignoring case ("snack" and "Snacks" are both SNACK); null for anything else. */
  fromName(name: string | null): MealSlot | null {
    const n = kotlinTrim(name ?? '');
    if (n === '') return null;
    return MEAL_SLOTS.find((s) => kotlinEqualsIgnoreCase(s, n) || kotlinEqualsIgnoreCase(SLOT_COURSE[s], n)) ?? null;
  },
  fromCourse: (c: Course): MealSlot => MEAL_SLOTS.find((s) => SLOT_COURSE[s] === c)!,
  fromWire: (wire: string): MealSlot | null => ((MEAL_SLOTS as readonly string[]).includes(wire) ? (wire as MealSlot) : null),
};

export interface PlanEntry {
  readonly id: string;
  /** java.time LocalDate.toEpochDay(). */
  readonly epochDay: number;
  readonly kind: PlanKind;
  readonly title: string;
  readonly recipeId: string | null;
  /** Servings planned (scales the list). Null = the recipe's own. */
  readonly servings: number | null;
  readonly note: string | null;
  /** True when this meal is planned to make extra for a leftovers night. */
  readonly makesExtra: boolean;
  /** Null = not set: read it through PlanCourses.slotOf. Old phones ignore the field. */
  readonly course: MealSlot | null;
}

export const planEntry = (
  id: string,
  epochDay: number,
  kind: PlanKind,
  title: string,
  f: Partial<Omit<PlanEntry, 'id' | 'epochDay' | 'kind' | 'title'>> = {},
): PlanEntry => ({
  id, epochDay, kind, title,
  recipeId: f.recipeId ?? null,
  servings: f.servings ?? null,
  note: f.note ?? null,
  makesExtra: f.makesExtra ?? false,
  course: f.course ?? null,
});

const ktStr = (v: string | number | null): string => (v === null ? 'null' : String(v));

export const planEntryToString = (e: PlanEntry): string =>
  `PlanEntry(id=${e.id}, epochDay=${e.epochDay}, kind=${e.kind}, title=${e.title}, recipeId=${ktStr(e.recipeId)}, ` +
  `servings=${ktStr(e.servings)}, note=${ktStr(e.note)}, makesExtra=${e.makesExtra}, course=${ktStr(e.course)})`;

/** PlanEntry JSON (kotlinx; `course` is lenient: any unknown name or shape reads as null). */
export function planEntryFromJson(v: unknown): PlanEntry {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SerializationError('plan: expected an object');
  const j = v as Record<string, unknown>;
  const need = (k: string): unknown => {
    if (!(k in j)) throw new SerializationError(`Field '${k}' is required, but it was missing`);
    return j[k];
  };
  const str = (x: unknown, k: string): string => {
    if (typeof x !== 'string') throw new SerializationError(`${k}: expected a string`);
    return x;
  };
  const long = (x: unknown, k: string): number => {
    if (typeof x === 'number' && Number.isInteger(x)) return x;
    if (typeof x === 'string' && /^-?[0-9]+$/.test(x)) return Number(x);
    throw new SerializationError(`${k}: expected an integer`);
  };
  const kind = str(need('kind'), 'kind');
  if (kind !== 'RECIPE' && kind !== 'LEFTOVERS' && kind !== 'NOTE') throw new SerializationError(`kind: unknown name ${kind}`);
  const nul = <T>(k: string, f: (x: unknown, k: string) => T): T | null => (j[k] === undefined || j[k] === null ? null : f(j[k], k));
  const extra = j['makesExtra'];
  return planEntry(str(need('id'), 'id'), long(need('epochDay'), 'epochDay'), kind, str(need('title'), 'title'), {
    recipeId: nul('recipeId', str),
    servings: nul('servings', long),
    note: nul('note', str),
    makesExtra: extra === undefined ? false : extra === true || (typeof extra === 'string' && /^true$/i.test(extra)),
    course: typeof j['course'] === 'string' ? MealSlots.fromName(j['course']) : null,
  });
}

export function planEntryToJson(e: PlanEntry, encodeDefaults = false): Record<string, unknown> {
  const d = encodeDefaults;
  const out: Record<string, unknown> = { id: e.id, epochDay: e.epochDay, kind: e.kind, title: e.title };
  if (d || e.recipeId !== null) out['recipeId'] = e.recipeId;
  if (d || e.servings !== null) out['servings'] = e.servings;
  if (d || e.note !== null) out['note'] = e.note;
  if (d || e.makesExtra) out['makesExtra'] = e.makesExtra;
  if (d || e.course !== null) out['course'] = e.course;
  return out;
}

/** Meal plan course rules (0.2.5): the default slot for a recipe, and when to offer "Add Lunch to this recipe's courses?". */
export const PlanCourses = {
  /** The recipe's FIRST saved course when that is a slot (case-insensitive), otherwise Dinner. */
  defaultSlotOfNames: (courseNames: readonly string[]): MealSlot =>
    (courseNames.length === 0 ? null : MealSlots.fromName(courseNames[0]!)) ?? MealSlots.defaultSlot,
  defaultSlot: (r: Recipe | null): MealSlot => PlanCourses.defaultSlotOfNames(r?.courses ?? []),
  /** A stored entry's slot: its own when set, otherwise the default for its recipe. */
  slotOf: (e: PlanEntry, r: Recipe | null): MealSlot => e.course ?? PlanCourses.defaultSlot(r),
  /** True when the recipe is placed in a slot that is not among its saved courses. */
  isOutsideCourses: (r: Recipe, slot: MealSlot): boolean => !r.courses.includes(SLOT_COURSE[slot]),
  /** The recipe with the slot's course added (stored in Course order). */
  withCourse: (r: Recipe, slot: MealSlot): Recipe => copyRecipe(r, { courses: CourseLogic.normalize([...r.courses, SLOT_COURSE[slot]]) }),
};

/** Remembers "Not now" answers to the add-a-course offer for the life of the app process. */
export class CourseOfferMemory {
  private readonly declined = new Set<string>();

  decline(recipeId: string, slot: MealSlot): void {
    this.declined.add(`${slot}|${recipeId}`);
  }

  isDeclined(recipeId: string, slot: MealSlot): boolean {
    return this.declined.has(`${slot}|${recipeId}`);
  }

  /** Offer only when the slot is outside the recipe's courses and this session hasn't said "Not now" to it. A recipe
   * with no courses in its default slot (Dinner) is not offered. */
  shouldOffer(r: Recipe | null, slot: MealSlot): boolean {
    return r !== null && PlanCourses.isOutsideCourses(r, slot) && !this.isDeclined(r.id, slot) && !(r.courses.length === 0 && slot === MealSlots.defaultSlot);
  }
}
