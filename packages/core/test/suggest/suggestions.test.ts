// Twin of coquina_flutter test/domain/suggest/suggestions_test.dart (Todd's change 1.0.7: "You might also like", scored
// on the phone). Flutter-only, no Kotlin twin.
import { describe, expect, test } from 'vitest';
import { copyRecipe, COURSES, recipe, type Course, type Recipe } from '../../src/model/models';
import { IngredientParser } from '../../src/parse/parsing';
import { groupCandidate, Suggestions, type Suggestion } from '../../src/suggest/suggestions';

const r = (
  id: string,
  title: string,
  lines: string[],
  f: { rating?: number | null; cooked?: number; tags?: string[]; minutes?: number | null; courses?: Course[] } = {},
): Recipe =>
  recipe(id, title, {
    ingredients: lines.map((l) => IngredientParser.parse(l)),
    rating: f.rating ?? null,
    cookedCount: f.cooked ?? 0,
    tags: f.tags ?? [],
    totalMinutes: f.minutes ?? null,
    courses: f.courses ?? [],
  });

const day = 86400000;
const now = 1000 * day;
const none = {};

const shakshuka = r('s', 'Shakshuka', ['6 eggs', '1 can crushed tomatoes', '1 onion', '2 tsp cumin'], { rating: 5, tags: ['Middle Eastern'], minutes: 30, courses: ['BREAKFAST'] });
const huevos = r('h', 'Huevos Rancheros', ['4 eggs', '1 can tomatoes', '1 onion', '4 tortillas'], { tags: ['Mexican'], minutes: 25, courses: ['BREAKFAST'] });
const brownies = r('b', 'Brownies', ['1 cup sugar', '1/2 cup cocoa', '2 eggs', '1 cup flour'], { minutes: 45 });
const menemen = r('m', 'Menemen', ['4 eggs', '2 tomatoes', '1 green pepper', '1 onion'], { tags: ['Middle Eastern'], minutes: 20, courses: ['BREAKFAST'] });

describe('Suggestions', () => {
  test('similar recipes score higher, with the reason naming the liked one', () => {
    const s = Suggestions.rank({ mine: [shakshuka, huevos, brownies], lastCooked: none, now });
    expect(s[0]!.recipe.title).toBe('Huevos Rancheros');
    expect(s[0]!.reason).toBe('Because you liked Shakshuka');
    expect(s[0]!.source).toBe('mine');
    expect(s.map((it) => it.recipe.id)).not.toContain('s');
  });

  test('similarity weighs ingredients most, then tags, courses and time', () => {
    expect(Suggestions.similarity(shakshuka, menemen)).toBeGreaterThan(Suggestions.similarity(shakshuka, brownies));
    expect(Suggestions.similarity(shakshuka, shakshuka)).toBeCloseTo(1, 9);
    expect(Suggestions.similarity(shakshuka, recipe('x', 'Empty'))).toBe(0);
  });

  test('nothing liked yet: nothing suggested', () => {
    expect(Suggestions.rank({ mine: [huevos, brownies], lastCooked: none, now })).toEqual([]);
  });

  test('cooked lately, rated low, or Not interested: left out', () => {
    const mine = [shakshuka, huevos, copyRecipe(menemen, { rating: 2 })];
    expect(Suggestions.rank({ mine, lastCooked: { h: now - 3 * day }, now })).toEqual([]);
    const later = Suggestions.rank({ mine, lastCooked: new Map([['h', now - 40 * day]]), now });
    expect(later.map((it) => it.recipe.id)).toEqual(['h']);
    expect(Suggestions.rank({ mine, lastCooked: none, now, notInterested: new Set(['mine:h']) })).toEqual([]);
  });

  test('cooked often counts as liked even without stars', () => {
    const s = Suggestions.rank({ mine: [copyRecipe(shakshuka, { rating: null, cookedCount: 4 }), huevos], lastCooked: none, now });
    expect(s.map((it) => it.recipe.id)).toEqual(['h']);
  });

  test('group recipes count, boosted when people who like what you like liked them; never ones already yours', () => {
    const group = [
      groupCandidate('g', 'Family', shakshuka, { pat: 5, lee: 4, me: 5 }),
      groupCandidate('g', 'Family', copyRecipe(brownies, { id: 'gb', title: 'Fudge Brownies' }), { pat: 5, lee: 5 }),
      groupCandidate('g', 'Family', huevos, {}),
      groupCandidate('g', 'Family', menemen, { zed: 5 }),
    ];
    const s = Suggestions.rank({ mine: [shakshuka, huevos], lastCooked: none, now, group, myUid: 'me' });
    const fudge = s.find((it) => it.recipe.title === 'Fudge Brownies')!;
    expect(fudge.reason).toBe('Liked in Family by people who like what you like');
    expect(fudge.groupId).toBe('g');
    expect(s.filter((it) => it.source === 'group' && it.recipe.id === 'h')).toEqual([]);
    expect(s.find((it) => it.recipe.id === 'm')!.source).toBe('group');
  });

  test("starter recipes you don't have can be suggested; ones you have are not", () => {
    const s = Suggestions.rank({ mine: [shakshuka], lastCooked: none, now, starters: [menemen, shakshuka] });
    expect(s.map((it) => [it.recipe.id, it.source])).toEqual([['m', 'starter']]);
  });

  test('the recipe page seed is liked for the moment and never suggested itself', () => {
    const s = Suggestions.rank({ mine: [huevos, brownies, menemen], lastCooked: none, now, seed: huevos });
    expect(s[0]!.recipe.id).toBe('m');
    expect(s[0]!.reason).toBe('Similar to Huevos Rancheros');
    expect(s.map((it) => it.recipe.id)).not.toContain('h');
  });

  test('best first, at most the limit', () => {
    const many = [
      shakshuka,
      ...Array.from({ length: 20 }, (_, i) => r(`x${i}`, `Egg Dish ${i}`, ['3 eggs', '1 onion', i % 2 === 0 ? '1 can tomatoes' : '1 cup spinach'])),
    ];
    const s = Suggestions.rank({ mine: many, lastCooked: none, now, limit: 5 });
    expect(s).toHaveLength(5);
    for (let i = 1; i < s.length; i++) expect(s[i - 1]!.score).toBeGreaterThanOrEqual(s[i]!.score);
  });

  test('a big box scores quickly, and the same as comparing every pair the slow way', () => {
    const foods = ['chicken', 'beef', 'pork', 'tofu', 'rice', 'pasta', 'beans', 'lentils', 'tomatoes', 'onion', 'garlic', 'carrots',
      'celery', 'potatoes', 'spinach', 'kale', 'cheese', 'cream', 'butter', 'flour', 'sugar', 'eggs', 'milk', 'lemon', 'lime',
      'cilantro', 'basil', 'thyme', 'cumin', 'paprika'];
    const mine = Array.from({ length: 400 }, (_, i) =>
      r(`r${i}`, `Recipe ${i}`, Array.from({ length: 12 }, (_, k) => `1 cup ${foods[(i * 7 + k * 3) % foods.length]}`), {
        rating: i % 8 === 0 ? 5 : i % 8 === 1 ? 4 : null,
        cooked: i % 8 === 2 ? 3 : 0,
        tags: [`Tag ${i % 9}`],
        minutes: 10 + (i % 50),
        courses: [COURSES[i % COURSES.length]!],
      }),
    );
    const t0 = performance.now();
    const fast: readonly Suggestion[] = Suggestions.rank({ mine, lastCooked: none, now, limit: 400 });
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(fast.length).toBeGreaterThan(25);
    const likes = mine.filter(Suggestions.liked);
    for (const it of fast.slice(0, 25)) {
      let top = 0;
      let why: string | null = null;
      for (const l of likes) {
        if (l.id === it.recipe.id) continue;
        const sc = Suggestions.similarity(it.recipe, l) * Suggestions.likeWeight(l);
        if (sc > top) {
          top = sc;
          why = `Because you liked ${l.title}`;
        }
      }
      expect(Math.abs(it.score - top)).toBeLessThan(1e-12);
      expect(it.reason).toBe(why);
    }
  });
});
