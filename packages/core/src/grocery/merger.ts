// Port of the GroceryMerger key/singular half of coquina_flutter lib/domain/grocery/grocery.dart (Kotlin
// GroceryMerger): the normalised merge key every ingredient name is matched by (grocery, pantry, step links, tidy).
// The rest of GroceryMerger (merging list items) comes with the grocery port.
import { IngredientParser } from '../parse/parsing';
import { JavaRegex, JavaRegexExt, kotlinIsBlank, kotlinLowercase, kotlinSplit, kotlinTrim, replaceFirstCharUppercase, substringBefore, trimChars } from '../kotlin/strings';
import { AISLES, groceryItem, type AisleCategory, type GroceryItem, type PantryItem, type Recipe } from '../model/models';
import { OptionalIngredients } from '../model/optionalIngredients';
import { amount as mkAmount, ingredient, isRange, MEASURE_UNITS, timesAmount, type Amount, type MeasureUnit, type UnitSystem } from '../model/units';
import { ALWAYS_ASSUMED, PantryIndex } from '../pantry/names';
import { FreeUnits, IngredientFormatter, UnitConverter } from '../units/units';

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
  // Plurals in "-is" are otherwise left alone (basis, hollandaise's kin), so these never merged with their singular.
  ['zucchinis', 'zucchini'], ['chilis', 'chili'], ['chillis', 'chilli'], ['kiwis', 'kiwi'], ['paninis', 'panini'],
  ['raviolis', 'ravioli'], ['broccolinis', 'broccolini'], ['martinis', 'martini'], ['blinis', 'blini'],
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

// ------------------------------------------------------------------------------------------------ the rest of grocery.dart

/** Kotlin `Ids.new()` = `UUID.randomUUID().toString()`: a random version-4 UUID in Java's text form. */
export function newId(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}`;
}

const AISLE_TABLE: readonly (readonly [string, AisleCategory])[] = (() => {
  const out: [string, AisleCategory][] = [];
  const add = (cat: AisleCategory, words: string[]) => words.forEach((w) => out.push([w, cat]));
  add('PRODUCE', [
    'tomato', 'cherry tomato', 'roma tomato', 'grape tomato', 'onion', 'red onion', 'yellow onion',
    'green onion', 'scallion', 'shallot', 'garlic', 'lemon', 'lime', 'orange', 'basil', 'parsley',
    'cilantro', 'mint', 'dill', 'thyme', 'rosemary', 'sage', 'chive', 'fresh oregano', 'fresh herb', 'herb',
    'bell pepper', 'red pepper', 'green pepper', 'jalapeno', 'jalapeño', 'potato', 'sweet potato',
    'carrot', 'celery', 'banana', 'apple', 'berry', 'berries', 'strawberry', 'strawberries', 'blueberry',
    'blueberries', 'raspberry', 'raspberries', 'lettuce', 'spinach', 'kale', 'arugula', 'cabbage',
    'cucumber', 'zucchini', 'squash', 'butternut squash', 'mushroom', 'avocado', 'ginger', 'broccoli',
    'cauliflower', 'corn', 'green bean', 'pea', 'peach', 'peaches', 'pear', 'grape', 'lemon juice',
    'lime juice', 'lemon zest', 'eggplant', 'asparagus', 'leek', 'radish', 'radishes', 'mango', 'pineapple',
  ]);
  add('DAIRY_EGGS', [
    'milk', 'whole milk', 'cream', 'heavy cream', 'whipping cream', 'whipped cream', 'half-and-half',
    'butter', 'unsalted butter', 'salted butter', 'cheese', 'cheddar', 'parmesan', 'mozzarella', 'feta',
    'ricotta', 'cream cheese', 'yogurt', 'greek yogurt', 'egg', 'egg yolk', 'egg white', 'buttermilk',
    'sour cream',
  ]);
  add('MEAT_SEAFOOD', [
    'chicken', 'chicken breast', 'chicken thigh', 'beef', 'ground beef', 'steak', 'pork', 'pork chop',
    'sausage', 'bacon', 'turkey', 'ham', 'lamb', 'fish', 'salmon', 'tuna', 'shrimp', 'cod', 'tilapia',
    'prosciutto', 'pancetta', 'chorizo',
  ]);
  add('BAKING', [
    'flour', 'all-purpose flour', 'bread flour', 'sugar', 'brown sugar', 'powdered sugar',
    'granulated sugar', 'baking soda', 'baking powder', 'yeast', 'vanilla', 'vanilla extract',
    'chocolate', 'chocolate chip', 'cocoa', 'cocoa powder', 'oat', 'rolled oat', 'oatmeal', 'cornstarch',
    'molasses', 'shortening', 'sprinkles', 'raisin', 'cream of tartar',
  ]);
  add('SPICES', [
    'salt', 'kosher salt', 'sea salt', 'pepper', 'black pepper', 'white pepper', 'peppercorn', 'cumin',
    'paprika', 'smoked paprika', 'cinnamon', 'oregano', 'dried oregano', 'dried basil', 'dried thyme',
    'dried parsley', 'dried rosemary', 'dried dill', 'chili powder', 'nutmeg', 'red pepper flakes',
    'garlic powder', 'onion powder', 'cayenne', 'ground ginger', 'turmeric', 'ground cloves',
    'whole cloves', 'bay leaf', 'bay leaves', 'italian seasoning', 'curry powder', 'allspice',
    'seasoning', 'spice',
  ]);
  add('CANNED_JARRED', [
    'crushed tomato', 'diced tomato', 'canned tomato', 'tomato sauce', 'tomato paste', 'canned', 'bean',
    'black bean', 'kidney bean', 'chickpea', 'broth', 'stock', 'coconut milk', 'evaporated milk',
    'condensed milk', 'olive', 'salsa', 'pumpkin puree',
  ]);
  add('PASTA_GRAINS', [
    'pasta', 'spaghetti', 'penne', 'macaroni', 'noodle', 'egg noodle', 'rice', 'quinoa', 'bread crumb',
    'breadcrumb', 'panko', 'couscous', 'lasagna', 'orzo', 'barley', 'farro', 'fettuccine', 'linguine',
  ]);
  add('CONDIMENTS', [
    'olive oil', 'oil', 'vegetable oil', 'canola oil', 'sesame oil', 'vinegar', 'soy sauce', 'mustard',
    'dijon', 'mayonnaise', 'mayo', 'honey', 'ketchup', 'peanut butter', 'maple syrup', 'hot sauce',
    'fish sauce', 'worcestershire', 'worcestershire sauce', 'jam', 'cooking spray',
  ]);
  add('BAKERY', ['bread', 'bun', 'tortilla', 'baguette', 'pita', 'bagel', 'croissant', 'english muffin']);
  add('FROZEN', ['frozen', 'ice cream']);
  add('BEVERAGES', ['wine', 'white wine', 'red wine', 'beer', 'juice', 'orange juice', 'coffee', 'tea', 'club soda']);
  add('SNACKS', ['tortilla chip', 'potato chip', 'cracker', 'pretzel', 'nut', 'walnut', 'pecan', 'almond', 'peanut', 'popcorn']);
  return out;
})();

const escapeRx = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const AISLE_COMPILED = AISLE_TABLE.map(
  ([kw, cat]) => [new RegExp(`(?<![a-zà-ÿ])${escapeRx(kw)}(?:s|es)?(?![a-zà-ÿ])`, 'g'), kw, cat] as const,
);
const frozenRx = /(?<![a-z])frozen(?![a-z])/;
const aisleCache = new Map<string, AisleCategory>();

export const AisleCategorizer = {
  /** Most specific keyword wins: the one ending last in the name (the head noun), then the longest. */
  categorize(name: string): AisleCategory {
    const hit = aisleCache.get(name);
    if (hit !== undefined) return hit;
    const s = kotlinLowercase(name);
    let best: AisleCategory = 'OTHER';
    if (frozenRx.test(s)) best = 'FROZEN';
    else {
      let found: AisleCategory | null = null;
      let bestEnd = -1;
      let bestLen = -1;
      for (const [rx, kw, cat] of AISLE_COMPILED) {
        for (const m of s.matchAll(rx)) {
          const end = m.index + m[0].length - 1;
          if (end > bestEnd || (end === bestEnd && kw.length > bestLen)) {
            found = cat;
            bestEnd = end;
            bestLen = kw.length;
          }
        }
      }
      best = found ?? 'OTHER';
    }
    if (aisleCache.size >= 2048) aisleCache.delete(aisleCache.keys().next().value!);
    aisleCache.set(name, best);
    return best;
  },
};

const LEADING_DESCRIPTORS = new Set(['large', 'medium', 'small', 'ripe', 'extra-large', 'jumbo', 'fresh', 'chopped', 'minced', 'diced', 'sliced']);
const spacesG = new RegExp(`${JavaRegex.whitespace}+`, 'g');

function displayName(name: string): string {
  const words = kotlinTrim(name).replace(spacesG, ' ').split(' ');
  while (words.length > 1 && LEADING_DESCRIPTORS.has(kotlinLowercase(words[0]!))) words.shift();
  return replaceFirstCharUppercase(words.join(' '));
}

const addAmounts = (a: Amount, b: Amount): Amount =>
  mkAmount(a.min + b.min, isRange(a) || isRange(b) ? (a.max ?? a.min) + (b.max ?? b.min) : null);

const distinct = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

const FAMILIES: readonly (readonly MeasureUnit[])[] = [['CUP', 'TBSP', 'TSP'], ['LB', 'OZ'], ['KG', 'G'], ['L', 'ML']];
const EXACT: Partial<Record<MeasureUnit, number>> = { TSP: 1, TBSP: 3, CUP: 48, OZ: 1, LB: 16, G: 1, KG: 1000, ML: 1, L: 1000 };

/** Dart `double.roundToDouble()`: ties away from zero. */
const roundAway = (n: number): number => (n < 0 ? -Math.round(-n) : Math.round(n));

function even(u: MeasureUnit, v: number): number | null {
  const on = (parts: number): number | null => {
    const n = v * parts;
    return Math.abs(n - roundAway(n)) < 1e-6 ? roundAway(n) / parts : null;
  };
  switch (u) {
    case 'CUP':
      if (v < 0.25 - 1e-9) return null;
      return on(4) ?? on(3) ?? (v >= 1 ? on(8) : null);
    case 'TBSP':
      return v < 1 - 1e-9 ? null : on(2);
    case 'TSP':
      return v > 12 + 1e-9 ? null : on(8);
    case 'LB':
      return v < 1 - 1e-9 ? null : on(4);
    case 'OZ':
      return on(4);
    case 'KG':
    case 'L':
      return v < 1 - 1e-9 ? null : on(10);
    case 'G':
    case 'ML':
      return on(1);
    default:
      return null;
  }
}

/** Todd's change (1.0.20): a sum within one unit family, in the largest unit where it comes out even. */
function tidySum(a: Amount, au: MeasureUnit, b: Amount, bu: MeasureUnit): [Amount, MeasureUnit] | null {
  const family = FAMILIES.find((f) => f.includes(au) && f.includes(bu));
  if (family === undefined) return null;
  const fa = EXACT[au]!;
  const fb = EXACT[bu]!;
  const min = a.min * fa + b.min * fb;
  const max = isRange(a) || isRange(b) ? (a.max ?? a.min) * fa + (b.max ?? b.min) * fb : null;
  for (const u of family) {
    const f = EXACT[u]!;
    const lo = even(u, min / f);
    if (lo === null) continue;
    if (max === null) return [mkAmount(lo), u];
    const hi = even(u, max / f);
    if (hi !== null) return [mkAmount(lo, Math.abs(hi - lo) > 1e-9 ? hi : null), u];
  }
  return null;
}

const freeUnitOf = (unitText: string | null): string | null =>
  unitText !== null && !kotlinIsBlank(unitText) ? FreeUnits.singular(unitText) : null;

function combine(a: GroceryItem, b: GroceryItem): GroceryItem | null {
  // Two different brands of one thing (2026-12-01, the brand field) stay two lines: each is its own purchase.
  if (a.brand !== null && b.brand !== null && a.brand.toLowerCase() !== b.brand.toLowerCase()) return null;
  const base: GroceryItem = {
    ...a,
    brand: a.brand ?? b.brand,
    fromRecipes: distinct([...a.fromRecipes, ...b.fromRecipes]),
    pantryNote: a.pantryNote ?? b.pantryNote,
    manual: a.manual || b.manual,
    sources: distinct([...a.sources, ...b.sources]),
  };
  const aa = a.amount;
  const ba = b.amount;
  if (aa === null && ba === null) return base;
  // One side has no amount ("Salt"): the amount-bearing side's quantity wins.
  if (aa === null) return { ...base, amount: ba, unit: b.unit, unitText: b.unitText };
  if (ba === null) return base;
  const au = a.unit;
  const bu = b.unit;
  if (au !== null && bu !== null) {
    if (MEASURE_UNITS[au].kind !== MEASURE_UNITS[bu].kind) return null;
    const tidy = tidySum(aa, au, ba, bu);
    if (tidy !== null) return { ...base, amount: tidy[0], unit: tidy[1], unitText: null };
    if (au === bu) return { ...base, amount: addAmounts(aa, ba) };
    const fa = UnitConverter.baseFactor(au);
    const fb = UnitConverter.baseFactor(bu);
    const larger = fa >= fb ? au : bu;
    const fl = UnitConverter.baseFactor(larger);
    const min = (aa.min * fa + ba.min * fb) / fl;
    const max = ((aa.max ?? aa.min) * fa + (ba.max ?? ba.min) * fb) / fl;
    return { ...base, amount: mkAmount(min, Math.abs(max - min) > 1e-9 ? max : null), unit: larger, unitText: null };
  }
  if (au === null && bu === null) {
    if (freeUnitOf(a.unitText) !== freeUnitOf(b.unitText)) return null;
    return { ...base, amount: addAmounts(aa, ba) };
  }
  return null;
}

/** The list's note on a spice the app's own draw-down emptied: a guess, so it asks (Todd 2026-12-22). */
export const GUESSED_OUT_NOTE = 'Added by Coquina - are you out?';

/** Everything of GroceryMerger beyond the merge key: list building, merging, pantry skips and text. */
export const GroceryLists = {
  planSource: (planEntryId: string): string => `plan:${planEntryId}`,
  recipeSource: (recipeId: string): string => `recipe:${recipeId}`,
  hasSource: (list: readonly GroceryItem[], source: string): boolean => list.some((it) => it.sources.includes(source)),

  /** One grocery item per ingredient (scaled by factor); fromRecipes = [recipe.title]; tagged with source. */
  fromRecipe(r: Recipe, factor = 1.0, source: string | null = null, ids: () => string = newId): GroceryItem[] {
    const out: GroceryItem[] = [];
    for (const ing of r.ingredients) {
      if (kotlinIsBlank(ing.name)) continue;
      if (!OptionalIngredients.isOn(ing)) continue; // an optional ingredient switched off (2026-12-07)
      const key = GroceryMerger.keyOf(ing.name);
      if (ALWAYS_ASSUMED.has(key)) continue;
      out.push(
        groceryItem(ids(), key, displayName(ing.name), {
          amount: ing.amount === null ? null : timesAmount(ing.amount, factor),
          unit: ing.unit,
          unitText: ing.unit === null ? ing.unitText : null,
          category: AisleCategorizer.categorize(ing.name),
          fromRecipes: [r.title].filter((it) => !kotlinIsBlank(it)),
          sources: source === null ? [] : [source],
        }),
      );
    }
    return out;
  },

  /** Same key and compatible unit kind -> sum. A bought (checked) row is never merged into, and (1.0.20) a checked
   *  incoming row is added as it is. */
  merge(existing: readonly GroceryItem[], incoming: readonly GroceryItem[]): GroceryItem[] {
    const out = [...existing];
    for (const inc of incoming) {
      let merged: GroceryItem | null = null;
      const idx = inc.checked
        ? -1
        : out.findIndex((cur) => {
            if (cur.key !== inc.key || cur.checked) return false;
            merged = combine(cur, inc);
            return merged !== null;
          });
      if (idx >= 0) out[idx] = merged!;
      else out.push(inc);
    }
    return out;
  },

  /**
   * Splits into [toBuy, skipped]: skipped are what the pantry has at FULL, HALF or LOW; OUT items get a note.
   * Todd (2026-12-22): "if you add a spice because we think someone ran out, put 'added by coquina - are you out?'":
   * when [guessedOut] says the gauge was emptied by cooking (the app's estimate, PantryDraw.guessedOut) and not by the
   * person, the note asks instead of telling. Passed in because pantry/draw.ts already imports this file.
   */
  skipPantry(items: readonly GroceryItem[], pantry: readonly PantryItem[], guessedOut: (it: PantryItem) => boolean = () => false): [GroceryItem[], GroceryItem[]] {
    const toBuy: GroceryItem[] = [];
    const skipped: GroceryItem[] = [];
    const index = new PantryIndex(pantry);
    for (const item of items) {
      if (item.manual) {
        toBuy.push(item);
        continue;
      }
      const matches = index.matching(item.name);
      if (matches.some((it) => it.level !== 'OUT')) skipped.push(item);
      else if (matches.length > 0) toBuy.push({ ...item, pantryNote: matches.some(guessedOut) ? GUESSED_OUT_NOTE : 'From your pantry: out' });
      else toBuy.push(item);
    }
    return [toBuy, skipped];
  },

  /** "Roma tomatoes, 4½ lb" / "Lemons, 3" / "Salt". */
  display(item: GroceryItem, system: UnitSystem = 'US'): string {
    const amountText = IngredientFormatter.display(
      ingredient(item.name, { amount: item.amount, unit: item.unit, unitText: item.unitText, name: item.name }),
      1.0,
      system,
    ).amountText;
    return kotlinIsBlank(amountText) ? item.name : `${item.name}, ${amountText}`;
  },

  /** Plain text for SMS: aisle headings, unchecked items only. */
  shareText(items: readonly GroceryItem[], system: UnitSystem = 'US'): string {
    const open = items.filter((it) => !it.checked);
    const blocks: string[] = [];
    for (const [cat, label] of AISLES) {
      const inAisle = open.filter((it) => it.category === cat);
      if (inAisle.length === 0) continue;
      blocks.push([label.toUpperCase(), ...inAisle.map((it) => `- ${GroceryLists.display(it, system)}`)].join('\n'));
    }
    return blocks.length === 0 ? 'Grocery list' : `Grocery list\n\n${blocks.join('\n\n')}`;
  },
};
