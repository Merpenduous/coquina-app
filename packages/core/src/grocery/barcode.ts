// Port of coquina_flutter lib/services/grocery/barcode_lookup.dart and the tested half of
// lib/features/grocery/barcode_scan_screen.dart (a tester's idea, 2026-11-27, built 1.0.35: "scan the barcode on a
// current item so that specific item gets added to the list"; Todd's changes 1.0.40 and 1.0.44: scan into the pantry,
// the exact package amount in the note, and 5 bars for how much is there).
//
// The code is looked up on Open Food Facts (free, no key, open data); only the barcode leaves the phone, with a generic
// app User-Agent. Not found or offline: the item goes on as "Item <code>" for the person to rename.
import type { DataContainer } from '../data/dataContainer';
import { withLevel } from '../data/repositories';
import { pantryItem, type PantryItem } from '../model/models';
import { withFraction } from '../pantry/draw';
import { SpiceStarter } from '../pantry/logic';
import { PantryPackage } from '../pantry/package';
import { itemFromText, pantryDuplicateOf, type StoreBookFile } from './groceryList';
import { newId } from './merger';

/** A looked-up product: its list line, and the exact package amount when Open Food Facts gives one. */
export interface BarcodeProduct {
  readonly name: string;
  readonly package: PantryPackage | null;
}

export interface BarcodeLookup {
  /** The product, or null when unknown or unreachable. */
  lookup(barcode: string): Promise<BarcodeProduct | null>;
}

/** Product barcodes only: EAN-8, UPC-A (12), EAN-13, GTIN-14. */
export const isProductBarcode = (code: string): boolean => /^\d{8}$|^\d{12,14}$/.test(code.trim());

/** "Barilla Spaghetti" (brand first when it is not already in the name). */
export function productLine(name: string | null, brand: string | null): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  const b = (brand ?? '').split(',')[0]!.trim();
  if (n === '') return b;
  if (b === '' || n.toLowerCase().includes(b.toLowerCase())) return n;
  return `${b} ${n}`;
}

type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

export class OpenFoodFactsLookup implements BarcodeLookup {
  constructor(private readonly fetcher: Fetch = (u, i) => fetch(u, i)) {}

  async lookup(barcode: string): Promise<BarcodeProduct | null> {
    const code = barcode.trim();
    if (!isProductBarcode(code)) return null;
    const abort = typeof AbortController === 'undefined' ? null : new AbortController();
    const timer = abort === null ? null : setTimeout(() => abort.abort(), 8000);
    try {
      const url =
        `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=` +
        encodeURIComponent('product_name,brands,product_quantity,product_quantity_unit');
      const r = await this.fetcher(url, { headers: { 'User-Agent': 'Coquina/1.0 (recipe app)' }, signal: abort?.signal });
      if (r.status !== 200) return null;
      const j: unknown = JSON.parse(await r.text());
      if (typeof j !== 'object' || j === null || (j as Record<string, unknown>)['status'] !== 1) return null;
      const p = (j as Record<string, unknown>)['product'];
      if (typeof p !== 'object' || p === null) return null;
      const q = p as Record<string, unknown>;
      const line = productLine(typeof q['product_name'] === 'string' ? q['product_name'] : null, typeof q['brands'] === 'string' ? q['brands'] : null);
      if (line === '') return null;
      return { name: line, package: PantryPackage.fromOpenFoodFacts(q['product_quantity'], q['product_quantity_unit']) };
    } catch {
      return null; // offline, timeout, bad JSON: the caller adds "Item <code>"
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
}

export type ScanTarget = 'grocery' | 'pantry';

/** Looks code up and adds the product to the grocery list. Returns the line added ("Item 0123..." when unknown). */
export async function addScanned(data: DataContainer, lookup: BarcodeLookup, code: string, stores: StoreBookFile | null = null): Promise<string> {
  const name = (await lookup.lookup(code))?.name ?? `Item ${code}`;
  let item = itemFromText(name);
  // Todd's barcode pantry: straight to the store it was last pushed to (the switch keeps scans on the master list).
  let store: string | null = null;
  if (stores !== null) {
    stores.load();
    if (!stores.scansToMaster.value) store = stores.book.value.suggest(item);
  }
  if (store !== null) item = { ...item, store };
  data.grocery.addItems([item]);
  return store === null ? item.name : `${item.name} (to ${store})`;
}

/** A scan from the Pantry: the product goes in full; one already there is marked full again, not added twice. */
export async function scanIntoPantry(data: DataContainer, lookup: BarcodeLookup, code: string): Promise<{ line: string; id: string; name: string }> {
  const product = await lookup.lookup(code);
  const name = product?.name ?? `Item ${code}`;
  const pack = product?.package ?? null;
  const category = SpiceStarter.categoryOf(name);
  const same = pantryDuplicateOf(data.pantry.all(), name, category);
  if (same !== null) {
    data.pantry.upsert([{ ...withLevel(same, 'FULL'), usesSinceRestock: 0, note: pack === null ? same.note : pack.noteWith(same.note) }]);
    return { line: `${same.name} (full again)`, id: same.id, name: same.name };
  }
  const id = newId();
  data.pantry.upsert([pantryItem(id, name, { category, level: 'FULL', note: pack?.label ?? null })]);
  return { line: pack === null ? name : `${name} (${pack.label})`, id, name };
}

export const addScannedToPantry = async (data: DataContainer, lookup: BarcodeLookup, code: string): Promise<string> =>
  (await scanIntoPantry(data, lookup, code)).line;

/** Todd's change (1.0.44): bars 1..5 = a fifth of the package each (5 = full). */
export function setScannedAmount(data: DataContainer, id: string, bars: number): void {
  const item: PantryItem | undefined = data.pantry.all().find((p) => p.id === id);
  if (item === undefined) return;
  data.pantry.upsert([withFraction(item, Math.min(Math.max(bars, 1), 5) / 5)]);
}

export const ScanWords = {
  title: (t: ScanTarget): string => (t === 'pantry' ? 'Scan into the pantry' : 'Scan a barcode'),
  idle: 'Point the camera at the barcode on a package.',
  added: (lines: readonly string[]): string => `Added: ${lines.join(', ')}`,
  noCamera: "Can't use the camera. Allow it for Coquina in your phone's settings.",
  howMuch: (name: string): string => `How much ${name} is there?`,
  toMaster: 'Put scans on the master list',
  toMasterOn: 'Everything you scan goes on the master list.',
  toMasterOff: 'Off: an item goes to the store you last moved it to.',
};
