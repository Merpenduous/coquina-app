// Todd (2026-12-01, testing the scanner): "it's getting numbers only, then it needs to go backup naming methods".
// A product name that is just digits (often the barcode itself) counts as unknown, so the naming step shows.
import { describe, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import {
  BarcodeNames,
  isUsableProductName,
  OpenFoodFactsLookup,
  RememberingLookup,
  ScanDebounce,
  renamePantryScan,
  scanIntoGrocery,
  scanIntoPantry,
  type BarcodeLookup,
} from '../../src/grocery/barcode';
import { pantryItem } from '../../src/model/models';
import { nodeSql } from '../data/nodeSql';

const CODE = '041196010015'; // a 12-digit UPC-A

class Lookup implements BarcodeLookup {
  constructor(private readonly names: Record<string, string>) {}
  async lookup(code: string) {
    const n = this.names[code];
    return n === undefined ? null : { name: n, package: null };
  }
}

/** Open Food Facts answering every code with product. */
const off = (product: Record<string, unknown>) =>
  new OpenFoodFactsLookup(async () => ({ status: 200, text: async () => JSON.stringify({ status: 1, product }) }));

describe('numbers-only product names', () => {
  test('the rule: 2+ letters, no barcode digits, not "Item <digits>"', () => {
    expect(isUsableProductName('7UP', CODE)).toBe(true);
    expect(isUsableProductName('V8 Original', CODE)).toBe(true);
    expect(isUsableProductName('Barilla Spaghetti n.5', '8076800195057')).toBe(true);
    expect(isUsableProductName('Thé vert', null)).toBe(true);
    expect(isUsableProductName('お茶', null)).toBe(true); // letters in any script
    expect(isUsableProductName(CODE, CODE)).toBe(false);
    expect(isUsableProductName('  0041196010  ', null)).toBe(false);
    expect(isUsableProductName('Item 0041196010', null)).toBe(false);
    expect(isUsableProductName(`Item ${CODE}`, CODE)).toBe(false);
    expect(isUsableProductName('Item 96385074', null)).toBe(false);
    expect(isUsableProductName('041196010 Beans', null)).toBe(false); // a barcode-length run of digits
    expect(isUsableProductName(`${CODE} Beans`, CODE)).toBe(false); // holds the code
    expect(isUsableProductName('Beans 41196010015', CODE)).toBe(false); // the code without its leading zero
    expect(isUsableProductName('Beans 196010', '00000196010')).toBe(false); // a short code without its zeros
    expect(isUsableProductName('V8', CODE)).toBe(false); // one letter
    expect(isUsableProductName('123-45', null)).toBe(false);
    expect(isUsableProductName('', CODE)).toBe(false);
    expect(isUsableProductName(null, CODE)).toBe(false);
  });

  // Todd (2026-12-01): "make it auto suggest say it, or OCR if the name of the item has 4 or more numbers in it in a row".
  test('a run of 4+ digits anywhere in the name sends it to the naming step', async () => {
    expect(isUsableProductName("Hunt's 0041196010", CODE)).toBe(false);
    expect(isUsableProductName('Diced Tomatoes 1234', CODE)).toBe(false);
    expect(isUsableProductName('Clif Bar 2024', CODE)).toBe(false); // 4 digits in a row, by Todd's rule
    expect(isUsableProductName('7UP', CODE)).toBe(true);
    expect(isUsableProductName('V8 Original 46 oz', CODE)).toBe(true); // only 2 digits in a row
    expect(isUsableProductName('A1 Steak Sauce', CODE)).toBe(true);
    expect(isUsableProductName('Beans 123', CODE)).toBe(true); // 3 is fine
    expect(await off({ product_name: 'Diced Tomatoes 1234' }).lookup(CODE)).toBeNull();
    expect((await off({ product_name: 'Diced Tomatoes 1234', brands: "Hunt's" }).lookup(CODE))!.name).toBe("Hunt's");

    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ [CODE]: "Hunt's 0041196010", '0051000012616': 'V8 Original 46 oz' });
    expect(await scanIntoGrocery(data, lookup, CODE)).toMatchObject({ line: `Item ${CODE}`, known: false });
    expect(await scanIntoGrocery(data, lookup, '0051000012616')).toMatchObject({ line: 'V8 Original 46 oz', known: true });

    // Remembered names: never kept, and an older stored one falls through.
    const names = new BarcodeNames();
    names.remember(CODE, 'Diced Tomatoes 1234');
    expect(names.nameOf(CODE)).toBeNull();
    const stale = { nameOf: () => 'Clif Bar 2024' } as unknown as BarcodeNames;
    expect(await new RememberingLookup(stale, new Lookup({})).lookup(CODE)).toBeNull();

    // The pantry: such a name asks for a name too, even with that item already there.
    const pantry = DataContainer.inMemory(nodeSql(), nodeSql());
    pantry.pantry.upsert([pantryItem('p-hunts', 'Diced Tomatoes 1234', { category: 'PANTRY' })]);
    expect(await scanIntoPantry(pantry, new Lookup({ [CODE]: 'Diced Tomatoes 1234' }), CODE)).toMatchObject({ known: false });
  });

  test('Open Food Facts: a digits-only or barcode name is unknown; a real brand alone still names it', async () => {
    expect(await off({ product_name: '0041196010' }).lookup(CODE)).toBeNull();
    expect(await off({ product_name: CODE, brands: CODE }).lookup(CODE)).toBeNull();
    expect(await off({ product_name: '12345', brands: '678' }).lookup(CODE)).toBeNull();
    expect(await off({ product_name: '041196010 Beans' }).lookup(CODE)).toBeNull();
    expect(await off({ product_name: '0041196010' }).lookup(CODE)).toBeNull();
    expect((await off({ product_name: CODE, brands: 'Bush’s' }).lookup(CODE))!.name).toBe('Bush’s');
    expect(await off({ product_name: 'Original', brands: 'V8' }).lookup(CODE)).toMatchObject({ name: 'V8 Original', brand: 'V8' });
    expect((await off({ product_name: '7UP' }).lookup(CODE))!.name).toBe('7UP');
  });

  test('a scan with a numbers-only name asks for a name, on the list and in the pantry', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const lookup = new Lookup({ [CODE]: CODE, '0012000001291': '7UP', '0051000012616': 'V8 Original' });
    expect(await scanIntoGrocery(data, lookup, CODE)).toMatchObject({ line: `Item ${CODE}`, known: false });
    expect(await scanIntoGrocery(data, lookup, '0051000012616')).toMatchObject({ line: 'V8 Original', known: true });
    expect(await scanIntoPantry(data, lookup, CODE)).toMatchObject({ name: `Item ${CODE}`, known: false });
    expect(await scanIntoPantry(data, lookup, '0012000001291')).toMatchObject({ name: '7UP', known: true });
  });

  test('rescanning an item already called "Item <code>" asks again, and naming it renames that item', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    data.pantry.upsert([pantryItem('p-old', `Item ${CODE}`, { category: 'PANTRY' })]);
    const scan = await scanIntoPantry(data, new Lookup({}), CODE);
    expect(scan).toMatchObject({ id: 'p-old', known: false });
    renamePantryScan(data, scan, 'Black beans');
    expect(data.pantry.all().map((p) => [p.id, p.name])).toEqual([['p-old', 'Black beans']]);
  });

  test('a numbers-only name is never remembered for a barcode, nor used if one was', async () => {
    const names = new BarcodeNames();
    names.remember(CODE, CODE);
    names.remember('96385074', '12345');
    expect(names.nameOf(CODE)).toBeNull();
    expect(names.nameOf('96385074')).toBeNull();
    names.remember(CODE, 'Black beans');
    expect(names.nameOf(CODE)).toBe('Black beans');
    // A stored junk name (an older app) falls through to the inner lookup.
    const stale = { nameOf: () => CODE } as unknown as BarcodeNames;
    expect(await new RememberingLookup(stale, new Lookup({ [CODE]: 'Bush’s Black Beans' })).lookup(CODE)).toEqual({ name: 'Bush’s Black Beans', package: null });
  });
});

describe('one hold is one scan', () => {
  test('a held can, reported every 100 ms for 6 s with a few dropped frames, scans once', () => {
    const d = new ScanDebounce(2000);
    let taken = 0;
    for (let now = 0; now <= 6000; now += 100) {
      if (now % 1300 === 0 || now % 1700 === 0) continue; // the camera drops it now and then
      if (d.accept(CODE, now)) taken++;
    }
    expect(taken).toBe(1);
    expect(d.accept(CODE, 8100)).toBe(true); // put down for 2 s: the next can
  });

  test('the wait runs from the last sighting, waiting or not', () => {
    const d = new ScanDebounce(2000);
    expect(d.accept(CODE, 0)).toBe(true);
    d.touch(CODE, 1900); // seen while the Pantry waits for Done
    d.touch(CODE, 3800);
    expect(d.accept(CODE, 5000)).toBe(false); // still in view after Done: not a second scan
    expect(d.accept(CODE, 7100)).toBe(true);
  });

  test('UPC-A and EAN-13 readings of one package are one code; two packages in view do not take turns', () => {
    const d = new ScanDebounce(2000);
    expect(d.accept('041196010015', 0)).toBe(true);
    expect(d.accept('0041196010015', 100)).toBe(false);
    expect(d.accept('041196010015', 200)).toBe(false);
    expect(d.accept('5000159484695', 300)).toBe(true); // a different code: at once
    for (let now = 400; now < 3000; now += 100) expect(d.accept(now % 200 === 0 ? '041196010015' : '5000159484695', now)).toBe(false);
  });
});
