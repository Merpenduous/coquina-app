// Port of coquina_flutter lib/services/grocery/barcode_lookup.dart and the tested half of
// lib/features/grocery/barcode_scan_screen.dart (a tester's idea, 2026-11-27, built 1.0.35: "scan the barcode on a
// current item so that specific item gets added to the list"; Todd's changes 1.0.40 and 1.0.44: scan into the pantry,
// the exact package amount in the note, and 5 bars for how much is there).
//
// The code is looked up on Open Food Facts (free, no key, open data); only the barcode leaves the phone, with a generic
// app User-Agent. Not found or offline: the item goes on as "Item <code>" for the person to rename.
import type { DataContainer } from '../data/dataContainer';
import { FileText, type FilePort } from '../data/filePort';
import { withLevel } from '../data/repositories';
import { pantryItem, withCount, type PantryCategory, type PantryItem } from '../model/models';
import { withFraction } from '../pantry/draw';
import { SpiceStarter } from '../pantry/logic';
import { PantryPackage } from '../pantry/package';
import type { GroceryItem } from '../model/models';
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
    const timer = abort === null ? null : setTimeout(() => abort.abort(), 5000);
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

/** What a grocery scan did: the line to show, whether the code was known, and what Undo (or Name it) reverses. */
export interface GroceryScan {
  readonly line: string;
  readonly name: string;
  readonly known: boolean;
  readonly changes: readonly (readonly [GroceryItem | null, GroceryItem])[];
}

function addLine(data: DataContainer, name: string, stores: StoreBookFile | null): { line: string; name: string; changes: [GroceryItem | null, GroceryItem][] } {
  let item = itemFromText(name);
  // Todd's barcode pantry: straight to the store it was last pushed to (the switch keeps scans on the master list).
  let store: string | null = null;
  if (stores !== null) {
    stores.load();
    if (!stores.scansToMaster.value) store = stores.book.value.suggest(item);
  }
  if (store !== null) item = { ...item, store };
  const changes = data.grocery.addItemsForUndo([item]);
  return { line: store === null ? item.name : `${item.name} (to ${store})`, name: item.name, changes };
}

/** Looks code up and adds the product to the grocery list ("Item 0123..." when unknown), saying how to undo it. */
export async function scanIntoGrocery(data: DataContainer, lookup: BarcodeLookup, code: string, stores: StoreBookFile | null = null): Promise<GroceryScan> {
  const product = await lookup.lookup(code);
  return { ...addLine(data, product?.name ?? `Item ${code}`, stores), known: product !== null };
}

/** Looks code up and adds the product to the grocery list. Returns the line added ("Item 0123..." when unknown). */
export const addScanned = async (data: DataContainer, lookup: BarcodeLookup, code: string, stores: StoreBookFile | null = null): Promise<string> =>
  (await scanIntoGrocery(data, lookup, code, stores)).line;

/** Undo of a grocery scan (a line changed again since is left alone). */
export const undoGroceryScan = (data: DataContainer, scan: GroceryScan): void => data.grocery.undoAdd(scan.changes);

/** "Name it" for an unknown code: the "Item 0123..." line becomes the typed name. Null when the name is blank. */
export function renameGroceryScan(data: DataContainer, scan: GroceryScan, name: string, stores: StoreBookFile | null = null): GroceryScan | null {
  const clean = name.trim();
  if (clean === '') return null;
  data.grocery.undoAdd(scan.changes);
  return { ...addLine(data, clean, stores), known: true };
}

/** What a pantry scan did: the item, whether the code was known, and the item as it was before (null = new). */
export interface PantryScan {
  readonly line: string;
  readonly id: string;
  readonly name: string;
  readonly known: boolean;
  readonly before: PantryItem | null;
  /** Counted (a can, a box): the scan added one, and there is no "how much" to ask. */
  readonly counted: boolean;
}

/**
 * What a new scan starts as. Todd (2026-12-01): "default everything to bars and give the option for cans". So every
 * new scan starts on the five bars; a person switches an item to a count (cans) on its pantry row, or from the
 * scanner when the same thing is scanned again, and a scan never changes an item's chosen type.
 */
export const scansCounted = (_category: PantryCategory): boolean => false;

/** A scan from the Pantry: the product goes in full; one already there is marked full again, not added twice. */
export async function scanIntoPantry(data: DataContainer, lookup: BarcodeLookup, code: string): Promise<PantryScan> {
  const product = await lookup.lookup(code);
  const known = product !== null;
  // The size in the person's units (Settings > units), as recipes show them.
  const system = data.settings?.unitSystem.value ?? null;
  const name = product?.name ?? `Item ${code}`;
  const scanned = product?.package ?? null;
  const pack = scanned === null || system === null ? scanned : scanned.inSystem(system);
  const category = SpiceStarter.categoryOf(name);
  const same = pantryDuplicateOf(data.pantry.all(), name, category);
  if (same !== null) {
    const note = pack === null ? same.note : pack.noteWith(same.note);
    if (same.count !== null) {
      // Todd: "scan scan scan": each can of beans is one more.
      const more = withCount(same, same.count + 1);
      data.pantry.upsert([{ ...more, usesSinceRestock: 0, note }]);
      return { line: `${same.name} (${more.count})`, id: same.id, name: same.name, known, before: same, counted: true };
    }
    data.pantry.upsert([{ ...withLevel(same, 'FULL'), usesSinceRestock: 0, note }]);
    return { line: `${same.name} (full again)`, id: same.id, name: same.name, known, before: same, counted: false };
  }
  const id = newId();
  const counted = scansCounted(category);
  const fresh = pantryItem(id, name, { category, level: 'FULL', note: pack?.label ?? null });
  data.pantry.upsert([counted ? withCount(fresh, 1) : fresh]);
  return { line: pack === null ? name : `${name} (${pack.label})`, id, name, known, before: null, counted };
}

/** Undo of a pantry scan: a new item goes; one that was marked full again goes back as it was. */
export function undoPantryScan(data: DataContainer, scan: PantryScan): void {
  if (scan.before === null) data.pantry.delete(scan.id);
  else data.pantry.upsert([scan.before]);
}

/** "Name it" for an unknown code: renames the new pantry item (its category guessed again). Null when blank or gone. */
export function renamePantryScan(data: DataContainer, scan: PantryScan, name: string): PantryScan | null {
  const clean = name.trim();
  const item = data.pantry.all().find((p) => p.id === scan.id);
  if (clean === '' || item === undefined) return null;
  data.pantry.upsert([{ ...item, name: clean, category: SpiceStarter.categoryOf(clean) }]);
  return { ...scan, name: clean, line: clean, known: true };
}

/**
 * Continuous scan: the camera reports the same code many times a second while a package is held up. A code is taken
 * again only after it has been out of view for `gapMs`; every sighting (taken or not) restarts that wait, so one hold
 * is one scan, while the second can of the same beans scans once the first is put down.
 */
export class ScanDebounce {
  private last: string | null = null;
  private seenAt = 0;

  constructor(private readonly gapMs = 2000) {}

  /** A sighting while the scanner is not taking codes (busy, or waiting for an amount): only the held code's wait restarts. */
  touch(code: string, now: number): void {
    if (code === this.last) this.seenAt = now;
  }

  /** True when code should be taken now. */
  accept(code: string, now: number): boolean {
    const repeat = code === this.last && now - this.seenAt < this.gapMs;
    this.last = code;
    this.seenAt = now;
    return !repeat;
  }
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
  continuous: 'Continuous scan',
  continuousOn: (t: ScanTarget): string =>
    t === 'pantry' ? 'Keeps scanning. Tap how much for the last one, or just scan the next; items on Cans / boxes count up.' : 'Keeps scanning: each one goes on the list.',
  continuousOff: 'One scan at a time.',
  markToGoOn: 'Mark how much to scan the next one.',
  markOrScan: 'Tap how much is left, or just scan the next one (it stays full).',
  countInstead: (n: number): string => `Count as cans / boxes instead (×${n})`,
  ready: 'Ready: point at a barcode',
  readyNext: (n: number): string => `${n} scanned · ready for the next`,
  scanAnother: 'Scan another',
  unknown: (code: string): string => `Didn't find ${code}. Name it, or leave it as is.`,
  nameIt: 'Name it',
  namePlaceholder: 'What is it?',
  photoLabel: 'Take a picture of the label',
  photoHint: 'Turn the package so its name faces the camera, then tap.',
  reading: 'Reading the label…',
  nothingRead: "Couldn't read a name. Type it in.",
  noReader: "This phone can't read labels. Type the name in.",
  suggestions: 'Or tap one:',
  done: 'Done',
  skip: 'Skip',
  finish: 'Finish',
  sayIt: 'Say it',
  listening: 'Listening… say the name',
  stop: 'Stop',
  nothingHeard: "Didn't catch that. Say it again, or type it.",
  micDenied: 'Coquina needs the microphone to hear the name. Allow it in your phone\'s settings, or type it.',
  cantListen: "This phone can't listen. Take a picture of the label, or type the name.",
  needsPack: 'This phone has no speech recognizer. Download the offline voice pack (Settings > Hands-free) to say names.',
  packBroken: 'The offline voice pack is broken. Remove it in Settings > Hands-free and download it again.',
  downloadingPack: 'Downloading the offline voice pack…',
  packReady: 'Voice pack ready. Tap Say it.',
  beep: 'Beep on scan',
  beepOn: 'A checkout beep for each scan.',
  beepOff: 'Off: scans are silent.',
};

/**
 * Names a person gave unknown codes (Todd 2026-12-01: "if a name doesn't show up ... allow typing the name"), so the
 * same barcode scanned again finds the named item instead of a fresh "Item <code>". Kept on the phone in its own file
 * (`files/barcode-names.json`, code -> name), not in recipe.db; the newest MAX names are kept.
 */
export class BarcodeNames {
  static readonly MAX = 500;
  private names = new Map<string, string>();
  private read = false;

  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
  ) {}

  static pathIn(filesDir: string): string {
    return `${filesDir}/barcode-names.json`;
  }

  private load(): void {
    if (this.read) return;
    this.read = true;
    if (this.files === null || this.path === null) return;
    try {
      const text = FileText.read(this.files, this.path);
      if (text === null) return;
      const j: unknown = JSON.parse(text);
      if (typeof j !== 'object' || j === null || Array.isArray(j)) return;
      for (const [code, name] of Object.entries(j as Record<string, unknown>)) {
        if (isProductBarcode(code) && typeof name === 'string' && name.trim() !== '') this.names.set(code, name.trim());
      }
    } catch {
      // a broken file starts fresh
    }
  }

  nameOf(code: string): string | null {
    this.load();
    return this.names.get(code.trim()) ?? null;
  }

  remember(code: string, name: string): void {
    const c = code.trim();
    const n = name.replace(/\s+/g, ' ').trim();
    if (!isProductBarcode(c) || n === '') return;
    this.load();
    this.names.delete(c); // newest last
    this.names.set(c, n);
    while (this.names.size > BarcodeNames.MAX) this.names.delete(this.names.keys().next().value!);
    if (this.files === null || this.path === null) return;
    try {
      FileText.writeAtomic(this.files, this.path, JSON.stringify(Object.fromEntries(this.names)));
    } catch {
      // kept for this run
    }
  }
}

/** A name the person gave this code first, then the inner lookup (Open Food Facts). */
export class RememberingLookup implements BarcodeLookup {
  constructor(
    private readonly names: BarcodeNames,
    private readonly inner: BarcodeLookup,
  ) {}

  async lookup(barcode: string): Promise<BarcodeProduct | null> {
    const mine = this.names.nameOf(barcode);
    return mine !== null ? { name: mine, package: null } : this.inner.lookup(barcode);
  }
}
