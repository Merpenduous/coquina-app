// Port of coquina_flutter lib/services/grocery/barcode_lookup.dart and the tested half of
// lib/features/grocery/barcode_scan_screen.dart (a tester's idea, 2026-11-27, built 1.0.35: "scan the barcode on a
// current item so that specific item gets added to the list"; Todd's changes 1.0.40 and 1.0.44: scan into the pantry,
// the exact package amount in the note, and 5 bars for how much is there).
//
// The code is looked up on Open Food Facts (free, no key, open data); only the barcode leaves the phone, with a generic
// app User-Agent. Not found or offline: the item goes on as "Item <code>" for the person to rename.
import type { DataContainer } from '../data/dataContainer';
import { FileText, type FilePort } from '../data/filePort';
import { pantryItem, withCount, type PantryCategory, type PantryItem } from '../model/models';
import { withFraction } from '../pantry/draw';
import {
  amountsOf,
  asksContainerChoice,
  defaultScanChoice,
  scanAgain,
  scannedSlot,
  setContainerBars,
  type ScanContainerChoice,
} from '../pantry/containers';
import { isGenericRemainder } from '../pantry/brand';
import { SpiceStarter } from '../pantry/logic';
import { PANTRY_CATEGORY_LABELS } from '../pantry/pantryScreen';
import { PantryPackage } from '../pantry/package';
import type { GroceryItem } from '../model/models';
import { itemFromText, pantryDuplicateOf, type StoreBookFile } from './groceryList';
import { newId } from './merger';
import { VoicePack } from '../cooking/voicePack';
import { SCANNED_NAME_MAX } from './spokenName';

/** A looked-up product: its list line, and the exact package amount when Open Food Facts gives one. */
export interface BarcodeProduct {
  /** The product alone ("Seasoned Salt"); the brand is separate. */
  readonly name: string;
  /** The brand ("Lawry's"), or "" / absent when unknown. It goes in the item's brand field (2026-12-01), never in its
   * name or (any more) its note. */
  readonly brand?: string;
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

// The generic-word rule ("V8 Original" minus "V8" is not a product) lives in pantry/brand.ts, shared with Clean up pantry.

/**
 * Todd (2026-12-01): "could the scanner figure out Lawry's as the brand, and Seasoned Salt as the thing?" The product
 * name alone and the brand (the first of Open Food Facts' `brands`), apart. A product name that starts with the brand
 * ("Lawry's Seasoned Salt") loses it. Digits or junk for the product name (often the barcode itself): the brand alone
 * is the name when it is a real one (brand ""), else unknown (null), so the person names it.
 */
export function splitProduct(name: string | null, brands: string | null, code: string | null = null): { name: string; brand: string } | null {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  const raw = (brands ?? '').split(',')[0]!.replace(/\s+/g, ' ').trim();
  // A brand may be short ("V8"), but not digits or the barcode.
  const brand = /\p{L}/u.test(raw) && !/\d{4,}/.test(raw) && !/^item\s*\d+$/i.test(raw) ? raw : '';
  let product = n;
  if (brand !== '' && n.length > brand.length + 1 && n.toLowerCase().startsWith(brand.toLowerCase()) && /[\s\-–:]/.test(n[brand.length]!)) {
    const rest = n.slice(brand.length).replace(/^[\s\-–:]+/, '');
    if (isUsableProductName(rest, code)) product = rest;
  }
  // Left with next to nothing ("V8 Original" minus "V8"): the whole name stays the product, the brand is still the brand.
  if (brand !== '' && isGenericRemainder(product) && isUsableProductName(n, code)) {
    return { name: n.toLowerCase().includes(brand.toLowerCase()) ? n : `${brand} ${n}`, brand };
  }
  if (isUsableProductName(product, code)) return { name: product, brand };
  return brand !== '' && isUsableProductName(brand, code) ? { name: brand, brand: '' } : null;
}

/**
 * The note a scan leaves: the package size first (the pantry reads it from the start of the note), then what was
 * there, then the brand ("8 oz pack · Lawry's"), the brand not twice when a re-scan finds it already in the note.
 * Since the brand and quantity fields (2026-12-01) the scanner no longer writes notes: the brand goes in
 * PantryItem.brand / GroceryItem.brand and the size in PantryItem.quantity. Kept for older callers.
 */
export function scanNote(existing: string | null, brand: string, pack: PantryPackage | null): string | null {
  let note = pack === null ? existing : pack.noteWith(existing);
  const b = brand.trim();
  if (b !== '') {
    const has = (note ?? '').split('·').some((part) => part.trim().toLowerCase() === b.toLowerCase());
    if (!has) note = note === null || note.trim() === '' ? b : `${note} · ${b}`;
  }
  return note;
}

/**
 * True when name can stand as a product's name for code. Todd (2026-12-01, testing the scanner): "it's getting numbers
 * only, then it needs to go backup naming methods". Open Food Facts has crowd-sourced entries whose name or brand is
 * just digits (often the barcode itself), so a name is not usable when it has fewer than 2 letters (any script), holds
 * a run of 4+ digits or the scanned code (with or without its leading zeros), or is our own "Item <digits>" stand-in.
 * Todd (2026-12-01): "know if the thing is named properly (outliers like 10111353 should be dropped)", so any run of
 * 4+ digits drops the name (it is never shown or remembered) and the scanner offers a photo of the label instead,
 * including for remembered names and an existing pantry item matched by name. "7UP", "A1 Steak Sauce" and
 * "V8 Original 46 oz" are usable; "10111353", "0041196010", "Hunt's 0041196010", "Diced Tomatoes 1234" and
 * "Clif Bar 2024" are not.
 */
export function isUsableProductName(name: string | null | undefined, code: string | null = null): boolean {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  if ((n.match(/\p{L}/gu) ?? []).length < 2) return false;
  if (/^item\s*\d+$/i.test(n) || /\d{4,}/.test(n)) return false;
  const c = (code ?? '').trim();
  if (/^\d+$/.test(c)) {
    const bare = c.replace(/^0+/, '');
    if (bare.length >= 6 && (n.includes(c) || n.includes(bare))) return false;
  }
  return true;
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
      const pack = PantryPackage.fromOpenFoodFacts(q['product_quantity'], q['product_quantity_unit']);
      const split = splitProduct(typeof q['product_name'] === 'string' ? q['product_name'] : null, typeof q['brands'] === 'string' ? q['brands'] : null, code);
      return split === null ? null : { ...split, package: pack };
    } catch {
      return null; // offline, timeout, bad JSON: the caller adds "Item <code>"
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
}

/** product, or null when its name is digits or junk (any lookup: Open Food Facts, a remembered name, a test double). */
const usableProduct = (product: BarcodeProduct | null, code: string): BarcodeProduct | null =>
  product !== null && isUsableProductName(product.name, code) ? product : null;

export type ScanTarget = 'grocery' | 'pantry';

/** What a grocery scan did: the line to show, whether the code was known, and what Undo (or Name it) reverses. */
export interface GroceryScan {
  readonly line: string;
  readonly name: string;
  /** The brand, as set on the grocery item (2026-12-01); "" when unknown. */
  readonly brand: string;
  readonly known: boolean;
  readonly changes: readonly (readonly [GroceryItem | null, GroceryItem])[];
}

function addLine(
  data: DataContainer,
  name: string,
  stores: StoreBookFile | null,
  brand = '',
): { line: string; name: string; brand: string; changes: [GroceryItem | null, GroceryItem][] } {
  const b = brand.replace(/\s+/g, ' ').trim();
  // The scan's brand on the list item (Todd 2026-12-01, "Store it properly").
  let item: GroceryItem = { ...itemFromText(name), brand: b === '' ? null : b };
  // Todd's barcode pantry: straight to the store it was last pushed to (the switch keeps scans on the master list).
  let store: string | null = null;
  if (stores !== null) {
    stores.load();
    if (!stores.scansToMaster.value) store = stores.book.value.suggest(item);
  }
  if (store !== null) item = { ...item, store };
  const changes = data.grocery.addItemsForUndo([item]);
  return { line: store === null ? item.name : `${item.name} (to ${store})`, name: item.name, brand: b, changes };
}

/** Looks code up and adds the product to the grocery list ("Item 0123..." when unknown), saying how to undo it. */
export async function scanIntoGrocery(data: DataContainer, lookup: BarcodeLookup, code: string, stores: StoreBookFile | null = null): Promise<GroceryScan> {
  return groceryAdd(data, usableProduct(await lookup.lookup(code), code), code, stores);
}

function groceryAdd(data: DataContainer, product: BarcodeProduct | null, code: string, stores: StoreBookFile | null): GroceryScan {
  return { ...addLine(data, product?.name ?? `Item ${code}`, stores, product?.brand ?? ''), known: product !== null };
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
  return { ...addLine(data, clean, stores, scan.brand), known: true };
}

/** What a pantry scan did: the item, whether the code was known, and the item as it was before (null = new). */
export interface PantryScan {
  readonly line: string;
  readonly id: string;
  readonly name: string;
  /** The brand (set on the item's brand field, 2026-12-01); "" when unknown. */
  readonly brand: string;
  readonly known: boolean;
  readonly before: PantryItem | null;
  /** Counted (a can, a box): the scan added one, and there is no "how much" to ask. */
  readonly counted: boolean;
  /**
   * Something already on bars, scanned again (Todd 2026-12-01, "two containers of pepper"): what the scan did, which the
   * scanner lets the person switch (chooseScanContainer). Absent when there is nothing to choose.
   */
  readonly container?: ScanContainerChoice;
  /** The container the amount bars set (setScannedAmount); absent = the whole item. */
  readonly slot?: number;
}

/** "Pepper (now ×2)" / "Pepper (full again)". */
function scanAgainLine(name: string, before: PantryItem, choice: ScanContainerChoice): string {
  return choice === 'another' && asksContainerChoice(before) ? `${name} (now ×${amountsOf(before).length + 1})` : `${name} (full again)`;
}

/** The scanner's "Another one" / "Same one, full again" for the last scan; the item is redone from how it was before. */
export function chooseScanContainer(data: DataContainer, scan: PantryScan, choice: ScanContainerChoice): PantryScan | null {
  const before = scan.before;
  if (before === null || scan.container === undefined || !asksContainerChoice(before)) return null;
  const current = data.pantry.all().find((p) => p.id === scan.id);
  if (current === undefined) return null;
  const again = scanAgain(before, choice);
  data.pantry.upsert([{ ...again, name: current.name, category: current.category, note: current.note, brand: current.brand, quantity: current.quantity }]);
  return { ...scan, container: choice, slot: scannedSlot(before, choice), line: scanAgainLine(scan.name, before, choice) };
}

/**
 * What a new scan starts as. Todd (2026-12-01): "default everything to bars and give the option for cans". So every
 * new scan starts on the five bars; a person switches an item to a count (cans) on its pantry row, or from the
 * scanner when the same thing is scanned again, and a scan never changes an item's chosen type.
 */
export const scansCounted = (_category: PantryCategory): boolean => false;

/** A scan from the Pantry: the product goes in full; one already there is marked full again, not added twice. */
export async function scanIntoPantry(data: DataContainer, lookup: BarcodeLookup, code: string): Promise<PantryScan> {
  return pantryAdd(data, usableProduct(await lookup.lookup(code), code), code);
}

function pantryAdd(data: DataContainer, product: BarcodeProduct | null, code: string): PantryScan {
  // The size in the person's units (Settings > units), as recipes show them.
  const system = data.settings?.unitSystem.value ?? null;
  const name = product?.name ?? `Item ${code}`;
  const brand = product?.brand ?? '';
  const scanned = product?.package ?? null;
  const pack = scanned === null || system === null ? scanned : scanned.inSystem(system);
  const category = SpiceStarter.categoryOf(name);
  const same = pantryDuplicateOf(data.pantry.all(), name, category);
  // An item already there under a number name (an earlier "Item 0123...") still asks for a name; naming it renames
  // that item (scan.id is its id).
  const known = product !== null && (same === null || isUsableProductName(same.name, code));
  // The brand goes in its own field (2026-12-01), never the note. A scan with no brand keeps the item's own.
  const brandField = brand.trim() === '' ? null : brand.trim();
  // The package size goes in `quantity` (Todd 2026-12-01, "have a field for quantity"); the note is the person's own.
  const quantity = pack?.quantity ?? null;
  if (same !== null) {
    // A size still at the start of an older note gives way to the new one.
    const note = pack === null ? same.note : PantryPackage.noteWithout(same.note);
    const b = brandField ?? same.brand;
    const q = quantity ?? same.quantity;
    if (same.count !== null) {
      // Todd: "scan scan scan": each can of beans is one more.
      const more = withCount(same, same.count + 1);
      data.pantry.upsert([{ ...more, usesSinceRestock: 0, note, brand: b, quantity: q }]);
      return { line: `${same.name} (${more.count})`, id: same.id, name: same.name, brand, known, before: same, counted: true };
    }
    // Todd (2026-12-01): "two containers of pepper". On bars, another container by default (the safer one: nothing is
    // lost); the scanner offers "Same one, full again". One that is out is simply full again.
    const choice = defaultScanChoice(same);
    data.pantry.upsert([{ ...scanAgain(same, choice), note, brand: b, quantity: q }]);
    const asks = asksContainerChoice(same) ? { container: choice, slot: scannedSlot(same, choice) } : {};
    return { line: scanAgainLine(same.name, same, choice), id: same.id, name: same.name, brand, known, before: same, counted: false, ...asks };
  }
  const id = newId();
  const counted = scansCounted(category);
  const fresh = pantryItem(id, name, { category, level: 'FULL', brand: brandField, quantity });
  data.pantry.upsert([counted ? withCount(fresh, 1) : fresh]);
  return { line: pack === null ? name : `${name} (${pack.label})`, id, name, brand, known, before: null, counted };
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
  // "Beans (3)", "Beans (full again)": the new name keeps what the scan did.
  const line = scan.line.startsWith(scan.name) ? clean + scan.line.slice(scan.name.length) : clean;
  return { ...scan, name: clean, line, known: true };
}

/** One scan, from the List or the Pantry. */
export type ScanResult = { readonly pantry: PantryScan } | { readonly grocery: GroceryScan };

const sameName = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/** The item a scan made or changed, as named now. */
export const scanName = (scan: ScanResult): string => ('pantry' in scan ? scan.pantry.name : scan.grocery.name);

/** The scan's brand ("Lawry's"), or "" when unknown; spoken and typed names don't change it. */
export const scanBrand = (scan: ScanResult): string => ('pantry' in scan ? scan.pantry.brand : scan.grocery.brand);

/**
 * One scan, as the scanner does it (Todd 2026-12-01). spoken: a name the person said with the mic before scanning
 * ("Next item: ..."); it is this item's name whatever the lookup says (the lookup still gives the package size), and it
 * is remembered for the barcode. Without one, the remembered name or Open Food Facts; a bad name is dropped and the
 * item goes on as "Item <code>".
 */
export async function scanItem(
  data: DataContainer,
  lookup: BarcodeLookup,
  names: BarcodeNames,
  target: ScanTarget,
  code: string,
  spoken: string | null = null,
  stores: StoreBookFile | null = null,
): Promise<ScanResult> {
  const said = (spoken ?? '').replace(/\s+/g, ' ').trim();
  const looked = await lookup.lookup(code);
  // A spoken name is the name only: no brand with it.
  const product: BarcodeProduct | null = said !== '' ? { name: said, brand: '', package: looked?.package ?? null } : usableProduct(looked, code);
  if (said !== '') names.remember(code, said);
  return target === 'pantry' ? { pantry: pantryAdd(data, product, code) } : { grocery: groceryAdd(data, product, code, stores) };
}

/** What the scanner does after a scan: ask for a name (photo of the label), ask how much (Pantry bars), wait for Done. */
export interface ScanStep {
  /** The name was bad or missing: offer "Take a picture of the label" (or the text box). A good name: no naming step. */
  readonly needsName: boolean;
  /** Pantry: the five bars (not for a can that was just counted up). */
  readonly askAmount: boolean;
  /** Pantry: the camera waits for the one Done. The List goes straight on ("scan scan scan"). */
  readonly waitForDone: boolean;
}

export function scanStep(scan: ScanResult): ScanStep {
  if ('pantry' in scan) return { needsName: !scan.pantry.known, askAmount: !scan.pantry.counted, waitForDone: true };
  return { needsName: !scan.grocery.known, askAmount: false, waitForDone: false };
}

/**
 * The item gets a new name: renamed (pantry rename / grocery rename) and remembered for the barcode, so the next scan of
 * it finds it. current: the name it has now (a blank name, or the same one, changes nothing). Used for the label
 * photo's answer, a name said with the mic for a waiting item, and Edit / Rename. Null when nothing changed.
 */
export function nameScan(
  data: DataContainer,
  names: BarcodeNames,
  code: string,
  scan: ScanResult,
  current: string | null,
  typed: string,
  stores: StoreBookFile | null = null,
): ScanResult | null {
  const clean = typed.replace(/\s+/g, ' ').trim();
  if (clean === '' || (current !== null && sameName(current, clean))) return null;
  let renamed: ScanResult | null;
  if ('pantry' in scan) {
    const r = renamePantryScan(data, scan.pantry, clean);
    renamed = r === null ? null : { pantry: r };
  } else {
    const r = renameGroceryScan(data, scan.grocery, clean, stores);
    renamed = r === null ? null : { grocery: r };
  }
  if (renamed !== null) names.remember(code, clean);
  return renamed;
}

/**
 * The label photo's answer (the server's `label` kind) becomes the item's name straight away, no confirm tap: renamed and
 * remembered. Null when the answer is "" or not a usable name: the item stays "Item <code>" and the person can type one.
 */
export function nameFromLabel(
  data: DataContainer,
  names: BarcodeNames,
  code: string,
  scan: ScanResult,
  answer: string,
  stores: StoreBookFile | null = null,
  brandAnswer = '',
  categoryAnswer = '',
): ScanResult | null {
  const name = LabelRead.name(answer, code);
  if (name === '') return null;
  // The label's brand: the item's brand field (2026-12-01; a grocery line is re-added with it) and remembered with the
  // name; an old server sends none.
  const brand = LabelRead.name(brandAnswer, code);
  const branded: ScanResult = brand === '' ? scan : 'grocery' in scan ? { grocery: { ...scan.grocery, brand } } : { pantry: { ...scan.pantry, brand } };
  const renamed = nameScan(data, names, code, branded, null, name, stores);
  if (renamed === null) return null;
  names.remember(code, name, brand);
  if ('grocery' in renamed) return renamed;
  const item = data.pantry.all().find((p) => p.id === renamed.pantry.id);
  if (item !== undefined) {
    const category = labelCategory(categoryAnswer, renamed.pantry.before);
    const b = brand === '' ? item.brand : brand;
    if (b !== item.brand || (category !== null && category !== item.category)) data.pantry.upsert([{ ...item, brand: b, category: category ?? item.category }]);
  }
  return renamed;
}

/** The pantry category in a label read's answer; null when "" (unsure), missing (an older server) or not a category. */
export const asPantryCategory = (answer: string): PantryCategory | null => {
  const c = answer.trim().toUpperCase();
  return PANTRY_CATEGORY_LABELS.find(([k]) => k === c)?.[0] ?? null;
};

/**
 * The shelf the label read chooses for the item it just named. Todd (2026-12-01): "Claude's label read sets the
 * category". A new item (before null) takes it. An item that was already in the pantry takes it only when it was still on
 * the shelf the guesser gave its old name; one the person placed by hand keeps it. There is no "set by hand" flag, so
 * that comparison is the test. Null = leave the category the improved guesser gave the new name.
 */
function labelCategory(answer: string, before: PantryItem | null): PantryCategory | null {
  const claude = asPantryCategory(answer);
  if (claude === null) return null;
  if (before === null) return claude;
  const auto = before.category === SpiceStarter.categoryOf(before.name) || before.category === SpiceStarter.legacyCategoryOf(before.name);
  return auto ? claude : before.category;
}

/**
 * One hold is one scan. The camera reports the codes in view many times a second while a package is held up. A code is
 * taken again only after it has been out of view for `gapMs`, measured from the last time the camera reported it:
 * every sighting (taken or not) restarts that wait. Todd (2026-12-01): "I'm getting some things scanning three times
 * before I move the item off screen". So each code keeps its own last-seen time (two packages in the frame don't take
 * turns being new), and the same package read as UPC-A ("041196010...") and as EAN-13 ("0041196010...") is one code
 * (leading zeros don't count). 2 s: the camera drops a code for a frame or two (well under half a second) as the
 * package turns, which is not leaving view; the second can of the same beans scans once the first is put down.
 */
export class ScanDebounce {
  private seen = new Map<string, number>();

  constructor(private readonly gapMs = 2000) {}

  private static key(code: string): string {
    return code.trim().replace(/^0+/, '');
  }

  private forget(now: number): void {
    for (const [k, at] of this.seen) if (now - at >= this.gapMs) this.seen.delete(k);
  }

  /** A sighting while the scanner is not taking codes (busy, or waiting on a step): only a taken code's wait restarts. */
  touch(code: string, now: number): void {
    this.forget(now);
    const k = ScanDebounce.key(code);
    if (this.seen.has(k)) this.seen.set(k, now);
  }

  /** True when code should be taken now. */
  accept(code: string, now: number): boolean {
    this.forget(now);
    const k = ScanDebounce.key(code);
    const repeat = this.seen.has(k);
    this.seen.set(k, now);
    return !repeat;
  }
}

export const addScannedToPantry = async (data: DataContainer, lookup: BarcodeLookup, code: string): Promise<string> =>
  (await scanIntoPantry(data, lookup, code)).line;

/** Todd's change (1.0.44): bars 1..5 = a fifth of the package each (5 = full). */
export function setScannedAmount(data: DataContainer, id: string, bars: number, slot: number | null = null): void {
  const item: PantryItem | undefined = data.pantry.all().find((p) => p.id === id);
  if (item === undefined) return;
  const b = Math.min(Math.max(bars, 1), 5);
  // Several containers (2026-12-01): only the container just scanned.
  if (slot !== null && item.containers !== null) data.pantry.upsert([setContainerBars(item, slot, b)]);
  else data.pantry.upsert([withFraction(item, b / 5)]);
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
    t === 'pantry' ? 'After Done, the camera is ready for the next item.' : 'Keeps scanning: each one goes on the list.',
  continuousOff: 'One scan at a time: tap Scan another for the next.',
  markThenDone: 'Tap how much is left (it starts full), then Done.',
  countedDone: 'Counted. Tap Done for the next item.',
  countInstead: (n: number): string => `Count as cans / boxes instead (×${n})`,
  // Todd (2026-12-01): "two containers of pepper": scanning something already on bars.
  anotherOne: (n: number): string => `Another one (now ×${n})`,
  sameOne: 'Same one, full again',
  // Todd (2026-12-01): "when doing cans/boxes - give plus and minus buttons to easily add another of something".
  howMany: (name: string): string => `How many ${name}?`,
  oneLess: (name: string): string => `One less ${name}`,
  oneMore: (name: string): string => `One more ${name}`,
  outAddToList: 'Out. Add to grocery list',
  addedToList: (name: string): string => `Added ${name} to your list.`,
  ready: 'Ready: point at a barcode',
  readyNext: (n: number): string => `${n} scanned · ready for the next`,
  scanAnother: 'Scan another',
  unknown: (code: string): string => `No good name for ${code}.`,
  rename: 'Rename',
  edit: 'Edit',
  named: (name: string): string => `Named: ${name}`,
  nameIt: 'Name it',
  namePlaceholder: 'What is it?',
  done: 'Done',
  skip: 'Skip',
  finish: 'Finish',
  takeLabel: 'Take a picture of the label',
  photoNeedsAdvanced: 'Photo naming needs advanced features. Type the name, or tap the mic and say it.',
  reading: 'Reading the label…',
  nothingRead: "Couldn't read it. Hold the label about a hand's width away, let it focus, and try again — or say or type the name.",
  tryAnother: 'Try another picture',
  holdStill: 'Hold still…',
  /** How long the camera gets to focus after the tap, before the label photo is taken. */
  focusMs: 400,
  voicePack: 'Offline voice pack',
  mic: "Say the next item's name",
  micForItem: 'Say its name',
  micLabel: 'Microphone: say the name',
  nextItem: (name: string): string => `Next item: ${name}`,
  cancelNext: 'Cancel the next item\'s name',
  listening: 'Listening… say the name',
  stop: 'Stop',
  nothingHeard: "Didn't catch that. Tap the mic and say it again.",
  micDenied: 'Coquina needs the microphone to hear the name. Allow it in your phone\'s settings, or type it.',
  cantListen: "This phone can't listen. Type the name.",
  speechServiceFailed: `This phone's speech service didn't respond. Download the offline voice pack (${VoicePack.SIZE_LABEL}) to say names.`,
  systemFailed: "The phone's speech service didn't work, and the offline voice pack can't run here. Type the name.",
  offlineFailed: "The offline voice pack didn't start listening. Tap the mic again, or type the name.",
  needsPack: 'This phone has no speech recognizer. Download the offline voice pack (Settings > Hands-free) to say names.',
  packBroken: 'The offline voice pack is broken. Remove it in Settings > Hands-free and download it again.',
  downloadingPack: 'Downloading the offline voice pack…',
  packReady: 'Voice pack ready. Tap the mic.',
  beep: 'Beep on scan',
  beepOn: 'A checkout beep for each scan.',
  beepOff: 'Off: scans are silent.',
  // The own-beep easter egg (Todd 2026-12-01): long press "Beep on scan".
  beepOnCustom: 'Your own sound for each scan.',
  recordOwnBeep: 'Record your own beep',
  ownBeepTitle: 'Your own scan sound',
  ownBeepNote: 'Up to 2 seconds. It stays on this phone.',
  record: 'Record',
  recordAgain: 'Record again',
  recordingLeft: (msLeft: number): string => `Recording… ${(Math.max(0, msLeft) / 1000).toFixed(1)} s. Tap Stop to finish.`,
  playTake: 'Play',
  useTake: 'Use this',
  resetBeep: 'Reset to beep',
  cancel: 'Cancel',
  beepMicDenied: "Coquina needs the microphone to record a beep. Allow it in your phone's settings.",
  beepRecordFailed: "Couldn't record that. Try again.",
};

/**
 * Names a person gave unknown codes (Todd 2026-12-01: "if a name doesn't show up ... allow typing the name"), so the
 * same barcode scanned again finds the named item instead of a fresh "Item <code>". Kept on the phone in its own file
 * (`files/barcode-names.json`, code -> name), not in recipe.db; the newest MAX names are kept.
 */
export class BarcodeNames {
  static readonly MAX = 500;
  private names = new Map<string, string>();
  private brands = new Map<string, string>();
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
      const rec = j as Record<string, unknown>;
      // Brands sit in a side table ("_brands": code -> brand), so an older app still reads every name as before.
      const side = rec['_brands'];
      const sideBrands = typeof side === 'object' && side !== null && !Array.isArray(side) ? (side as Record<string, unknown>) : {};
      for (const [code, entry] of Object.entries(rec)) {
        if (!isProductBarcode(code)) continue;
        // A plain string is a name; an object {name, brand} is read too.
        const name = typeof entry === 'string' ? entry : typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)['name'] : null;
        if (typeof name !== 'string' || !isUsableProductName(name, code)) continue;
        this.names.set(code, name.trim());
        const own = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)['brand'] : null;
        const brand = typeof own === 'string' ? own : sideBrands[code];
        if (typeof brand === 'string' && brand.trim() !== '' && isUsableProductName(brand, code)) this.brands.set(code, brand.trim());
      }
    } catch {
      // a broken file starts fresh
    }
  }

  nameOf(code: string): string | null {
    this.load();
    return this.names.get(code.trim()) ?? null;
  }

  brandOf(code: string): string {
    this.load();
    return this.brands.get(code.trim()) ?? '';
  }

  /** Every brand remembered (the `_brands` table): known brands for the one-time move out of notes (pantry/brand.ts). */
  allBrands(): string[] {
    this.load();
    return [...new Set(this.brands.values())];
  }

  /** brand: undefined keeps the one remembered (a typed or spoken name is the name only); a string sets it ("" clears). */
  remember(code: string, name: string, brand?: string): void {
    const c = code.trim();
    const n = name.replace(/\s+/g, ' ').trim();
    // A number typed as the name is the person's choice for the item, but not remembered for the barcode.
    if (!isProductBarcode(c) || !isUsableProductName(n, c)) return;
    this.load();
    const b = brand === undefined ? (this.brands.get(c) ?? '') : brand.replace(/\s+/g, ' ').trim();
    this.names.delete(c); // newest last
    this.names.set(c, n);
    if (b !== '' && isUsableProductName(b, c)) this.brands.set(c, b);
    else this.brands.delete(c);
    while (this.names.size > BarcodeNames.MAX) {
      const old = this.names.keys().next().value!;
      this.names.delete(old);
      this.brands.delete(old);
    }
    if (this.files === null || this.path === null) return;
    try {
      const out: Record<string, unknown> = Object.fromEntries(this.names);
      if (this.brands.size > 0) out['_brands'] = Object.fromEntries(this.brands);
      FileText.writeAtomic(this.files, this.path, JSON.stringify(out));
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
    return mine !== null && isUsableProductName(mine, barcode) ? { name: mine, brand: this.names.brandOf(barcode), package: null } : this.inner.lookup(barcode);
  }
}

/**
 * "Say it" engine choice. Todd (2026-12-01, a Pixel on GrapheneOS, no Google speech service): "i'm getting the beep and
 * see the 'say it' button, but it isn't working". A phone can report a speech recognizer that never really listens, so
 * any failure of the phone's recognizer (but the microphone being refused), or an empty answer back sooner than a person
 * could have spoken, counts as "the phone's recognizer doesn't work" for the rest of the run: the offline voice pack is
 * used instead when it is downloaded, else the pack download is offered.
 */
export type SayEngine = 'system' | 'offline';

/** What a Say it tap does first: listen with an engine, offer the pack download, or nothing can listen. */
export type SayStart = SayEngine | 'offerPack' | 'none';

export interface SayPhone {
  /** The phone reports a speech recognizer. */
  readonly systemAvailable: boolean;
  /** The phone's recognizer already failed this run. */
  readonly systemBroken: boolean;
  /** The offline voice pack is downloaded and can run. */
  readonly packReady: boolean;
  /** The offline voice pack can be downloaded here (not downloaded yet, and the phone can run it). */
  readonly packDownloadable: boolean;
}

export function sayStart(p: SayPhone): SayStart {
  if (p.systemAvailable && !p.systemBroken) return 'system';
  if (p.packReady) return 'offline';
  return p.packDownloadable ? 'offerPack' : 'none';
}

/** One listen's outcome: what was heard and how long it took, or the voice module's error code. */
export type SayAttempt = { readonly heard: readonly string[]; readonly ms: number } | { readonly error: string };

/** Why Say it gave up, each with its own line in ScanWords. */
export type SayTrouble = 'mic' | 'packBroken' | 'systemFailed' | 'offlineFailed' | 'nothingHeard' | 'noRecognizer';

/** After a listen: the names heard, try the offline pack, offer its download, or a trouble line. */
export type SayNext =
  | { readonly next: 'heard'; readonly heard: readonly string[] }
  | { readonly next: 'offline' }
  | { readonly next: 'offerPack' }
  | { readonly next: 'trouble'; readonly trouble: SayTrouble };

/** An empty answer sooner than this never really listened (no-match or timeout from a recognizer that didn't start). */
export const SAY_QUICK_MS = 1500;

/** Whether the phone's recognizer counts as broken after this attempt with it. */
export function systemFailed(attempt: SayAttempt): boolean {
  if ('error' in attempt) return attempt.error !== 'mic';
  return attempt.heard.length === 0 && attempt.ms < SAY_QUICK_MS;
}

export function sayNext(engine: SayEngine, attempt: SayAttempt, p: Pick<SayPhone, 'packReady' | 'packDownloadable'>): SayNext {
  if ('error' in attempt && attempt.error === 'mic') return { next: 'trouble', trouble: 'mic' };
  if (!('error' in attempt) && attempt.heard.length > 0) return { next: 'heard', heard: attempt.heard };
  if (engine === 'offline') {
    if ('error' in attempt) return { next: 'trouble', trouble: attempt.error === 'offline' ? 'packBroken' : 'offlineFailed' };
    return { next: 'trouble', trouble: 'nothingHeard' };
  }
  if (!systemFailed(attempt)) return { next: 'trouble', trouble: 'nothingHeard' }; // it listened; nothing said
  if (p.packReady) return { next: 'offline' };
  return p.packDownloadable ? { next: 'offerPack' } : { next: 'trouble', trouble: 'systemFailed' };
}

/**
 * "Take a picture of the label" (Todd 2026-12-01: "offer to take a picture of the label, and have claude OCR and make
 * that the name. It shouldn't use on device OCR at all"): one photo of the package front goes to the server's `label`
 * kind (advanced features, under the Snap switch); the answer's text is the item's name, or "" when it couldn't read
 * one. Only on the person's tap.
 */
export const LabelRead = {
  /** The long side of the photo sent, and its JPEG quality. */
  MAX_PX: 1024,
  QUALITY: 80,
  /**
   * The `label` payload: one base64 JPEG, in the same shape as Snap's images. Todd 2026-12-02 ("build caches"): with
   * the scanned barcode too, so the server can answer a barcode it already read twice from its product cache without
   * a model call (coquina firebase/functions/lib/answerCache.js). The barcode never reaches the model, and a code that
   * is not a product barcode is left out. Older servers ignore it.
   */
  payload: (jpegBase64: string, code: string | null = null): string => JSON.stringify({
    ...(code !== null && isProductBarcode(code) ? { barcode: code.trim() } : {}),
    images: [{ mediaType: 'image/jpeg', data: jpegBase64 }],
  }),
  /** The answer as the item's name: one line, no quotes, at most SCANNED_NAME_MAX (50) characters; "" when it isn't a usable name. */
  name(text: string, code: string | null = null): string {
    let n = (text.split('\n').find((l) => l.trim() !== '') ?? '').replace(/\s+/g, ' ').trim();
    n = n.replace(/^["'“”‘’]+|["'“”‘’.]+$/g, '').trim();
    if (n.length > SCANNED_NAME_MAX) {
      const cut = n.slice(0, SCANNED_NAME_MAX + 1);
      const at = cut.lastIndexOf(' ');
      n = (at >= 12 ? cut.slice(0, at) : n.slice(0, SCANNED_NAME_MAX)).trim();
    }
    return isUsableProductName(n, code) ? n : '';
  },
};
