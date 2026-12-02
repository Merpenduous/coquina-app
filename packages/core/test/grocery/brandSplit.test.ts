// Todd (2026-12-01): "could the scanner figure out Lawry's as the brand, and Seasoned Salt as the thing?"
// The item's name is the product; the brand goes in its own field (2026-12-01, "Store it properly"), the note keeps
// the package size only.
import { describe, expect, test } from 'vitest';
import { ScanWords, BarcodeNames, OpenFoodFactsLookup, RememberingLookup, nameFromLabel, scanBrand, scanIntoPantry, scanNote, scanItem, type BarcodeLookup } from '../../src/grocery/barcode';
import { AiResponses } from '../../src/ai/functionsAiGateway';
import { DataContainer } from '../../src/data/dataContainer';
import { FileText, memoryFiles } from '../../src/data/filePort';
import { PantryPackage } from '../../src/pantry/package';
import { nodeSql } from '../data/nodeSql';

const CODE = '0051000012616';
const off = (product: Record<string, unknown>) =>
  new OpenFoodFactsLookup(async () => ({ status: 200, text: async () => JSON.stringify({ status: 1, product }) }));
const fresh = () => DataContainer.inMemory(nodeSql(), nodeSql());
class Fixed implements BarcodeLookup {
  constructor(private readonly p: { name: string; brand: string; package: PantryPackage | null } | null) {}
  async lookup() {
    return this.p;
  }
}

describe('brand and product apart', () => {
  test('Open Food Facts: the product is the name, the first brand is the brand', async () => {
    expect(await off({ product_name: 'Seasoned Salt', brands: "Lawry's,Unilever" }).lookup(CODE)).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's" });
    // a name that starts with the brand loses it
    expect(await off({ product_name: "Lawry's Seasoned Salt", brands: "Lawry's" }).lookup(CODE)).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's" });
    // spices keep the product as the name
    expect(await off({ product_name: 'Morton Salt', brands: 'Morton' }).lookup(CODE)).toMatchObject({ name: 'Salt', brand: 'Morton' });
    expect(await off({ product_name: 'McCormick Paprika', brands: 'McCormick' }).lookup(CODE)).toMatchObject({ name: 'Paprika', brand: 'McCormick' });
    // a leftover that is only a generic word keeps the whole name as the product
    expect(await off({ product_name: 'V8 Original', brands: 'V8' }).lookup(CODE)).toMatchObject({ name: 'V8 Original', brand: 'V8' });
    expect(await off({ product_name: 'Barilla Spaghetti', brands: 'Barilla' }).lookup(CODE)).toMatchObject({ name: 'Spaghetti', brand: 'Barilla' });
    expect(await off({ product_name: 'Classic', brands: 'Heinz' }).lookup(CODE)).toMatchObject({ name: 'Heinz Classic', brand: 'Heinz' });
    expect(await off({ product_name: 'Seasoned Salt' }).lookup(CODE)).toMatchObject({ name: 'Seasoned Salt', brand: '' });
  });

  test('Open Food Facts: no usable product name falls back to the brand alone as the name', async () => {
    expect(await off({ brands: "Lawry's" }).lookup(CODE)).toMatchObject({ name: "Lawry's", brand: '' });
    expect(await off({ product_name: CODE, brands: "Lawry's" }).lookup(CODE)).toMatchObject({ name: "Lawry's", brand: '' });
    expect(await off({ product_name: '0041196010', brands: '12345' }).lookup(CODE)).toBeNull();
  });

  test('the note: size first, then the brand, never the brand twice', () => {
    const pack = new PantryPackage(8, 'OZ');
    expect(scanNote(null, "Lawry's", pack)).toBe(`${pack.label} · Lawry's`);
    expect(scanNote(null, "Lawry's", null)).toBe("Lawry's");
    expect(scanNote(null, '', pack)).toBe(pack.label);
    expect(scanNote(null, '', null)).toBeNull();
    const once = scanNote(null, "Lawry's", pack);
    expect(scanNote(once, "Lawry's", pack)).toBe(once);
    expect(scanNote(once, "LAWRY'S", null)).toBe(once);
    expect(scanNote('opened', "Lawry's", null)).toBe("opened · Lawry's");
  });

  test('a pantry scan: name is the product, brand and size in their fields, no note', async () => {
    const data = fresh();
    const lookup = new Fixed({ name: 'Seasoned Salt', brand: "Lawry's", package: new PantryPackage(8, 'OZ') });
    const first = await scanIntoPantry(data, lookup, CODE);
    expect(first).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's" });
    const item = data.pantry.all()[0]!;
    expect(item.name).toBe('Seasoned Salt');
    expect(item.note).toBeNull();
    expect(item.quantity).toBe('8 oz');
    expect(item.brand).toBe("Lawry's");
    await scanIntoPantry(data, lookup, CODE);
    expect(data.pantry.all()).toHaveLength(1);
    expect(data.pantry.all()[0]).toMatchObject({ note: item.note, brand: "Lawry's" });
    // a scan that knows no brand keeps the item's own
    await scanIntoPantry(data, new Fixed({ name: 'Seasoned Salt', brand: '', package: null }), CODE);
    expect(data.pantry.all()[0]!.brand).toBe("Lawry's");
  });

  test('a spoken name is the name only: no brand', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const r = await scanItem(data, new Fixed({ name: 'Seasoned Salt', brand: "Lawry's", package: null }), names, 'pantry', CODE, 'Salt');
    expect(scanBrand(r)).toBe('');
    expect(data.pantry.all()[0]).toMatchObject({ note: null, brand: null });
  });

  test('a grocery scan sets the list item\'s brand', async () => {
    const data = fresh();
    const r = await scanItem(data, new Fixed({ name: 'Seasoned Salt', brand: "Lawry's", package: new PantryPackage(8, 'OZ') }), new BarcodeNames(), 'grocery', CODE);
    expect(scanBrand(r)).toBe("Lawry's");
    expect(data.grocery.all()[0]).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's" });
    // unknown brand: none
    const data2 = fresh();
    await scanItem(data2, new Fixed({ name: 'Seasoned Salt', brand: '', package: null }), new BarcodeNames(), 'grocery', CODE);
    expect(data2.grocery.all()[0]!.brand).toBeNull();
  });

  test('a label read with a brand: the name is the product, the brand in the brand field and remembered; an old server sends none', async () => {
    const files = memoryFiles();
    const path = BarcodeNames.pathIn('/files');
    const names = new BarcodeNames(files, path);
    const data = fresh();
    const scan = await scanItem(data, new Fixed(null), names, 'pantry', CODE);
    const named = nameFromLabel(data, names, CODE, scan, 'Seasoned Salt', null, "Lawry's");
    expect(named).not.toBeNull();
    expect(scanBrand(named!)).toBe("Lawry's");
    expect(data.pantry.all()[0]).toMatchObject({ name: 'Seasoned Salt', note: null, brand: "Lawry's" });
    expect(new BarcodeNames(files, path).brandOf(CODE)).toBe("Lawry's");
    const again = await new RememberingLookup(new BarcodeNames(files, path), new Fixed(null)).lookup(CODE);
    expect(again).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's" });
    // no brand (old server)
    const data2 = fresh();
    const n2 = new BarcodeNames();
    const s2 = await scanItem(data2, new Fixed(null), n2, 'pantry', CODE);
    expect(scanBrand(nameFromLabel(data2, n2, CODE, s2, 'Seasoned Salt')!)).toBe('');
    expect(data2.pantry.all()[0]).toMatchObject({ note: null, brand: null });
    // a grocery label read: the list line gets the brand
    const data3 = fresh();
    const n3 = new BarcodeNames();
    const s3 = await scanItem(data3, new Fixed(null), n3, 'grocery', CODE);
    nameFromLabel(data3, n3, CODE, s3, 'Seasoned Salt', null, "Lawry's");
    expect(data3.grocery.all()).toHaveLength(1);
    expect(data3.grocery.all()[0]).toMatchObject({ name: 'Seasoned Salt', brand: "Lawry's" });
  });

  test('a label read with a category: a new item takes it, a bad or empty one leaves the guesser, a hand-placed item keeps its shelf', async () => {
    const read = async (answer: string, category: string) => {
      const data = fresh();
      const names = new BarcodeNames();
      const scan = await scanItem(data, new Fixed(null), names, 'pantry', CODE);
      nameFromLabel(data, names, CODE, scan, answer, null, '', category);
      return data.pantry.all()[0]!.category;
    };
    expect(await read('Montreal Chicken Seasoning', 'SPICES')).toBe('SPICES');
    expect(await read('Mystery Jar', 'herbs')).toBe('HERBS');
    expect(await read('Montreal Chicken Seasoning', '')).toBe('SPICES'); // the improved guesser
    expect(await read('Montreal Chicken Seasoning', 'SNACKS')).toBe('SPICES'); // not a pantry category: ignored
    expect(await read('Chicken Breasts', '')).toBe('FRIDGE');
  });

  test('a label read does not move an item the person placed by hand', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const first = await scanItem(data, new Fixed(null), names, 'pantry', CODE);
    const id = 'pantry' in first ? first.pantry.id : '';
    // the person moved the unnamed "Item ..." to Freezer by hand, then scans it again
    data.pantry.upsert([{ ...data.pantry.all().find((p) => p.id === id)!, category: 'FREEZER' }]);
    const again = await scanItem(data, new Fixed(null), names, 'pantry', CODE);
    nameFromLabel(data, names, CODE, again, 'Montreal Chicken Seasoning', null, '', 'SPICES');
    expect(data.pantry.all().find((p) => p.id === id)!.category).toBe('FREEZER');
  });

  test('the gateway passes the label category on, and leaves it out when the server sends none', () => {
    expect(AiResponses.toResult({ ok: true, text: 'Seasoned Salt', category: ' SPICES ' })).toMatchObject({ kind: 'Ok', category: 'SPICES' });
    expect(AiResponses.toResult({ ok: true, text: 'Seasoned Salt', category: '' })).not.toHaveProperty('category');
    expect(AiResponses.toResult({ ok: true, text: 'Seasoned Salt' })).not.toHaveProperty('category');
  });

  test('the gateway passes the label brand on, and leaves it out when the server sends none', () => {
    expect(AiResponses.toResult({ ok: true, text: 'Seasoned Salt', brand: " Lawry's " })).toMatchObject({ kind: 'Ok', text: 'Seasoned Salt', brand: "Lawry's" });
    expect(AiResponses.toResult({ ok: true, text: 'Seasoned Salt' })).not.toHaveProperty('brand');
  });

  test('the memory file: old plain names still read, brands sit aside so an older app reads every name', () => {
    const files = memoryFiles();
    const path = BarcodeNames.pathIn('/files');
    const names = new BarcodeNames(files, path);
    names.remember(CODE, 'Seasoned Salt', "Lawry's");
    names.remember('96385074', 'Ground cumin');
    const raw = JSON.parse(FileText.read(files, path)!);
    expect(raw[CODE]).toBe('Seasoned Salt'); // plain string, as before
    expect(raw['_brands']).toEqual({ [CODE]: "Lawry's" });
    const back = new BarcodeNames(files, path);
    expect(back.nameOf(CODE)).toBe('Seasoned Salt');
    expect(back.brandOf(CODE)).toBe("Lawry's");
    expect(back.brandOf('96385074')).toBe('');
    // a typed rename keeps the brand
    back.remember(CODE, 'Seasoning Salt');
    expect(back.brandOf(CODE)).toBe("Lawry's");
  });

  test('the memory file: an old file of plain strings, and a {name, brand} entry, both read', () => {
    const files = memoryFiles();
    const path = BarcodeNames.pathIn('/files');
    const text = JSON.stringify({ [CODE]: 'Ground cumin', '96385074': { name: 'Seasoned Salt', brand: "Lawry's" } });
    FileText.writeAtomic(files, path, text);
    const names = new BarcodeNames(files, path);
    expect(names.nameOf(CODE)).toBe('Ground cumin');
    expect(names.brandOf(CODE)).toBe('');
    expect(names.nameOf('96385074')).toBe('Seasoned Salt');
    expect(names.brandOf('96385074')).toBe("Lawry's");
  });

  test('the label photo can be tried again: the words, and a focus moment before the shot', () => {
    expect(ScanWords.tryAnother).toBe('Try another picture');
    expect(ScanWords.holdStill).toBe('Hold still…');
    expect(ScanWords.nothingRead).toContain("hand's width");
    expect(ScanWords.focusMs).toBeGreaterThanOrEqual(400);
  });
});
