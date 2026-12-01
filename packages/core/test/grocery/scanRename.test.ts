// Todd (2026-12-01): "it should offer to rename, even if it guesses." The scanner's name box starts with the guess.
import { describe, expect, test } from 'vitest';
import { BarcodeNames, RememberingLookup, nameScan, scanGuess, scanIntoGrocery, scanIntoPantry, type BarcodeLookup } from '../../src/grocery/barcode';
import { DataContainer } from '../../src/data/dataContainer';
import { nodeSql } from '../data/nodeSql';

class Guess implements BarcodeLookup {
  async lookup() {
    return { name: 'Bush Beans Baked', package: null };
  }
}
class NoProducts implements BarcodeLookup {
  async lookup() {
    return null;
  }
}

const CODE = '96385074';

describe('rename a scanned item, even a guessed one', () => {
  test('pantry: renaming a guessed name renames the item and updates the barcode memory', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const names = new BarcodeNames();
    const lookup = new RememberingLookup(names, new Guess());
    const scan = await scanIntoPantry(data, lookup, CODE);
    expect(scanGuess({ pantry: scan })).toBe('Bush Beans Baked');
    const r = nameScan(data, names, CODE, { pantry: scan }, scanGuess({ pantry: scan }), '  Baked  beans ');
    expect(r).toMatchObject({ pantry: { name: 'Baked beans', line: 'Baked beans' } });
    expect(data.pantry.all().map((p) => p.name)).toEqual(['Baked beans']);
    expect(names.nameOf(CODE)).toBe('Baked beans');
    // Next time the new name is the guess, and it is the same item.
    const again = await scanIntoPantry(data, lookup, CODE);
    expect(again).toMatchObject({ id: scan.id, name: 'Baked beans', known: true, line: 'Baked beans (full again)' });
    expect(scanGuess({ pantry: again })).toBe('Baked beans');
  });

  test('keeping the guess (or a blank box) changes nothing and remembers nothing', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const names = new BarcodeNames();
    const scan = await scanIntoPantry(data, new Guess(), CODE);
    const before = data.pantry.all();
    expect(nameScan(data, names, CODE, { pantry: scan }, 'Bush Beans Baked', ' Bush  Beans Baked ')).toBeNull();
    expect(nameScan(data, names, CODE, { pantry: scan }, 'Bush Beans Baked', '   ')).toBeNull();
    expect(data.pantry.all()).toEqual(before);
    expect(names.nameOf(CODE)).toBeNull();
  });

  test('a repeat scan that counted / filled an item can rename it, keeping what the scan did', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const names = new BarcodeNames();
    await scanIntoPantry(data, new Guess(), CODE);
    const again = await scanIntoPantry(data, new Guess(), CODE);
    expect(again.line).toBe('Bush Beans Baked (full again)');
    const r = nameScan(data, names, CODE, { pantry: again }, scanGuess({ pantry: again }), 'Baked beans');
    expect(r).toMatchObject({ pantry: { line: 'Baked beans (full again)' } });
    expect(data.pantry.all().map((p) => p.name)).toEqual(['Baked beans']);
  });

  test('unknown: no guess, the typed name is used and remembered', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const names = new BarcodeNames();
    const scan = await scanIntoGrocery(data, new NoProducts(), CODE);
    expect(scanGuess({ grocery: scan })).toBeNull();
    expect(nameScan(data, names, CODE, { grocery: scan }, null, '')).toBeNull();
    const r = nameScan(data, names, CODE, { grocery: scan }, null, 'Cumin');
    expect(r).toMatchObject({ grocery: { name: 'Cumin', known: true } });
    expect(names.nameOf(CODE)).toBe('Cumin');
  });

  test('list: renaming a guessed line replaces it on the list and in the memory', async () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const names = new BarcodeNames();
    const scan = await scanIntoGrocery(data, new Guess(), CODE);
    expect(scanGuess({ grocery: scan })).toBe(scan.name);
    nameScan(data, names, CODE, { grocery: scan }, scanGuess({ grocery: scan }), 'Baked beans');
    const listed = data.grocery.all().map((g) => g.name.toLowerCase());
    expect(listed.some((n) => n.includes('baked beans'))).toBe(true);
    expect(listed.some((n) => n.includes('bush'))).toBe(false);
    expect(names.nameOf(CODE)).toBe('Baked beans');
  });
});
