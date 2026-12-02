// Ports of coquina_flutter lib/features/pantry/pantry_controller.dart and can_make_screen.dart (the widget-free
// halves; Kotlin ui/pantry/PantryViewModel.kt): the pantry grouped by category with search, "You can make", "Probably
// low" (the duplicate check behind the dialogs is groceryList.ts pantryDuplicateOf), rename / re-categorise with the package size kept first in
// the note, and the "Need cumin and lime" line.
//
// Deviation: Flutter's canMake runs as its own event and is cancelled through a Completer; here CanMakeRunner does the
// same with a scheduler (setTimeout by default) and a run number, so a newer pantry or box drops an older answer.
import { AisleCategorizer, GroceryMerger, newId } from '../grocery/merger';
import { kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import {
  barsFraction,
  groceryItem,
  levelOfFraction,
  PANTRY_BARS,
  pantryItem,
  type GroceryItem,
  type PantryCategory,
  type PantryItem,
  type PantryLevel,
  type Recipe,
} from '../model/models';
import { PantryDraw } from './draw';
import { PantryLogic, SpiceStarter } from './logic';
import { PantryPackage } from './package';
import { WhatCanIMake, type PantryMatch } from './whatCanIMake';

/** PantryCategory in enum order, with the Flutter labels. */
export const PANTRY_CATEGORY_LABELS: readonly (readonly [PantryCategory, string])[] = [
  ['HERBS', 'Herbs'],
  ['SPICES', 'Spices'],
  ['BASICS', 'Basics'],
  ['BAKING', 'Baking'],
  ['PANTRY', 'Pantry staples'],
  ['FRIDGE', 'Fridge'],
  ['FREEZER', 'Freezer'],
  ['PRODUCE', 'Produce'],
  ['OTHER', 'Other'],
];
export const pantryCategoryLabel = (c: PantryCategory): string => PANTRY_CATEGORY_LABELS.find(([k]) => k === c)?.[1] ?? c;

export const PANTRY_LEVEL_LABELS: readonly (readonly [PantryLevel, string])[] = [
  ['FULL', 'Full'],
  ['HALF', 'Half'],
  ['LOW', 'Low'],
  ['OUT', 'Out'],
];
export const pantryLevelLabel = (l: PantryLevel): string => PANTRY_LEVEL_LABELS.find(([k]) => k === l)?.[1] ?? l;

/** The amounts the hold menu and the add dialog offer, fullest first (bars, label). See PANTRY_BARS. */
export const PANTRY_AMOUNTS: readonly (readonly [number, string])[] = [
  [5, 'Full'],
  [4, 'Mostly full'],
  [3, 'Half'],
  [2, 'Under half'],
  [1, 'Low'],
  [0, 'Out'],
];
export const pantryAmountLabel = (bars: number): string => PANTRY_AMOUNTS.find(([b]) => b === bars)?.[1] ?? `${bars} of ${PANTRY_BARS}`;
/** "▮▮▮▯▯" for 3 bars. */
export const pantryBarsGlyphs = (bars: number): string => '▮'.repeat(bars) + '▯'.repeat(Math.max(0, PANTRY_BARS - bars));

export interface PantryView {
  readonly isEmpty: boolean;
  /** Category groups in enum order, each sorted by lower-cased name, filtered by the query. */
  readonly groups: readonly (readonly [PantryCategory, readonly PantryItem[]])[];
  readonly probablyLow: readonly PantryItem[];
}

/** PantryController._emitList without the stream plumbing. */
export function pantryView(pantry: readonly PantryItem[], query: string): PantryView {
  const needle = kotlinLowercase(kotlinTrim(query));
  const visible = needle === '' ? pantry : pantry.filter((p) => kotlinLowercase(p.name).includes(needle));
  const groups: [PantryCategory, PantryItem[]][] = [];
  for (const [c] of PANTRY_CATEGORY_LABELS) {
    const list = visible.filter((p) => p.category === c);
    if (list.length === 0) continue;
    const keyed = list.map((p) => [kotlinLowercase(p.name), p] as const);
    // Kotlin sortedBy: stable, by the lower-cased name.
    keyed.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    groups.push([c, keyed.map(([, p]) => p)]);
  }
  return { isEmpty: pantry.length === 0, groups, probablyLow: PantryDraw.probablyLow(pantry) };
}

/** A pantry item for the grocery list (manual, so "you have this at home" never hides it). */
export const pantryGroceryItem = (item: PantryItem): GroceryItem =>
  groceryItem(newId(), GroceryMerger.keyOf(item.name), item.name, { category: AisleCategorizer.categorize(item.name), manual: true });

/** "Add to the pantry": null when the name is blank. The package size goes first in the note, as a scan writes it. */
export function newPantryItem(name: string, category: PantryCategory, bars: number, pack: PantryPackage | null): PantryItem | null {
  const clean = kotlinTrim(name);
  if (clean === '') return null;
  const fraction = barsFraction(bars);
  return pantryItem(newId(), clean, { category, level: levelOfFraction(fraction), fraction, note: pack?.label ?? null });
}

export const samePackage = (a: PantryPackage | null, b: PantryPackage | null): boolean =>
  a === null || b === null ? a === b : a.amount === b.amount && a.unit === b.unit;

/** Rename and / or move current (the stored row). Level and use count stay. Null when nothing would change. */
export function editedPantryItem(current: PantryItem, name: string, category: PantryCategory, pack: PantryPackage | null): PantryItem | null {
  const clean = kotlinTrim(name);
  const packSame = samePackage(pack, PantryPackage.inNote(current.note));
  if (clean === '' || (clean === current.name && category === current.category && packSame)) return null;
  const note = packSame ? current.note : pack === null ? PantryPackage.noteWithout(current.note) : pack.noteWith(current.note);
  return { ...current, name: clean, category, note };
}

/** "Need cumin and lime" / "Need cumin" (names lower-cased). */
export function missingLine(missing: readonly string[]): string {
  const n = missing.map((s) => s.toLowerCase());
  if (n.length === 0) return '';
  if (n.length === 1) return `Need ${n[0]}`;
  if (n.length === 2) return `Need ${n[0]} and ${n[1]}`;
  return `Need ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

/** The ingredients a not-yet-ready match is missing, as grocery lines. */
export const missingGroceryItems = (m: PantryMatch): GroceryItem[] =>
  m.missing.map((name) => groceryItem(newId(), GroceryMerger.keyOf(name), name, { category: AisleCategorizer.categorize(name), manual: true }));

export type Schedule = (f: () => void) => void;
const later: Schedule = (f) => void setTimeout(f, 0);

class Stale extends Error {}

/**
 * "You can make": worked out apart from the list, which never waits for it (a 1000-recipe box froze Kotlin 0.2.10).
 * Only names and levels start a new run; a new box always does. An answer overtaken by a newer run is dropped.
 */
export class CanMakeRunner {
  private run = 0;
  private key: string | null = null;
  private lastRecipes: readonly Recipe[] | null = null;
  private result: Recipe[] = [];

  constructor(
    private readonly onResult: (recipes: Recipe[]) => void,
    private readonly schedule: Schedule = later,
  ) {}

  get current(): Recipe[] {
    return this.result;
  }

  update(recipes: readonly Recipe[], pantry: readonly PantryItem[]): void {
    const key = JSON.stringify(pantry.map((p) => [p.name, p.level]));
    if (key === this.key && recipes === this.lastRecipes) return;
    this.key = key;
    this.lastRecipes = recipes;
    const run = ++this.run;
    if (pantry.length === 0) return this.set([]);
    this.schedule(() => {
      if (run !== this.run) return;
      let made: Recipe[];
      try {
        made = PantryLogic.canMake(recipes, pantry, 0, () => {
          if (run !== this.run) throw new Stale();
        });
      } catch (e) {
        if (e instanceof Stale) return;
        made = []; // a nicety: the pantry works without it
      }
      if (run === this.run) this.set(made);
    });
  }

  /** "Try again": the next update starts over even with the same pantry. */
  reset(): void {
    this.key = null;
  }

  stop(): void {
    this.run++;
  }

  private set(made: Recipe[]): void {
    if (made.length === this.result.length && made.every((r, i) => r === this.result[i])) return;
    this.result = made;
    this.onResult(made);
  }
}

/** The "You can make" screen's list, latest-wins as CanMakeRunner. */
export class WhatCanIMakeRunner {
  private run = 0;
  constructor(
    private readonly onResult: (matches: PantryMatch[], pantryEmpty: boolean) => void,
    private readonly schedule: Schedule = later,
  ) {}

  update(recipes: readonly Recipe[], pantry: readonly PantryItem[]): void {
    const run = ++this.run;
    this.schedule(() => {
      if (run !== this.run) return;
      let m: PantryMatch[];
      try {
        m = WhatCanIMake.of(recipes, pantry, WhatCanIMake.almostMissing, () => {
          if (run !== this.run) throw new Stale();
        });
      } catch {
        return;
      }
      if (run === this.run) this.onResult(m, pantry.length === 0);
    });
  }

  stop(): void {
    this.run++;
  }
}

/** One proposed move from "Fix categories". */
export interface CategoryMove {
  readonly item: PantryItem;
  readonly from: PantryCategory;
  readonly to: PantryCategory;
}

/**
 * "Fix categories". Todd (2026-12-01): "will tidy up put things in the right category?" The improved guess for every
 * item, proposed only where the item is still on the shelf the OLD guess put it on (so it was auto-placed and the
 * guesser has changed its mind). An item the person moved by hand is on some other shelf and is never proposed.
 */
export function proposedCategoryMoves(pantry: readonly PantryItem[]): CategoryMove[] {
  const moves: CategoryMove[] = [];
  for (const item of pantry) {
    const to = SpiceStarter.categoryOf(item.name);
    if (to !== item.category && item.category === SpiceStarter.legacyCategoryOf(item.name)) moves.push({ item, from: item.category, to });
  }
  return moves;
}

/** The moves' words, in the app and on the web. */
export const FixCategoriesWords = {
  menu: 'Fix categories',
  title: (n: number): string => `Move ${n} item${n === 1 ? '' : 's'}?`,
  none: 'Everything looks right.',
  line: (m: CategoryMove): string => `${m.item.name}: ${pantryCategoryLabel(m.from)} \u2192 ${pantryCategoryLabel(m.to)}`,
  move: 'Move',
  cancel: 'Cancel',
  done: (n: number): string => `Moved ${n} item${n === 1 ? '' : 's'}.`,
};
