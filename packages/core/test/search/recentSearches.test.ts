import { describe, expect, it } from 'vitest';
import { RECENT_SEARCHES_MAX, RecentSearches } from '../../src/search/recentSearches';

describe('RecentSearches', () => {
  it('puts the newest on top and drops an earlier copy in any case', () => {
    let list: string[] = [];
    list = RecentSearches.add(list, 'chicken');
    list = RecentSearches.add(list, 'soup');
    list = RecentSearches.add(list, '  Chicken  ');
    expect(list).toEqual(['Chicken', 'soup']);
  });

  it('ignores blanks and single letters, folds inner spaces', () => {
    expect(RecentSearches.add(['a b'], ' ')).toEqual(['a b']);
    expect(RecentSearches.add([], 'x')).toEqual([]);
    expect(RecentSearches.add([], 'green   beans')).toEqual(['green beans']);
  });

  it('keeps at most the max', () => {
    let list: string[] = [];
    for (let i = 0; i < 20; i++) list = RecentSearches.add(list, `term ${i}`);
    expect(list).toHaveLength(RECENT_SEARCHES_MAX);
    expect(list[0]).toBe('term 19');
  });

  it('removes one', () => {
    expect(RecentSearches.remove(['Soup', 'tacos'], 'soup')).toEqual(['tacos']);
  });

  it('round-trips and reads junk as empty', () => {
    expect(RecentSearches.decode(RecentSearches.encode(['a1', 'b2']))).toEqual(['a1', 'b2']);
    expect(RecentSearches.decode(null)).toEqual([]);
    expect(RecentSearches.decode('{bad')).toEqual([]);
    expect(RecentSearches.decode('{"a":1}')).toEqual([]);
    expect(RecentSearches.decode('["ok", 3, ""]')).toEqual(['ok']);
  });
});
