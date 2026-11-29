// Twins of coquina_flutter test/domain/grocery/kroger_match_test.dart (Flutter-only) and meijer_search_test.dart
// (Kotlin MeijerSearchTest.kt, 26 tests, plus the Dart no-break-space group).
import { describe, expect, test } from 'vitest';
import { KrogerMatch, krogerProduct, KrogerProducts } from '../../src/grocery/krogerMatch';
import { MeijerSearch } from '../../src/grocery/meijerSearch';
import { GroceryMerger } from '../../src/grocery/merger';
import { groceryItem } from '../../src/model/models';
import { javaUrlEncode } from '../../src/kotlin/strings';

const p = (id: string, desc: string, f: { brand?: string; inStock?: boolean } = {}) => krogerProduct(id, `u${id}`, desc, f);

describe('KrogerMatch', () => {
  test('the search term drops amounts, preparation and filler words', () => {
    expect(KrogerMatch.searchTerm('2 ripe Hass avocados, diced')).toBe('hass avocado');
    expect(KrogerMatch.searchTerm('Roma tomatoes')).toBe('roma tomato');
    expect(KrogerMatch.searchTerm('1 lb boneless skinless chicken breasts')).toBe('chicken breast');
    expect(KrogerMatch.searchTerm('Kosher salt')).toBe('kosher salt');
    // Dart int.tryParse fails past Int64, so such a word is kept.
    expect(KrogerMatch.searchTerm('99999999999999999999 eggs')).toBe('99999999999999999999 egg');
  });

  test('the best guess shares the main word; nothing sensible gives null', () => {
    const r = [p('1', 'Avocado Oil'), p('2', 'Hass Avocados', { brand: 'Fresh' }), p('3', 'Guacamole Seasoning')];
    expect(KrogerMatch.best('hass avocado', r)!.productId).toBe('2');
    expect(KrogerMatch.best('saffron', r)).toBeNull();
    expect(KrogerMatch.best('', r)).toBeNull();
  });

  test("out of stock counts for less; ties keep Kroger's order", () => {
    const r = [p('1', 'Whole Milk', { inStock: false }), p('2', 'Whole Milk Gallon')];
    expect(KrogerMatch.best('whole milk', r)!.productId).toBe('2');
    expect(KrogerMatch.best('milk', [p('a', 'Milk 2%'), p('b', 'Milk Whole')])!.productId).toBe('a');
  });

  test('reads a Products API entry, with price, size, stock and the front image', () => {
    const k = KrogerProducts.fromJson({
      productId: '0001111041700',
      upc: '0001111041700',
      brand: 'Kroger',
      description: 'Kroger 2% Reduced Fat Milk',
      images: [{ perspective: 'front', sizes: [{ size: 'thumbnail', url: 'https://x/t.jpg' }, { size: 'medium', url: 'https://x/m.jpg' }] }],
      items: [{ size: '1 gal', price: { regular: 3.49, promo: 2.99 }, inventory: { stockLevel: 'HIGH' } }],
    })!;
    expect(k.size).toBe('1 gal');
    expect(k.price).toBe(2.99);
    expect(k.imageUrl).toBe('https://x/m.jpg');
    expect(k.inStock).toBe(true);
    expect(KrogerProducts.fromJson({ description: 'no ids' })).toBeNull();
    const out = KrogerProducts.fromJson({ productId: 'a', upc: 'b', description: 'c', brand: ' ', items: [{ price: { promo: 0, regular: 1.5 }, inventory: { stockLevel: 'TEMPORARILY_OUT_OF_STOCK' } }] })!;
    expect(out).toMatchObject({ brand: null, price: 1.5, inStock: false, size: null, imageUrl: null });
  });
});

const q = (text: string): string => MeijerSearch.queryFor(text);
const item = (name: string, key?: string) => groceryItem('i', key ?? GroceryMerger.keyOf(name), name);

describe('MeijerSearchTest', () => {
  const cases: [string, string, string][] = [
    ['plainName', 'Roma tomatoes', 'roma tomatoes'],
    ['sizeAndRipeness', 'ripe Roma tomatoes', 'roma tomatoes'],
    ['amountAndUnit', '2 lb Roma tomatoes, diced', 'roma tomatoes'],
    ['mixedFraction', '1 1/2 cups all-purpose flour, sifted', 'all-purpose flour'],
    ['unicodeFraction', '½ tsp kosher salt', 'kosher salt'],
    ['range', '2-3 cloves garlic, minced', 'garlic'],
    ['parenthesesAndCan', '1 (14 oz) can diced tomatoes', 'diced tomatoes'],
    ['parenthesesMidName', 'chicken thighs (bone-in, skin-on)', 'chicken thighs'],
    ['toTaste', 'Salt to taste', 'salt'],
    ['forServing', 'Parmesan, for serving', 'parmesan'],
    ['countedEggs', '2 large eggs, beaten', 'eggs'],
    ['keepsProductWords', '1/2 cup unsalted butter, softened', 'unsalted butter'],
    ['keepsGround', '1 lb ground beef', 'ground beef'],
    ['prepBeforeNoun', '1 medium onion, finely chopped', 'onion'],
    ['leadingPrepWords', 'freshly chopped cilantro', 'cilantro'],
    ['juiceOf', 'Juice of 1 lemon', 'lemon'],
    ['pluralsKept', '2 cups strawberries, halved', 'strawberries'],
    ['decimalAndMetric', '250 ml whole milk', 'whole milk'],
    ['optionalTail', '1/4 tsp red pepper flakes (optional)', 'red pepper flakes'],
    ['roomTemperature', '8 oz cream cheese, at room temperature', 'cream cheese'],
    ['slicedAlmondsIsAProduct', '1/3 cup sliced almonds', 'sliced almonds'],
  ];
  for (const [name, text, want] of cases) test(name, () => expect(q(text)).toBe(want));

  test('itemFallsBackToKeyWhenNameIsAllPrep', () => expect(MeijerSearch.query(item('Chopped', 'chopped'))).toBe('chopped'));
  test('itemQueryUsesName', () => expect(MeijerSearch.query(item('Roma tomatoes'))).toBe('roma tomatoes'));
  test('urlEncodesSpacesAsPercent20', () =>
    expect(MeijerSearch.url('roma tomatoes')).toBe('https://www.meijer.com/shopping/search.html?text=roma%20tomatoes'));
  test('urlEncodesSpecialCharacters', () =>
    expect(MeijerSearch.url('half & half jalapeño')).toBe('https://www.meijer.com/shopping/search.html?text=half%20%26%20half%20jalape%C3%B1o'));
  test('urlForItem', () =>
    expect(MeijerSearch.urlForItem(item('Roma tomatoes'))).toBe('https://www.meijer.com/shopping/search.html?text=roma%20tomatoes'));

  test('Dart: no-break spaces become spaces before the phrase rules (fixes the Kotlin copy slip)', () => {
    expect(q('Juice and zest of 2 limes')).toBe('limes');
    expect(q('Juice and zest of 2 limes')).toBe('limes');
    expect(q('salt to taste')).toBe(q('salt to taste'));
  });

  test('javaUrlEncode', () => {
    expect(javaUrlEncode("a b*c.d-e_f~g'h")).toBe('a+b*c.d-e_f%7Eg%27h');
    expect(javaUrlEncode('😀\ud800')).toBe('%F0%9F%98%80%3F');
  });
});
