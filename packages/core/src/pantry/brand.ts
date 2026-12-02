// The brand as its own field (Todd 2026-12-01: "do you have the brand name as a field being tracked?", then approved
// "Store it properly" and "Make it usable"). Before this the scanner folded the brand into the pantry item's note
// ("8 oz pack · Lawry's") and the grocery list had none. Here: the one-time move of brands out of notes, pantry search
// and the Brand sort, and the "Brand Product" words for shopping searches. Matching a recipe's ingredients to the pantry
// never looks at the brand (names only), so a brand can't make "Have everything" miss.
import { kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import type { GroceryItem, PantryItem } from '../model/models';
import { PantryPackage } from './package';
import { pantrySortKey } from './pantryScreen';

export { brandedQuery } from '../grocery/brandQuery';

/**
 * Brands common on US shelves, so a brand-only note ("Lawry's") a scan left can be told from a note a person typed
 * ("Opened"). With the brands the phone's barcode memory holds and the brands other pantry items already have, these
 * are the "known" brands the move trusts; anything else moves only in the scanner's own "<size> pack · <Brand>" shape.
 */
export const KNOWN_BRANDS: readonly string[] = [
  "Lawry's", 'McCormick', 'Badia', 'Morton', 'Great Value', 'Kroger', 'Simple Truth', 'Private Selection', 'Meijer',
  'Kirkland Signature', 'Kirkland', "Member's Mark", 'Market Pantry', 'Good & Gather', 'Signature Select', 'Food Club',
  'Clover Valley', 'Essential Everyday', 'Happy Belly', "Trader Joe's", '365', 'Whole Foods Market', 'Spice Islands',
  'Simply Organic', 'Penzeys', "Tone's", 'Durkee', 'Weber', "Kinder's", "Hunt's", 'Heinz', 'Kraft', "Campbell's", 'Goya',
  'Del Monte', "Bush's", 'Hormel', 'Barilla', "Kellogg's", 'General Mills', 'Nabisco', "Frank's RedHot", 'Tabasco',
  'Old El Paso', "Hellmann's", 'Best Foods', 'Swanson', 'Domino', 'C&H', 'King Arthur', 'Gold Medal', 'Pillsbury',
  "Land O'Lakes", 'Better Than Bouillon', 'Knorr', 'Lipton', 'Ragu', 'Prego', 'Rao\'s', 'Bertolli', 'Pompeian',
  'Crisco', 'Mazola', 'Argo', 'Clabber Girl', 'Arm & Hammer', 'Rumford', 'Fleischmann\'s', 'Red Star', 'Nestle',
  'Toll House', "Hershey's", 'Ghirardelli', 'Baker\'s', 'Karo', 'Kikkoman', 'La Choy', 'Lea & Perrins', "French's",
  "Hidden Valley", 'Kewpie', 'Huy Fong', 'Old Bay', 'Tony Chachere\'s', 'Zatarain\'s', 'Slap Ya Mama',
  'Mrs. Dash', 'Diamond Crystal', 'Bragg', 'Maldon', 'Jell-O', 'Quaker', 'Uncle Ben\'s',
  "Ben's Original", 'Mahatma', 'Ronzoni', 'Mueller\'s', 'De Cecco', 'Annie\'s', 'Velveeta', 'Philadelphia',
  'Daisy', 'Tillamook', 'Cabot', 'Sargento', 'Borden', 'Horizon', 'Fairlife', 'Silk', 'Blue Diamond', 'Planters',
  'Jif', 'Skippy', 'Smucker\'s', 'Welch\'s', 'Libby\'s', 'Green Giant', 'Birds Eye', 'Ore-Ida', 'Tyson', 'Oscar Mayer',
  'Bob\'s Red Mill', 'Hodgson Mill', 'Stonemill', 'Carlini', 'Specially Selected', 'Simply Nature', 'Great Value Organic',
];

const BRAND_WORD_JOINERS = new Set(['&', 'and', 'of', 'the', 'de', 'la', 'n', "'n'", 'o']);

/**
 * Could text be a brand the scanner wrote? A short name: 1 to 4 words, at most 30 characters, no digits, no sentence
 * punctuation, every word capitalised ("Great Value", "Frank's RedHot"; "use by Thu" and "opened Monday" are not).
 */
export function looksLikeBrand(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t === '' || t.length > 30 || /\d/.test(t) || /[.!?:;,()/\\"]/.test(t)) return false;
  const words = t.split(' ');
  if (words.length > 4) return false;
  return words.every((w, i) => (i > 0 && BRAND_WORD_JOINERS.has(w.toLowerCase())) || /^\p{Lu}/u.test(w));
}

const brandKey = (b: string): string => kotlinLowercase(b.replace(/\s+/g, ' ').trim());

/** The known brands for the move, lower-cased: KNOWN_BRANDS, plus the barcode memory's and any already on items. */
export function knownBrandSet(...more: readonly (Iterable<string | null>)[]): Set<string> {
  const out = new Set(KNOWN_BRANDS.map(brandKey));
  for (const list of more) for (const b of list) if (b !== null && b.trim() !== '') out.add(brandKey(b));
  return out;
}

/** The fields a note splits into: brand, package size and what is left of the note (the person's own words). */
export interface NoteDetails {
  readonly brand: string | null;
  readonly quantity: string | null;
  readonly note: string | null;
}

/** The app's own package-size prefix ("8 oz pack", "1.5 l pack"), as PantryPackage.inNote reads it. */
const SIZE_PREFIX = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z][a-zA-Z .]*?)\s+pack\b/i;

/**
 * Todd (2026-12-01): "Store it properly" and "have a field for quantity and another for note". What the scanner and the
 * size box folded into a note, split out; null when the note should stay exactly as it is. The SAME rule runs on the
 * phone (once, moveBrandsOutOfNotes) and in the website repo's firebase/tools/migrate-brand-field.js (ported there with
 * a parity test on these cases):
 * - the package size at the start ("8 oz pack", the app's own format) becomes `quantity` "8 oz";
 * - then the LAST " · " part becomes `brand` when it is clearly one: a known brand (KNOWN_BRANDS, the barcode memory,
 *   brands other items have), or the scanner's "<size> pack · <Brand>" shape with a brand's look (looksLikeBrand);
 * - what is left stays in `note`, exactly as written (null when nothing is).
 * "8 oz pack · Lawry's" -> 8 oz / Lawry's / null; "1.7 oz pack" -> 1.7 oz / null / null; "Lawry's" -> null / Lawry's /
 * null; "16 oz pack · use by Thu · McCormick" -> 16 oz / McCormick / "use by Thu"; "8 oz pack · use by Thu" -> 8 oz /
 * null / "use by Thu"; "Opened", "use by Thu", "8 oz pack · Opened Monday 3rd" (size moves, the rest stays) ... never
 * lose text: only a size the app wrote and a part that is clearly a brand move.
 */
export function detailsFromNote(note: string | null, known: ReadonlySet<string>): NoteDetails | null {
  if (note === null) return null;
  let rest = note;
  let quantity: string | null = null;
  const m = SIZE_PREFIX.exec(note);
  if (m !== null && PantryPackage.inNote(note) !== null) {
    quantity = `${m[1]!} ${m[2]!.trim()}`;
    rest = PantryPackage.noteWithout(note) ?? '';
  }
  let brand: string | null = null;
  const at = rest.lastIndexOf('·');
  const candidate = (at < 0 ? rest : rest.slice(at + 1)).replace(/\s+/g, ' ').trim();
  const before = at < 0 ? '' : rest.slice(0, at).trim();
  if (candidate !== '' && PantryPackage.inNote(candidate) === null) {
    const isKnown = known.has(brandKey(candidate));
    const scannerShape = quantity !== null && at < 0 && looksLikeBrand(candidate);
    if (isKnown || scannerShape) {
      brand = candidate;
      rest = before;
    }
  }
  if (brand === null && quantity === null) return null;
  const left = rest.trim();
  return { brand, quantity, note: left === '' ? null : left };
}

/** Whether the move leaves an item alone: it already has a brand or a size (moved, or set by hand). */
export const detailsAlreadySet = (p: Pick<PantryItem, 'brand' | 'quantity'>): boolean => p.brand !== null || p.quantity !== null;

/** The pantry items whose note splits (items that already have a brand or a size are left alone). */
export function detailsOutOfNotes(items: readonly PantryItem[], known: ReadonlySet<string>): PantryItem[] {
  const out: PantryItem[] = [];
  for (const p of items) {
    if (detailsAlreadySet(p)) continue;
    const d = detailsFromNote(p.note, known);
    if (d !== null) out.push({ ...p, brand: d.brand, quantity: d.quantity, note: d.note });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ search and sort

/** Pantry search: the name or the brand holds the words typed (case ignored). */
export function pantryMatches(p: PantryItem, query: string): boolean {
  const needle = kotlinLowercase(kotlinTrim(query));
  if (needle === '') return true;
  return kotlinLowercase(p.name).includes(needle) || (p.brand !== null && kotlinLowercase(p.brand).includes(needle));
}

/** The Brand sort's heading for items without one. */
export const NO_BRAND = 'No brand';

/**
 * The Pantry's Brand order (Todd 2026-12-01, "filter/sort by brand"): one group per brand, A-Z by brand (case and a
 * leading "the" ignored; brands that differ only in case are one group, headed as first met), items A-Z inside;
 * items without a brand last, under "No brand". Only items matching query (name or brand).
 */
export function pantryByBrand(pantry: readonly PantryItem[], query: string): [string, PantryItem[]][] {
  const groups = new Map<string, [string, PantryItem[]]>();
  const none: PantryItem[] = [];
  for (const p of pantry) {
    if (!pantryMatches(p, query)) continue;
    if (p.brand === null || p.brand.trim() === '') {
      none.push(p);
      continue;
    }
    const k = pantrySortKey(p.brand);
    const g = groups.get(k);
    if (g === undefined) groups.set(k, [p.brand.trim(), [p]]);
    else g[1].push(p);
  }
  const byName = (list: PantryItem[]): PantryItem[] =>
    list
      .map((p) => [pantrySortKey(p.name), p] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([, p]) => p);
  const out: [string, PantryItem[]][] = [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, [label, list]]) => [label, byName(list)]);
  if (none.length > 0) out.push([NO_BRAND, byName(none)]);
  return out;
}

// ------------------------------------------------------------------------------------------------ shopping

/** The brand shown under a grocery or pantry item's name, or null. */
export const brandLabel = (it: Pick<GroceryItem, 'brand'> | Pick<PantryItem, 'brand'>): string | null =>
  it.brand !== null && it.brand.trim() !== '' ? it.brand.trim() : null;

// ------------------------------------------------------------------------------------------------ the one-time move

/** What moveBrandsOutOfNotes needs: the pantry and the settings of a DataContainer. */
export interface BrandMoveData {
  readonly pantry: { all(): PantryItem[]; upsert(items: readonly PantryItem[]): void };
  readonly settings: { readonly detailsMoved: { readonly value: boolean }; setDetailsMoved(done: boolean): void };
}

/**
 * Once per phone (Todd 2026-12-01): brands and package sizes folded into pantry notes move into their fields
 * (detailsFromNote decides; unsure notes stay as they are). memoryBrands: the barcode memory's `_brands` (the server
 * script has no such memory, so the phone may move a few more brand-only notes; both skip items already moved, so
 * running both is harmless). The changes are ordinary pantry edits (note, brand, quantity), so they sync like any
 * other; running it again changes nothing. An empty pantry (a new phone before its first sync) doesn't count as done.
 * Returns how many items changed.
 */
export function moveBrandsOutOfNotes(data: BrandMoveData, memoryBrands: Iterable<string> = []): number {
  if (data.settings.detailsMoved.value) return 0;
  const items = data.pantry.all();
  if (items.length === 0) return 0;
  const known = knownBrandSet(memoryBrands, items.map((p) => p.brand));
  const moved = detailsOutOfNotes(items, known);
  if (moved.length > 0) data.pantry.upsert(moved);
  data.settings.setDetailsMoved(true);
  return moved.length;
}

// ------------------------------------------------------------------------------------------------ what rows show

/** The small line under a pantry item's name (Todd 2026-12-01): "Brand · Size" ("Lawry's · 8 oz"); "" when neither.
 * The note is not on the row (rows stay tidy); it shows in the edit dialog and the hold menu. */
export function pantryDetailLine(p: Pick<PantryItem, 'brand' | 'quantity'>): string {
  return [p.brand, p.quantity].map((s) => (s ?? '').trim()).filter((s) => s !== '').join(' · ');
}

/** The small line under a grocery item's name: "Brand · note" ("Lawry's · the big one"); "" when neither. */
export function groceryDetailLine(g: Pick<GroceryItem, 'brand' | 'note'>): string {
  return [g.brand, g.note].map((s) => (s ?? '').trim()).filter((s) => s !== '').join(' · ');
}
