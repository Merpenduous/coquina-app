import { describe, expect, test } from 'vitest';
import { AzureSearch, StepShop, WalmartSearch, isStepShopChain, stepShopStops } from '../../src/grocery/stepShop';
import { STORE_CHAIN_LABELS, SUGGESTED_STORES, storeChainOf } from '../../src/grocery/storeBook';
import { groceryItem } from '../../src/model/models';

const item = (id: string, name: string) => groceryItem(id, name.toLowerCase(), name);

describe('WalmartSearch', () => {
  test('a plain public search link, %20 for spaces', () => {
    expect(WalmartSearch.url('roma tomatoes')).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
    expect(WalmartSearch.url('half & half jalapeño')).toBe('https://www.walmart.com/search?q=half%20%26%20half%20jalape%C3%B1o');
    expect(WalmartSearch.urlForItem(item('1', '2 lb ripe Roma tomatoes, diced'))).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
  });
});

describe('AzureSearch', () => {
  test('the query is a percent-encoded path segment', () => {
    expect(AzureSearch.url('black beans')).toBe('https://www.azurestandard.com/shop/search/black%20beans');
    expect(AzureSearch.url('half & half')).toBe('https://www.azurestandard.com/shop/search/half%20%26%20half');
    expect(AzureSearch.url('and/or salt')).toBe('https://www.azurestandard.com/shop/search/and%2For%20salt');
    expect(AzureSearch.url('jalapeño')).toBe('https://www.azurestandard.com/shop/search/jalape%C3%B1o');
    expect(AzureSearch.urlForItem(item('1', '2 lb ripe Roma tomatoes, diced'))).toBe('https://www.azurestandard.com/shop/search/roma%20tomatoes');
    expect(stepShopStops('azure', [item('1', 'black beans')])[0]!.url).toBe('https://www.azurestandard.com/shop/search/black%20beans');
  });
});

describe('Azure Standard as a store', () => {
  test('read from the name, steps through, and is offered by default', () => {
    expect(storeChainOf('Azure Standard')).toBe('azure');
    expect(storeChainOf('azurestandard drop')).toBe('azure');
    expect(isStepShopChain('azure')).toBe(true);
    expect(STORE_CHAIN_LABELS.azure).toBe('Azure Standard');
    expect(SUGGESTED_STORES).toEqual(['Kroger', 'Meijer', 'Walmart', 'Azure Standard']);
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
