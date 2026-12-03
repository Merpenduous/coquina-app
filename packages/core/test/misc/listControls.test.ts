// The shared search + Sort + Filters control (Todd 2026-12-02: "recipes, plan, and pantry should all behave identically
// (just different locations)"): Pantry's sort and category filter, and the List's Store choice.
import { describe, expect, test } from 'vitest';
import {
  ControlWords,
  PANTRY_SORTS,
  PantryControlWords,
  STORE_SORT_CHOICES,
  StoreChoiceWords,
  allListNote,
  filterPantryByCategory,
  pantryCategoriesOffered,
  pantrySortLabel,
  storeChoices,
  storeSortLabel,
  togglePantryCategory,
} from '../../src/misc/listControls';
import { pantryItem, type PantryCategory } from '../../src/model/models';

const items = [
  pantryItem('a', 'Cumin', { category: 'SPICES' }),
  pantryItem('b', 'Basil', { category: 'HERBS' }),
  pantryItem('c', 'Milk', { category: 'FRIDGE' }),
  pantryItem('d', 'Paprika', { category: 'SPICES' }),
];

describe('ControlWords', () => {
  test('the Filters button says how many are on', () => {
    expect(ControlWords.filtersButton(0)).toBe('Filters');
    expect(ControlWords.filtersButton(2)).toBe('Filters, 2 on');
  });
  test('section headings and labels count what is on', () => {
    expect(ControlWords.sectionHead('Category', 0)).toBe('CATEGORY');
    expect(ControlWords.sectionHead('Category', 2)).toBe('CATEGORY · 2');
    expect(ControlWords.sectionLabel('Category', 1)).toBe('Category, 1 on');
  });
  test('count line and show button', () => {
    expect(ControlWords.count(12, 12, 'item', 'items')).toBe('12 items');
    expect(ControlWords.count(1, 1, 'item', 'items')).toBe('1 item');
    expect(ControlWords.count(3, 12, 'item', 'items')).toBe('3 of 12 items');
    expect(PantryControlWords.show(0)).toBe('Nothing matches');
    expect(PantryControlWords.show(1)).toBe('Show 1 item');
    expect(PantryControlWords.show(5)).toBe('Show 5 items');
    expect(ControlWords.sortButton('A–Z')).toBe('Sort: A–Z. Tap to change.');
  });
});

describe('Pantry', () => {
  test('sorts keep the old pills: By category, A–Z, Brand', () => {
    expect(PANTRY_SORTS.map((s) => s.value)).toEqual(['category', 'az', 'brand']);
    expect(PANTRY_SORTS.map((s) => s.label)).toEqual(['By category', 'A–Z', 'Brand']);
    expect(pantrySortLabel('brand')).toBe('Brand');
  });
  test('offers the categories the pantry has, in category order, plus any picked', () => {
    expect(pantryCategoriesOffered(items, new Set())).toEqual(['HERBS', 'SPICES', 'FRIDGE']);
    expect(pantryCategoriesOffered(items, new Set<PantryCategory>(['FREEZER']))).toEqual(['HERBS', 'SPICES', 'FRIDGE', 'FREEZER']);
  });
  test('several categories mean any of them; none means everything', () => {
    expect(filterPantryByCategory(items, new Set()).map((p) => p.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(filterPantryByCategory(items, new Set<PantryCategory>(['SPICES'])).map((p) => p.id)).toEqual(['a', 'd']);
    expect(filterPantryByCategory(items, new Set<PantryCategory>(['SPICES', 'FRIDGE'])).map((p) => p.id)).toEqual(['a', 'c', 'd']);
  });
  test('toggle picks and unpicks without touching the old set', () => {
    const none = new Set<PantryCategory>();
    const one = togglePantryCategory(none, 'HERBS');
    expect([...one]).toEqual(['HERBS']);
    expect(none.size).toBe(0);
    expect(togglePantryCategory(one, 'HERBS').size).toBe(0);
  });
  test('nothing matches names the search, else the filters', () => {
    expect(PantryControlWords.noMatch(' cum ')).toBe('Nothing in the pantry matches "cum".');
    expect(PantryControlWords.noMatch('')).toBe('Nothing in the pantry matches the filters.');
  });
});

describe('List Store choice', () => {
  test('All first, then the stores in order, labelled as the pills were', () => {
    const counts = new Map([['Kroger', 4], ['Walmart', 0]]);
    const c = storeChoices(['Kroger', 'Walmart'], 2, (s) => counts.get(s) ?? 0);
    expect(c.map((x) => x.value)).toEqual([null, 'Kroger', 'Walmart']);
    expect(c.map((x) => x.label)).toEqual(['All · 2', 'Kroger · 4', 'Walmart']);
    expect(storeChoices([], 0, () => 0).map((x) => x.label)).toEqual(['All']);
  });
  test('the button always says which list is showing', () => {
    expect(StoreChoiceWords.button(null)).toBe('All');
    expect(StoreChoiceWords.button('Kroger')).toBe('Kroger');
    expect(StoreChoiceWords.buttonLabel('Kroger', 3)).toBe('Store: Kroger, 3 to buy. Tap to change.');
    expect(StoreChoiceWords.buttonLabel(null, 0)).toBe('Store: All. Tap to change.');
  });
  test("the store pills' words (Todd 2026-12-02: the stores back as pills under the header)", () => {
    expect(StoreChoiceWords.addPill).toBe('+ Store');
    expect(StoreChoiceWords.pillLabel('Kroger', 3, true)).toBe('Kroger, 3 to buy, showing');
    expect(StoreChoiceWords.pillLabel(null, 0, false)).toBe('All');
    expect(StoreChoiceWords.emptyStore('Kroger')).toBe('Nothing for Kroger yet. Add items here, or pick another store.');
    expect(StoreChoiceWords.allBought('Kroger')).toBe('All done at Kroger. Everything here is bought.');
    expect(StoreChoiceWords.tooMany(20)).toBe('You have 20 stores, the most a list keeps. Delete one to add another.');
  });
  test('a store list sorts as its store does', () => {
    expect(STORE_SORT_CHOICES.map((s) => s.value)).toEqual(['path', 'az', 'aisle']);
    expect(storeSortLabel('aisle')).toBe('By aisle');
  });
});

describe('allListNote (bug hunt p4)', () => {
  const n = (onAll: number, toBuy: number, checked: number, skipped: number) => ({ onAll, toBuy, checked, skipped });
  test('All has rows of its own: nothing to say', () => {
    expect(allListNote(n(2, 5, 0, 3))).toBeNull();
  });
  test('everything left to buy is in a store', () => {
    expect(allListNote(n(0, 3, 0, 0))).toBe(StoreChoiceWords.allInStores);
    expect(allListNote(n(0, 3, 1, 2))).toBe(StoreChoiceWords.allInStores);
  });
  test('nothing in a store, every item one you have at home: not "Everything is in a store"', () => {
    expect(allListNote(n(0, 0, 0, 2))).toBe(StoreChoiceWords.allAtHome);
    expect(allListNote(n(0, 0, 0, 2))).not.toBe(StoreChoiceWords.allInStores);
    expect(allListNote(n(0, 0, 4, 2))).toBe(StoreChoiceWords.allAtHome);
  });
  test('only bought items left', () => {
    expect(allListNote(n(0, 0, 4, 0))).toBe(StoreChoiceWords.allChecked);
  });
  test('an empty list says so itself', () => {
    expect(allListNote(n(0, 0, 0, 0))).toBeNull();
  });
  test('the + Store pill is read "New store", no stray period', () => {
    expect(StoreChoiceWords.newStore).toBe('New store');
  });
});
