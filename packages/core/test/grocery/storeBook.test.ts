// Twin of coquina_flutter test/domain/grocery/store_book_test.dart (Todd's change 1.0.8: stores, pushing items to them,
// and learning each store's aisle order). Flutter-only, no Kotlin twin.
import { describe, expect, test } from 'vitest';
import { AislePath, CheckOff } from '../../src/grocery/aislePath';
import { StoreBook, storeChainOf } from '../../src/grocery/storeBook';
import { groceryItem, type AisleCategory, type GroceryItem } from '../../src/model/models';

const g = (key: string, c: AisleCategory = 'OTHER'): GroceryItem => groceryItem(`id-${key}`, key, key, { category: c });
const min = 60000;
const E = StoreBook.EMPTY;

describe('stores', () => {
  test('add, ignore duplicates and blanks, rename, move, remove', () => {
    let b = E.add('Meijer').add(' meijer ').add('').add('Costco').add('Aldi');
    expect(b.stores).toEqual(['Meijer', 'Costco', 'Aldi']);
    b = b.rename('costco', 'Costco Wholesale');
    expect(b.stores).toEqual(['Meijer', 'Costco Wholesale', 'Aldi']);
    expect(b.rename('Aldi', 'MEIJER').stores).toEqual(b.stores);
    b = b.move('Aldi', -5);
    expect(b.stores).toEqual(['Aldi', 'Meijer', 'Costco Wholesale']);
    b = b.remove('Meijer');
    expect(b.stores).toEqual(['Aldi', 'Costco Wholesale']);
    expect(StoreBook.clean('x'.repeat(41))).toBeNull();
    let many = E;
    for (let i = 0; i < 25; i++) many = many.add(`S${i}`);
    expect(many.stores.length).toBe(StoreBook.MAX_STORES);
  });

  test('a store named on a synced item joins the book', () => {
    expect(E.add('Aldi').withNames(['Target', null, 'aldi']).stores).toEqual(['Aldi', 'Target']);
  });

  test('remembers where an item went and suggests it next time; renames and removals follow', () => {
    let b = E.add('Costco').add('Aldi').pushed([g('milk'), g('egg')], 'Costco');
    expect(b.suggest(g('milk'))).toBe('Costco');
    expect(b.suggest(g('bread'))).toBeNull();
    b = b.rename('Costco', 'Sams');
    expect(b.suggest(g('egg'))).toBe('Sams');
    b = b.remove('Sams');
    expect(b.suggest(g('egg'))).toBeNull();
  });

  test('the chain is read from the name', () => {
    expect(storeChainOf('Kroger on 5th')).toBe('kroger');
    expect(storeChainOf('Meijer')).toBe('meijer');
    expect(storeChainOf('Aldi')).toBe('other');
  });

  test('survives JSON, including paths, sorts and an open trip', () => {
    const b = E.add('Aldi').pushed([g('milk')], 'Aldi').sortBy('Aldi', 'az').checkedOff('Aldi', g('milk'), 0).checkedOff('Aldi', g('egg'), min);
    const back = StoreBook.fromJson(JSON.parse(JSON.stringify(b.toJson())));
    expect(back.stores).toEqual(b.stores);
    expect(back.suggest(g('milk'))).toBe('Aldi');
    expect(back.sortOf('Aldi')).toBe('az');
    expect(back.pending.get('aldi')).toHaveLength(2);
    expect(StoreBook.fromJson('nonsense').stores).toEqual([]);
    expect(b.toJson()).toMatchObject({
      v: 1,
      sorts: { aldi: 'az' },
      pending: { aldi: [{ k: 'milk', c: 'OTHER', t: 0 }, { k: 'egg', c: 'OTHER', t: min }] },
    });
  });

  test('a rename carries the sort and open trip to the new name', () => {
    const b = E.add('Aldi').sortBy('Aldi', 'aisle').checkedOff('Aldi', g('milk'), 0).rename('Aldi', 'Aldi North');
    expect(b.sortOf('aldi north')).toBe('aisle');
    expect(b.pending.get('aldi north')).toHaveLength(1);
    expect(b.pending.has('aldi')).toBe(false);
  });
});

describe('aisle learning', () => {
  test('a trip ends after two hours without a check-off, then teaches the order', () => {
    let b = E.add('Aldi');
    const walk = ['banana', 'bread', 'milk', 'ice cream'];
    walk.forEach((w, i) => (b = b.checkedOff('Aldi', g(w), i * 3 * min)));
    expect(b.pathOf('Aldi').trips).toBe(0);
    b = b.settle(3 * 60 * min);
    expect(b.pathOf('Aldi').trips).toBe(1);
    expect(b.pending.size).toBe(0);
    expect(b.ordered('Aldi', [g('ice cream'), g('milk'), g('banana'), g('bread')]).map((it) => it.key)).toEqual(walk);
  });

  test('a quick run of taps at the end (ticking off at home) teaches nothing', () => {
    const trip = [
      new CheckOff('a', 'PRODUCE', 0),
      new CheckOff('b', 'BAKERY', 5 * min),
      new CheckOff('c', 'DAIRY_EGGS', 10 * min),
      new CheckOff('x', 'FROZEN', 30 * min),
      new CheckOff('y', 'FROZEN', 30 * min + 1500),
      new CheckOff('z', 'FROZEN', 30 * min + 3000),
    ];
    expect(AislePath.meaningful(trip).map((c) => c.key)).toEqual(['a', 'b', 'c']);
    expect(AislePath.meaningful(trip.slice(0, 5)).map((c) => c.key)).toEqual(['a', 'b', 'c', 'x', 'y']);
  });

  test('a new item goes where its category was learned', () => {
    const p = AislePath.EMPTY.learnTrip([
      new CheckOff('banana', 'PRODUCE', 0),
      new CheckOff('milk', 'DAIRY_EGGS', min),
      new CheckOff('peas', 'FROZEN', 2 * min),
    ]);
    expect(p.order([g('ice', 'FROZEN'), g('apple', 'PRODUCE'), g('yogurt', 'DAIRY_EGGS')]).map((it) => it.key)).toEqual(['apple', 'yogurt', 'ice']);
  });

  test('more trips move the average; a drag sets the place firmly', () => {
    let p = AislePath.EMPTY;
    p = p.learnTrip([new CheckOff('a', 'OTHER', 0), new CheckOff('b', 'OTHER', min)]);
    p = p.learnTrip([new CheckOff('b', 'OTHER', 0), new CheckOff('a', 'OTHER', min)]);
    expect(p.items.get('a')!.at).toBeCloseTo(0.5, 9);
    const shown = [g('a'), g('b'), g('c')];
    p = p.placed('c', 'OTHER', null, 'a', shown);
    expect(p.order(shown)[0]!.key).toBe('c');
    expect(p.items.get('c')!.weight).toBe(AislePath.DRAG_WEIGHT);
  });

  test('A-Z and by aisle ignore the path', () => {
    const b = E.add('Aldi').sortBy('Aldi', 'az');
    expect(b.ordered('Aldi', [g('pear'), g('apple')])[0]!.key).toBe('apple');
    const a = b.sortBy('Aldi', 'aisle');
    expect(a.ordered('Aldi', [g('milk', 'DAIRY_EGGS'), g('kale', 'PRODUCE')])[0]!.key).toBe('kale');
  });

  test('a path survives JSON with rounded places and clamped values', () => {
    const p = AislePath.EMPTY.learnTrip([new CheckOff('a', 'PRODUCE', 0), new CheckOff('b', 'OTHER', min), new CheckOff('c', 'OTHER', 2 * min)]);
    expect(p.toJson()).toEqual({ items: { a: [0, 1], b: [0.5, 1], c: [1, 1] }, categories: { PRODUCE: [0, 1], OTHER: [0.75, 2] }, trips: 1 });
    const back = AislePath.fromJson({ items: { a: [2, 5000], b: 'x', c: [0.1] }, trips: 2.5 });
    expect([...back.items.keys()]).toEqual(['a']);
    expect(back.items.get('a')!.at).toBe(1);
    expect(back.items.get('a')!.weight).toBe(1000);
    expect(back.trips).toBe(0);
    expect(CheckOff.fromJson({ k: 'x', c: 'NOPE', t: 3 })).toEqual(new CheckOff('x', 'OTHER', 3));
    expect(CheckOff.fromJson({ k: 'x', t: 'later' })).toBeNull();
  });
});
