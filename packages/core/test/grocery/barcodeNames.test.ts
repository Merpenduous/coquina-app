// The scanner's per-barcode name memory and its checkout beep (Todd 2026-12-01).
import { describe, expect, test } from 'vitest';
import { BarcodeNames, RememberingLookup, renamePantryScan, scanIntoPantry, type BarcodeLookup } from '../../src/grocery/barcode';
import { DataContainer } from '../../src/data/dataContainer';
import { memoryFiles } from '../../src/data/filePort';
import { nodeSql } from '../data/nodeSql';
import { beepWav } from '../../src/grocery/scanBeep';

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
    for (let i = 0; i <= BarcodeNames.MAX; i++) names.remember(String(10000000 + i), `Name ${i}`);
    expect(names.nameOf('10000000')).toBeNull();
    expect(names.nameOf(String(10000000 + BarcodeNames.MAX))).toBe(`Name ${BarcodeNames.MAX}`);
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
