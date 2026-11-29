// Port of coquina_flutter lib/domain/grocery/kroger_match.dart (Flutter-only; Todd's feedback 1.0.7: "send the whole
// list to Kroger cart with best guess, let you remove what you don't want and search individually"). The pure part:
// turning a grocery line into a Kroger product search and picking the best guess from what the search returns. No
// network here (the app's Kroger service does that).

/** One product as the Kroger Products API describes it (only what the matcher and the screen need). */
export interface KrogerProduct {
  readonly productId: string;
  readonly upc: string;
  readonly description: string;
  readonly brand: string | null;
  /** "15 oz", "1 gal" */
  readonly size: string | null;
  /** Regular (or promo) price in dollars at the chosen store, if the search had a location. */
  readonly price: number | null;
  readonly imageUrl: string | null;
  readonly inStock: boolean;
  /** App 1.0.46: where it sits in the chosen store ("Aisle 12"), when the search had a location and Kroger says. */
  readonly aisle: string | null;
}

export const krogerProduct = (
  productId: string,
  upc: string,
  description: string,
  f: { brand?: string | null; size?: string | null; price?: number | null; imageUrl?: string | null; inStock?: boolean; aisle?: string | null } = {},
): KrogerProduct => ({
  productId,
  upc,
  description,
  brand: f.brand ?? null,
  size: f.size ?? null,
  price: f.price ?? null,
  imageUrl: f.imageUrl ?? null,
  inStock: f.inStock ?? true,
  aisle: f.aisle ?? null,
});

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const KrogerProducts = {
  /** From one `data[]` entry of GET /v1/products (fields Kroger documents; anything missing is left out). */
  fromJson(j: Readonly<Record<string, unknown>>): KrogerProduct | null {
    const id = j['productId'];
    const upc = j['upc'];
    const desc = j['description'];
    if (typeof id !== 'string' || typeof upc !== 'string' || typeof desc !== 'string') return null;
    let size: string | null = null;
    let price: number | null = null;
    let inStock = true;
    const items = j['items'];
    if (Array.isArray(items) && items.length > 0 && isMap(items[0])) {
      const it = items[0];
      const s = it['size'];
      if (typeof s === 'string' && s.trim() !== '') size = s.trim();
      const p = it['price'];
      if (isMap(p)) {
        const promo = p['promo'];
        const regular = p['regular'];
        price = typeof promo === 'number' && promo > 0 ? promo : typeof regular === 'number' ? regular : null;
      }
      const inv = it['inventory'];
      if (isMap(inv) && inv['stockLevel'] === 'TEMPORARILY_OUT_OF_STOCK') inStock = false;
    }
    let image: string | null = null;
    const images = j['images'];
    if (Array.isArray(images)) {
      for (const im of images) {
        if (isMap(im) && im['perspective'] === 'front' && Array.isArray(im['sizes'])) {
          for (const s of im['sizes']) {
            if (isMap(s) && (s['size'] === 'medium' || s['size'] === 'large') && typeof s['url'] === 'string') {
              image = s['url'];
              break;
            }
          }
        }
        if (image !== null) break;
      }
    }
    const brand = j['brand'];
    let aisle: string | null = null;
    const aisles = j['aisleLocations'];
    if (Array.isArray(aisles) && aisles.length > 0 && isMap(aisles[0])) {
      const d = aisles[0]['description'];
      const n = aisles[0]['number'];
      if (typeof d === 'string' && d.trim() !== '') aisle = d.trim();
      else if (typeof n === 'string' && n.trim() !== '') aisle = `Aisle ${n.trim()}`;
    }
    return krogerProduct(id, upc, desc, {
      aisle,
      brand: typeof brand === 'string' && brand.trim() !== '' ? brand.trim() : null,
      size,
      price,
      imageUrl: image,
      inStock,
    });
  },
};

const DROP = new Set([
  'fresh', 'freshly', 'chopped', 'diced', 'minced', 'sliced', 'large', 'small', 'medium', 'ripe', 'boneless',
  'skinless', 'to', 'taste', 'of', 'and', 'or', 'a', 'an', 'the', 'for', 'about', 'optional', 'divided', 'packed',
  'softened', 'melted', 'room', 'temperature', 'cold', 'warm', 'finely', 'roughly', 'peeled', 'ground',
  // units
  'lb', 'pound', 'oz', 'ounce', 'cup', 'tbsp', 'tablespoon', 'tsp', 'teaspoon', 'g', 'kg', 'ml', 'l', 'clove', 'pinch',
  'dash', 'pkg', 'package', 'can', 'jar', 'quart', 'pint', 'gallon',
]);

function singular(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.substring(0, w.length - 3)}y`;
  if (w.length > 4 && (w.endsWith('oes') || w.endsWith('ches') || w.endsWith('shes'))) return w.substring(0, w.length - 2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.substring(0, w.length - 1);
  return w;
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map(singular);

/** Dart `int.tryParse(w) != null` for a word of [a-z0-9]: all digits and within a 64-bit int. */
const isInt = (w: string): boolean => /^[0-9]+$/.test(w) && BigInt(w) <= 0x7fffffffffffffffn;

export const KrogerMatch = {
  /** The search words for a grocery line's name: preparation words dropped, at most four words, so "2 ripe Hass
   * avocados, diced" asks for "hass avocado". */
  searchTerm(name: string): string {
    const kept = words(name.split(',')[0]!).filter((it) => !DROP.has(it) && !isInt(it));
    return (kept.length > 4 ? kept.slice(kept.length - 4) : kept).join(' ');
  },

  /** How well p answers term, 0..1: the share of the term's words in the product's description (the last word, usually
   * the noun, counts double), half when out of stock. */
  score(term: string, p: KrogerProduct): number {
    const t = words(term);
    if (t.length === 0) return 0;
    const d = new Set(words(`${p.brand ?? ''} ${p.description}`));
    let got = 0;
    let total = 0;
    for (let i = 0; i < t.length; i++) {
      const weight = i === t.length - 1 ? 2 : 1;
      total += weight;
      if (d.has(t[i]!)) got += weight;
    }
    let s = got / total;
    if (!p.inStock) s *= 0.5;
    return s;
  },

  /** The best guess, or null when nothing shares enough of the term. Ties keep Kroger's own order (its relevance). */
  best(term: string, results: readonly KrogerProduct[], minimum = 0.5): KrogerProduct | null {
    let top: KrogerProduct | null = null;
    let topScore = -1;
    for (const p of results) {
      const s = KrogerMatch.score(term, p);
      if (s > topScore) {
        top = p;
        topScore = s;
      }
    }
    return topScore >= minimum ? top : null;
  },
};
