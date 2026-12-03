// Todd (2026-12-01): "do you have the brand name as a field being tracked?" -> "Store it properly" (a brand field on
// pantry and grocery items, brands moved out of notes) and "Make it usable" (sort/search by brand, shopping searches).
import { describe, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { brandedQuery } from '../../src/grocery/brandQuery';
import { GroceryLists } from '../../src/grocery/merger';
import { FakeKrogerApi, KrogerCartController } from '../../src/grocery/krogerApi';
import { scanIntoPantry } from '../../src/grocery/barcode';
import { PantryPackage } from '../../src/pantry/package';
import { PantryDraw } from '../../src/pantry/draw';
import { KrogerSearch } from '../../src/grocery/groceryList';
import { MeijerSearch } from '../../src/grocery/meijerSearch';
import { AzureSearch, WalmartSearch, stepShopStops } from '../../src/grocery/stepShop';
import { groceryItem, groceryItemFromJson, groceryItemToJson, pantryItem, pantryItemFromJson, pantryItemToJson, recipe } from '../../src/model/models';
import { ingredient } from '../../src/model/units';
import {
  NO_BRAND,
  detailsFromNote,
  detailsOutOfNotes,
  knownBrandSet,
  looksLikeBrand,
  moveBrandsOutOfNotes,
  pantryByBrand,
  pantryMatches,
} from '../../src/pantry/brand';
import { HaveEverything } from '../../src/pantry/haveEverything';
import { WhatCanIMake } from '../../src/pantry/whatCanIMake';
import { editedPantryItem, newPantryItem, pantryAZ, pantryGroceryItem, pantryView } from '../../src/pantry/pantryScreen';
import { PantryTidy, pantryMergeSummary } from '../../src/tidy/pantryTidy';
import { nodeSql } from '../data/nodeSql';

const known = knownBrandSet();
const fresh = () => DataContainer.inMemory(nodeSql(), nodeSql());

// The cases the website repo's firebase/tools/migrate-brand-field.js checks its port against (keep the two in step).
export const NOTE_CASES: readonly (readonly [string | null, { brand: string | null; quantity: string | null; note: string | null } | null])[] = [
  // the scanner's shape: size, then brand
  ["8 oz pack · Lawry's", { brand: "Lawry's", quantity: '8 oz', note: null }],
  ['500 g pack · Hacendado', { brand: 'Hacendado', quantity: '500 g', note: null }],
  ['1.5 l pack · Great Value', { brand: 'Great Value', quantity: '1.5 l', note: null }],
  // size only
  ['1.7 oz pack', { brand: null, quantity: '1.7 oz', note: null }],
  ['2 lb pack', { brand: null, quantity: '2 lb', note: null }],
  // brand only (known)
  ["Lawry's", { brand: "Lawry's", quantity: null, note: null }],
  ['mccormick', { brand: 'mccormick', quantity: null, note: null }],
  // extra free text stays in the note
  ['16 oz pack · use by Thu · McCormick', { brand: 'McCormick', quantity: '16 oz', note: 'use by Thu' }],
  ['8 oz pack · use by Thu', { brand: null, quantity: '8 oz', note: 'use by Thu' }],
  ['8 oz pack · Opened Monday 3rd', { brand: null, quantity: '8 oz', note: 'Opened Monday 3rd' }],
  ["opened · Lawry's", { brand: "Lawry's", quantity: null, note: 'opened' }],
  // ambiguous: left exactly as it is
  ['Hacendado', null],
  ['Opened', null],
  ['use by Thu', null],
  ['opened · Hacendado', null],
  ['Costco size, opened.', null],
  ['8 ounces', null],
  ['', null],
  [null, null],
];

describe('moving the brand and size out of the note', () => {
  test('every case (scanner shape, size only, brand only, extra text, ambiguous)', () => {
    for (const [note, want] of NOTE_CASES) expect([note, detailsFromNote(note, known)]).toEqual([note, want]);
  });

  test('a brand-only note moves when the brand is known (the list, the barcode memory, other items)', () => {
    expect(detailsFromNote('Hacendado', knownBrandSet(['Hacendado']))).toEqual({ brand: 'Hacendado', quantity: null, note: null });
    expect(detailsFromNote('Hacendado', knownBrandSet([], ['hacendado']))).toEqual({ brand: 'Hacendado', quantity: null, note: null });
    expect(looksLikeBrand("Frank's RedHot")).toBe(true);
    expect(looksLikeBrand('Good & Gather')).toBe(true);
    expect(looksLikeBrand('use by Thu')).toBe(false);
    expect(looksLikeBrand('Opened Dec 3')).toBe(false);
  });

  test('items that already have a brand or a size are left alone; running again changes nothing', () => {
    const items = [
      pantryItem('1', 'Seasoned salt', { note: "8 oz pack · Lawry's" }),
      pantryItem('2', 'Paprika', { note: 'McCormick', brand: 'Badia' }),
      pantryItem('3', 'Cumin', { note: 'use by Thu' }),
      pantryItem('4', 'Flour', { note: 'Gold Medal', quantity: '5 lb' }),
    ];
    const moved = detailsOutOfNotes(items, known);
    expect(moved.map((p) => [p.id, p.brand, p.quantity, p.note])).toEqual([['1', "Lawry's", '8 oz', null]]);
    const after = items.map((p) => moved.find((m) => m.id === p.id) ?? p);
    expect(detailsOutOfNotes(after, known)).toEqual([]);
  });

  test('once per phone, through the pantry (synced as ordinary edits); an empty pantry is not done yet', () => {
    const data = fresh();
    expect(moveBrandsOutOfNotes(data)).toBe(0);
    expect(data.settings.detailsMoved.value).toBe(false);
    data.pantry.upsert([
      pantryItem('1', 'Seasoned salt', { note: "8 oz pack · Lawry's" }),
      pantryItem('2', 'Olive oil', { note: 'Hacendado' }),
      pantryItem('3', 'Cumin', { note: 'use by Thu' }),
      pantryItem('5', 'Paprika', { note: '1.7 oz pack' }),
    ]);
    expect(moveBrandsOutOfNotes(data, ['Hacendado'])).toBe(3);
    expect(data.settings.detailsMoved.value).toBe(true);
    const byId = new Map(data.pantry.all().map((p) => [p.id, p]));
    expect(byId.get('1')).toMatchObject({ brand: "Lawry's", quantity: '8 oz', note: null });
    expect(byId.get('2')).toMatchObject({ brand: 'Hacendado', quantity: null, note: null });
    expect(byId.get('3')).toMatchObject({ brand: null, quantity: null, note: 'use by Thu' });
    expect(byId.get('5')).toMatchObject({ brand: null, quantity: '1.7 oz', note: null });
    // the package size still reads the same after the move
    expect(PantryPackage.ofItem(byId.get('5')!)).toEqual(PantryPackage.inNote('1.7 oz pack'));
    // the flag: never again on this phone
    data.pantry.upsert([pantryItem('4', 'Thyme', { note: '2 oz pack · McCormick' })]);
    expect(moveBrandsOutOfNotes(data)).toBe(0);
    expect(data.pantry.all().find((p) => p.id === '4')!.brand).toBeNull();
  });
});

describe('the package size field', () => {
  test('PantryPackage reads quantity, else (not moved yet) the start of the note', () => {
    expect(PantryPackage.ofItem({ quantity: '8 oz', note: null })).toEqual(new PantryPackage(8, 'OZ'));
    expect(PantryPackage.ofItem({ quantity: null, note: '8 oz pack · x' })).toEqual(new PantryPackage(8, 'OZ'));
    expect(PantryPackage.ofItem({ quantity: '500 g', note: '8 oz pack' })).toEqual(new PantryPackage(500, 'G'));
    expect(PantryPackage.ofItem({ quantity: 'a jar', note: null })).toBeNull();
    expect(new PantryPackage(1.7, 'OZ').quantity).toBe('1.7 oz');
  });

  test('cooking draws exactly from quantity', () => {
    const r = recipe('r', 'Rub', { ingredients: [ingredient('Paprika', { amount: { min: 0.5, max: null }, unit: 'OZ' })] });
    const uses = PantryDraw.draw(r, [pantryItem('1', 'Paprika', { category: 'SPICES', quantity: '2 oz' })], 0);
    expect(uses[0]!.after.fraction).toBeCloseTo(0.75, 5);
  });

  test('the edit dialog: size in quantity, note separate; an old size leaves the note when the size changes', () => {
    const p = pantryItem('1', 'Salt', { note: '8 oz pack · use by Thu' });
    const e = editedPantryItem(p, 'Salt', p.category, new PantryPackage(16, 'OZ'))!;
    expect(e).toMatchObject({ quantity: '16 oz', note: 'use by Thu' });
    const n = editedPantryItem(e, 'Salt', p.category, new PantryPackage(16, 'OZ'), undefined, ' keep dry ')!;
    expect(n).toMatchObject({ quantity: '16 oz', note: 'keep dry' });
    expect(editedPantryItem(n, 'Salt', p.category, new PantryPackage(16, 'OZ'), undefined, 'keep dry')).toBeNull();
  });

  test('a scan writes the size to quantity, the brand to brand, and no note', async () => {
    const data = fresh();
    await scanIntoPantry(data, { lookup: async () => ({ name: 'Seasoned Salt', brand: "Lawry's", package: new PantryPackage(8, 'OZ') }) }, '0051000012616');
    expect(data.pantry.all()[0]).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's", quantity: '8 oz', note: null });
  });

  test('new items from the Add dialog keep the size in quantity', () => {
    expect(newPantryItem('Rice', 'PANTRY', 5, new PantryPackage(2, 'LB'))).toMatchObject({ quantity: '2 lb', note: null });
  });
});

describe('the brand field', () => {
  test('JSON: written only when set, read leniently; old JSON reads as no brand', () => {
    const p = pantryItem('1', 'Salt', { brand: 'Morton' });
    expect(pantryItemToJson(p)['brand']).toBe('Morton');
    expect('brand' in pantryItemToJson(pantryItem('1', 'Salt'), true)).toBe(false);
    expect(pantryItemFromJson({ id: '1', name: 'Salt' }).brand).toBeNull();
    expect(pantryItemFromJson({ id: '1', name: 'Salt', brand: 42 }).brand).toBeNull();
    expect(pantryItemFromJson({ id: '1', name: 'Salt', brand: '  Morton ' }).brand).toBe('Morton');
    const g = groceryItem('g', 'salt', 'Salt', { brand: 'Morton' });
    expect(groceryItemFromJson(groceryItemToJson(g)).brand).toBe('Morton');
    expect('brand' in groceryItemToJson(groceryItem('g', 'salt', 'Salt'), true)).toBe(false);
  });

  test('stored on the phone in pantry_brands, read back with the item', () => {
    const data = fresh();
    data.pantry.upsert([pantryItem('1', 'Salt', { brand: 'Morton' })]);
    expect(data.db.pantry.brandOf('1')).toBe('Morton');
    expect(data.pantry.all()[0]!.brand).toBe('Morton');
    data.pantry.upsert([{ ...data.pantry.all()[0]!, brand: null }]);
    expect(data.db.pantry.brandOf('1')).toBeNull();
  });

  test('the edit dialog sets, keeps or clears the brand', () => {
    const p = pantryItem('1', 'Salt', { brand: 'Morton' });
    expect(editedPantryItem(p, 'Salt', p.category, null)).toBeNull();
    expect(editedPantryItem(p, 'Salt', p.category, null, 'Morton')).toBeNull();
    expect(editedPantryItem(p, 'Salt', p.category, null, ' Diamond  Crystal ')!.brand).toBe('Diamond Crystal');
    expect(editedPantryItem(p, 'Salt', p.category, null, '')!.brand).toBeNull();
    expect(editedPantryItem(p, 'Sea salt', p.category, null)!.brand).toBe('Morton');
  });

  test('"Add to grocery list" from the pantry carries the brand', () => {
    expect(pantryGroceryItem(pantryItem('1', 'Seasoned salt', { brand: "Lawry's" })).brand).toBe("Lawry's");
  });

  test('two brands of one thing stay two lines on the list; one brand joins a line without one', () => {
    const a = groceryItem('a', 'salt', 'Salt', { brand: 'Morton' });
    const b = groceryItem('b', 'salt', 'Salt', { brand: 'Diamond Crystal' });
    expect(GroceryLists.merge([a], [b])).toHaveLength(2);
    const plain = groceryItem('c', 'salt', 'Salt');
    const merged = GroceryLists.merge([plain], [a]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.brand).toBe('Morton');
  });
});

describe('search and the Brand sort', () => {
  const items = [
    pantryItem('1', 'Seasoned salt', { brand: "Lawry's" }),
    pantryItem('2', 'Garlic salt', { brand: "lawry's" }),
    pantryItem('3', 'Paprika', { brand: 'McCormick' }),
    pantryItem('4', 'Cumin'),
    pantryItem('5', 'Black pepper', { brand: 'Badia' }),
  ];

  test('search matches the brand as well as the name', () => {
    expect(pantryMatches(items[0]!, 'lawry')).toBe(true);
    expect(pantryAZ(items, 'lawry').map((p) => p.id)).toEqual(['2', '1']);
    expect(pantryView(items, 'mccormick').groups.flatMap(([, l]) => l.map((p) => p.id))).toEqual(['3']);
    expect(pantryAZ(items, 'cumin').map((p) => p.id)).toEqual(['4']);
  });

  test('grouped by brand A-Z (case ignored), items A-Z inside, no brand last', () => {
    expect(pantryByBrand(items, '').map(([b, l]) => [b, l.map((p) => p.name)])).toEqual([
      ['Badia', ['Black pepper']],
      ["Lawry's", ['Garlic salt', 'Seasoned salt']],
      ['McCormick', ['Paprika']],
      [NO_BRAND, ['Cumin']],
    ]);
    expect(pantryByBrand(items, 'salt').map(([b]) => b)).toEqual(["Lawry's"]);
  });
});

describe('shopping searches', () => {
  const branded = groceryItem('a', 'seasoned salt', 'Seasoned salt', { brand: "Lawry's" });
  const plain = groceryItem('b', 'seasoned salt', 'Seasoned salt');

  test('"brand product" with a brand, the product alone without', () => {
    expect(MeijerSearch.query(branded)).toBe("lawry's seasoned salt");
    expect(MeijerSearch.query(plain)).toBe('seasoned salt');
    expect(brandedQuery("Lawry's", "lawry's seasoned salt")).toBe("lawry's seasoned salt");
    expect(brandedQuery(null, 'salt')).toBe('salt');
    expect(brandedQuery('  ', 'salt')).toBe('salt');
  });

  test('every store: Meijer, Walmart, Azure Standard step-through and the Kroger link and cart search', () => {
    expect(MeijerSearch.urlForItem(branded)).toBe("https://www.meijer.com/shopping/search.html?text=lawry%27s%20seasoned%20salt");
    expect(WalmartSearch.urlForItem(branded)).toBe("https://www.walmart.com/search?q=lawry%27s%20seasoned%20salt");
    expect(AzureSearch.urlForItem(plain)).toBe('https://www.azurestandard.com/shop/search/seasoned%20salt');
    expect(stepShopStops('meijer', [branded, plain], { enabled: true }).map((s) => s.query)).toEqual(["lawry's seasoned salt", 'seasoned salt']);
    expect(KrogerSearch.urlForItem(branded)).toBe("https://www.kroger.com/search?query=lawry%27s%20seasoned%20salt");
    const cart = new KrogerCartController(new FakeKrogerApi(new Map()), []);
    expect(cart.searchTermOf(branded)).toBe("lawry's seasoned salt");
    expect(cart.searchTermOf(plain)).toBe('seasoned salt');
  });
});

describe('recipes match the pantry by name only', () => {
  test('a brand never stops "Have everything" or What can I make from matching', () => {
    const pancakes = recipe('p', 'Pancakes', { ingredients: [ingredient('Flour'), ingredient('Eggs')] });
    const pantry = [pantryItem('1', 'Flour', { brand: 'King Arthur' }), pantryItem('2', 'Eggs', { brand: 'Eggland\'s Best' })];
    expect([...HaveEverything.readyIds([pancakes], pantry)]).toEqual(['p']);
    expect(WhatCanIMake.of([pancakes], pantry)[0]!.missing).toEqual([]);
    // a grocery line with a brand is still skipped when the pantry has it
    const [toBuy, skipped] = GroceryLists.skipPantry([groceryItem('g', 'flour', 'Flour', { brand: 'Gold Medal' })], pantry);
    expect(toBuy).toHaveLength(0);
    expect(skipped).toHaveLength(1);
  });
});

describe('Tidy pantry', () => {
  test('duplicates keep the kept row\'s brand; the preview names the others', () => {
    const rows = [
      pantryItem('1', 'Seasoned salt', { category: 'SPICES', brand: "Lawry's", fraction: 1.0 }),
      pantryItem('2', 'Seasoned Salt', { category: 'SPICES', brand: 'Great Value', level: 'HALF', fraction: 0.6 }),
    ];
    const [m] = PantryTidy.merges(rows);
    expect(m!.merged.brand).toBe("Lawry's");
    expect(pantryMergeSummary(m!)).toBe("Seasoned salt ×2 → one item with 2 containers · brands: Lawry's, Great Value");
  });

  test('a kept row without a brand takes the other row\'s, and one brand is not called out', () => {
    const rows = [
      pantryItem('1', 'Cumin', { category: 'SPICES', fraction: 1.0 }),
      pantryItem('2', 'cumin', { category: 'SPICES', brand: 'Badia', level: 'LOW', fraction: 0.2 }),
    ];
    const [m] = PantryTidy.merges(rows);
    expect(m!.merged.brand).toBe('Badia');
    expect(pantryMergeSummary(m!)).not.toContain('brands');
  });
});

test('the dialog on an item whose size is still in its note: the size moves to quantity, nothing is lost', () => {
  const p = pantryItem('1', 'Salt', { note: '8 oz pack · keep dry' });
  // the dialog shows Size "8 oz" and Note "keep dry"
  const e = editedPantryItem(p, 'Salt', p.category, PantryPackage.typed('8 oz'), '', 'keep dry')!;
  expect(e).toMatchObject({ quantity: '8 oz', note: 'keep dry', brand: null });
});

test('the list: brand and note under the name, editable; checking off a branded line restocks the pantry with it', async () => {
  const { restockFromGrocery } = await import('../../src/grocery/groceryList');
  const { groceryDetailLine, pantryDetailLine } = await import('../../src/pantry/brand');
  const data = fresh();
  data.grocery.addItems([groceryItem('g', 'seasoned salt', 'Seasoned salt')]);
  data.grocery.setDetails('g', " Lawry's ", 'the big one');
  const g = data.grocery.all()[0]!;
  expect(g).toMatchObject({ brand: "Lawry's", note: 'the big one' });
  expect(groceryDetailLine(g)).toBe("Lawry's · the big one");
  restockFromGrocery(data, g);
  expect(data.pantry.all()[0]).toMatchObject({ name: 'Seasoned salt', brand: "Lawry's" });
  expect(pantryDetailLine({ brand: "Lawry's", quantity: '8 oz' })).toBe("Lawry's · 8 oz");
  data.grocery.setDetails('g', '', '');
  expect(data.grocery.all()[0]).toMatchObject({ brand: null, note: null });
});
