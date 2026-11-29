// Port of the name-matching half of coquina_flutter lib/domain/pantry/pantry.dart (PantryLogic.nameOf, matchNames,
// isAssumed, dropChilePepper) and lib/domain/pantry/pantry_index.dart (PantryIndex.matching). The rest of PantryLogic
// (marks, canMake, draw-down, starters) comes with the pantry port.
import { GroceryMerger } from '../grocery/merger';
import { kotlinLowercase, kotlinSplit, kotlinTrim } from '../kotlin/strings';
import type { PantryItem } from '../model/models';

/** A name as the matcher sees it: its words, and which compound foods (by index) they hold. */
export interface PantryLogicName {
  readonly words: readonly string[];
  readonly compounds: ReadonlySet<number>;
}

const CHILES = new Set(['jalapeno', 'jalapeño', 'poblano', 'serrano', 'habanero', 'cayenne']);

/** Water and the like are always "had" and never shown as Need. */
export const ALWAYS_ASSUMED: ReadonlySet<string> = new Set(['water', 'ice', 'ice water', 'hot water', 'warm water', 'cold water']);

const notWordRx = /[^a-z0-9à-ÿ]+/;
const tokens = (text: string): string[] => kotlinSplit(kotlinLowercase(text), notWordRx).filter((it) => it !== '');

/** "jalapeño pepper" -> "jalapeño": the same food as the short name, and no longer a match for black pepper. */
export const dropChilePepper = (words: readonly string[]): string[] =>
  words.filter((w, i) => !(w === 'pepper' && i > 0 && CHILES.has(words[i - 1]!)));

const keyTokens = (name: string): string[] => dropChilePepper(tokens(GroceryMerger.keyOf(name)));

function contains(haystack: readonly string[], needle: readonly string[]): boolean {
  const n = needle.length;
  if (n === 0) return false;
  outer: for (let i = 0; i + n <= haystack.length; i++) {
    for (let j = 0; j < n; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

let compoundsCache: string[][] | null = null;
let byFirstWordCache: Map<string, number[]> | null = null;

/** Compound foods whose last word is another food: "butter" must not match "peanut butter". Built lazily (it needs
 *  GroceryMerger, which imports the parser). */
function compounds(): string[][] {
  if (compoundsCache === null) {
    compoundsCache = [
      'peanut butter', 'almond butter', 'apple butter', 'buttermilk', 'butternut squash', 'cream cheese',
      'sour cream', 'ice cream', 'cream of tartar', 'coconut cream', 'coconut milk', 'almond milk',
      'oat milk', 'evaporated milk', 'condensed milk', 'garlic powder', 'onion powder', 'chili powder',
      'baking powder', 'baking soda', 'brown sugar', 'powdered sugar', 'bell pepper', 'red pepper flake',
      'chicken stock', 'chicken broth', 'beef stock', 'beef broth', 'vegetable stock', 'vegetable broth',
      'egg noodle', 'rice vinegar', 'tomato paste', 'tomato sauce', 'garlic salt', 'celery salt',
      'lemon pepper', 'cocoa butter',
      'banana pepper', 'chili pepper',
      'chile pepper', 'sweet pepper', 'green pepper', 'red pepper', 'yellow pepper', 'orange pepper',
      'onion salt', 'seasoned salt', 'truffle salt', 'smoked salt', 'pepper jack',
    ].map(keyTokens);
  }
  return compoundsCache;
}

function compoundsByFirstWord(): Map<string, number[]> {
  if (byFirstWordCache === null) {
    const out = new Map<string, number[]>();
    compounds().forEach((c, i) => {
      if (c.length > 0) {
        const at = out.get(c[0]!) ?? [];
        at.push(i);
        out.set(c[0]!, at);
      }
    });
    byFirstWordCache = out;
  }
  return byFirstWordCache;
}

const NAME_CACHE_LIMIT = 8192;
const nameCache = new Map<string, PantryLogicName>();

export const PantryNames = {
  /** The compound foods as merge-key tokens (shared with PantryMatcher). */
  compoundTokens: (): readonly (readonly string[])[] => compounds(),

  nameOf(name: string): PantryLogicName {
    const hit = nameCache.get(name);
    if (hit !== undefined) return hit;
    const words = keyTokens(name);
    const held = [...new Set(words)]
      .flatMap((w) => compoundsByFirstWord().get(w) ?? [])
      .filter((c) => contains(words, compounds()[c]!));
    const result: PantryLogicName = { words, compounds: new Set(held) };
    if (nameCache.size >= NAME_CACHE_LIMIT) nameCache.delete(nameCache.keys().next().value!);
    nameCache.set(name, result);
    return result;
  },

  matchNames(pantry: PantryLogicName, ingredient: PantryLogicName): boolean {
    const a = pantry.words;
    const b = ingredient.words;
    if (a.length === 0 || b.length === 0) return false;
    if (a.length === b.length && a.every((w, i) => w === b[i])) return true;
    const [shorter, longer] = a.length <= b.length ? [pantry, ingredient] : [ingredient, pantry];
    if (!contains(longer.words, shorter.words)) return false;
    for (const c of longer.compounds) if (!shorter.compounds.has(c)) return false;
    return true;
  },

  matches: (pantryName: string, ingredientName: string): boolean =>
    PantryNames.matchNames(PantryNames.nameOf(pantryName), PantryNames.nameOf(ingredientName)),

  isAssumed(name: string): boolean {
    const lower = kotlinLowercase(kotlinTrim(name));
    return ALWAYS_ASSUMED.has(lower) || ALWAYS_ASSUMED.has(GroceryMerger.keyOf(name));
  },
};

interface Entry {
  readonly order: number;
  readonly item: PantryItem;
  readonly name: PantryLogicName;
}

/** One pantry, ready to be asked about many ingredient names: each item is compared only with names sharing a word. */
export class PantryIndex {
  private readonly entries: Entry[];
  private readonly byFirstWord = new Map<string, Entry[]>();
  private readonly byWord = new Map<string, Entry[]>();
  private compared = 0;

  /** Pairs of names compared (Kotlin `internal var comparisons`): tests use it to prove the index, not the pantry
   * size, decides the work. */
  get comparisons(): number {
    return this.compared;
  }

  constructor(pantry: readonly PantryItem[]) {
    this.entries = pantry
      .map((item, order) => ({ order, item, name: PantryNames.nameOf(item.name) }))
      .filter((e) => e.name.words.length > 0);
    for (const e of this.entries) {
      push(this.byFirstWord, e.name.words[0]!, e);
      for (const w of new Set(e.name.words)) push(this.byWord, w, e);
    }
  }

  /** Every item the ingredient name matches, in pantry order. */
  matching(ingredientName: string): PantryItem[] {
    const name = PantryNames.nameOf(ingredientName);
    if (name.words.length === 0) return [];
    const candidates = new Set<Entry>();
    for (const w of name.words) for (const e of this.byFirstWord.get(w) ?? []) candidates.add(e);
    for (const e of this.byWord.get(name.words[0]!) ?? []) candidates.add(e);
    this.compared += candidates.size;
    return [...candidates]
      .filter((e) => PantryNames.matchNames(e.name, name))
      .sort((x, y) => x.order - y.order)
      .map((e) => e.item);
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const at = m.get(k);
  if (at === undefined) m.set(k, [v]);
  else at.push(v);
}
