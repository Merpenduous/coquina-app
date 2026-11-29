// Twin of coquina_flutter test/domain/model/course_serialization_test.dart (Kotlin CourseSerializationTest.kt, 4 tests):
// Recipe.courses through JSON, the shape the database (RecipeEntity.json) and sync field maps both use.
import { expect, test } from 'vitest';
import { kotlinJsonEncode } from '../../src/kotlin/json';
import { COURSE_LABELS, COURSES, CourseLogic, recipe, recipeEquals, recipeFromJson, recipeToJson, type Recipe } from '../../src/model/models';

// Same settings as core's RecipeJson (Room): ignoreUnknownKeys, encodeDefaults = false ...
const roomEncode = (r: Recipe): string => kotlinJsonEncode(recipeToJson(r));
const roomDecode = (text: string): Recipe => recipeFromJson(JSON.parse(text));
// ... and SyncMappers' full field maps: encodeDefaults = true.
const full = (r: Recipe): Record<string, unknown> => recipeToJson(r, true) as Record<string, unknown>;

test('roundTripKeepsSeveralCourses', () => {
  const r = recipe('r1', 'Frittata', { courses: ['BREAKFAST', 'LUNCH'] });
  expect(recipeEquals(roomDecode(roomEncode(r)), r)).toBe(true);
  expect(full(r)['courses']).toEqual(['BREAKFAST', 'LUNCH']);
});

test('oldJsonWithoutCoursesDecodesToEmpty', () => {
  const r = roomDecode('{"id":"r1","title":"Soup","tags":["Soups"],"favorite":true,"updatedAt":5}');
  expect(r.courses).toEqual([]);
  expect(r.tags).toEqual(['Soups']);
  expect(r.favorite).toBe(true);
  // Room JSON leaves the default out; the sync field map says it explicitly (empty array).
  expect(roomEncode(r).includes('courses')).toBe(false);
  expect('courses' in full(r)).toBe(true);
  expect(full(r)['courses']).toEqual([]);
});

test('unknownNamesAreDroppedAndOrderNormalized', () => {
  const json = '{"id":"r1","title":"x","courses":["SNACKS","dessert","breakfast","SNACKS","BRUNCH"]}';
  expect(roomDecode(json).courses).toEqual(['BREAKFAST', 'SNACKS']);
  const written = roomEncode(recipe('r', 'x', { courses: ['DINNER', 'LUNCH', 'DINNER'] }));
  expect(written).toContain('"courses":["LUNCH","DINNER"]');
});

test('normalizeAndFromName', () => {
  expect(CourseLogic.normalize(new Set(['SNACKS', 'LUNCH'] as const))).toEqual(['LUNCH', 'SNACKS']);
  expect(CourseLogic.fromName(' dinner ')).toBe('DINNER');
  expect(CourseLogic.fromName('Main dish')).toBeNull();
  expect(COURSES.map((c) => COURSE_LABELS[c])).toEqual(['Breakfast', 'Lunch', 'Dinner', 'Snacks']);
});
