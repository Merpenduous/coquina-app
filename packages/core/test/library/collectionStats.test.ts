import { describe, expect, test } from 'vitest';
import { recipe } from '../../src/model/models';
import { ingredient } from '../../src/model/units';
import { CollectionScope, CollectionStatsOf, ingredientKey, TimeMachine } from '../../src/library/collectionStats';

const at = (y: number, m = 1, d = 1): number => new Date(y, m - 1, d).getTime();
const NOW = at(2026, 12, 1);

const box = [
  recipe('a', 'Carbonara', { tags: ['Italian', 'Pasta'], favorite: true, cookedCount: 3, createdAt: at(2012, 3), sourceUrl: 'https://x.test/a',
    ingredients: [ingredient('2 cloves garlic, minced', { name: 'garlic cloves, minced' }), ingredient('salt', { name: 'salt' })] }),
  recipe('b', 'carbonara!', { tags: ['italian'], createdAt: at(2018, 6), sourceName: 'Nonna',
    ingredients: [ingredient('1 clove garlic', { name: 'Garlic' }), ingredient('1 lb pasta', { name: 'pasta' })] }),
  recipe('c', 'Pad Thai', { tags: ['Thai'], createdAt: at(2026, 2),
    ingredients: [ingredient('garlic', { name: 'fresh garlic' }), ingredient('noodles', { name: 'rice noodles' })] }),
  recipe('d', 'Toast', { createdAt: at(2026, 5) }),
];

describe('collection dashboard', () => {
  const s = CollectionStatsOf.of(box, new Map([['c', at(2020, 1)]]), NOW);

  test('counts the box', () => {
    expect(s.total).toBe(4);
    expect(s.cooked).toBe(2); // a by its count, c by the log
    expect(s.notCooked).toBe(2);
    expect(s.favorites).toBe(1);
    expect(s.tags).toBe(3); // italian, pasta, thai
    expect(s.noSource).toBe(2);
    expect(s.sameTitleGroups).toBe(1);
    expect(s.addedThisYear).toBe(2);
    expect(s.byYear).toEqual([{ year: 2026, count: 2 }, { year: 2018, count: 1 }, { year: 2012, count: 1 }]);
  });

  test('cuisines come from tags; untagged are not sorted yet', () => {
    expect(s.cuisines).toEqual([{ name: 'Italian', count: 2 }, { name: 'Thai', count: 1 }]);
    expect(s.noCuisine).toBe(1);
    expect(CollectionStatsOf.bars(s, 1).map((b) => [b.name, b.count, b.share])).toEqual([
      ['Italian', 2, 0.5],
      ['Other', 1, 0.25],
      ['Not sorted yet', 1, 0.25],
    ]);
  });

  test('top ingredient leaves out salt and describing words', () => {
    expect(s.topIngredient).toEqual({ name: 'garlic', count: 3 });
    expect(ingredientKey('Kosher salt')).toBeNull();
    expect(ingredientKey('2 large eggs')).toBe('eggs');
  });

  test('an empty box', () => {
    const e = CollectionStatsOf.of([], new Map(), NOW);
    expect(e.total).toBe(0);
    expect(e.topIngredient).toBeNull();
    expect(CollectionStatsOf.bars(e)).toEqual([]);
  });
});

describe('time machine', () => {
  const cooks = [
    { recipeId: 'a', cookedAt: at(2019, 2) },
    { recipeId: 'a', cookedAt: at(2019, 8) },
    { recipeId: 'b', cookedAt: at(2019, 5) },
    { recipeId: 'c', cookedAt: at(2025, 3) },
    { recipeId: 'gone', cookedAt: at(2019, 1) },
  ];

  test('years with something in them, newest first', () => {
    expect(TimeMachine.years(box, cooks)).toEqual([2026, 2025, 2019, 2018, 2012]);
  });

  test('saved in a year, oldest first', () => {
    expect(TimeMachine.rows({ kind: 'added', year: 2026 }, box, cooks, NOW).map((r) => [r.recipe.id, r.note])).toEqual([
      ['c', 'Added Feb 2026'],
      ['d', 'Added May 2026'],
    ]);
  });

  test('most cooked and cooked in a year skip deleted recipes', () => {
    expect(TimeMachine.rows({ kind: 'mostCooked', year: 2019 }, box, cooks, NOW).map((r) => [r.recipe.id, r.note])).toEqual([
      ['a', 'Cooked 2 times'],
      ['b', 'Cooked once'],
    ]);
    expect(TimeMachine.rows({ kind: 'cooked', year: 2019 }, box, cooks, NOW).map((r) => r.recipe.id)).toEqual(['a', 'b']);
  });

  test('not made in five years: last cook before the cutoff', () => {
    expect(TimeMachine.rows({ kind: 'notMade', years: 5 }, box, cooks, NOW).map((r) => [r.recipe.id, r.note])).toEqual([
      ['b', 'Last made May 2019'],
      ['a', 'Last made Aug 2019'],
    ]);
    expect(TimeMachine.label({ kind: 'notMade', years: 5 })).toBe('Not made in 5 years');
  });

  // Bug hunt 2026-12-02: the starters' placeholder time (epoch millis 1) read "Added Dec 1969" with a 1969 chip.
  test('a missing or placeholder date is unknown: no 1969 year, no row, not counted', () => {
    const starters = [recipe('s1', 'Soup', { createdAt: 1 }), recipe('s2', 'Shakshuka', { createdAt: 0 }), recipe('s3', 'Bread', { createdAt: Date.UTC(1999, 11, 31) })];
    const withStarters = [...box, ...starters];
    const odd = [...cooks, { recipeId: 's1', cookedAt: 1 }];
    expect(TimeMachine.years(withStarters, odd)).toEqual([2026, 2025, 2019, 2018, 2012]);
    for (const y of [1969, 1970, 1999]) expect(TimeMachine.rows({ kind: 'added', year: y }, withStarters, odd, NOW)).toEqual([]);
    expect(TimeMachine.rows({ kind: 'cooked', year: 1969 }, withStarters, odd, NOW)).toEqual([]);
    expect(TimeMachine.rows({ kind: 'notMade', years: 5 }, withStarters, odd, NOW).map((r) => r.recipe.id)).toEqual(['b', 'a']);
    expect(CollectionStatsOf.of(withStarters, new Map(), NOW).total).toBe(box.length + 3);
  });
});

describe('collection scope (bug hunt p4)', () => {
  test('My box and each shared box, counted with the right noun', () => {
    expect(CollectionScope.line(1, [{ name: 'Family box', count: 953 }])).toBe('My box: 1 recipe · Family box: 953 recipes');
    expect(CollectionScope.line(2, [{ name: 'Family box', count: 1 }, { name: 'Book club', count: 1200 }])).toBe('My box: 2 recipes · Family box: 1 recipe · Book club: 1,200 recipes');
  });
  test('no shared box: no line', () => {
    expect(CollectionScope.line(5, [])).toBeNull();
  });
});
