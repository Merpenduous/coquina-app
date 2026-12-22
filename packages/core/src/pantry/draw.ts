// Port of coquina_flutter lib/domain/pantry/pantry_draw.dart (Kotlin PantryDraw.kt): PantryDrawRates, PantryUse,
// PantryMatcher and PantryDraw, the spice rack that empties a little each time a recipe is made (0.2.4), plus
// PantryLogic.probablyLow / drawDown that depend on it.
import { GroceryMerger } from '../grocery/merger';
import { kotlinDoubleToString } from '../kotlin/numbers';
import { JavaRegex, kotlinIsBlank, kotlinLowercase, kotlinSplit, substringBefore } from '../kotlin/strings';
import {
  clampFraction,
  clampCount,
  levelOfCount,
  levelOfFraction,
  topFraction,
  type PantryCategory,
  type PantryItem,
  type Recipe,
} from '../model/models';
import { OptionalIngredients } from '../model/optionalIngredients';
import { MEASURE_UNITS, type Ingredient } from '../model/units';
import { UnitConverter } from '../units/units';
import { drainContainers, reconcileContainers } from './containers';
import { SpiceStarter } from './logic';
import { dropChilePepper, PantryNames } from './names';
import { PantryPackage } from './package';

/** Every number behind the draw-down. Rates are fractions of a full container (1.0 = full jar). */
export interface PantryDrawRates {
  readonly spicePerTsp: number;
  readonly staplePerTsp: number;
  readonly oilPerTsp: number;
  readonly minUnknown: number;
  readonly stapleMinUnknown: number;
  readonly minKnown: number;
  readonly capPerMake: number;
  readonly pinchTsp: number;
  readonly dashTsp: number;
  readonly dropTsp: number;
  readonly smidgenTsp: number;
  readonly sprigTsp: number;
  readonly handfulTsp: number;
  readonly bunchTsp: number;
  readonly gramsPerTsp: number;
  readonly perPiece: number;
  readonly drainedCategories: ReadonlySet<PantryCategory>;
}

export const DEFAULT_RATES: PantryDrawRates = {
  spicePerTsp: 0.08, staplePerTsp: 0.02, oilPerTsp: 0.01, minUnknown: 0.04, stapleMinUnknown: 0.02, minKnown: 0.01,
  capPerMake: 0.34, pinchTsp: 1.0 / 16, dashTsp: 1.0 / 8, dropTsp: 1.0 / 76, smidgenTsp: 1.0 / 32, sprigTsp: 0.5,
  handfulTsp: 6.0, bunchTsp: 24.0, gramsPerTsp: 3.0, perPiece: 0.04,
  drainedCategories: new Set<PantryCategory>(['HERBS', 'SPICES', 'BASICS']),
};

export const ratesToString = (r: PantryDrawRates): string => {
  const d = kotlinDoubleToString;
  return `PantryDrawRates(spicePerTsp=${d(r.spicePerTsp)}, staplePerTsp=${d(r.staplePerTsp)}, oilPerTsp=${d(r.oilPerTsp)}, ` +
    `minUnknown=${d(r.minUnknown)}, stapleMinUnknown=${d(r.stapleMinUnknown)}, minKnown=${d(r.minKnown)}, ` +
    `capPerMake=${d(r.capPerMake)}, pinchTsp=${d(r.pinchTsp)}, dashTsp=${d(r.dashTsp)}, dropTsp=${d(r.dropTsp)}, ` +
    `smidgenTsp=${d(r.smidgenTsp)}, sprigTsp=${d(r.sprigTsp)}, handfulTsp=${d(r.handfulTsp)}, bunchTsp=${d(r.bunchTsp)}, ` +
    `gramsPerTsp=${d(r.gramsPerTsp)}, perPiece=${d(r.perPiece)}, drainedCategories=[${[...r.drainedCategories].join(', ')}])`;
};

/** One pantry item a make touched: `before` exactly as it was (Undo restores it), `after` as saved. */
export interface PantryUse {
  readonly before: PantryItem;
  readonly after: PantryItem;
}
export const useDrained = (u: PantryUse): boolean => u.after.fraction < u.before.fraction;
export const useNowOut = (u: PantryUse): boolean => u.after.level === 'OUT' && u.before.level !== 'OUT';

// ------------------------------------------------------------------------------------------------ item helpers

/**
 * PantryItem.reconciled(): the fraction if it falls in level's bucket, else the level's top value. A counted item's
 * level and fraction follow its count; when an older phone changed the level without the count, the level wins
 * (Out = 0, Low or Half = 1, Full = at least 2).
 */
export function reconciled(p: PantryItem): PantryItem {
  if (p.count !== null) {
    let count = clampCount(p.count);
    if (levelOfCount(count) !== p.level) count = p.level === 'OUT' ? 0 : p.level === 'FULL' ? Math.max(2, count) : 1;
    const level = levelOfCount(count);
    const fraction = topFraction(level);
    return count === p.count && level === p.level && fraction === p.fraction && p.containers === null ? p : { ...p, count, level, fraction, containers: null };
  }
  const f = clampFraction(p.fraction);
  let q = p;
  if (levelOfFraction(f) !== p.level) q = { ...p, fraction: topFraction(p.level) };
  else if (f !== p.fraction) q = { ...p, fraction: f };
  // Several containers (2026-12-01): level and fraction are the overall amount; an older phone's change goes into them.
  return q.containers === null ? q : reconcileContainers(q);
}

/** Sets the amount left; level follows. A counted item goes back to the bars (the amount is of one container), and so
 * does an item with several containers (one container at that amount; setContainerBars sets one of several). */
export function withFraction(p: PantryItem, value: number): PantryItem {
  const f = clampFraction(value);
  return { ...p, fraction: f, level: levelOfFraction(f), count: null, containers: null };
}

// ------------------------------------------------------------------------------------------------ PantryMatcher

const ALIASES: ReadonlyMap<string, string> = new Map([
  ['crushed red pepper', 'red pepper flake'], ['crushed red pepper flake', 'red pepper flake'],
  ['chile flake', 'chili flake'], ['chilli flake', 'chili flake'], ['pepper flake', 'red pepper flake'],
  ['peppercorn', 'black pepper'], ['black peppercorn', 'black pepper'], ['ground pepper', 'black pepper'],
  ['extra virgin olive oil', 'olive oil'], ['evoo', 'olive oil'], ['cilantro leaf', 'cilantro'],
  ['coriander leaf', 'cilantro'], ['vanilla extract', 'vanilla'], ['pure vanilla extract', 'vanilla'],
]);
const GARLIC_FORMS = new Set(['clove', 'head', 'bulb']);
const tokenCache = new Map<string, readonly string[]>();
let compoundSets: ReadonlySet<string>[] | null = null;
const compounds = (): ReadonlySet<string>[] => (compoundSets ??= PantryNames.compoundTokens().map((it) => new Set(it)));
const containsAll = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => [...b].every((x) => a.has(x));
const andRx = new RegExp(`${JavaRegex.whitespace}+[aA][nN][dD]${JavaRegex.whitespace}+|${JavaRegex.whitespace}*&${JavaRegex.whitespace}*|${JavaRegex.whitespace}*\\+${JavaRegex.whitespace}*`);
const orRx = new RegExp(`${JavaRegex.whitespace}+[oO][rR]${JavaRegex.whitespace}+`);

function setScore(p: ReadonlySet<string>, i: ReadonlySet<string>): number | null {
  if (p.size === 0 || i.size === 0) return null;
  const pantryGeneral = containsAll(i, p);
  const pantrySpecific = containsAll(p, i);
  if (pantryGeneral && pantrySpecific) return 100;
  if (!pantryGeneral && !pantrySpecific) return null;
  const [shorter, longer] = pantryGeneral ? [p, i] : [i, p];
  if (compounds().some((it) => containsAll(longer, it) && !containsAll(shorter, it))) return null;
  return pantryGeneral ? 50 + p.size : 20 - (p.size - i.size);
}

/** Ingredient name -> the pantry item it draws from: order-free, plural-aware, keeping words in brackets. */
export const PantryMatcher = {
  tokens(name: string): readonly string[] {
    const hit = tokenCache.get(name);
    if (hit !== undefined) return hit;
    const unbracketed = name.replaceAll('(', ' ').replaceAll(')', ' ');
    let words = dropChilePepper(GroceryMerger.keyOf(unbracketed).split(' ').filter((it) => it !== ''));
    if (words.includes('garlic')) words = words.filter((it) => !GARLIC_FORMS.has(it));
    const joined = words.join(' ');
    const out = (ALIASES.get(joined) ?? joined).split(' ').filter((it) => it !== '');
    if (tokenCache.size >= 4096) tokenCache.delete(tokenCache.keys().next().value!);
    tokenCache.set(name, out);
    return out;
  },

  /** Higher is better, null = no match: same words 100; pantry more general 50+; pantry more specific 20-. */
  score: (pantryName: string, ingredientName: string): number | null =>
    setScore(new Set(PantryMatcher.tokens(pantryName)), new Set(PantryMatcher.tokens(ingredientName))),

  /** The pantry item the ingredient draws from: the closest name (the first of equal bests), or null. */
  bestFor(ingredientName: string, pantry: readonly PantryItem[]): PantryItem | null {
    const wanted = new Set(PantryMatcher.tokens(ingredientName));
    let best: PantryItem | null = null;
    let bestScore = -Infinity;
    for (const item of pantry) {
      const s = setScore(new Set(PantryMatcher.tokens(item.name)), wanted);
      if (s !== null && s > bestScore) {
        best = item;
        bestScore = s;
      }
    }
    return best;
  },

  /** "salt and pepper" draws from both; "butter or margarine" from the first that is in the pantry. */
  itemsFor(ingredientName: string, pantry: readonly PantryItem[]): PantryItem[] {
    const name = substringBefore(ingredientName, ',');
    const found: PantryItem[] = [];
    for (const part of kotlinSplit(name, andRx)) {
      for (const alternative of kotlinSplit(part, orRx)) {
        const best = PantryMatcher.bestFor(alternative, pantry);
        if (best !== null) {
          found.push(best);
          break;
        }
      }
    }
    const seen = new Set<string>();
    return found.filter((it) => !seen.has(it.id) && (seen.add(it.id), true));
  },
};

// ------------------------------------------------------------------------------------------------ PantryDraw

type Kind = 'spice' | 'staple' | 'oil';
const PLAIN_SALT = new Set(['salt', 'kosher', 'sea', 'table', 'flaky', 'flake', 'fine', 'coarse', 'iodized', 'himalayan', 'pink', 'maldon']);
const PLAIN_PEPPER = new Set(['pepper', 'peppercorn', 'black', 'white', 'cracked', 'whole']);
const FRESH_FROM_JAR = new Set(['ground', 'grated', 'cracked', 'crushed']);
const notLettersRx = /[^a-z]+/;

function kindOf(item: PantryItem): Kind {
  const words = PantryMatcher.tokens(item.name);
  if (words.includes('oil')) return 'oil';
  if (words.includes('salt') && words.every((w) => PLAIN_SALT.has(w))) return 'staple';
  if ((words.includes('pepper') || words.includes('peppercorn')) && words.every((w) => PLAIN_PEPPER.has(w))) return 'staple';
  return 'spice';
}

function freeUnit(text: string): string {
  const key = GroceryMerger.keyOf(text);
  return kotlinIsBlank(key) ? kotlinLowercase(text) : key;
}

function freeUnitTsp(unit: string, r: PantryDrawRates): number | null {
  switch (unit) {
    case 'pinch':
    case 'pinche':
      return r.pinchTsp;
    case 'dash':
    case 'dashe':
    case 'splash':
      return r.dashTsp;
    case 'drop':
      return r.dropTsp;
    case 'smidgen':
      return r.smidgenTsp;
    case 'sprig':
      return r.sprigTsp;
    case 'handful':
      return r.handfulTsp;
    case 'bunch':
      return r.bunchTsp;
    default:
      return null;
  }
}

export const PantryDraw = {
  /** Does making a recipe move this item's gauge? Herbs, spices, blends, basics and cooking oils. */
  drains(item: PantryItem, rates: PantryDrawRates = DEFAULT_RATES): boolean {
    if (rates.drainedCategories.has(item.category)) return true;
    if (kindOf(item) === 'oil') return true;
    // legacyCategoryOf: the Kotlin-parity guess, so what drains is unchanged by the 2026-12-01 guesser.
    return item.category === 'OTHER' && rates.drainedCategories.has(SpiceStarter.legacyCategoryOf(item.name));
  },

  /** The ingredient's amount in teaspoons (scaled by factor), or null when it can't be read. */
  teaspoons(ing: Ingredient, factor: number, rates: PantryDrawRates): number | null {
    const a = ing.amount;
    if (a === null) {
      const first = kotlinSplit(kotlinLowercase(ing.name), notLettersRx).find((it) => it !== '' && it !== 'a' && it !== 'an');
      if (first === undefined) return null;
      const perUnit = freeUnitTsp(freeUnit(first), rates);
      return perUnit === null ? null : perUnit * factor;
    }
    const qty = ((a.min + (a.max ?? a.min)) / 2.0) * factor;
    if (qty <= 0.0) return null;
    const unit = ing.unit;
    if (unit !== null) {
      const tsp = UnitConverter.baseFactor('TSP');
      switch (MEASURE_UNITS[unit].kind) {
        case 'VOLUME':
          return (qty * UnitConverter.baseFactor(unit)) / tsp;
        case 'WEIGHT':
          return (qty * UnitConverter.baseFactor(unit)) / rates.gramsPerTsp;
        default:
          return null;
      }
    }
    if (ing.unitText === null) return null;
    const perUnit = freeUnitTsp(freeUnit(ing.unitText), rates);
    return perUnit === null ? null : perUnit * qty;
  },

  /** How much one make takes from item for ing (scaled): rate x amount, min, cap. */
  amountFor(item: PantryItem, ing: Ingredient, factor = 1.0, rates: PantryDrawRates = DEFAULT_RATES): number {
    const kind = kindOf(item);
    const perTsp = kind === 'spice' ? rates.spicePerTsp : kind === 'staple' ? rates.staplePerTsp : rates.oilPerTsp;
    const unknownMin = kind === 'spice' ? rates.minUnknown : rates.stapleMinUnknown;
    const f = Number.isFinite(factor) && factor > 0 ? factor : 1.0;
    const tsp = PantryDraw.teaspoons(ing, f, rates);
    let raw: number;
    if (tsp !== null) raw = Math.max(tsp * perTsp, rates.minKnown);
    else if (ing.amount !== null && ing.unit === null) {
      const pieces = ((ing.amount.min + (ing.amount.max ?? ing.amount.min)) / 2.0) * f;
      raw = pieces > 0 ? Math.max(pieces * rates.perPiece, rates.minKnown) : unknownMin;
    } else raw = unknownMin;
    // A NaN amount must never reach the gauge (clamp reads NaN as full). Infinity just hits the cap.
    return Math.min(Number.isNaN(raw) ? unknownMin : raw, rates.capPerMake);
  },

  /** "1 cup fresh basil": fresh produce, not the dried jar, so it counts a use but does not drain. */
  isFreshFor(item: PantryItem, ing: Ingredient): boolean {
    const words = kotlinSplit(kotlinLowercase(ing.name), notLettersRx).filter((it) => it !== '');
    const i = words.indexOf('fresh');
    if (i < 0 || (i + 1 < words.length && FRESH_FROM_JAR.has(words[i + 1]!))) return false;
    return kindOf(item) === 'spice' && !kotlinSplit(kotlinLowercase(item.name), notLettersRx).includes('fresh');
  },

  /** After "I made this": every pantry item the recipe used; drained items lose amountFor (capped per make), every
   *  matched item counts a use. Items with an exact package size lose exactly what was used. Changed items only. */
  draw(r: Recipe, pantry: readonly PantryItem[], now: number, factor = 1.0, rates: PantryDrawRates = DEFAULT_RATES): PantryUse[] {
    const taken = new Map<string, number>();
    const exact = new Map<string, number>();
    const used = r.ingredients.filter((it) => !kotlinIsBlank(it.name) && !PantryNames.isAssumed(it.name) && OptionalIngredients.isOn(it));
    for (const ing of used) {
      for (const item of PantryMatcher.itemsFor(ing.name, pantry)) {
        const share = PantryPackage.ofItem(item)?.shareUsedBy(ing, factor) ?? null;
        if (share !== null) {
          taken.set(item.id, taken.get(item.id) ?? 0.0);
          exact.set(item.id, (exact.get(item.id) ?? 0.0) + share);
          continue;
        }
        const add = PantryDraw.drains(item, rates) && !PantryDraw.isFreshFor(item, ing) ? PantryDraw.amountFor(item, ing, factor, rates) : 0.0;
        taken.set(item.id, (taken.get(item.id) ?? 0.0) + add);
      }
    }
    // Kotlin associateBy: the last item with an id wins.
    const byId = new Map(pantry.map((p) => [p.id, p] as const));
    const out: PantryUse[] = [];
    for (const [id, amount] of taken) {
      const before = byId.get(id);
      if (before === undefined) continue;
      const current = reconciled(before);
      const take = Math.min(amount, rates.capPerMake) + (exact.get(id) ?? 0.0);
      // A counted item (a can, a box) is not drained by the teaspoon; only its use count moves.
      // Several containers (2026-12-01): the one in use is drained first, then the next.
      const after =
        take > 0 && current.fraction > 0 && current.count === null
          ? current.containers !== null
            ? drainContainers(current, take)
            : withFraction(current, current.fraction - take)
          : current;
      out.push({ before, after: { ...after, usesSinceRestock: (before.usesSinceRestock + 1) | 0, updatedAt: now } });
    }
    return out;
  },

  /**
   * Out by the app's estimate: a herb, spice, blend, basic or oil (what making a meal drains) with no bars left that
   * has been cooked with since it was last full. Nothing records who emptied a gauge, so one the person tapped empty
   * after cooking with it reads the same. A counted item (cans) is never a guess.
   */
  guessedOut: (it: PantryItem): boolean => it.level === 'OUT' && it.count === null && it.usesSinceRestock > 0 && PantryDraw.drains(it),

  /** Items used often since restock whose gauge still shows 2 or 3 bars, for the manual-gauge items. */
  probablyLow: (pantry: readonly PantryItem[]): PantryItem[] =>
    pantry.filter((it) => it.usesSinceRestock >= 3 && (it.level === 'FULL' || it.level === 'HALF') && !PantryDraw.drains(it)),

  /** PantryLogic.drawDown: the changed items of draw. */
  drawDown: (r: Recipe, pantry: readonly PantryItem[], now: number, factor = 1.0): PantryItem[] =>
    PantryDraw.draw(r, pantry, now, factor).map((it) => it.after),
};
