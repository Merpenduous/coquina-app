// The one search + Sort + Filters control the list tabs share (Todd 2026-12-02: "recipes, plan, and pantry should all
// behave identically (just different locations)"). Recipes had it first (search box, Filters with a count, Clear all,
// the Sort button on the count line); Pantry's sort pills and the List's store pills folded into the same control. The
// words and the little logic here are what the app's control (apps/mobile/src/ui/listControls.tsx) and the website's
// (web/src/views/list_controls.js) both use, so the two say and pick the same. Recipes' own filters stay in search/.
import { ALL_STORES } from '../grocery/groceryList';
import { STORE_SORTS, type StoreSort } from '../grocery/storeBook';
import type { PantryCategory, PantryItem } from '../model/models';
import { PANTRY_CATEGORY_LABELS, PantrySortWords, type PantrySort } from '../pantry/pantryScreen';

/** One choice in a Sort (or Store) menu. */
export interface ControlChoice<T> {
  readonly value: T;
  readonly label: string;
}

/** The words every tab's control uses. */
export const ControlWords = {
  filters: 'Filters',
  /** The Filters button's spoken label, with how many filters are on. */
  filtersButton: (on: number): string => (on === 0 ? 'Filters' : `Filters, ${on} on`),
  clearAll: 'Clear all',
  sortBy: 'Sort by',
  /** The Sort button's spoken label. */
  sortButton: (label: string): string => `Sort: ${label}. Tap to change.`,
  /** A Filters section heading: "CATEGORY · 2" while two of its choices are on. */
  sectionHead: (title: string, on: number): string => `${title.toUpperCase()}${on > 0 ? ` · ${on}` : ''}`,
  sectionLabel: (title: string, on: number): string => `${title}${on > 0 ? `, ${on} on` : ''}`,
  /** The count line: "12 items", or "3 of 12 items" while a search or filter narrows it. */
  count: (shown: number, total: number, one: string, many: string): string =>
    shown === total ? `${total} ${total === 1 ? one : many}` : `${shown} of ${total} ${total === 1 ? one : many}`,
  /** The Filters sheet's bottom button. */
  show: (n: number, one: string, many: string, none: string): string => (n === 0 ? none : `Show ${n} ${n === 1 ? one : many}`),
} as const;

// ------------------------------------------------------------------------------------------------ Pantry

/** The Pantry's sorts, in the order the old pills showed them (the setting stays pantrySort). */
export const PANTRY_SORTS: readonly ControlChoice<PantrySort>[] = [
  { value: 'category', label: PantrySortWords.category },
  { value: 'az', label: PantrySortWords.az },
  { value: 'brand', label: PantrySortWords.brand },
];
export const pantrySortLabel = (s: PantrySort): string => PANTRY_SORTS.find((c) => c.value === s)?.label ?? PantrySortWords.category;

export const PantryControlWords = {
  search: 'Search the pantry',
  category: 'Category',
  count: (shown: number, total: number): string => ControlWords.count(shown, total, 'item', 'items'),
  show: (n: number): string => ControlWords.show(n, 'item', 'items', 'Nothing matches'),
  /** Nothing to show: what the search was, or that the filters left nothing. */
  noMatch: (query: string): string => (query.trim() !== '' ? `Nothing in the pantry matches "${query.trim()}".` : 'Nothing in the pantry matches the filters.'),
  noCategories: 'Nothing in the pantry yet',
} as const;

/** The categories the Filters sheet offers: those the pantry has, then any picked that it no longer has; enum order. */
export function pantryCategoriesOffered(items: readonly PantryItem[], picked: ReadonlySet<PantryCategory>): PantryCategory[] {
  const present = new Set(items.map((p) => p.category));
  return PANTRY_CATEGORY_LABELS.map(([c]) => c).filter((c) => present.has(c) || picked.has(c));
}

/** The items in the picked categories (several mean any of them); none picked is everything. */
export function filterPantryByCategory(items: readonly PantryItem[], picked: ReadonlySet<PantryCategory>): PantryItem[] {
  return picked.size === 0 ? [...items] : items.filter((p) => picked.has(p.category));
}

/** A category picked or taken off. */
export function togglePantryCategory(picked: ReadonlySet<PantryCategory>, c: PantryCategory): Set<PantryCategory> {
  const next = new Set(picked);
  if (next.has(c)) next.delete(c);
  else next.add(c);
  return next;
}

// ------------------------------------------------------------------------------------------------ the List's store

/** The List's store pills (and the website's): All (null) or a store name. */
export interface StoreChoice extends ControlChoice<string | null> {
  /** Left to buy on that list. */
  readonly count: number;
}

export const StoreChoiceWords = {
  title: 'Store',
  /** On the control's button: which list is showing. */
  button: (store: string | null): string => store ?? ALL_STORES,
  buttonLabel: (store: string | null, n: number): string => `Store: ${store ?? ALL_STORES}${n > 0 ? `, ${n} to buy` : ''}. Tap to change.`,
  /** A row of the Store menu ("Kroger · 4", as the pills said). */
  option: (store: string | null, n: number): string => (n === 0 ? (store ?? ALL_STORES) : `${store ?? ALL_STORES} · ${n}`),
  /** The "+ Store" pill's spoken label and the New store row (bug hunt p4, 2026-12-03: "New store…" was read out as
   * "New store." with a stray period). */
  newStore: 'New store',
  manage: (store: string): string => `More for ${store}: rename, move or delete`,
  leftToBuy: (n: number): string => `${n} left to buy`,
  allInStores: 'Everything is in a store. Tap a store above to see its list.',
  /** All with nothing to buy because the pantry covers what is left (allListNote). */
  allAtHome: 'Nothing left to buy. Everything left is something you have at home.',
  /** All with nothing to buy because what is left is bought (allListNote). */
  allChecked: 'Nothing left to buy. Everything on the list is bought.',
  // Todd (2026-12-02): "remove the pills from the white space and replace them with the stores". The store pills are
  // back under the header (All, each store with what is left to buy, + Store), always on show whatever is picked.
  /** The last pill: a new store (its list shows once it is made). */
  addPill: '+ Store',
  /** A store pill's spoken label. */
  pillLabel: (store: string | null, n: number, selected: boolean): string =>
    `${store ?? ALL_STORES}${n > 0 ? `, ${n} to buy` : ''}${selected ? ', showing' : ''}`,
  /** A store pill's hold (or the screen reader's action): the store's ⋮ choices. */
  pillHint: 'Hold to rename, move or delete',
  /** A store picked with nothing to buy there (Todd's report, 2026-12-02: never a blank screen). */
  emptyStore: (store: string): string => `Nothing for ${store} yet. Add items here, or pick another store.`,
  /** A store picked whose items are all bought. */
  allBought: (store: string): string => `All done at ${store}. Everything here is bought.`,
  /** New store when the person already has the most stores a list keeps (StoreBook.MAX_STORES). */
  tooMany: (max: number): string => `You have ${max} stores, the most a list keeps. Delete one to add another.`,
  /** A store can't be called All (that is the whole list). */
  notAll: `"${ALL_STORES}" is the whole list. Give the store another name.`,
} as const;

/** How many of each kind the List has (GroceryUiState's lists, as counts). */
export interface ListCounts {
  /** Left to buy on All itself (in no store). */
  readonly onAll: number;
  /** Left to buy anywhere (All and every store). */
  readonly toBuy: number;
  /** Bought, still on the list. */
  readonly checked: number;
  /** What the pantry covers ("Skipped N things you have at home"). */
  readonly skipped: number;
}

/** The line All shows when it has no rows of its own but the list is not empty (null: All has rows, or the list is
 * empty and says so itself). Bug hunt p4 (2026-12-03): every item skipped as one you have at home, none in a store, and
 * All still said "Everything is in a store. Tap a store above to see its list." */
export function allListNote(n: ListCounts): string | null {
  if (n.onAll > 0) return null;
  if (n.toBuy > 0) return StoreChoiceWords.allInStores;
  if (n.skipped > 0) return StoreChoiceWords.allAtHome;
  if (n.checked > 0) return StoreChoiceWords.allChecked;
  return null;
}

/** All first, then every store in the person's order, each with what is left to buy there. */
export function storeChoices(stores: readonly string[], allCount: number, countOf: (store: string) => number): StoreChoice[] {
  return [
    { value: null, label: StoreChoiceWords.option(null, allCount), count: allCount },
    ...stores.map((s) => {
      const n = countOf(s);
      return { value: s, label: StoreChoiceWords.option(s, n), count: n };
    }),
  ];
}

/** A store list's Sort choices (the store's own sort, StoreBook): Your usual path, A-Z, By aisle. */
export const STORE_SORT_CHOICES: readonly ControlChoice<StoreSort>[] = STORE_SORTS.map((s) => ({ value: s.wire, label: s.label }));
export const storeSortLabel = (s: StoreSort): string => STORE_SORTS.find((x) => x.wire === s)?.label ?? '';
