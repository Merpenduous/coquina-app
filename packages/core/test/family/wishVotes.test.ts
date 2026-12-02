// Todd (2026-12-01): "Sounds good" counts as votes: one row per recipe, each member once, most votes first.
import { expect, test } from 'vitest';
import { mealWish, wishVotes } from '../../src/family/family';

test('wishVotes groups waiting wishes by recipe, counts each member once, most votes first; planned ones count too (round 4)', () => {
  const ws = [
    mealWish('1', 'soup', 'Soup', 'ann', { wishedByName: 'Ann', wishedAt: 1 }),
    mealWish('2', 'pie', 'Pie', 'ann', { wishedByName: 'Ann', wishedAt: 2 }),
    mealWish('3', 'pie', 'Pie', 'bob', { wishedByName: 'Bob', wishedAt: 3 }),
    mealWish('4', 'pie', 'Pie', 'bob', { wishedByName: 'Bob', wishedAt: 4 }),
    mealWish('5', 'stew', 'Stew', 'cat', { wishedByName: 'Cat', wishedAt: 5, plannedFor: 20000 }),
  ];
  const v = wishVotes(ws);
  // Todd (2026-12-02, round 4): "Sounds good stays until the person changes it": an older build's plannedFor is ignored.
  expect(v.map((x) => [x.recipeId, x.voters])).toEqual([
    ['pie', ['Ann', 'Bob']],
    ['stew', ['Cat']],
    ['soup', ['Ann']],
  ]);
  expect(v[0]!.wishes.length).toBe(3);
});
