// Ports of coquina_flutter lib/features/pantry/pantry_controller.dart (the widget-free half; Kotlin
// ui/pantry/PantryViewModel.kt): the pantry grouped by category with search, "Probably low" (the duplicate check behind
// the dialogs is groceryList.ts pantryDuplicateOf), and rename / re-categorise with the package size kept first in the
// note, and the "Need cumin and lime" line. The pantry's "You can make" card and list were removed (Todd 2026-12-01:
// "make 'You can make' go away"); WhatCanIMake stays in whatCanIMake.ts for the recipe box.
import { AisleCategorizer, GroceryMerger, newId } from '../grocery/merger';
import { PastedLines } from '../grocery/pastedLines';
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
} from '../model/models';
import { PantryDraw } from './draw';
import { SpiceStarter } from './logic';
import { PantryPackage } from './package';
import type { PantryMatch } from './whatCanIMake';
import { pantryMatches } from './brand';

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

/**
 * The Add to the pantry dialog's category (bug hunt 2026-12-03, #22: "Butter" stayed on Other): the shelf the name
 * says (SpiceStarter.categoryOf: Butter is Fridge, Maple syrup Pantry staples) as it is typed, until a category is
 * picked by hand ([picked]); then that one. Nothing typed: Other. (The website's Add dialog: "Pick for me", the same
 * guess.)
 */
export const pantryAddCategory = (name: string, picked: PantryCategory | null): PantryCategory =>
  picked ?? (name.trim() === '' ? 'OTHER' : SpiceStarter.categoryOf(name));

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

/** Several containers of one thing (Todd 2026-12-01, "two containers of pepper"): the pantry's words for them. */
export const ContainerWords = {
  addAnother: 'Add another container',
  times: (n: number): string => `×${n}`,
  usedUp: (i: number, bars: number): string => `${pantryBarsGlyphs(bars)}  Container ${i + 1}: used up`,
  usedUpShort: 'Used up',
  container: (i: number): string => `Container ${i + 1}`,
  rowLabel: (name: string, bars: readonly number[]): string =>
    `${name}, ${bars.length} containers: ${bars.map((b, i) => `${i + 1}: ${b} of ${PANTRY_BARS} bars`).join(', ')}`,
  rowHint: "Tap to use a bar of the one you're using. Tap a container's bars to set it. Hold for more options.",
  setBars: (i: number, bars: number): string => `Container ${i + 1}: set to ${bars} of ${PANTRY_BARS} bars (${pantryAmountLabel(bars)})`,
} as const;

export interface PantryView {
  readonly isEmpty: boolean;
  /** Category groups in enum order, each sorted by lower-cased name, filtered by the query. */
  readonly groups: readonly (readonly [PantryCategory, readonly PantryItem[]])[];
  readonly probablyLow: readonly PantryItem[];
}

/**
 * Todd (2026-12-01): "add a 'sort alphabetically' that does product by alphabetically (for help putting everything
 * away)". The Pantry's two orders: by category (headings, the default) or A-Z (one list, no headings).
 */
export type PantrySort = 'category' | 'az' | 'brand';
/** 'brand' (Todd 2026-12-01, "filter/sort by brand"): grouped by brand, items without one last (pantry/brand.ts). */
export const PantrySortWords = { label: 'Sort the pantry', category: 'By category', az: 'A–Z', brand: 'Brand' } as const;

/** The A-Z key of a product name: case and accents ignored, and a leading "the" ("The Spice Hunter" sorts under S). */
export function pantrySortKey(name: string): string {
  const folded = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  return folded.replace(/^the\s+/, '');
}

/** Every item (that matches the search) in one A-Z list by product name; equal keys keep the name's own order. */
export function pantryAZ(pantry: readonly PantryItem[], query: string): PantryItem[] {
  // Search matches the brand too (2026-12-01).
  const visible = pantry.filter((p) => pantryMatches(p, query));
  return visible
    .map((p) => [pantrySortKey(p.name), p] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1].name < b[1].name ? -1 : a[1].name > b[1].name ? 1 : 0))
    .map(([, p]) => p);
}

/** PantryController._emitList without the stream plumbing. */
export function pantryView(pantry: readonly PantryItem[], query: string): PantryView {
  // Search matches the brand too (2026-12-01).
  const visible = pantry.filter((p) => pantryMatches(p, query));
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

/** A pantry item for the grocery list (manual, so "you have this at home" never hides it), with its brand (2026-12-01). */
export const pantryGroceryItem = (item: PantryItem): GroceryItem =>
  groceryItem(newId(), GroceryMerger.keyOf(item.name), item.name, { category: AisleCategorizer.categorize(item.name), manual: true, brand: item.brand });

/** "Add to the pantry": null when the name is blank. The package size goes in `quantity` (2026-12-01), as a scan writes it. */
export function newPantryItem(name: string, category: PantryCategory, bars: number, pack: PantryPackage | null): PantryItem | null {
  const clean = kotlinTrim(name);
  if (clean === '') return null;
  const fraction = barsFraction(bars);
  return pantryItem(newId(), clean, { category, level: levelOfFraction(fraction), fraction, quantity: pack?.quantity ?? null });
}

/** "Add to the pantry" with a pasted list in the name box (bug hunt p4, 2026-12-03): one item per line (PastedLines),
 * each on the shelf its own name says unless a category was picked, at the amount chosen. Brand, size and note are for
 * one item, so they aren't used. Lines already in the pantry (by pantryDuplicateOf's rule, passed as isThere) are
 * left out and counted. */
export function newPantryItems(
  text: string,
  picked: PantryCategory | null,
  bars: number,
  isThere: (name: string, category: PantryCategory) => boolean,
): { items: PantryItem[]; already: number } {
  const items: PantryItem[] = [];
  let already = 0;
  const seen = new Set<string>();
  for (const line of PastedLines.split(text)) {
    const c = pantryAddCategory(line, picked);
    const key = kotlinLowercase(line);
    if (seen.has(key) || isThere(line, c)) {
      already++;
      continue;
    }
    seen.add(key);
    const it = newPantryItem(line, c, bars, null);
    if (it !== null) items.push(it);
  }
  return { items, already };
}

export const samePackage = (a: PantryPackage | null, b: PantryPackage | null): boolean =>
  a === null || b === null ? a === b : a.amount === b.amount && a.unit === b.unit;

const cleanText = (s: string): string | null => {
  const t = s.replace(/[ \t]+/g, ' ').trim();
  return t === '' ? null : t;
};

/**
 * Rename and / or move current (the stored row); its brand and its note (Todd 2026-12-01: separate Brand, Size and
 * Note; undefined = leave it, "" clears). The size goes in `quantity`; one still at the start of an older note leaves
 * the note when the size is changed. Level and use count stay. Null when nothing would change.
 */
export function editedPantryItem(
  current: PantryItem,
  name: string,
  category: PantryCategory,
  pack: PantryPackage | null,
  brand?: string,
  note?: string,
): PantryItem | null {
  const clean = kotlinTrim(name);
  const packSame = samePackage(pack, PantryPackage.ofItem(current));
  const b = brand === undefined ? current.brand : cleanText(brand);
  let n = note === undefined ? current.note : cleanText(note);
  if (clean === '' || (clean === current.name && category === current.category && packSame && b === current.brand && n === current.note)) return null;
  // Same size: the field keeps its own text; a size still only in an older note moves into it when the dialog sends the
  // note (its Note box shows the note without the size).
  const quantity = packSame ? (current.quantity ?? (note !== undefined && pack !== null ? pack.quantity : null)) : (pack?.quantity ?? null);
  if (!packSame && note === undefined) n = PantryPackage.noteWithout(current.note);
  return { ...current, name: clean, category, note: n, brand: b, quantity };
}

/** "Need cumin and lime" / "Need cumin" (names lower-cased). Kept for the recipe box's "have everything" filter. */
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
