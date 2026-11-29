// Twin of coquina_flutter test/domain/model/plan_courses_test.dart (the port of Kotlin PlanCoursesTest.kt).
import { expect, test } from 'vitest';
import { kotlinJsonEncode } from '../../src/kotlin/json';
import { copyRecipe, recipe as mkRecipe, type Course, type Recipe } from '../../src/model/models';
import { CourseOfferMemory, MEAL_SLOTS, MealSlots, PlanCourses, planEntry, planEntryFromJson, planEntryToJson, planEntryToString, type PlanEntry } from '../../src/model/plan';

// Json { ignoreUnknownKeys = true; encodeDefaults = true }
const encode = (e: PlanEntry): string => kotlinJsonEncode(planEntryToJson(e, true));
const decode = (text: string): PlanEntry => planEntryFromJson(JSON.parse(text));
const recipe = (courses: Course[]): Recipe => mkRecipe('r1', 'Soup', { courses });

test('slots_areInDayOrder', () => {
  expect(MEAL_SLOTS.map(MealSlots.label)).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Snack']);
});

test('defaultSlot_isTheFirstSavedCourse', () => {
  expect(PlanCourses.defaultSlot(recipe(['LUNCH', 'DINNER']))).toBe('LUNCH');
  expect(PlanCourses.defaultSlot(recipe(['BREAKFAST', 'LUNCH']))).toBe('BREAKFAST');
  expect(PlanCourses.defaultSlot(recipe(['SNACKS']))).toBe('SNACK');
});

test('defaultSlot_isDinner_withNoCoursesOrNoRecipe', () => {
  expect(PlanCourses.defaultSlot(recipe([]))).toBe('DINNER');
  expect(PlanCourses.defaultSlot(null)).toBe('DINNER');
});

test('defaultSlot_mapsNamesCaseInsensitively_andNonSlotsFirstMeanDinner', () => {
  expect(PlanCourses.defaultSlotOfNames(['lunch'])).toBe('LUNCH');
  expect(PlanCourses.defaultSlotOfNames(['snacks'])).toBe('SNACK');
  expect(PlanCourses.defaultSlotOfNames(['Snack'])).toBe('SNACK');
  expect(PlanCourses.defaultSlotOfNames([' BREAKFAST '])).toBe('BREAKFAST');
  expect(PlanCourses.defaultSlotOfNames(['Dessert', 'Lunch'])).toBe('DINNER');
  expect(PlanCourses.defaultSlotOfNames(['Side'])).toBe('DINNER');
  expect(PlanCourses.defaultSlotOfNames([])).toBe('DINNER');
});

test('slotOf_keepsAnEntrysOwnCourse_elseTheRecipeDefault', () => {
  const e = planEntry('p', 1, 'RECIPE', 'Soup', { recipeId: 'r1' });
  expect(PlanCourses.slotOf(e, recipe(['LUNCH']))).toBe('LUNCH');
  expect(PlanCourses.slotOf({ ...e, course: 'SNACK' }, recipe(['LUNCH']))).toBe('SNACK');
});

test('withCourse_addsTheSlotsCourse_keepingTheOthers', () => {
  expect(PlanCourses.withCourse(recipe(['DINNER', 'SNACKS']), 'LUNCH').courses).toEqual(['LUNCH', 'DINNER', 'SNACKS']);
  expect(PlanCourses.withCourse(recipe(['DINNER']), 'DINNER').courses).toEqual(['DINNER']);
});

test('offer_onlyOutsideTheCourses_andNotAfterNotNow', () => {
  const memory = new CourseOfferMemory();
  const soup = recipe(['DINNER']);
  expect(memory.shouldOffer(soup, 'DINNER')).toBe(false);
  expect(memory.shouldOffer(soup, 'LUNCH')).toBe(true);
  expect(memory.shouldOffer(null, 'LUNCH')).toBe(false);
  memory.decline('r1', 'LUNCH');
  expect(memory.shouldOffer(soup, 'LUNCH')).toBe(false);
  expect(memory.shouldOffer(soup, 'BREAKFAST')).toBe(true);
  expect(memory.shouldOffer(copyRecipe(soup, { id: 'r2' }), 'LUNCH')).toBe(true);
  expect(new CourseOfferMemory().shouldOffer(soup, 'LUNCH')).toBe(true);
});

test('offer_notForACourselessRecipeInItsDefaultDinnerSlot_butStillForAPickedSlot', () => {
  const memory = new CourseOfferMemory();
  expect(memory.shouldOffer(recipe([]), 'DINNER')).toBe(false);
  expect(memory.shouldOffer(recipe([]), 'LUNCH')).toBe(true);
});

test('planEntry_roundTripsItsCourse', () => {
  const e = planEntry('p', 20000, 'RECIPE', 'Soup', { recipeId: 'r1', course: 'SNACK' });
  const text = encode(e);
  expect(text).toContain('"course":"SNACK"');
  expect(decode(text)).toEqual(e);
  expect(planEntryToString(e)).toBe('PlanEntry(id=p, epochDay=20000, kind=RECIPE, title=Soup, recipeId=r1, servings=null, note=null, makesExtra=false, course=SNACK)');
});

test('planEntry_fromAnOldPhone_withoutCourse_readsAsNull', () => {
  const old = '{"id":"p","epochDay":20000,"kind":"RECIPE","title":"Soup","recipeId":"r1","servings":null,"note":null,"makesExtra":false}';
  const e = decode(old);
  expect(e.course).toBeNull();
  expect(PlanCourses.slotOf(e, recipe(['LUNCH']))).toBe('LUNCH');
});

test('planEntry_unknownOrBadCourse_readsAsNull_andUnknownKeysAreIgnored', () => {
  for (const v of ['"BRUNCH"', '42', 'null', '{"x":1}', '["LUNCH"]', 'true']) {
    expect(decode(`{"id":"p","epochDay":1,"kind":"NOTE","title":"Pizza","course":${v},"futureField":{"a":1}}`).course, v).toBeNull();
  }
  expect(decode('{"id":"p","epochDay":1,"kind":"NOTE","title":"Pizza","course":"lunch"}').course).toBe('LUNCH');
});
