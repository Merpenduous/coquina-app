// Step-through shopping (Todd 2026-11-30): on a Meijer or Walmart store's list, the app opens the retailer's own public
// search page for one item at a time; the person adds it to their cart on the retailer's page themselves and taps Next.
//
// The line this must not cross: both retailers' terms ban bots, scraping and unofficial endpoints. So this only ever
// builds ordinary public search links, the same a person gets by typing in the site's search box. Nothing reads the
// page, nothing is injected, nothing is clicked for the person, and the retailer sign-in happens on the retailer's page.
// Coquina can't see prices or the cart here, so nothing below claims to know what was added.
import { javaUrlEncode, kotlinTrim } from '../kotlin/strings';
import type { GroceryItem } from '../model/models';
import { MeijerSearch } from './meijerSearch';
import type { StoreChain } from './storeBook';

/** Walmart's public search page. `https://www.walmart.com/search?q=roma%20tomatoes` is the site's own results page. */
export const WalmartSearch = {
  SEARCH_URL: 'https://www.walmart.com/search?q=',
  url: (query: string): string => WalmartSearch.SEARCH_URL + javaUrlEncode(kotlinTrim(query)).replace(/\+/g, '%20'),
  /** The same plain product words Meijer and Kroger get ("2 lb ripe Roma tomatoes, diced" -> "roma tomatoes"). */
  urlForItem: (item: GroceryItem): string => WalmartSearch.url(MeijerSearch.query(item)),
};

/** The chains step-through shopping works with. */
export type StepShopChain = Extract<StoreChain, 'meijer' | 'walmart'>;

export const STEP_SHOP_SITES: Readonly<Record<StepShopChain, { readonly name: string; readonly site: string }>> = {
  meijer: { name: 'Meijer', site: 'meijer.com' },
  walmart: { name: 'Walmart', site: 'walmart.com' },
};

export const isStepShopChain = (c: StoreChain): c is StepShopChain => c === 'meijer' || c === 'walmart';

/** One item's stop: what to show, and the public search page to open. */
export interface StepShopStop {
  readonly item: GroceryItem;
  readonly query: string;
  readonly url: string;
}

export function stepShopUrl(chain: StepShopChain, item: GroceryItem): string {
  return chain === 'meijer' ? MeijerSearch.urlForItem(item) : WalmartSearch.urlForItem(item);
}

export function stepShopStops(chain: StepShopChain, items: readonly GroceryItem[]): StepShopStop[] {
  return items.map((item) => ({ item, query: MeijerSearch.query(item), url: stepShopUrl(chain, item) }));
}

/** Where a trip through the list stands. `added` is what the person said they added (Coquina can't check). */
export interface StepShopTrip {
  readonly index: number;
  readonly added: ReadonlySet<string>;
  readonly done: boolean;
}

export const StepShop = {
  start: (): StepShopTrip => ({ index: 0, added: new Set(), done: false }),

  /** "Added, next": remembers this item as added and moves on (to the end screen after the last). */
  added(trip: StepShopTrip, stops: readonly StepShopStop[]): StepShopTrip {
    const stop = stops[trip.index];
    if (trip.done || stop === undefined) return trip;
    const added = new Set(trip.added);
    added.add(stop.item.id);
    return StepShop.next({ ...trip, added }, stops);
  },

  /** "Skip": moves on without counting this item as added (and forgets it if it was counted before). */
  skip(trip: StepShopTrip, stops: readonly StepShopStop[]): StepShopTrip {
    const stop = stops[trip.index];
    if (trip.done || stop === undefined) return trip;
    const added = new Set(trip.added);
    added.delete(stop.item.id);
    return StepShop.next({ ...trip, added }, stops);
  },

  next(trip: StepShopTrip, stops: readonly StepShopStop[]): StepShopTrip {
    if (trip.index + 1 >= stops.length) return { ...trip, index: Math.max(stops.length - 1, 0), done: true };
    return { ...trip, index: trip.index + 1 };
  },

  /** Back one item, or from the end screen back to the last item. */
  back(trip: StepShopTrip): StepShopTrip {
    if (trip.done) return { ...trip, done: false };
    return { ...trip, index: Math.max(trip.index - 1, 0) };
  },

  /** The items the person said they added, in list order. */
  addedItems: (trip: StepShopTrip, stops: readonly StepShopStop[]): GroceryItem[] =>
    stops.filter((s) => trip.added.has(s.item.id)).map((s) => s.item),
};
