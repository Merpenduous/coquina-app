import { describe, expect, test } from 'vitest';
import { StepShop, WalmartSearch, isStepShopChain, stepShopStops } from '../../src/grocery/stepShop';
import { storeChainOf } from '../../src/grocery/storeBook';
import { groceryItem } from '../../src/model/models';

const item = (id: string, name: string) => groceryItem(id, name.toLowerCase(), name);

describe('WalmartSearch', () => {
  test('a plain public search link, %20 for spaces', () => {
    expect(WalmartSearch.url('roma tomatoes')).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
    expect(WalmartSearch.url('half & half jalapeño')).toBe('https://www.walmart.com/search?q=half%20%26%20half%20jalape%C3%B1o');
    expect(WalmartSearch.urlForItem(item('1', '2 lb ripe Roma tomatoes, diced'))).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
  });
});

describe('chains', () => {
  test('Walmart is read from the name; only Meijer and Walmart step through', () => {
    expect(storeChainOf('Walmart Supercenter')).toBe('walmart');
    expect(isStepShopChain('walmart')).toBe(true);
    expect(isStepShopChain('meijer')).toBe(true);
    expect(isStepShopChain('kroger')).toBe(false);
    expect(isStepShopChain('other')).toBe(false);
  });
});

describe('StepShop', () => {
  const stops = stepShopStops('meijer', [item('a', 'Roma tomatoes'), item('b', 'Milk'), item('c', 'Eggs')]);

  test('stops are the items in order, each with its own Meijer search', () => {
    expect(stops.map((s) => s.url)).toEqual([
      'https://www.meijer.com/shopping/search.html?text=roma%20tomatoes',
      'https://www.meijer.com/shopping/search.html?text=milk',
      'https://www.meijer.com/shopping/search.html?text=eggs',
    ]);
  });

  test('added and skip move through the list and end on the done screen', () => {
    let t = StepShop.start();
    t = StepShop.added(t, stops);
    expect(t.index).toBe(1);
    t = StepShop.skip(t, stops);
    t = StepShop.added(t, stops);
    expect(t.done).toBe(true);
    expect(t.index).toBe(2);
    expect(StepShop.addedItems(t, stops).map((i) => i.id)).toEqual(['a', 'c']);
    // Nothing moves once done, except Back.
    expect(StepShop.added(t, stops)).toBe(t);
    t = StepShop.back(t);
    expect(t.done).toBe(false);
    expect(t.index).toBe(2);
  });

  test('going back and skipping un-counts an item; back stops at the first', () => {
    let t = StepShop.added(StepShop.start(), stops);
    t = StepShop.back(t);
    expect(t.index).toBe(0);
    t = StepShop.skip(t, stops);
    expect(StepShop.addedItems(t, stops)).toEqual([]);
    expect(StepShop.back(StepShop.back(t)).index).toBe(0);
  });

  test('an empty list is done at once and never throws', () => {
    const t = StepShop.added(StepShop.start(), []);
    expect(t.index).toBe(0);
    expect(StepShop.next(StepShop.start(), []).done).toBe(true);
  });
});
