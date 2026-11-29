// Port of the GroceryMerger key/singular half of coquina_flutter lib/domain/grocery/grocery.dart (Kotlin
// GroceryMerger): the normalised merge key every ingredient name is matched by (grocery, pantry, step links, tidy).
// The rest of GroceryMerger (merging list items) comes with the grocery port.
import { IngredientParser } from '../parse/parsing';
import { JavaRegex, JavaRegexExt, kotlinLowercase, kotlinSplit, kotlinTrim, substringBefore, trimChars } from '../kotlin/strings';

const DESCRIPTORS = new Set([
  'large', 'small', 'medium', 'extra-large', 'jumbo', 'fresh', 'freshly', 'ripe', 'chopped', 'minced',
  'diced', 'sliced', 'softened', 'melted', 'cold', 'warm', 'room', 'temperature', 'room-temperature',
  'unsalted', 'salted', 'finely', 'roughly', 'coarsely', 'thinly', 'grated', 'shredded', 'peeled',
  'packed', 'lightly', 'firmly', 'beaten', 'divided', 'boneless', 'skinless', 'organic', 'about', 'of',
  'the', 'a', 'an', 'plus', 'more', 'optional', 'halved', 'quartered', 'cubed', 'trimmed', 'rinsed',
  'drained', 'extra-virgin', 'virgin', 'good', 'quality', 'good-quality', 'ground', 'pure', 'heaping',
  'level', 'scant', 'yellow',
]);
const IRREGULAR: ReadonlyMap<string, string> = new Map([
  ['leaves', 'leaf'], ['loaves', 'loaf'], ['halves', 'half'], ['knives', 'knife'], ['cookies', 'cookie'],
  ['brownies', 'brownie'], ['veggies', 'veggie'], ['chilies', 'chili'], ['chillies', 'chilli'],
  ['smoothies', 'smoothie'], ['calories', 'calorie'], ['pies', 'pie'],
]);
const UNCHANGED = new Set([
  'molasses', 'asparagus', 'hummus', 'couscous', 'swiss', 'grits', 'citrus', 'bass', 'glass', 'watercress',
  'cress', 'species', 'series', 'brussels', 'tortellini', 'gnocchi',
]);

const WB = JavaRegexExt.wordBoundary;
const servingWordsRx = new RegExp(`${WB}to taste${WB}|${WB}as needed${WB}|${WB}for serving${WB}`, 'gu');
const notWordRx = new RegExp(`[^a-z0-9à-ÿ\\-${JavaRegex.whitespaceChars}]`, 'g');
const spacesRx = new RegExp(`${JavaRegex.whitespace}+`);

/** Room for a big box's distinct ingredient names (Kotlin BoundedCache(8192)). */
const KEY_CACHE_LIMIT = 8192;
const keyCache = new Map<string, string>();

export const GroceryMerger = {
  /** "tomatoes" -> "tomato", "berries" -> "berry". */
  singular(word: string): string {
    const w = kotlinLowercase(word);
    const irregular = IRREGULAR.get(w);
    if (irregular !== undefined) return irregular;
    if (w.length <= 3 || UNCHANGED.has(w)) return w;
    if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
    if (w.endsWith('oes')) return w.slice(0, -2);
    if (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('sses') || w.endsWith('zzes')) {
      return w.slice(0, -2);
    }
    if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) return w;
    if (w.endsWith('s')) return w.slice(0, -1);
    return w;
  },

  /** Normalised merge key: "Large Eggs" -> "egg", "ripe Roma tomatoes" -> "roma tomato". */
  keyOf(name: string): string {
    const hit = keyCache.get(name);
    if (hit !== undefined) return hit;
    const key = workOutKey(name);
    if (keyCache.size >= KEY_CACHE_LIMIT) keyCache.delete(keyCache.keys().next().value!);
    keyCache.set(name, key);
    return key;
  },
};

function workOutKey(name: string): string {
  let s = IngredientParser.takeInnerParens(kotlinLowercase(name), null);
  s = substringBefore(s, ',');
  s = s.replace(servingWordsRx, ' ');
  s = s.replace(notWordRx, ' ');
  const key = kotlinSplit(s, spacesRx)
    .map((it) => trimChars(it, '-'))
    .filter((it) => it !== '' && !DESCRIPTORS.has(it))
    .map(GroceryMerger.singular)
    .join(' ');
  return key !== '' ? key : kotlinTrim(kotlinLowercase(name));
}
