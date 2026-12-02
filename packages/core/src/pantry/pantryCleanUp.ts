// Clean up pantry. Todd (2026-12-02): "can you clean up my pantry and split out brand into the field". One tap on the
// Pantry (the phone's Pantry menu, the website's Pantry page), where "Fix categories" was, and one preview of every
// change before anything is written:
// - names: a brand still in the product's name goes into the brand field, a size into Size (brand.ts
//   splitBrandFromName: "McCormick Ground Cumin" -> "Ground Cumin", brand McCormick);
// - shelves: the item goes where the category guess puts it (SpiceStarter.categoryOf), when it was placed by a guess
//   (on the shelf the old or the current guess gave its name) and not moved there by hand; Fix categories' rule, on
//   the cleaned-up name ("McCormick Montreal Chicken Seasoning" belongs in Spices, not Fridge);
// - the same thing listed twice (after the names are cleaned up) becomes one item with a container per row, exactly as
//   Tidy pantry merges (tidy/pantryTidy.ts).
// Every change can be unticked; nothing is written until the person confirms; running it again changes nothing.
// Writes are ordinary pantry edits (the repository's upsert / delete on the phone, pushFields on the website), so they
// sync field by field like any other edit.
import { kotlinDoubleEquals } from '../kotlin/numbers';
import type { PantryCategory, PantryItem } from '../model/models';
import { PantryTidy, pantryMergeKey, pantryMergeRemoved, pantryMergeSummary, type PantryMerge } from '../tidy/pantryTidy';
import { brandMatchKey, splitBrandFromName } from './brand';
import { SpiceStarter } from './logic';
import { pantryCategoryLabel, pantrySortKey } from './pantryScreen';

/** One item's clean-up: the item as it is and as it would be (name, brand, size and category only). */
export interface PantryCleanUpEdit {
  readonly before: PantryItem;
  readonly after: PantryItem;
}

/** Everything Clean up pantry would do: item edits (A-Z by name), then merges (computed after the ticked edits). */
export interface PantryCleanUpPlan {
  readonly edits: readonly PantryCleanUpEdit[];
  readonly merges: readonly PantryMerge[];
}

/** The tick keys of the preview: one per edit and one per merge. A key in `off` is a change the person unticked. */
export const pantryCleanUpEditKey = (e: PantryCleanUpEdit): string => `edit:${e.before.id}`;
export const pantryCleanUpMergeKey = (m: PantryMerge): string => `merge:${pantryMergeKey(m)}`;

/** The same item, its update time aside. */
export function samePantryItem(a: PantryItem, b: PantryItem): boolean {
  const sameList = (x: readonly number[] | null, y: readonly number[] | null): boolean =>
    x === null || y === null ? x === y : x.length === y.length && x.every((v, i) => kotlinDoubleEquals(v, y[i]!));
  return (
    a.id === b.id && a.name === b.name && a.category === b.category && a.level === b.level && a.note === b.note &&
    a.usesSinceRestock === b.usesSinceRestock && kotlinDoubleEquals(a.fraction, b.fraction) && a.count === b.count &&
    sameList(a.containers, b.containers) && a.brand === b.brand && a.quantity === b.quantity
  );
}

/** Shelves a jar of seasoning never belongs on. */
const COLD_OR_FRESH: ReadonlySet<PantryCategory> = new Set(['FRIDGE', 'FREEZER', 'PRODUCE', 'OTHER']);

/**
 * One item cleaned up (name, brand and size from splitBrandFromName, then the shelf), or null when it is fine as it is.
 * The shelf is the category guess (SpiceStarter.categoryOf) for the brand and the name together, since a brand can say
 * what the jar is ("McCormick Garlic" is dried garlic, not produce). It moves when the item is where a guess put it (the
 * old guess or today's, for its name before or after the clean-up), or when it is plainly a seasoning (the starter lists
 * or a seasoning word) sitting on a cold or fresh shelf ("McCormick Montreal Chicken Seasoning" in Fridge, Todd
 * 2026-12-01). Any other shelf was picked by hand and is never touched.
 */
export function cleanedPantryItem(item: PantryItem): PantryItem | null {
  const split = splitBrandFromName(item.name, item.brand, item.quantity);
  const name = split?.name ?? item.name;
  const brand = split?.brand ?? item.brand;
  const quantity = split?.quantity ?? item.quantity;
  const shelfName = brand !== null && brandMatchKey(name).startsWith(brandMatchKey(brand)) === false ? `${brand} ${name}` : name;
  const to = SpiceStarter.categoryOf(shelfName);
  const guessed = [item.name, shelfName].some((n) => item.category === SpiceStarter.legacyCategoryOf(n) || item.category === SpiceStarter.categoryOf(n));
  const seasoning = (to === 'SPICES' || to === 'HERBS') && SpiceStarter.confidentCategoryOf(shelfName) === to && COLD_OR_FRESH.has(item.category);
  const category = to !== item.category && (guessed || seasoning) ? to : item.category;
  if (name === item.name && brand === item.brand && quantity === item.quantity && category === item.category) return null;
  return { ...item, name, brand, quantity, category };
}

const byKey = <T>(list: readonly T[], key: (x: T) => string): T[] =>
  list
    .map((x) => [key(x), x] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, x]) => x);

/**
 * The preview: every item that would change, and the merges of the pantry as it would be with the ticked edits (an
 * unticked rename can't make two rows the same). Call again with the new `off` when a tick changes.
 */
export function planPantryCleanUp(pantry: readonly PantryItem[], off: ReadonlySet<string> = new Set()): PantryCleanUpPlan {
  const edits: PantryCleanUpEdit[] = [];
  for (const before of pantry) {
    const after = cleanedPantryItem(before);
    if (after !== null) edits.push({ before, after });
  }
  const ticked = new Map(edits.filter((e) => !off.has(pantryCleanUpEditKey(e))).map((e) => [e.before.id, e.after] as const));
  const merges = PantryTidy.merges(pantry.map((p) => ticked.get(p.id) ?? p));
  return { edits: byKey(edits, (e) => pantrySortKey(e.before.name)), merges };
}

/** How many changes are ticked. */
export const pantryCleanUpCount = (plan: PantryCleanUpPlan, off: ReadonlySet<string>): number =>
  plan.edits.filter((e) => !off.has(pantryCleanUpEditKey(e))).length + plan.merges.filter((m) => !off.has(pantryCleanUpMergeKey(m))).length;

/** One row written: how it was, and how it is left (null = removed, merged into another row). */
export interface PantryCleanUpWrite {
  readonly before: PantryItem;
  readonly after: PantryItem | null;
}

/**
 * The rows to write for the ticked changes, one per row: an edited row as edited, a merge's kept row as merged, its
 * other rows removed. `before` is always the row as it is now (an edited row that is then merged keeps its original).
 */
export function pantryCleanUpWrites(plan: PantryCleanUpPlan, off: ReadonlySet<string>): PantryCleanUpWrite[] {
  const out = new Map<string, PantryCleanUpWrite>();
  const put = (before: PantryItem, after: PantryItem | null): void => {
    out.set(before.id, { before: out.get(before.id)?.before ?? before, after });
  };
  const originals = new Map(plan.edits.map((e) => [e.before.id, e.before] as const));
  const original = (p: PantryItem): PantryItem => originals.get(p.id) ?? p;
  for (const e of plan.edits) if (!off.has(pantryCleanUpEditKey(e))) put(e.before, e.after);
  for (const m of plan.merges) {
    if (off.has(pantryCleanUpMergeKey(m))) continue;
    put(original(m.items.find((it) => it.id === m.merged.id)!), m.merged);
    for (const gone of pantryMergeRemoved(m)) put(original(gone), null);
  }
  return [...out.values()].filter((w) => w.after === null || !samePantryItem(w.before, w.after));
}

/** What the phone's pantry repositories offer (PantryRepository, FamilyPantryRepository). */
export interface PantryWriter {
  all(): PantryItem[];
  upsert(items: readonly PantryItem[]): void;
  delete(id: string): void;
}

export interface PantryCleanUpResult {
  /** The rows written (as pantryCleanUpWrites), for Undo. */
  readonly changes: readonly PantryCleanUpWrite[];
  readonly edited: number;
  readonly merged: number;
  /** A row changed since the preview (another phone synced, say): nothing was written; show the preview again. */
  readonly stale: boolean;
}

/** Writes the ticked changes through the pantry's own upsert and delete (so they sync like any edit). */
export function applyPantryCleanUp(pantry: PantryWriter, plan: PantryCleanUpPlan, off: ReadonlySet<string>): PantryCleanUpResult {
  const writes = pantryCleanUpWrites(plan, off);
  const shelf = new Map(pantry.all().map((p) => [p.id, p] as const));
  if (writes.some((w) => shelf.get(w.before.id) === undefined || !samePantryItem(shelf.get(w.before.id)!, w.before))) {
    return { changes: [], edited: 0, merged: 0, stale: true };
  }
  const kept = writes.flatMap((w) => (w.after === null ? [] : [w.after]));
  if (kept.length > 0) pantry.upsert(kept);
  for (const w of writes) if (w.after === null) pantry.delete(w.before.id);
  return {
    changes: writes,
    edited: plan.edits.filter((e) => !off.has(pantryCleanUpEditKey(e))).length,
    merged: plan.merges.filter((m) => !off.has(pantryCleanUpMergeKey(m))).length,
    stale: false,
  };
}

/**
 * Undo: each row back as it was, where it is still as the clean-up left it (a row changed again since, here or on
 * another phone, is left alone). How many rows came back.
 */
export function undoPantryCleanUp(pantry: PantryWriter, changes: readonly PantryCleanUpWrite[]): number {
  const shelf = new Map(pantry.all().map((p) => [p.id, p] as const));
  const back = changes.filter((c) => {
    const now = shelf.get(c.before.id);
    return c.after === null ? now === undefined : now !== undefined && samePantryItem(now, { ...c.after, updatedAt: now.updatedAt });
  });
  if (back.length > 0) pantry.upsert(back.map((c) => c.before));
  return back.length;
}

/** The preview's words, in the app and on the website. */
export const PantryCleanUpWords = {
  menu: 'Clean up pantry',
  title: (n: number): string => (n === 0 ? 'Clean up pantry' : `Clean up pantry: ${n} change${n === 1 ? '' : 's'}`),
  intro: 'Brands move out of names, sizes go in Size, items go on the right shelf, and anything listed twice becomes one item. Untick what you want left as it is.',
  none: 'Everything looks tidy.',
  editsHeading: 'Names, brands and shelves',
  mergesHeading: 'Listed twice',
  /** The edit's main line: "McCormick Ground Cumin → Ground Cumin", or the name alone when it stays. */
  editLine: (e: PantryCleanUpEdit): string => (e.after.name === e.before.name ? e.after.name : `${e.before.name} → ${e.after.name}`),
  /** What else changes: "Brand: McCormick · Size: 14.5 oz · Fridge → Spices". */
  editDetail: (e: PantryCleanUpEdit): string =>
    [
      e.after.brand !== e.before.brand && e.after.brand !== null ? `Brand: ${e.after.brand}` : '',
      e.after.quantity !== e.before.quantity && e.after.quantity !== null ? `Size: ${e.after.quantity}` : '',
      e.after.category !== e.before.category ? `${pantryCategoryLabel(e.before.category)} → ${pantryCategoryLabel(e.after.category)}` : '',
    ]
      .filter((s) => s !== '')
      .join(' · '),
  mergeLine: (m: PantryMerge): string => pantryMergeSummary(m),
  apply: (n: number): string => (n === 1 ? 'Make 1 change' : `Make ${n} changes`),
  cancel: 'Cancel',
  done: 'Done',
  stale: 'Your pantry just changed. Check the list again.',
  /** The note after applying: "Cleaned up 4 items." */
  applied: (n: number): string => `Cleaned up ${n} item${n === 1 ? '' : 's'}.`,
  undo: 'Undo',
};
