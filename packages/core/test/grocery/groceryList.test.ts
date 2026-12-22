// Twins of coquina_flutter test/features/grocery/stores_test.dart, clear_all_test.dart and barcode_scan_test.dart
// (Todd's changes 1.0.8 to 1.0.44). The Dart ones drive the screen; these drive GroceryController, which the screen
// is a thin view over, with the same lists and the same expectations.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { withLevel } from '../../src/data/repositories';
import {
  addScanned,
  chooseScanContainer,
  addScannedToPantry,
  isProductBarcode,
  OpenFoodFactsLookup,
  productLine,
  renameGroceryScan,
  renamePantryScan,
  ScanDebounce,
  scanIntoGrocery,
  scanIntoPantry,
  scansCounted,
  setScannedAmount,
  undoGroceryScan,
  undoPantryScan,
  type BarcodeLookup,
} from '../../src/grocery/barcode';
import { GroceryController, GroceryUi, itemFromText, KrogerSearch, restockFromGrocery, ShopStores, StoreBookFile, undoRestock } from '../../src/grocery/groceryList';
import { StoreBook } from '../../src/grocery/storeBook';
import { PantryPackage } from '../../src/pantry/package';
import { groceryItem, pantryItem, withCount, type GroceryItem, type PantryItem } from '../../src/model/models';
import { PantryDraw, withFraction } from '../../src/pantry/draw';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

const OLD: GroceryItem[] = [
  groceryItem('g1', 'roma tomato', 'Roma tomatoes', { category: 'PRODUCE', manual: true }),
  groceryItem('g2', 'milk', 'Milk', { category: 'DAIRY_EGGS', manual: true }),
  groceryItem('g3', 'bread', 'Bread', { category: 'BAKERY', manual: true }),
];

const open: { c: GroceryController; data: DataContainer }[] = [];
afterEach(() => {
  for (const o of open.splice(0)) o.c.dispose();
});

function setup(items: readonly GroceryItem[] = OLD, stores: readonly string[] = [], now = 1000): { data: DataContainer; c: GroceryController; book: StoreBookFile } {
  const data = DataContainer.inMemory(nodeSql(), nodeSql());
  data.grocery.addItems(items);
  const book = new StoreBookFile();
  let b = StoreBook.EMPTY;
  for (const s of stores) b = b.add(s);
  book.book.value = b;
  const c = new GroceryController(data, book, () => now);
  open.push({ c, data });
  return { data, c, book };
}

const item = (data: DataContainer, name: string): GroceryItem => data.grocery.all().find((g) => g.name === name)!;
const allNames = (rows: readonly { item: GroceryItem }[]): string[] => rows.map((r) => r.item.name);
const onAllNames = (c: GroceryController): string[] => c.state.value.groups.flatMap(([, rows]) => allNames(rows));

describe('stores', () => {
  test('typed amounts are read; plain words stay as typed', () => {
    const a = itemFromText('2 lb chicken thighs');
    expect(a.name).toBe('Chicken thighs');
    expect(a.amount?.min).toBe(2);
    expect(a.unit).not.toBeNull();
    const b = itemFromText('paper towels');
    expect(b.name).toBe('Paper towels');
    expect(b.amount).toBeNull();
    expect(itemFromText('eggs', 'Aldi').store).toBe('Aldi');
  });

  test('items from before stores existed are all on All, with nothing to migrate by hand', () => {
    const { c, data } = setup();
    expect(c.state.value.onAll.length).toBe(3);
    expect(GroceryUi.unpushed(c.state.value)).toBe(3);
    expect(data.grocery.all().every((g) => g.store === null)).toBe(true);
  });

  // Bug hunt 2026-12-02: "All · 4" dropped to 2 when Milk and Tomatoes went in Kroger, and an item added in Aldi left it
  // unchanged. The All pill counts everything still to buy; All's own list shows the ones in no store.
  test('the All pill counts every item still to buy, in a store or not; bought ones drop out', () => {
    const { c, data } = setup(OLD.map((g, i) => ({ ...g, store: i === 0 ? 'Aldi' : null })), ['Aldi']);
    expect(c.state.value.onAll.length).toBe(2);
    expect(GroceryUi.allCount(c.state.value)).toBe(3);
    c.show('Aldi');
    c.addManual('bananas');
    expect(GroceryUi.allCount(c.state.value)).toBe(4);
    c.setChecked(item(data, 'Bananas'), true);
    expect(GroceryUi.allCount(c.state.value)).toBe(3);
  });

  test('adding reads the amount and offers what was typed before', () => {
    const { c, data, book } = setup();
    c.addManual('2 lb chicken');
    expect(item(data, 'Chicken').amount?.min).toBe(2);
    expect(book.suggestions('chi')).toEqual(['Chicken']);
  });

  test("in a store's list, checking marks it bought, takes it off All and teaches the path", () => {
    const { c, data, book } = setup(OLD.map((g) => ({ ...g, store: 'Aldi' })), ['Aldi']);
    expect(c.state.value.counts.get('Aldi')).toBe(3);
    c.show('Aldi');
    expect(c.state.value.storeRows.length).toBe(3);
    expect(c.state.value.learned).toBe(false);
    c.setChecked(item(data, 'Bread'), true);
    expect(item(data, 'Bread').checked).toBe(true);
    expect(book.book.value.pending.get('aldi')!.length).toBe(1);
    expect(book.book.value.pending.get('aldi')![0]!.key).toBe('bread');
    expect(c.state.value.storeRows.length).toBe(2);
    expect(c.state.value.checked.length).toBe(1);
    // Undo (the screen's snapshot) puts it back.
    const before = c.snapshot();
    c.setChecked(item(data, 'Milk'), true);
    expect(book.book.value.pending.get('aldi')!.length).toBe(2);
    c.restore(before);
    expect(item(data, 'Milk').checked).toBe(false);
    expect(c.state.value.counts.get('Aldi')).toBe(2);
    c.show(null);
    expect(onAllNames(c)).toEqual([]);
    expect(c.state.value.checked.length).toBe(0);
    expect(GroceryUi.isEmpty(c.state.value)).toBe(false); // "Everything is in a store", not "empty"
  });

  test('on All, select several and Add N to store: they go in the store and are not bought', () => {
    const { c, data } = setup(OLD, ['Aldi']);
    c.select(item(data, 'Milk'));
    c.select(item(data, 'Bread'));
    expect(c.state.value.selected.size).toBe(2);
    expect(data.grocery.all().some((g) => g.checked)).toBe(false);
    const picked = c.state.value.toBuy.filter((it) => c.state.value.selected.has(it.id));
    c.push(picked, 'Aldi');
    expect(data.grocery.all().filter((g) => g.store === 'Aldi').map((g) => g.key).sort()).toEqual(['bread', 'milk']);
    expect(data.grocery.all().some((g) => g.checked)).toBe(false);
    expect(GroceryUi.selecting(c.state.value)).toBe(false);
    expect(onAllNames(c)).toEqual(['Roma tomatoes']);
    expect(c.state.value.counts.get('Aldi')).toBe(2);
    c.show('Aldi');
    expect(allNames(c.state.value.storeRows).sort()).toEqual(['Bread', 'Milk']);
  });

  test('Add N to store can make a new store', () => {
    const { c, data, book } = setup();
    expect(c.addStore('Kroger')).toBe(true);
    expect(c.addStore(' kroger ')).toBe(false);
    c.push([item(data, 'Milk')], 'Kroger');
    expect(item(data, 'Milk').store).toBe('Kroger');
    expect(book.book.value.stores).toEqual(['Kroger']);
  });

  test('Shop the list: the stores with their counts', () => {
    const { c, data } = setup(
      [
        { ...OLD[0]!, store: 'Aldi' },
        { ...OLD[1]!, store: 'Aldi' },
        { ...OLD[2]!, store: 'Costco' },
        groceryItem('g4', 'egg', 'Eggs', { category: 'DAIRY_EGGS', manual: true, store: 'Aldi' }),
        groceryItem('g5', 'apple', 'Apples', { category: 'PRODUCE', manual: true }),
      ],
      ['Aldi', 'Costco'],
    );
    data.grocery.setChecked('g4', true);
    const s = c.state.value;
    expect(ShopStores.line(s.counts.get('Aldi')!)).toBe('2 to buy');
    expect(ShopStores.line(s.counts.get('Costco')!)).toBe('1 to buy');
    expect(ShopStores.notInStore(GroceryUi.unpushed(s))).toBe('1 thing on All is not in a store yet.');
    expect(ShopStores.line(0)).toBe('Nothing left to buy');
  });

  test('deleting a store sends its items back to All', () => {
    const { c, data, book } = setup([{ ...OLD[0]!, store: 'Aldi' }, OLD[1]!], ['Aldi']);
    expect(onAllNames(c)).toEqual(['Milk']);
    c.deleteStore('Aldi');
    expect(data.grocery.all().every((g) => g.store === null)).toBe(true);
    expect(book.book.value.stores).toEqual([]);
    expect(onAllNames(c).sort()).toEqual(['Milk', 'Roma tomatoes']);
  });

  test('renaming a store renames it on its items and keeps the view', () => {
    const { c, data } = setup([{ ...OLD[0]!, store: 'Aldi' }], ['Aldi']);
    c.show('Aldi');
    expect(c.renameStore('Aldi', 'Aldi North')).toBe(true);
    expect(data.grocery.all()[0]!.store).toBe('Aldi North');
    expect(c.state.value.view).toBe('Aldi North');
    expect(c.renameStore('Nope', 'X')).toBe(false);
  });

  test('an aisle heading folds its items away and back', () => {
    const { c } = setup();
    c.toggleAisle('DAIRY_EGGS');
    expect(c.state.value.collapsed.has('DAIRY_EGGS')).toBe(true);
    c.toggleAisle('DAIRY_EGGS');
    expect(c.state.value.collapsed.has('DAIRY_EGGS')).toBe(false);
  });

  test('a store named on a synced item joins the stores', () => {
    const { c, book } = setup([{ ...OLD[0]!, store: 'Target' }]);
    expect(book.book.value.stores).toContain('Target');
    expect(c.state.value.counts.get('Target')).toBe(1);
  });

  test('an item added to a store leaves All; back to All returns it; moving between stores keeps it off; Undo restores', () => {
    const { c, data } = setup(OLD, ['Aldi', 'Costco']);
    const before = c.snapshot();
    c.push([item(data, 'Milk')], 'Aldi');
    expect(onAllNames(c)).not.toContain('Milk');
    expect(c.state.value.onAll.length).toBe(2);
    expect(c.state.value.counts.get('Aldi')).toBe(1);
    c.restore(before);
    expect(data.grocery.all().every((g) => g.store === null)).toBe(true);
    c.push([item(data, 'Milk')], 'Aldi');
    c.push([item(data, 'Milk')], 'Costco');
    expect(onAllNames(c)).not.toContain('Milk');
    c.show('Costco');
    expect(allNames(c.state.value.storeRows)).toEqual(['Milk']);
    c.push([item(data, 'Milk')], null);
    expect(item(data, 'Milk').store).toBeNull();
    c.show(null);
    expect(c.state.value.onAll.length).toBe(3);
  });

  test('Remove N takes items off the list outright (not bought, no aisle learning) and Undo puts them back', () => {
    const { c, data, book } = setup(OLD, ['Aldi']);
    const before = c.snapshot();
    c.removeAll([item(data, 'Milk'), item(data, 'Bread')]);
    expect(data.grocery.all().length).toBe(1);
    expect(book.book.value.pathOf('Aldi').learned).toBe(false);
    c.restore(before);
    expect(data.grocery.all().length).toBe(3);
    expect(data.grocery.all().some((g) => g.checked)).toBe(false);
  });

  test('the store book survives a restart in its file; a broken file starts fresh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-book-'));
    try {
      const path = StoreBookFile.pathIn(dir.replace(/\\/g, '/'));
      const a = new StoreBookFile(nodeFiles, path);
      a.update((b) => b.add('Aldi'));
      a.typed('Milk');
      a.setScansToMaster(true);
      expect(a.continuousScan.value).toBe(false);
      a.setContinuousScan(true);
      expect(a.scanBeep.value).toBe(true);
      a.setScanBeep(false);
      expect(a.scanBeepCustom.value).toBe(false);
      a.setScanBeepCustom(true);
      const b = new StoreBookFile(nodeFiles, path);
      b.load();
      expect(b.book.value.stores).toEqual(['Aldi']);
      expect(b.history.value).toEqual(['Milk']);
      expect(b.scansToMaster.value).toBe(true);
      expect(b.continuousScan.value).toBe(true);
      expect(b.scanBeep.value).toBe(false);
      expect(b.scanBeepCustom.value).toBe(true);
      nodeFiles.write(path, new TextEncoder().encode('{broken'));
      const c = new StoreBookFile(nodeFiles, path);
      c.load();
      expect(c.book.value.stores).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Kroger search links use %20, from the same cleaned phrase as Meijer', () => {
    expect(KrogerSearch.urlForItem(groceryItem('x', 'roma tomato', 'Roma tomatoes', { category: 'PRODUCE' }))).toBe(
      'https://www.kroger.com/search?query=roma%20tomatoes',
    );
  });
});

// Todd's report (2026-12-02, store build 1013 + that day's updates): "I selected a store, but the store wasn't in my
// list.... now I can't see the list or the store". Whatever is picked, the List's view is a store the book has (or
// All), so the store pills and the list under them always have something to draw.
describe('the store picked is always one the List can draw', () => {
  test('a store with nothing in it stays picked: its list is empty, not gone', () => {
    const { c } = setup(OLD, ['Aldi']);
    c.show('Aldi');
    expect(c.state.value.view).toBe('Aldi');
    expect(c.state.value.storeRows).toEqual([]);
    expect(c.state.value.counts.get('Aldi')).toBe(0);
    expect(c.state.value.stores).toEqual(['Aldi']);
    // Adding there puts it in that store.
    c.addManual('2 lb chicken');
    expect(allNames(c.state.value.storeRows)).toEqual(['Chicken']);
    expect(c.state.value.onAll.length).toBe(3);
  });

  test('picking a store the book does not know yet adds it and shows its list (never a blank view)', () => {
    const { c, book } = setup(OLD, ['Aldi']);
    c.show('Costco');
    expect(book.book.value.stores).toEqual(['Aldi', 'Costco']);
    expect(c.state.value.view).toBe('Costco');
    expect(c.shown).toBe('Costco');
    // The name as the book keeps it, whatever the case typed.
    c.show(' aldi ');
    expect(c.state.value.view).toBe('Aldi');
    // A name that can't be a store shows All.
    c.show('   ');
    expect(c.state.value.view).toBeNull();
    c.show('All');
    expect(c.state.value.view).toBeNull();
    expect(book.book.value.stores).toEqual(['Aldi', 'Costco']);
  });

  test('a store that goes away (deleted here, on another phone or on the website) sends the List back to All', () => {
    const { c, data, book } = setup([{ ...OLD[0]!, store: 'Aldi' }, OLD[1]!], ['Aldi', 'Costco']);
    c.show('Costco');
    // Another device deleted it: the synced book drops it.
    book.update((b) => b.remove('Costco'));
    expect(c.state.value.view).toBeNull();
    expect(c.shown).toBeNull();
    c.show('Aldi');
    book.update((b) => b.remove('Aldi'));
    expect(c.state.value.view).toBeNull();
    // Its items are not lost: a store the book doesn't know stays on All.
    expect(onAllNames(c).sort()).toEqual(['Milk', 'Roma tomatoes']);
    expect(data.grocery.all().length).toBe(2);
  });

  test("switching Me | Family (the tables swap lists) keeps a store that is still there, with that list's items", () => {
    const { c, data } = setup([{ ...OLD[0]!, store: 'Aldi' }, OLD[1]!], ['Aldi']);
    c.show('Aldi');
    expect(allNames(c.state.value.storeRows)).toEqual(['Roma tomatoes']);
    // The family's list moves into the tables: nothing of it is in Aldi.
    data.grocery.replaceAll([groceryItem('f1', 'eggs', 'Eggs', { category: 'DAIRY_EGGS', manual: true })]);
    expect(c.state.value.view).toBe('Aldi');
    expect(c.state.value.storeRows).toEqual([]);
    expect(onAllNames(c)).toEqual(['Eggs']);
    // A family list naming a store this phone doesn't have brings the store with it.
    data.grocery.replaceAll([groceryItem('f2', 'flour', 'Flour', { category: 'BAKING', manual: true, store: 'Costco' })]);
    c.show('Costco');
    expect(allNames(c.state.value.storeRows)).toEqual(['Flour']);
  });

  test('a store cannot be called All; one saved before (or synced) is left out, and its items show on All', () => {
    const { c, data, book } = setup(OLD, ['Aldi']);
    expect(c.addStore('All')).toBe(false);
    expect(c.addStore(' all ')).toBe(false);
    expect(c.renameStore('Aldi', 'ALL')).toBe(false);
    expect(StoreBook.fromJson({ stores: ['All', 'Aldi'] }).stores).toEqual(['Aldi']);
    data.grocery.setStore([item(data, 'Milk').id], 'All');
    expect(book.book.value.stores).toEqual(['Aldi']);
    expect(onAllNames(c)).toContain('Milk');
  });

  test('a full book says so instead of failing quietly', () => {
    const names = Array.from({ length: StoreBook.MAX_STORES }, (_, i) => `Store ${i + 1}`);
    const { c, book } = setup(OLD, names);
    expect(book.book.value.full).toBe(true);
    expect(c.addStore('One more')).toBe(false);
    c.show('One more');
    expect(c.state.value.view).toBeNull();
  });
});

describe('clear all', () => {
  const ITEMS: GroceryItem[] = [
    groceryItem('g1', 'roma tomato', 'Roma tomatoes', { category: 'PRODUCE', manual: true }),
    groceryItem('g2', 'milk', 'Milk', { category: 'DAIRY_EGGS', manual: true }),
    groceryItem('g3', 'bread', 'Bread', { category: 'BAKERY', manual: true, store: 'Aldi' }),
    groceryItem('g4', 'egg', 'Eggs', { category: 'DAIRY_EGGS', manual: true, store: 'Aldi' }),
    groceryItem('g5', 'rice', 'Rice', { category: 'BAKING', manual: true, store: 'Costco' }),
  ];
  const names = (data: DataContainer): string[] => data.grocery.all().map((g) => g.name).sort();

  test('Clear all on All keeps store items, and Undo restores', () => {
    const { c, data } = setup(ITEMS, ['Aldi', 'Costco']);
    const targets = c.clearAllTargets();
    expect(targets.length).toBe(2);
    const before = c.snapshot();
    c.removeAll(targets);
    expect(names(data)).toEqual(['Bread', 'Eggs', 'Rice']);
    c.restore(before);
    expect(names(data)).toEqual(['Bread', 'Eggs', 'Milk', 'Rice', 'Roma tomatoes']);
  });

  test('Clear all in a store clears only that store', () => {
    const { c, data } = setup(ITEMS, ['Aldi', 'Costco']);
    c.show('Aldi');
    const targets = c.clearAllTargets();
    expect(targets.length).toBe(2);
    c.removeAll(targets);
    expect(names(data)).toEqual(['Milk', 'Rice', 'Roma tomatoes']);
  });

  // Todd's report 2026-11-30: a recipe's at-home rows outlived the rest of it.
  const SRC = 'recipe:burritos';
  const BURRITOS: GroceryItem[] = [
    groceryItem('b1', 'tortilla', 'Tortillas', { category: 'BAKERY', fromRecipes: ['Burritos'], sources: [SRC], store: 'Kroger', checked: true }),
    groceryItem('b2', 'avocado', 'Avocados', { category: 'PRODUCE', fromRecipes: ['Burritos'], sources: [SRC], store: 'Kroger', checked: true }),
    groceryItem('b3', 'cumin', 'Cumin', { category: 'SPICES', fromRecipes: ['Burritos'], sources: [SRC] }),
    groceryItem('n1', 'egg', 'Eggs', { category: 'DAIRY_EGGS', fromRecipes: ['Brownies'], sources: ['recipe:brownies'] }),
    groceryItem('m1', 'milk', 'Milk', { category: 'DAIRY_EGGS', manual: true }),
  ];
  const withPantry = (items: readonly GroceryItem[]) => {
    const r = setup(items, ['Kroger']);
    r.data.pantry.upsert([withLevel(pantryItem('p1', 'Cumin', { category: 'SPICES' }), 'FULL'), withLevel(pantryItem('p2', 'Eggs', { category: 'FRIDGE' }), 'FULL')]);
    return r;
  };

  test("a spice the cooking estimate emptied is on the list as Coquina's guess; one never cooked with says out", () => {
    const { c, data } = withPantry(BURRITOS);
    const note = (): string | null | undefined => c.state.value.toBuy.find((it) => it.name === 'Cumin')?.pantryNote;
    const cumin = (): PantryItem => data.pantry.all().find((p) => p.id === 'p1')!;
    expect(note()).toBeUndefined(); // full: at home
    data.pantry.upsert([{ ...withLevel(cumin(), 'OUT'), usesSinceRestock: 0 }]);
    expect(note()).toBe('From your pantry: out');
    data.pantry.upsert([{ ...withLevel(cumin(), 'OUT'), usesSinceRestock: 2 }]);
    expect(note()).toBe('Added by Coquina - are you out?');
    expect(PantryDraw.guessedOut(cumin())).toBe(true);
    // not something cooking drains, and a counted item: never a guess
    expect(PantryDraw.guessedOut({ ...cumin(), name: 'Eggs', category: 'FRIDGE' })).toBe(false);
    expect(PantryDraw.guessedOut(withCount(cumin(), 0))).toBe(false);
  });

  test('clearing a store takes the at-home rows of a recipe that is done, and Undo brings them back', () => {
    const { c, data } = withPantry(BURRITOS);
    expect(allNames(c.state.value.skipped).sort()).toEqual(['Cumin', 'Eggs']);
    c.show('Kroger');
    const before = c.snapshot();
    c.removeAll(c.clearAllTargets());
    expect(names(data)).toEqual(['Eggs', 'Milk']);
    c.restore(before);
    expect(names(data)).toEqual(['Avocados', 'Cumin', 'Eggs', 'Milk', 'Tortillas']);
  });

  test('Clear checked does the same', () => {
    const { c, data } = withPantry(BURRITOS);
    c.show('Kroger');
    c.clearChecked();
    expect(names(data)).toEqual(['Eggs', 'Milk']);
  });

  test('an at-home row stays while its recipe still has something to buy', () => {
    const { c, data } = withPantry([...BURRITOS, groceryItem('b4', 'rice', 'Rice', { category: 'BAKING', fromRecipes: ['Burritos'], sources: [SRC] })]);
    c.show('Kroger');
    c.clearChecked();
    expect(names(data)).toEqual(['Cumin', 'Eggs', 'Milk', 'Rice']);
  });

  test('an at-home row shared with a recipe still on the list stays', () => {
    const shared = groceryItem('b3', 'cumin', 'Cumin', { category: 'SPICES', fromRecipes: ['Burritos', 'Chili'], sources: [SRC, 'recipe:chili'] });
    const chili = groceryItem('c1', 'bean', 'Beans', { category: 'CANNED_JARRED', fromRecipes: ['Chili'], sources: ['recipe:chili'] });
    const { c, data } = withPantry([...BURRITOS.filter((it) => it.id !== 'b3'), shared, chili]);
    c.show('Kroger');
    c.clearChecked();
    expect(names(data)).toEqual(['Beans', 'Cumin', 'Eggs', 'Milk']);
  });
});

class Lookup implements BarcodeLookup {
  constructor(
    private readonly names: Record<string, string>,
    private readonly packs: Record<string, PantryPackage> = {},
  ) {}
  async lookup(code: string) {
    const n = this.names[code];
    return n === undefined ? null : { name: n, package: this.packs[code] ?? null };
  }
}

describe('barcode scan', () => {
  test('product barcodes only, and the list line puts the brand first once', () => {
    expect(isProductBarcode('5000159484695')).toBe(true);
    expect(isProductBarcode('012345678905')).toBe(true);
    expect(isProductBarcode('96385074')).toBe(true);
    expect(isProductBarcode('https://x.y')).toBe(false);
    expect(isProductBarcode('12345')).toBe(false);
    expect(productLine('Spaghetti', 'Barilla')).toBe('Barilla Spaghetti');
    expect(productLine('Barilla Spaghetti n.5', 'Barilla, Barilla G. e R.')).toBe('Barilla Spaghetti n.5');
    expect(productLine('  Peanut   butter ', '')).toBe('Peanut butter');
    expect(productLine(null, 'Heinz')).toBe('Heinz');
  });

  test('Open Food Facts: found, not found, and offline', async () => {
    const seen: string[] = [];
    const lookup = new OpenFoodFactsLookup(async (url, init) => {
      seen.push(url);
      const u = new URL(url);
      expect(u.host).toBe('world.openfoodfacts.org');
      expect(init.headers['User-Agent']!.startsWith('Coquina/')).toBe(true);
      const body = (s: string) => ({ status: 200, text: async () => s });
      if (u.pathname.includes('5000159484695')) {
        expect(u.searchParams.get('fields')).toContain('product_quantity_unit');
        return body('{"status":1,"product":{"product_name":"Spaghetti","brands":"Barilla","product_quantity":"500","product_quantity_unit":"g"}}');
      }
      if (u.pathname.includes('4006381333931')) return body('{"status":1,"product":{"product_name":"Olive oil","product_quantity":75,"product_quantity_unit":"cl"}}');
      if (u.pathname.includes('012345678905')) return body('{"status":0}');
      throw new Error('offline');
    });
    const pasta = await lookup.lookup('5000159484695');
    expect(pasta).toMatchObject({ name: 'Spaghetti', brand: 'Barilla' });
    expect(pasta!.package).toEqual(new PantryPackage(500, 'G'));
    expect((await lookup.lookup('4006381333931'))!.package).toEqual(new PantryPackage(750, 'ML'));
    expect(await lookup.lookup('012345678905')).toBeNull();
    expect(await lookup.lookup('96385074')).toBeNull();
    expect(await lookup.lookup('not a code')).toBeNull();
    expect(seen.length).toBe(4);
  });

  test('a scan adds the product to the grocery list; an unknown one goes on as "Item <code>"', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '5000159484695': 'Barilla Spaghetti' });
    expect(await addScanned(data, lookup, '5000159484695')).toBe('Barilla Spaghetti');
    expect(await addScanned(data, lookup, '96385074')).toBe('Item 96385074');
    const items = data.grocery.all();
    expect(new Set(items.map((i) => i.name))).toEqual(new Set(['Barilla Spaghetti', 'Item 96385074']));
    expect(items.every((i) => i.manual)).toBe(true);
  });

  test('a scan from the Pantry adds a spice full; the same thing again is another container (or full again), not a second row', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '0052100004648': 'Ground cumin' });
    expect(await addScannedToPantry(data, lookup, '0052100004648')).toBe('Ground cumin');
    const first = data.pantry.all()[0]!;
    expect(first).toMatchObject({ level: 'FULL', count: null }); // a spice keeps the five bars
    data.pantry.upsert([{ ...first, level: 'LOW' }]);
    // Todd (2026-12-01), "two containers of pepper": another one by default.
    const again = await scanIntoPantry(data, lookup, '0052100004648');
    expect(again).toMatchObject({ line: 'Ground cumin (now ×2)', container: 'another', slot: 1 });
    let after = data.pantry.all();
    expect(after.length).toBe(1);
    expect(after[0]).toMatchObject({ level: 'FULL', containers: [0.33, 1] });
    // The amount step sets only the new container.
    setScannedAmount(data, again.id, 3, again.slot ?? null);
    expect(data.pantry.all()[0]).toMatchObject({ containers: [0.33, 0.6] });
    // "Same one, full again": redone from before, one container, full.
    const same = chooseScanContainer(data, again, 'same')!;
    expect(same).toMatchObject({ line: 'Ground cumin (full again)', container: 'same', slot: 0 });
    after = data.pantry.all();
    expect(after[0]).toMatchObject({ level: 'FULL', fraction: 1, containers: null });
    expect(chooseScanContainer(data, same, 'another')).toMatchObject({ line: 'Ground cumin (now ×2)' });
    expect(data.pantry.all()[0]).toMatchObject({ containers: [0.33, 1] });
    undoPantryScan(data, same);
    expect(data.pantry.all()[0]).toMatchObject({ level: 'LOW', containers: null });
    expect(data.grocery.all()).toEqual([]);
  });

  test('a scan of something out is simply full again (nothing to choose); a counted one is +1', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '0052100004648': 'Ground cumin' });
    await scanIntoPantry(data, lookup, '0052100004648');
    data.pantry.setLevel(data.pantry.all()[0]!, 'OUT');
    const again = await scanIntoPantry(data, lookup, '0052100004648');
    expect(again.line).toBe('Ground cumin (full again)');
    expect(again.container).toBeUndefined();
    expect(data.pantry.all()[0]).toMatchObject({ level: 'FULL', containers: null });
  });

  test('every scan starts on bars; switched to cans, each scan of it is one more and it stays cans', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '0039400016342': 'Bush\'s Black Beans' });
    const first = await scanIntoPantry(data, lookup, '0039400016342');
    expect(first).toMatchObject({ counted: false, before: null });
    expect(data.pantry.all()[0]).toMatchObject({ count: null, level: 'FULL' });
    data.pantry.setCount(data.pantry.all()[0]!, 2); // "Count these as cans/boxes instead"
    const third = await scanIntoPantry(data, lookup, '0039400016342');
    expect(third).toMatchObject({ counted: true, line: "Bush's Black Beans (3)" });
    expect(data.pantry.all()[0]).toMatchObject({ count: 3, level: 'FULL', fraction: 1 });
    undoPantryScan(data, third);
    expect(data.pantry.all()[0]!.count).toBe(2);
    expect(scansCounted('PANTRY')).toBe(false);
  });

  test('a scanned size is shown in the person\'s units: weight stays weight, volume stays volume', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup(
      { '1': 'Black beans', '2': 'Olive oil', '3': 'Ketchup' },
      { '1': new PantryPackage(425, 'G'), '2': new PantryPackage(500, 'ML'), '3': new PantryPackage(20, 'OZ') },
    );
    data.settings.setUnitSystem('US');
    expect((await scanIntoPantry(data, lookup, '1')).line).toBe('Black beans (15 oz pack)');
    expect((await scanIntoPantry(data, lookup, '2')).line).toBe('Olive oil (16.9 fl oz pack)');
    expect((await scanIntoPantry(data, lookup, '3')).line).toBe('Ketchup (20 oz pack)'); // already US: as printed
    data.settings.setUnitSystem('METRIC');
    expect(new PantryPackage(20, 'OZ').inSystem('METRIC')).toEqual(new PantryPackage(567, 'G'));
    expect(new PantryPackage(2, 'LB').inSystem('METRIC')).toEqual(new PantryPackage(907, 'G'));
    expect(new PantryPackage(64, 'FL_OZ').inSystem('METRIC')).toEqual(new PantryPackage(1.9, 'L'));
    expect(new PantryPackage(1.5, 'KG').inSystem('US')).toEqual(new PantryPackage(3.3, 'LB'));
    expect(new PantryPackage(250, 'G').inSystem('METRIC')).toEqual(new PantryPackage(250, 'G'));
  });

  test('counted: buying it off the list adds as many as were bought', () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    data.pantry.upsert([withCount(pantryItem('beans', 'Black beans', { category: 'PANTRY' }), 1)]);
    restockFromGrocery(data, itemFromText('3 black beans'));
    expect(data.pantry.all()[0]!.count).toBe(4);
    restockFromGrocery(data, itemFromText('black beans'));
    expect(data.pantry.all()[0]!.count).toBe(5);
  });

  test('a pantry scan writes the exact package amount to quantity (2026-12-01); the note stays the person\'s', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '5000159484695': 'Barilla Spaghetti' }, { '5000159484695': new PantryPackage(500, 'G') });
    data.settings.setUnitSystem('METRIC');
    expect(await addScannedToPantry(data, lookup, '5000159484695')).toBe('Barilla Spaghetti (500 g pack)');
    const first = data.pantry.all()[0]!;
    expect(first).toMatchObject({ note: null, quantity: '500 g' });
    data.pantry.upsert([{ ...withFraction(first, 0.1), note: 'top shelf' }]);
    await addScannedToPantry(data, lookup, '5000159484695');
    const again = data.pantry.all()[0]!;
    expect(again).toMatchObject({ note: 'top shelf', quantity: '500 g' });
    expect(again.fraction).toBe(1.0);
    expect(again.usesSinceRestock).toBe(0);
  });

  test('a list scan goes to the store it was last moved to, unless scans go on the master list', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '5000159484695': 'Barilla Spaghetti', '96385074': 'Heinz Ketchup' });
    const stores = new StoreBookFile();
    stores.update((b) => b.withNames(['Meijer', 'Aldi']));
    stores.update((b) => b.pushed([itemFromText('Barilla Spaghetti')], 'Aldi'));
    expect(await addScanned(data, lookup, '5000159484695', stores)).toBe('Barilla Spaghetti (to Aldi)');
    expect(await addScanned(data, lookup, '96385074', stores)).toBe('Heinz Ketchup');
    expect(Object.fromEntries(data.grocery.all().map((i) => [i.name, i.store]))).toEqual({ 'Barilla Spaghetti': 'Aldi', 'Heinz Ketchup': null });
    stores.setScansToMaster(true);
    data.grocery.clearAll();
    expect(await addScanned(data, lookup, '5000159484695', stores)).toBe('Barilla Spaghetti');
    expect(data.grocery.all()[0]!.store).toBeNull();
  });

  test('a pantry scan gives the item id; picking bars sets how much is left (5 = full)', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const r = await scanIntoPantry(data, new Lookup({ '5000159484695': 'Barilla Spaghetti' }), '5000159484695');
    expect(r.name).toBe('Barilla Spaghetti');
    setScannedAmount(data, r.id, 2);
    expect(data.pantry.all()[0]!.fraction).toBeCloseTo(0.4, 9);
    setScannedAmount(data, r.id, 5);
    expect(data.pantry.all()[0]!.fraction).toBe(1.0);
  });

  test('continuous scan: one hold is one scan; the same code again after it was put down is a second', () => {
    const d = new ScanDebounce(2000);
    expect(d.accept('111', 0)).toBe(true);
    expect(d.accept('111', 100)).toBe(false); // the camera sees it again and again while held
    expect(d.accept('111', 1900)).toBe(false);
    expect(d.accept('111', 3800)).toBe(false); // still held: every sighting restarts the wait
    expect(d.accept('222', 3900)).toBe(true);
    expect(d.accept('111', 4000)).toBe(false); // a different code came between, but 111 never left view
    expect(d.accept('111', 6100)).toBe(true); // out of view for 2 s: the second can
    // Waiting for an amount: the held code keeps its wait going, so it is not taken the moment scanning goes on.
    d.touch('111', 7000);
    expect(d.accept('111', 8000)).toBe(false);
    d.touch('333', 8100); // a code it has not taken is not remembered
    expect(d.accept('333', 8200)).toBe(true);
  });

  test('a list scan can be undone, and an unknown one named', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '5000159484695': 'Barilla Spaghetti' });
    const known = await scanIntoGrocery(data, lookup, '5000159484695');
    expect(known).toMatchObject({ line: 'Barilla Spaghetti', known: true });
    const unknown = await scanIntoGrocery(data, lookup, '96385074');
    expect(unknown).toMatchObject({ line: 'Item 96385074', known: false });
    expect(renameGroceryScan(data, unknown, '   ')).toBeNull();
    const named = renameGroceryScan(data, unknown, 'Heinz Ketchup')!;
    expect(named.line).toBe('Heinz Ketchup');
    expect(new Set(data.grocery.all().map((i) => i.name))).toEqual(new Set(['Barilla Spaghetti', 'Heinz Ketchup']));
    undoGroceryScan(data, named);
    undoGroceryScan(data, known);
    expect(data.grocery.all()).toEqual([]);
  });

  test('a pantry scan can be undone: a new item goes, one marked full again goes back as it was; unknown ones named', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ '5000159484695': 'Barilla Spaghetti' });
    const fresh = await scanIntoPantry(data, lookup, '5000159484695');
    expect(fresh).toMatchObject({ known: true, before: null });
    data.pantry.upsert([withLevel(data.pantry.all()[0]!, 'LOW')]);
    const again = await scanIntoPantry(data, lookup, '5000159484695');
    expect(again.before!.level).toBe('LOW');
    undoPantryScan(data, again);
    expect(data.pantry.all()[0]!.level).toBe('LOW');
    undoPantryScan(data, fresh);
    expect(data.pantry.all()).toEqual([]);
    const unknown = await scanIntoPantry(data, lookup, '96385074');
    expect(unknown).toMatchObject({ name: 'Item 96385074', known: false });
    const named = renamePantryScan(data, unknown, 'Ground cumin')!;
    expect(named.name).toBe('Ground cumin');
    expect(data.pantry.all().map((p) => [p.id, p.name])).toEqual([[unknown.id, 'Ground cumin']]);
  });

  test('checking an item off fills or adds its pantry item; the check-back undoes it', () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    data.pantry.upsert([withLevel(pantryItem('p-eggs', 'Eggs', { category: 'FRIDGE' }), 'LOW')]);
    const eggs = restockFromGrocery(data, itemFromText('1 dozen eggs'))!;
    expect(eggs.id).toBe('p-eggs');
    expect(data.pantry.all()[0]!.level).toBe('FULL');
    const milk = restockFromGrocery(data, itemFromText('Milk'))!;
    expect(milk.before).toBeNull();
    expect(new Set(data.pantry.all().map((p) => p.name))).toEqual(new Set(['Eggs', 'Milk']));
    undoRestock(data, milk);
    undoRestock(data, eggs);
    const after = data.pantry.all();
    expect(after.map((p) => p.name)).toEqual(['Eggs']);
    expect(after[0]!.level).toBe('LOW');
  });

  test('the controller restocks on a check-off and undoes it on the check-back', () => {
    const { c, data } = setup([groceryItem('g1', 'milk', 'Milk', { category: 'DAIRY_EGGS', manual: true, store: 'Aldi' })], ['Aldi']);
    c.show('Aldi');
    c.setChecked(item(data, 'Milk'), true);
    expect(data.pantry.all().map((p) => p.name)).toEqual(['Milk']);
    c.setChecked(item(data, 'Milk'), false);
    expect(data.pantry.all()).toEqual([]);
  });
});
