// A product name from a photo of a package's front (and, further down, from what the person said) (Todd 2026-12-01: "if a name doesn't show up, take a picture, OCR
// it, and suggest that name"). The phone reads the label (Android ML Kit, iPhone Vision); this picks the line most
// likely to be the product's name out of everything it read: the biggest print that isn't a weight, a number, the
// nutrition panel or the small print, with the brand line just above or below joined on when it is as big.

/** One line the phone read, with where it sits (any units, top < bottom). Same shape as the intake module's TextLine. */
export interface LabelLine {
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
  readonly left?: number;
  readonly right?: number;
}

const MAX_LEN = 40;

const AMOUNT = /\b\d+([.,]\d+)?\s*(fl\.?\s*oz|oz|ounces?|lbs?|pounds?|g|grams?|kg|mg|ml|cl|l|liters?|litres?|qt|pt|gal|ct|count|pk|pack|servings?|cal|kcal)\b/i;
const NOISE =
  /\b(net\s*wt|net\s*weight|net\s*contents?|nutrition|serving|calories|ingredients?|total\s*fat|sodium|protein|carbohydrates?|sugars?|cholesterol|daily\s*value|distributed|manufactured|made\s*in|product\s*of|best\s*(by|before)|use\s*by|keep\s*refrigerated|refrigerate|contains|allergens?|recycl\w*|www\.|\.com\b|https?:)/i;
// Lines that are only a claim or a badge, never the name.
const CLAIMS = new Set([
  'new', 'organic', 'usda organic', 'gluten free', 'non gmo', 'non-gmo', 'non gmo project verified', 'kosher', 'vegan',
  'natural', 'all natural', '100% natural', 'family size', 'value size', 'party size', 'net', 'since', 'est', 'original',
  'new look', 'improved', 'family pack', 'sale', 'limited edition',
]);
const SMALL_WORDS = new Set(['a', 'an', 'and', 'or', 'of', 'the', 'with', 'in', 'on', 'for', 'to', 'de', 'la', 'n']);

const tidyText = (s: string): string =>
  s
    .replace(/[®™©]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—•*·.,:;|/]+|[\s\-–—•*·,:;|/]+$/g, '')
    .trim();

/** True when a line can't be a product name. */
export function isLabelNoise(raw: string): boolean {
  const s = tidyText(raw);
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  const digits = (s.match(/\d/g) ?? []).length;
  if (letters < 3) return true;
  if (digits > 0 && digits / (letters + digits) > 0.3) return true;
  if (AMOUNT.test(s) || NOISE.test(s)) return true;
  if (CLAIMS.has(s.toLowerCase().replace(/[!.]+$/, ''))) return true;
  return false;
}

/** Every word capitalized except the small ones inside ("cream of mushroom" -> "Cream of Mushroom"). */
function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(' ')
    .map((w, i) => {
      if (i > 0 && SMALL_WORDS.has(w)) return w;
      return w.replace(/(^|[-/(])(\p{L})/gu, (_m, pre: string, c: string) => pre + c.toUpperCase());
    })
    .join(' ');
}

/** ALL CAPS becomes Title Case ("BUSH'S BEST" -> "Bush's Best"); mixed case is left alone. */
export function tidyLabelCase(s: string): string {
  if (/\p{Ll}/u.test(s) || !/\p{Lu}/u.test(s)) return s;
  return titleCase(s);
}

/** At most MAX_LEN characters, cut at a word. */
function trimName(s: string): string {
  if (s.length <= MAX_LEN) return s;
  const cut = s.slice(0, MAX_LEN + 1);
  const at = cut.lastIndexOf(' ');
  return (at >= 12 ? cut.slice(0, at) : s.slice(0, MAX_LEN)).replace(/[\s,\-–—&]+$/, '');
}

const finish = (s: string): string => trimName(tidyLabelCase(tidyText(s)));

const height = (l: LabelLine): number => Math.max(0, l.bottom - l.top);

/** Two lines sit one above the other, close together and overlapping side to side (when the sides are known). */
function adjacent(a: LabelLine, b: LabelLine): boolean {
  const [upper, lower] = a.top <= b.top ? [a, b] : [b, a];
  const gap = lower.top - upper.bottom;
  if (gap > Math.max(height(a), height(b)) * 0.8) return false;
  if (a.left === undefined || a.right === undefined || b.left === undefined || b.right === undefined) return true;
  return Math.min(a.right, b.right) > Math.max(a.left, b.left);
}

/**
 * Name suggestions from what the phone read, best first (at most four, no repeats; empty when nothing looks like a
 * name). With line boxes (readTextLines): the biggest print first, joined with the next-biggest line when that one sits
 * right above or below it, is nearly as big and the two still fit. With plain text (readText): the lines in reading
 * order that pass the same filters.
 */
export function labelNameSuggestions(read: readonly LabelLine[] | string | null): string[] {
  if (read === null) return [];
  const out: string[] = [];
  const add = (s: string): void => {
    const n = finish(s);
    if (n.length >= 3 && !out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
  };
  if (typeof read === 'string') {
    for (const l of read.split(/\r?\n/)) if (!isLabelNoise(l)) add(l);
    return out.slice(0, 4);
  }
  const good = read.filter((l) => !isLabelNoise(l.text)).sort((a, b) => height(b) - height(a));
  const best = good[0];
  if (best === undefined) return [];
  const second = good[1];
  if (second !== undefined && height(second) >= height(best) * 0.6 && adjacent(best, second)) {
    const [upper, lower] = best.top <= second.top ? [best, second] : [second, best];
    const joined = `${tidyText(upper.text)} ${tidyText(lower.text)}`;
    if (joined.length <= MAX_LEN) add(joined);
  }
  for (const l of good) add(l.text);
  return out.slice(0, 4);
}

// Said, not read: Todd (2026-12-01) "add say it". Recognizers give back lower case (the offline pack) or a sentence
// ("It's black beans."); the light tidy below drops the lead-in and the container words.
const LEAD_IN = /^(?:(?:um+|uh+|er+|okay|ok|so|well)[,.]?\s+)*(?:(?:it's|it is|its|this is|that's|that is|these are|those are|they're|they are)\s+)?(?:(?:a|an|some|one|two|three|the)\s+)?(?:(?:can|cans|box|boxes|bag|bags|jar|jars|bottle|bottles|pack|packs|package|packages|carton|cartons|tin|tins|tub|tubs|pouch|pouches|bunch)\s+of\s+)?/i;

/** One heard phrase as a name: no lead-in ("it's a can of"), no "please", Title Case like a read label, at most 40. */
export function spokenName(heard: string): string {
  let s = heard.replace(/\s+/g, ' ').trim().replace(/[.!?,;:]+$/, '');
  s = s.replace(/[,\s]+please$/i, '');
  const cut = s.replace(LEAD_IN, '');
  if (cut.trim() !== '') s = cut;
  s = s.trim();
  if ((s.match(/\p{L}/gu) ?? []).length < 2) return '';
  return trimName(/\p{Lu}/u.test(s.slice(1)) ? s.charAt(0).toUpperCase() + s.slice(1) : titleCase(s));
}

/** The recognizer's guesses (best first) as names: tidied, no repeats, at most three. */
export function spokenNameSuggestions(heard: readonly string[]): string[] {
  const out: string[] = [];
  for (const h of heard) {
    const n = spokenName(h);
    if (n !== '' && !out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
  }
  return out.slice(0, 3);
}
