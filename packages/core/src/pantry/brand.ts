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
  // 2026-12-02 ("clean up my pantry and split out brand"): more US shelf brands, store brands first.
  'Whole Foods', '365 by Whole Foods Market', '365 Everyday Value', 'Simple Truth Organic', 'Heritage Farm', 'Marketside',
  "Sam's Choice", 'Freshness Guaranteed', 'O Organics', 'Open Nature', 'Lucerne', 'Favorite Day', "Baker's Corner",
  'Happy Farms', 'Friendly Farms', 'Millville', 'Hy-Vee', 'H-E-B', 'HEB', 'Publix', 'Wegmans', 'Food Lion', 'Hannaford',
  'Wild Harvest', "Nature's Promise", 'Full Circle', 'Best Choice',
  'McCormick Gourmet', 'Frontier', 'Frontier Co-op', 'The Spice House', 'Watkins', 'Burlap & Barrel', 'Spiceology',
  'Iberia', 'El Guapo', 'Progresso', 'Pacific Foods', 'Imagine', 'College Inn', 'Kitchen Basics', "Wyler's", 'Herb-Ox',
  'Muir Glen', 'Cento', 'Rotel', 'Ro-Tel', 'Dole', "Van Camp's", 'Ranch Style', 'StarKist', 'Bumble Bee',
  'Chicken of the Sea', 'Classico', "Newman's Own", 'Colavita', 'Filippo Berio', 'California Olive Ranch', 'Wesson',
  'LouAna', 'Spectrum', 'King Arthur Baking', 'White Lily', 'Martha White', 'Arrowhead Mills', 'Bisquick', 'Imperial',
  'Dixie Crystals', 'Sugar In The Raw', 'Splenda', 'Truvia', 'Calumet', 'SAF', 'Nielsen-Massey', 'Nestle Toll House',
  'Guittard', 'Log Cabin', "Mrs. Butterworth's", 'Pearl Milling Company', 'Eagle Brand', 'Carnation', 'Cool Whip',
  'Kool-Aid', 'Kerrygold', "Breakstone's", 'Knudsen', 'Organic Valley', 'Almond Breeze', 'Chobani', 'Fage', 'Yoplait',
  'Dannon', 'Jimmy Dean', 'Johnsonville', 'Hillshire Farm', 'Perdue', 'Smithfield', 'Peter Pan', 'Nutella', 'Sun-Maid',
  'Rice-A-Roni', 'Near East', 'Ortega', 'La Costeña', 'Herdez', 'Pace', 'Taco Bell', "Sweet Baby Ray's", "Stubb's",
  'Cholula', 'Valentina', 'Tapatio', 'Texas Pete', 'Grey Poupon', "Gulden's", "Duke's", 'Thai Kitchen', 'Lee Kum Kee',
  'San-J', 'Mizkan', 'Marukan', 'Maggi', "Patak's", "Amy's", 'Keebler',
];

/**
 * Words that are no product on their own ("V8 Original" minus "V8" is "Original"). The scanner's rule (grocery/barcode.ts
 * splitProduct), shared with Clean up pantry's name split.
 */
export const GENERIC_WORDS: ReadonlySet<string> = new Set(['original', 'classic', 'regular', 'plain', 'light', 'lite', 'mild', 'medium', 'hot', 'spicy', 'natural', 'unsweetened', 'sweetened', 'reduced', 'low', 'diet', 'zero', 'organic', 'fat free', 'sugar free', 'traditional', 'signature', 'premium', 'select', 'value']);

/** A leftover that is only a generic word ("Classic", "Fat Free"): not a product on its own. */
export const isGenericRemainder = (name: string): boolean => GENERIC_WORDS.has(name.replace(/\s+/g, ' ').trim().toLowerCase());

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

// ------------------------------------------------------------------------------------------------ the brand in the name

// Todd (2026-12-02): "can you clean up my pantry and split out brand into the field". Names typed or scanned before the
// brand field ("McCormick Ground Cumin", "Kirkland Signature Pepper") keep the brand in the name. Clean up pantry
// (pantry/pantryCleanUp.ts, on the phone and the website) splits it off with splitBrandFromName.

/**
 * Brands whose name is the product's ("Old Bay Seasoning", "Jell-O Strawberry", "Better Than Bouillon Chicken"): taking
 * the brand off would leave a misleading name, so the name stays whole and only the brand field is filled.
 */
export const BRANDS_THAT_NAME_THE_PRODUCT: readonly string[] = [
  'Better Than Bouillon', 'Old Bay', 'Tabasco', "Frank's RedHot", 'Jell-O', 'Kool-Aid', 'Velveeta', 'Cool Whip',
  'Bisquick', 'Nutella', 'Rice-A-Roni', 'Sugar In The Raw',
];

/** Known brands that are also ordinary words at the start of a food's name ("Baker's yeast"): never split off a name. */
const NOT_SPLIT_FROM_NAMES: readonly string[] = ["Baker's"];

/** A leftover that names only a form of food ("Tabasco Sauce" minus the brand is "Sauce"): not a product on its own. */
const VAGUE_WORDS: ReadonlySet<string> = new Set([
  'sauce', 'sauces', 'seasoning', 'seasonings', 'spice', 'spices', 'mix', 'blend', 'rub', 'dressing', 'spread', 'base',
  'product', 'products', 'food', 'foods', 'brand', 'snack', 'snacks', 'item',
]);

/**
 * The key two spellings of a brand meet on: case, accents, apostrophes (straight or curly), periods, hyphens, spaces,
 * brackets, (R) and (TM) ignored, and "&" read as "and". "lawrys" = "Lawry's" = "LAWRY’S", "Arm and Hammer" =
 * "Arm & Hammer", "Jello" = "Jell-O", "(McCormick)" = "McCormick".
 */
export function brandMatchKey(text: string): string {
  return kotlinLowercase(text)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

let knownByKey: Map<string, string> | null = null;
/** KNOWN_BRANDS by brandMatchKey, as written in the list (the first spelling wins). */
function knownBrandsByKey(): Map<string, string> {
  if (knownByKey === null) {
    knownByKey = new Map();
    for (const b of KNOWN_BRANDS) if (!knownByKey.has(brandMatchKey(b))) knownByKey.set(brandMatchKey(b), b);
  }
  return knownByKey;
}

let splittable: Map<string, string> | null = null;
/** The known brands a name may lose (NOT_SPLIT_FROM_NAMES aside). */
function splittableBrands(): Map<string, string> {
  if (splittable === null) {
    const not = new Set(NOT_SPLIT_FROM_NAMES.map(brandMatchKey));
    splittable = new Map([...knownBrandsByKey()].filter(([k]) => !not.has(k)));
  }
  return splittable;
}

let namingKeys: Set<string> | null = null;
const namesTheProduct = (brand: string): boolean => (namingKeys ??= new Set(BRANDS_THAT_NAME_THE_PRODUCT.map(brandMatchKey))).has(brandMatchKey(brand));

/** The KNOWN_BRANDS spelling of a brand written any way ("lawrys" -> "Lawry's"), or null when it is not on the list. */
export const knownBrandNamed = (text: string): string | null => knownBrandsByKey().get(brandMatchKey(text)) ?? null;

/** Package sizes a name can carry (weight and volume a label prints); spoons and cups are recipe amounts, not sizes. */
const PACKAGE_UNITS: ReadonlySet<string> = new Set(['OZ', 'LB', 'G', 'KG', 'FL_OZ', 'ML', 'L', 'PINT', 'QUART', 'GALLON']);

/** A package size written as words[0..] ("14.5 oz", "(15 oz)", "16 fl oz,", "500g"), or null. */
function sizeOf(words: readonly string[]): PantryPackage | null {
  const text = words.join(' ').replace(/^[\s([,;:\-–—]+|[\s)\],;:\-–—]+$/g, '');
  if (!/^\d/.test(text)) return null;
  const pack = PantryPackage.typed(text);
  return pack !== null && PACKAGE_UNITS.has(pack.unit) ? pack : null;
}

/** Separators left at the edge of a name once a brand or size is taken off ("Ground Cumin -", "(", ", ", "by"). */
const tidyEdges = (s: string): string =>
  s
    .replace(/^[\s,;:|/\-–—·)\]]+|[\s,;:|/\-–—·([]+$/g, '')
    .replace(/\s+(?:by|from)$/i, '')
    .replace(/^(?:by|from)\s+/i, '')
    .trim();

/** What a pantry item's name splits into: the product name, the brand and the package size (null = unchanged field). */
export interface NameSplit {
  readonly name: string;
  readonly brand: string | null;
  readonly quantity: string | null;
}

/** A brand on the front (preferred) or the end of words: [the brand as matched, what is left], or null. */
function brandAtEdge(words: readonly string[], brands: ReadonlyMap<string, string>): readonly [string, string] | null {
  const most = Math.min(6, words.length);
  for (let k = most; k >= 1; k--) {
    const b = brands.get(brandMatchKey(words.slice(0, k).join(' ')));
    if (b !== undefined) return [b, tidyEdges(words.slice(k).join(' '))];
  }
  for (let k = most; k >= 1; k--) {
    if (k >= words.length) continue;
    const b = brands.get(brandMatchKey(words.slice(words.length - k).join(' ')));
    if (b !== undefined) return [b, tidyEdges(words.slice(0, words.length - k).join(' '))];
  }
  return null;
}

/**
 * Todd (2026-12-02): "split out brand into the field". The brand and size an item's NAME still carries, moved into their
 * fields; null when nothing moves. Conservative:
 * - a size at the end or start of the name ("Diced Tomatoes 14.5 oz", "(15 oz)") moves to `quantity` only when that is
 *   empty, written as the Size box writes it ("14.5 oz"); weight and volume only;
 * - with an empty brand field, only a KNOWN_BRANDS brand comes off, at the front ("McCormick Ground Cumin") or the end
 *   ("Ground Cumin (McCormick)"), case, accents and apostrophes ignored, the longest match first ("Kirkland Signature",
 *   not "Kirkland"); the brand field gets the list's spelling ("lawrys" -> "Lawry's");
 * - with a brand already in the field, only that same brand comes off the name ("Barilla Spaghetti", brand Barilla:
 *   older scans put it in both); the field is never changed;
 * - the name is never left empty or meaningless: a name that is only a brand stays as it is, and when what is left is
 *   only a generic word (the scanner's rule: "V8 Original" is not "Original"), a vague one ("Tabasco Sauce" is not
 *   "Sauce"), another brand, or the brand names the product ("Old Bay Seasoning", "Jell-O Strawberry"), the name stays
 *   whole and only an empty brand field is filled.
 * Running it on its own result changes nothing.
 */
export function splitBrandFromName(name: string, brand: string | null, quantity: string | null): NameSplit | null {
  const original = name.replace(/\s+/g, ' ').trim();
  let words = original === '' ? [] : original.split(' ');
  let q = quantity !== null && quantity.trim() !== '' ? quantity : null;
  const quantityWas = q;
  // The size, at the end (up to "16 fl oz") or the start, when the field is empty and some name is left.
  if (q === null && words.length >= 2) {
    for (const atEnd of [true, false]) {
      let found = false;
      for (let k = Math.min(3, words.length - 1); k >= 1 && !found; k--) {
        const part = atEnd ? words.slice(words.length - k) : words.slice(0, k);
        const pack = sizeOf(part);
        const rest = tidyEdges((atEnd ? words.slice(0, words.length - k) : words.slice(k)).join(' '));
        if (pack !== null && /\p{L}/u.test(rest)) {
          q = pack.amountText;
          words = rest.split(' ');
          found = true;
        }
      }
      if (found) break;
    }
  }
  const field = brand !== null && brand.trim() !== '' ? brand.trim() : null;
  let b = field;
  let n = words.join(' ');
  const brands: ReadonlyMap<string, string> = field !== null ? new Map([[brandMatchKey(field), field]]) : splittableBrands();
  const hit = words.length >= 2 ? brandAtEdge(words, brands) : null;
  if (hit !== null) {
    const [found, rest] = hit;
    const restKey = brandMatchKey(rest);
    const meaningful =
      /\p{L}/u.test(rest) &&
      !isGenericRemainder(rest) &&
      !VAGUE_WORDS.has(kotlinLowercase(rest)) &&
      !knownBrandsByKey().has(restKey) &&
      !namesTheProduct(found);
    if (meaningful) n = rest;
    // A name that is only the brand and a size ("McCormick 1.75 oz") keeps the brand as its name; nothing else to fill.
    if (b === null && /\p{L}/u.test(rest)) b = found;
  }
  if (n === original && b === field && q === quantityWas) return null;
  return { name: n, brand: b, quantity: q };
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
