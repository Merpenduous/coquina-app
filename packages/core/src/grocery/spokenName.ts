// A product name from what the person said for an unknown barcode ("Say it" in the scanner). Split out of the label
// photo reader, which went (Todd 2026-12-01: "OCR is useless, dump it completely").

/** The longest name the scanner's naming step gives an item (Todd 2026-12-01: 50, as the server's label read). */
export const SCANNED_NAME_MAX = 50;
const MAX_LEN = SCANNED_NAME_MAX;

const SMALL_WORDS = new Set(['a', 'an', 'and', 'or', 'of', 'the', 'with', 'in', 'on', 'for', 'to', 'de', 'la', 'n']);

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

/** At most MAX_LEN characters, cut at a word. */
function trimName(s: string): string {
  if (s.length <= MAX_LEN) return s;
  const cut = s.slice(0, MAX_LEN + 1);
  const at = cut.lastIndexOf(' ');
  return (at >= 12 ? cut.slice(0, at) : s.slice(0, MAX_LEN)).replace(/[\s,\-–—&]+$/, '');
}

// Todd (2026-12-01): "add say it". Recognizers give back lower case (the offline pack) or a sentence
// ("It's black beans."); the light tidy below drops the lead-in and the container words.
const LEAD_IN = /^(?:(?:um+|uh+|er+|okay|ok|so|well)[,.]?\s+)*(?:(?:it's|it is|its|this is|that's|that is|these are|those are|they're|they are)\s+)?(?:(?:a|an|some|one|two|three|the)\s+)?(?:(?:can|cans|box|boxes|bag|bags|jar|jars|bottle|bottles|pack|packs|package|packages|carton|cartons|tin|tins|tub|tubs|pouch|pouches|bunch)\s+of\s+)?/i;

/** One heard phrase as a name: no lead-in ("it's a can of"), no "please", Title Case, at most SCANNED_NAME_MAX. */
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
