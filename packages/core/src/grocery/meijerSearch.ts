// Port of coquina_flutter lib/domain/grocery/meijer_search.dart (Kotlin MeijerSearch.kt): Meijer product search links
// for grocery items. Java `\s` is JavaRegex.whitespace (ASCII only) and Java `\b` is JavaRegexExt.wordBoundary (needs
// the `u` flag).
//
// URL format verified 2026-11-22 (read-only, signed out): `https://www.meijer.com/shopping/search.html?text=roma%20tomatoes`
// loads the results page; `%20` is what the site itself uses for a space.
import { JavaRegex, JavaRegexExt, javaUrlEncode, KotlinChar, kotlinIsBlank, kotlinLowercase, kotlinSplit, kotlinTrim, substringBefore, trimChars } from '../kotlin/strings';
import type { GroceryItem } from '../model/models';
import { IngredientParser } from '../parse/parsing';
import { brandedQuery } from './brandQuery';

const WS = JavaRegex.whitespace;

// Words that describe preparation or size, not the product. Product-defining words ("ground" beef, "grated" parmesan,
// "shredded" cheese, "unsalted" butter) are deliberately kept.
const PREP_WORDS = new Set([
  'large', 'small', 'medium', 'extra-large', 'jumbo', 'ripe', 'fresh', 'freshly', 'chopped', 'minced', 'diced',
  'sliced', 'softened', 'melted', 'cold', 'warm', 'room-temperature', 'finely', 'roughly', 'coarsely', 'thinly',
  'peeled', 'seeded', 'deseeded', 'cored', 'pitted', 'packed', 'lightly', 'firmly', 'beaten', 'whisked', 'divided',
  'halved', 'quartered', 'cubed', 'trimmed', 'rinsed', 'drained', 'patted', 'heaping', 'scant', 'level',
  'optional', 'about', 'approximately', 'roughly-chopped', 'finely-chopped', 'thinly-sliced', 'torn', 'crushed-up',
  'plus', 'more',
]);
const LEADING_FILLER = new Set(['of', 'a', 'an', 'the', 'some']);
const TRAILING_FILLER = new Set(['or', 'and', 'of', 'for', 'to', 'with']);
const PHRASES = [
  'to taste', 'as needed', 'or to taste', 'for serving', 'for garnish', 'for frying', 'for greasing',
  'if desired', 'at room temperature', 'room temperature', 'plus more', 'or more',
];
const escapeRx = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Kotlin `\b(?:<phrases, longest first>)\b` (a stable sort, so equal lengths keep their order). */
const PHRASE_RX = new RegExp(
  `${JavaRegexExt.wordBoundary}(?:${[...PHRASES].sort((a, b) => b.length - a.length).map(escapeRx).join('|')})${JavaRegexExt.wordBoundary}`,
  'gu',
);
const PRODUCT_HEADS = ['tomato', 'almond', 'olive'];
const JUICE_OF_RX = new RegExp(
  `^${WS}*(?:juice|zest)(?:${WS}+and${WS}+(?:juice|zest))?${WS}+of${WS}+(?:\\d+${WS}+|one${WS}+|a${WS}+|half${WS}+(?:a${WS}+)?)?`,
  'g',
);
const FRACTION_GLYPHS = '½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚';
const PAREN_RX = /\([^)]*\)?/g;
const NOT_WORD_RX = new RegExp(`[^a-z0-9à-ÿ&'\\-${JavaRegex.whitespaceChars}]`, 'g');
const SPACES_RX = new RegExp(`${WS}+`);

export const MeijerSearch = {
  SEARCH_URL: 'https://www.meijer.com/shopping/search.html?text=',
  /** Meijer's Android app (Play Store id), opened with ACTION_VIEW on the https search URL when installed. */
  APP_PACKAGE: 'com.meijer.mobile.meijer',

  /** Plain product words for a search box: "2 lb ripe Roma tomatoes, diced" -> "roma tomatoes". Never blank: falls back
   * to the item key. */
  query(item: GroceryItem): string {
    // Todd (2026-12-01): the brand goes in front when the item has one ("lawry's seasoned salt"); used by Meijer,
    // Walmart, Azure Standard and the Kroger link alike.
    return brandedQuery(item.brand ?? null, MeijerSearch.productQuery(item));
  },

  /** The product words alone, as before brands: never blank (falls back to the item key). */
  productQuery(item: GroceryItem): string {
    const q = MeijerSearch.queryFor(item.name);
    if (!kotlinIsBlank(q)) return q;
    const key = kotlinTrim(item.key);
    if (!kotlinIsBlank(key)) return key;
    return kotlinLowercase(kotlinTrim(item.name));
  },

  /** Same as query for free text (manual items, tests). */
  queryFor(text: string): string {
    // DELIBERATE DEVIATION, as in Dart (PORTING.md "Accepted deviations"): Kotlin's first step was a no-op copy slip
    // that lost its no-break space; this does what the line meant. The result is only a search URL, never stored.
    let s = kotlinTrim(text.replace(/ /g, ' '));
    if (s.length === 0) return '';
    // Amount and unit at the front ("1 1/2 cups", "2 (14 oz) cans", "½ tsp") go through the shared parser.
    if (KotlinChar.isDigit(s.charCodeAt(0)) || FRACTION_GLYPHS.includes(s[0]!)) s = IngredientParser.parse(s).name;
    s = substringBefore(substringBefore(kotlinLowercase(s).replace(PAREN_RX, ' '), ','), ';');
    s = s.replace(PHRASE_RX, ' ');
    s = s.replace(JUICE_OF_RX, '');
    s = s.replace(NOT_WORD_RX, ' ');
    const raw = kotlinSplit(s, SPACES_RX)
      .map((it) => trimChars(it, "-'"))
      .filter((it) => it.length > 0);
    // A prep word is part of the product name in front of a few canned/packaged goods: "diced tomatoes", "sliced almonds".
    const words = raw.filter(
      (w, i) => !PREP_WORDS.has(w) || (i + 1 < raw.length && PRODUCT_HEADS.some((head) => raw[i + 1]!.startsWith(head))),
    );
    while (words.length > 0 && LEADING_FILLER.has(words[0]!)) words.shift();
    while (words.length > 0 && TRAILING_FILLER.has(words[words.length - 1]!)) words.pop();
    return words.join(' ');
  },

  /** Search URL for an already-built query, percent-encoded ("roma tomatoes" -> ...?text=roma%20tomatoes). */
  url: (query: string): string => MeijerSearch.SEARCH_URL + javaUrlEncode(kotlinTrim(query)).replace(/\+/g, '%20'),

  /** Kotlin's `url(item: GroceryItem)` overload. */
  urlForItem: (item: GroceryItem): string => MeijerSearch.url(MeijerSearch.query(item)),
};
