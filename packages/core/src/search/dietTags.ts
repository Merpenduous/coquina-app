// Port of SearchText.fold (coquina_flutter lib/domain/search/recipe_search.dart) and DietTags
// (lib/domain/search/diet_tags.dart, Todd's change 1.0.19). The rest of recipe search comes with the search port.
import { KotlinChar, kotlinLowercaseChar } from '../kotlin/strings';

/** Letters that carry no separate accent mark to drop. */
const PLAIN: ReadonlyMap<number, string> = new Map([
  [0xdf, 'ss'], [0xe6, 'ae'], [0x153, 'oe'], [0xf8, 'o'], [0x142, 'l'], [0x111, 'd'], [0x131, 'i'],
]);
const isApostrophe = (c: number): boolean => c === 0x27 || c === 0x60 || c === 0x2018 || c === 0x2019 || c === 0x2bc;
const NON_SPACING_MARK = /^\p{Mn}$/u;
/** Java Character.getType(ch) == NON_SPACING_MARK for one UTF-16 unit; surrogates are never marks. */
const isNonSpacingMark = (c: number): boolean => !(c >= 0xd800 && c <= 0xdfff) && NON_SPACING_MARK.test(String.fromCharCode(c));
const isAscii = (s: string): boolean => /^[\x00-\x7f]*$/.test(s);

export const SearchText = {
  /** Folded for matching: NFD, marks and apostrophes dropped, lower case (per char, as Kotlin), any run of other
   * characters one space. Kotlin iterates UTF-16 chars, so a supplementary character is a gap. */
  fold(s: string): string {
    const t = isAscii(s) ? s : s.normalize('NFD');
    let out = '';
    let gap = false;
    for (let i = 0; i < t.length; i++) {
      const raw = t.charCodeAt(i);
      if (isApostrophe(raw)) continue;
      if (raw >= 128 && isNonSpacingMark(raw)) continue;
      if (!KotlinChar.isLetterOrDigit(raw)) {
        gap = true;
        continue;
      }
      if (gap && out !== '') out += ' ';
      gap = false;
      const c = kotlinLowercaseChar(raw);
      out += (c < 128 ? undefined : PLAIN.get(c)) ?? String.fromCharCode(c);
    }
    return out;
  },

  /** The distinct words of query, folded, in order. */
  words: (query: string): string[] => [...new Set(SearchText.fold(query).split(' ').filter((w) => w !== ''))],
};

/** Other tags that read as a diet (by key). Any tag whose key ends in "free" counts too. */
const KNOWN = new Set([
  'glutenfree', 'dairyfree', 'vegetarian', 'vegan', 'sugarfree', 'lowcarb', 'keto', 'paleo', 'whole30',
  'pescatarian', 'plantbased', 'lowfat', 'lowsodium', 'lowsugar', 'lowcalorie', 'highprotein', 'kosher', 'halal',
  'lowfodmap', 'diabetic', 'nosugaradded',
]);

/** A diet is only ever read from the recipe's own tags; nothing here looks at ingredients or guesses. */
export const DietTags = {
  /** Offered on every box and recipe page, in this order, even before any recipe carries them. */
  builtIn: ['Gluten-free', 'Dairy-free', 'Vegetarian', 'Vegan', 'Sugar-free', 'Low-carb'] as readonly string[],

  /** "Gluten-free", "gluten free", "GLUTENFREE" and "Gluten_Free" are one diet: the folded words with no gaps. */
  key: (tag: string): string => SearchText.fold(tag).replaceAll(' ', ''),

  isDiet(tag: string): boolean {
    const k = DietTags.key(tag);
    if (k === '') return false;
    return KNOWN.has(k) || (k.length > 4 && k.endsWith('free'));
  },

  has(tags: readonly string[], diet: string): boolean {
    const k = DietTags.key(diet);
    return k !== '' && tags.some((t) => DietTags.key(t) === k);
  },

  /** tags with diet added when missing, or every spelling of it taken out when present. */
  toggle(tags: readonly string[], diet: string): readonly string[] {
    const k = DietTags.key(diet);
    if (k === '') return tags;
    if (DietTags.has(tags, diet)) return tags.filter((t) => DietTags.key(t) !== k);
    return [...tags, diet];
  },
};
