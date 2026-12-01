// Todd (2026-12-01): "I want to scan an item, have it pull in the barcode, know if the thing is named properly (outliers
// like 10111353 should be dropped) when it sees that, offer to take a picture of the label, and have claude OCR and make
// that the name ... tap the microphone button at the start of scanning and be able to say what I want the label to be."
import { describe, expect, test } from 'vitest';
import {
  BarcodeNames,
  RememberingLookup,
  isUsableProductName,
  nameFromLabel,
  nameScan,
  scanItem,
  scanName,
  scanStep,
  type BarcodeLookup,
} from '../../src/grocery/barcode';
import { DataContainer } from '../../src/data/dataContainer';
import { PantryPackage } from '../../src/pantry/package';
import { nodeSql } from '../data/nodeSql';

class Named implements BarcodeLookup {
  constructor(private readonly name: string | null, private readonly pack: PantryPackage | null = null) {}
  async lookup() {
    return this.name === null ? null : { name: this.name, package: this.pack };
  }
}

const CODE = '96385074';
const fresh = () => DataContainer.inMemory(nodeSql(), nodeSql());

describe('scanner flow', () => {
  test('"10111353" is an outlier: dropped, never the item name, never remembered', async () => {
    expect(isUsableProductName('10111353', CODE)).toBe(false);
    const data = fresh();
    const names = new BarcodeNames();
    for (const target of ['pantry', 'grocery'] as const) {
      const scan = await scanItem(data, new RememberingLookup(names, new Named('10111353')), names, target, CODE);
      expect(scanName(scan)).toBe(`Item ${CODE}`);
      expect(scanStep(scan).needsName).toBe(true);
    }
    expect(names.nameOf(CODE)).toBeNull();
  });

  test('a good name: no naming step; Pantry asks how much and waits for Done, the List goes on', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const pantry = await scanItem(data, new Named('Bush Beans Baked'), names, 'pantry', CODE);
    expect(scanName(pantry)).toBe('Bush Beans Baked');
    expect(scanStep(pantry)).toEqual({ needsName: false, askAmount: true, waitForDone: true });
    const list = await scanItem(data, new Named('Bush Beans Baked'), names, 'grocery', CODE);
    expect(scanStep(list)).toEqual({ needsName: false, askAmount: false, waitForDone: false });
  });

  test("Claude's label answer renames the item and is remembered for the barcode", async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const lookup = new RememberingLookup(names, new Named(null));
    const scan = await scanItem(data, lookup, names, 'pantry', CODE);
    const named = nameFromLabel(data, names, CODE, scan, '"Bush\'s Best Black Beans"\n');
    expect(named !== null && scanName(named)).toBe("Bush's Best Black Beans");
    expect(data.pantry.all().map((p) => p.name)).toEqual(["Bush's Best Black Beans"]);
    expect(names.nameOf(CODE)).toBe("Bush's Best Black Beans");
    // The next scan of it finds the same item, with no naming step.
    const again = await scanItem(data, lookup, names, 'pantry', CODE);
    expect(again).toMatchObject({ pantry: { name: "Bush's Best Black Beans", known: true } });
    expect(scanStep(again).needsName).toBe(false);
  });

  test('an empty (or unusable) label answer leaves "Item <code>" and remembers nothing', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const scan = await scanItem(data, new Named(null), names, 'grocery', CODE);
    expect(nameFromLabel(data, names, CODE, scan, '')).toBeNull();
    expect(nameFromLabel(data, names, CODE, scan, '10111353')).toBeNull();
    expect(data.grocery.all().map((g) => g.name)).toEqual([`Item ${CODE}`]);
    expect(names.nameOf(CODE)).toBeNull();
  });

  test('a name said before scanning goes on the next scan, over the lookup, and is remembered', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const pack = PantryPackage.fromOpenFoodFacts(15, 'oz');
    expect(pack).not.toBeNull();
    const scan = await scanItem(data, new Named('Bush Beans Baked', pack), names, 'pantry', CODE, 'Baked Beans');
    expect(scanName(scan)).toBe('Baked Beans');
    expect(scanStep(scan).needsName).toBe(false); // no photo prompt
    expect(names.nameOf(CODE)).toBe('Baked Beans');
    expect(data.pantry.all()[0]!.note).toBe(pack?.label ?? null); // the lookup still gives the size
    // Over a bad name too.
    const other = await scanItem(data, new Named('10111353'), names, 'grocery', '12345670', 'Cumin');
    expect(scanName(other)).toBe('Cumin');
    expect(scanStep(other).needsName).toBe(false);
  });

  test('a name said for a waiting item names it; Edit changes it; the same name changes nothing', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    const scan = await scanItem(data, new Named(null), names, 'grocery', CODE);
    const said = nameScan(data, names, CODE, scan, null, 'Cumin');
    expect(said).toMatchObject({ grocery: { name: 'Cumin', known: true } });
    expect(nameScan(data, names, CODE, said!, 'Cumin', ' Cumin ')).toBeNull();
    const edited = nameScan(data, names, CODE, said!, 'Cumin', 'Ground Cumin');
    expect(edited !== null && scanName(edited)).toBe('Ground Cumin');
    expect(data.grocery.all().map((g) => g.name)).toEqual(['Ground Cumin']);
    expect(names.nameOf(CODE)).toBe('Ground Cumin');
  });

  test('a repeat scan that counted / filled an item keeps what the scan did when renamed', async () => {
    const data = fresh();
    const names = new BarcodeNames();
    await scanItem(data, new Named('Bush Beans Baked'), names, 'pantry', CODE);
    const again = await scanItem(data, new Named('Bush Beans Baked'), names, 'pantry', CODE);
    expect(again).toMatchObject({ pantry: { line: 'Bush Beans Baked (full again)' } });
    expect(nameScan(data, names, CODE, again, 'Bush Beans Baked', 'Baked beans')).toMatchObject({ pantry: { line: 'Baked beans (full again)' } });
  });
});
