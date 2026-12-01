// Todd 2026-12-01: an unknown barcode -> a photo of the label -> a suggested name. These are typical things the phone's
// text reader gives back for package fronts, with line boxes (readTextLines) and as plain text (readText).
import { describe, expect, test } from 'vitest';
import { isLabelNoise, labelNameSuggestions, spokenName, spokenNameSuggestions, tidyLabelCase, type LabelLine } from '../../src/grocery/labelName';
import { BarcodeNames, RememberingLookup, renamePantryScan, scanIntoPantry, type BarcodeLookup } from '../../src/grocery/barcode';
import { DataContainer } from '../../src/data/dataContainer';
import { memoryFiles } from '../../src/data/filePort';
import { nodeSql } from '../data/nodeSql';
import { beepWav } from '../../src/grocery/scanBeep';

/** A line at top with a given print height, full width unless left/right are given. */
const line = (text: string, top: number, h: number, left = 0, right = 1000): LabelLine => ({ text, top, bottom: top + h, left, right });

describe('label name', () => {
  test('noise: amounts, numbers, nutrition words, claims and short bits are skipped', () => {
    for (const s of ['NET WT 12 OZ (340g)', '16 oz', '340 g', '1.5 L', '12 ct', '0 41196 91027 4', 'Nutrition Facts', 'Serving size 1 cup', 'INGREDIENTS: WATER', 'www.example.com', 'GLUTEN FREE', 'NON-GMO', '®', 'OZ', 'Keep refrigerated', 'Distributed by Acme Foods']) {
      expect(isLabelNoise(s), s).toBe(true);
    }
    for (const s of ['BLACK BEANS', "Bush's Best", 'Organic Black Beans', 'Chicken Noodle Soup', 'V8']) {
      expect(isLabelNoise(s), s).toBe(s === 'V8');
    }
  });

  test('ALL CAPS reads as Title Case; mixed case is kept', () => {
    expect(tidyLabelCase("BUSH'S BEST")).toBe("Bush's Best");
    expect(tidyLabelCase('CREAM OF MUSHROOM')).toBe('Cream of Mushroom');
    expect(tidyLabelCase('EXTRA-VIRGIN OLIVE OIL')).toBe('Extra-Virgin Olive Oil');
    expect(tidyLabelCase('iPhone Mixed')).toBe('iPhone Mixed');
  });

  test('the biggest print wins, joined with the brand line right above it', () => {
    const read = [
      line("BUSH'S", 100, 60),
      line('BLACK BEANS', 170, 90),
      line('NET WT 15 OZ (425g)', 600, 20),
      line('Good source of fiber', 520, 24),
    ];
    expect(labelNameSuggestions(read)).toEqual(["Bush's Black Beans", 'Black Beans', "Bush's", 'Good source of fiber']);
  });

  test('a small brand line is not joined; the big name stands alone', () => {
    const read = [line('Great Value', 50, 20), line('Ground Cinnamon', 90, 70), line('NET WT 2.5 OZ (70g)', 400, 18)];
    expect(labelNameSuggestions(read)[0]).toBe('Ground Cinnamon');
  });

  test('lines far apart or side by side are not joined', () => {
    const far = [line('ROTEL', 0, 80), line('DICED TOMATOES', 500, 70)];
    expect(labelNameSuggestions(far)[0]).toBe('Rotel');
    const sideBySide = [line('ROTEL', 0, 80, 0, 300), line('ORIGINAL', 90, 70, 600, 900)];
    expect(labelNameSuggestions(sideBySide)[0]).toBe('Rotel');
  });

  test('a join that would be too long is skipped, and a long name is cut at a word', () => {
    const read = [line('Pepperidge Farm Goldfish Crackers', 0, 80), line('Cheddar Baked Snack Crackers', 85, 70)];
    expect(labelNameSuggestions(read)[0]).toBe('Pepperidge Farm Goldfish Crackers');
    const long = [line('Super Ultimate Extra Crunchy Honey Roasted Peanut Butter Spread', 0, 80)];
    const name = labelNameSuggestions(long)[0]!;
    expect(name.length).toBeLessThanOrEqual(40);
    expect(name).toBe('Super Ultimate Extra Crunchy Honey');
  });

  test('plain text: the first good line, then the next ones', () => {
    const text = 'NEW!\n®\nCAMPBELL\'S\nCHICKEN NOODLE\nCONDENSED SOUP\nNET WT 10.75 OZ (305g)\n0 51000 01251 7';
    expect(labelNameSuggestions(text)).toEqual(["Campbell's", 'Chicken Noodle', 'Condensed Soup']);
  });

  test('nothing readable: no suggestion', () => {
    expect(labelNameSuggestions('')).toEqual([]);
    expect(labelNameSuggestions(null)).toEqual([]);
    expect(labelNameSuggestions([line('12 OZ', 0, 50), line('0 12345 67890 5', 60, 30)])).toEqual([]);
  });

  test('no repeats, at most four', () => {
    const read = [line('OATS', 0, 90), line('Oats', 300, 20), line('Whole Grain', 400, 20), line('Heart Healthy', 450, 20), line('Quick Cook', 500, 20), line('Since Forever', 550, 20)];
    const out = labelNameSuggestions(read);
    expect(out.length).toBe(4);
    expect(out.filter((s) => s.toLowerCase() === 'oats').length).toBe(1);
  });
});

class NoProducts implements BarcodeLookup {
  async lookup() {
    return null;
  }
}

describe('barcode names', () => {
  test('a name given to an unknown code is found on the next scan, and kept in its file', async () => {
    const files = memoryFiles();
    const path = BarcodeNames.pathIn('/files');
    const names = new BarcodeNames(files, path);
    const lookup = new RememberingLookup(names, new NoProducts());
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    const first = await scanIntoPantry(data, lookup, '96385074');
    expect(first).toMatchObject({ name: 'Item 96385074', known: false });
    renamePantryScan(data, first, 'Ground cumin');
    names.remember('96385074', 'Ground cumin');
    const again = await scanIntoPantry(data, lookup, '96385074');
    expect(again).toMatchObject({ id: first.id, name: 'Ground cumin', known: true, line: 'Ground cumin (full again)' });
    expect(data.pantry.all().length).toBe(1);
    expect(new BarcodeNames(files, path).nameOf('96385074')).toBe('Ground cumin');
  });

  test('only product codes and real names are kept; the oldest go past the cap', () => {
    const names = new BarcodeNames();
    names.remember('abc', 'X');
    names.remember('96385074', '  ');
    expect(names.nameOf('abc')).toBeNull();
    expect(names.nameOf('96385074')).toBeNull();
    for (let i = 0; i <= BarcodeNames.MAX; i++) names.remember(String(10000000 + i), `n${i}`);
    expect(names.nameOf('10000000')).toBeNull();
    expect(names.nameOf(String(10000000 + BarcodeNames.MAX))).toBe(`n${BarcodeNames.MAX}`);
  });
});

describe('scan beep', () => {
  test('a short mono 16-bit WAV that starts and ends quiet', () => {
    const w = beepWav();
    const v = new DataView(w.buffer);
    const text = (at: number, len: number): string => String.fromCharCode(...w.slice(at, at + len));
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint16(34, true)).toBe(16);
    const samples = v.getUint32(40, true) / 2;
    expect(samples).toBe(Math.round(22050 * 0.12));
    expect(w.length).toBe(44 + samples * 2);
    expect(v.getInt16(44, true)).toBe(0);
    expect(v.getInt16(44 + (samples - 1) * 2, true)).toBe(0);
    let peak = 0;
    for (let i = 0; i < samples; i++) peak = Math.max(peak, Math.abs(v.getInt16(44 + i * 2, true)));
    expect(peak).toBeGreaterThan(15000);
    expect(peak).toBeLessThanOrEqual(16384);
  });
});

describe('spoken name', () => {
  test('lead-ins and container words go; the name reads like a label', () => {
    expect(spokenName("It's a can of black beans.")).toBe('Black Beans');
    expect(spokenName('this is cream of mushroom soup')).toBe('Cream of Mushroom Soup');
    expect(spokenName('um a box of cheerios please')).toBe('Cheerios');
    expect(spokenName('ground cumin')).toBe('Ground Cumin');
    expect(spokenName("Bush's Best baked beans")).toBe("Bush's Best baked beans");
    expect(spokenName('  ')).toBe('');
    expect(spokenName('a')).toBe('');
    // Only the article goes when nothing follows the container word.
    expect(spokenName('the can')).toBe('Can');
  });

  test('guesses: tidied, no repeats, at most three', () => {
    expect(spokenNameSuggestions(['black beans', 'Black beans.', 'black bean', 'back beans', 'blackbeans'])).toEqual(['Black Beans', 'Black Bean', 'Back Beans']);
    expect(spokenNameSuggestions([])).toEqual([]);
    expect(spokenNameSuggestions(['', 'uh'])).toEqual(['Uh']);
  });
});
