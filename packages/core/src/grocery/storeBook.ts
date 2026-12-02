// Port of coquina_flutter lib/domain/grocery/store_book.dart (Flutter-only; Todd's change 1.0.8: "let people add stores
// and put items in those carts... Everything goes to a master list and then you push to a store"). The person's own
// stores, in their order, with what was pushed where last time (to suggest it again) and each store's learned walking
// order (AislePath).
//
// A store is known by its name (case and spaces ignored). Items carry that name (GroceryItem.store), so a list synced to
// another phone brings its stores with it: a name the book doesn't know yet is added by withNames.
import { AISLES, type GroceryItem } from '../model/models';
import { AislePath, CheckOff, compareLower } from './aislePath';

const AISLE_ORDER = AISLES.map(([c]) => c);
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** How a store's list is ordered. */
export type StoreSort = 'path' | 'az' | 'aisle';
export const STORE_SORTS: readonly { readonly wire: StoreSort; readonly label: string }[] = [
  { wire: 'path', label: 'Your usual path' },
  { wire: 'az', label: 'A-Z' },
  { wire: 'aisle', label: 'By aisle' },
];
export const storeSortFromWire = (w: unknown): StoreSort => (w === 'path' || w === 'az' || w === 'aisle' ? w : 'path');

/** A store chain the app can do more with: search links, a cart API for Kroger (behind a flag), and step-through
 * shopping on the retailer's own site for Meijer, Walmart and Azure Standard. */
export type StoreChain = 'kroger' | 'meijer' | 'walmart' | 'azure' | 'other';
export const STORE_CHAIN_LABELS: Readonly<Record<StoreChain, string>> = { kroger: 'Kroger', meijer: 'Meijer', walmart: 'Walmart', azure: 'Azure Standard', other: '' };

/** Stores offered when someone sets up their stores (never added for them). Azure Standard (Todd 2026-12-01: "show Azure
 * Standard as one of the default stores to add") ships nationally to drop points, so it is offered everywhere. */
export const SUGGESTED_STORES: readonly string[] = ['Kroger', 'Meijer', 'Walmart', 'Azure Standard'];
export function storeChainOf(storeName: string): StoreChain {
  const n = StoreBook.norm(storeName);
  if (n.includes('kroger')) return 'kroger';
  if (n.includes('meijer')) return 'meijer';
  if (n.includes('walmart')) return 'walmart';
  if (n.includes('azure standard') || n.includes('azurestandard')) return 'azure';
  return 'other';
}

interface Parts {
  readonly stores: readonly string[];
  readonly lastStore: ReadonlyMap<string, string>;
  readonly paths: ReadonlyMap<string, AislePath>;
  readonly sorts: ReadonlyMap<string, StoreSort>;
  readonly pending: ReadonlyMap<string, readonly CheckOff[]>;
}

export class StoreBook implements Parts {
  static readonly MAX_NAME = 40;
  static readonly MAX_STORES = 20;
  static readonly EMPTY = new StoreBook();

  /** Names, in the person's order. */
  readonly stores: readonly string[];
  /** Item merge key -> the store it was last pushed to. */
  readonly lastStore: ReadonlyMap<string, string>;
  /** Normalized store name -> learned path. */
  readonly paths: ReadonlyMap<string, AislePath>;
  readonly sorts: ReadonlyMap<string, StoreSort>;
  /** Check-offs of a trip not yet learned (normalized store name -> events). */
  readonly pending: ReadonlyMap<string, readonly CheckOff[]>;

  constructor(f: Partial<Parts> = {}) {
    this.stores = f.stores ?? [];
    this.lastStore = f.lastStore ?? new Map();
    this.paths = f.paths ?? new Map();
    this.sorts = f.sorts ?? new Map();
    this.pending = f.pending ?? new Map();
  }

  static norm(name: string): string {
    return name.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /** A clean store name, or null when it is empty or too long. */
  static clean(name: string): string | null {
    const t = name.trim().replace(/\s+/g, ' ');
    if (t.length === 0 || t.length > StoreBook.MAX_NAME) return null;
    return t;
  }

  find(name: string | null | undefined): string | null {
    if (name == null) return null;
    const n = StoreBook.norm(name);
    return this.stores.find((s) => StoreBook.norm(s) === n) ?? null;
  }

  private copy(f: Partial<Parts>): StoreBook {
    return new StoreBook({
      stores: f.stores ?? this.stores,
      lastStore: f.lastStore ?? this.lastStore,
      paths: f.paths ?? this.paths,
      sorts: f.sorts ?? this.sorts,
      pending: f.pending ?? this.pending,
    });
  }

  /** True for a name that is the whole list's ("All", any case): never a store, or All would show twice and picking
   * one would look like picking the other. */
  static isAllName(name: string): boolean {
    return StoreBook.norm(name) === 'all';
  }

  /** True when the book holds as many stores as it keeps. */
  get full(): boolean {
    return this.stores.length >= StoreBook.MAX_STORES;
  }

  /** Adds name (at the end); unchanged when it is already there, empty, too long, "All", or there are too many. */
  add(name: string): StoreBook {
    const c = StoreBook.clean(name);
    if (c === null || StoreBook.isAllName(c) || this.find(c) !== null || this.full) return this;
    return this.copy({ stores: [...this.stores, c] });
  }

  /** Adds every store named on the list that the book doesn't know (another phone pushed to it). */
  withNames(names: Iterable<string | null | undefined>): StoreBook {
    let b: StoreBook = this;
    for (const n of names) if (n != null) b = b.add(n);
    return b;
  }

  rename(from: string, to: string): StoreBook {
    const old = this.find(from);
    const c = StoreBook.clean(to);
    if (old === null || c === null || StoreBook.isAllName(c)) return this;
    const clash = this.find(c);
    if (clash !== null && clash !== old) return this;
    const o = StoreBook.norm(old);
    const n = StoreBook.norm(c);
    const rekey = <V>(m: ReadonlyMap<string, V>): Map<string, V> => new Map([...m].map(([k, v]) => [k === o ? n : k, v]));
    return this.copy({
      stores: this.stores.map((s) => (s === old ? c : s)),
      lastStore: new Map([...this.lastStore].map(([k, v]) => [k, v === old ? c : v])),
      paths: rekey(this.paths),
      sorts: rekey(this.sorts),
      pending: rekey(this.pending),
    });
  }

  /** Moves name by `by` places (negative = earlier). */
  move(name: string, by: number): StoreBook {
    const s = this.find(name);
    if (s === null) return this;
    const l = [...this.stores];
    const i = l.indexOf(s);
    const j = Math.min(Math.max(i + by, 0), l.length - 1);
    l.splice(i, 1);
    l.splice(j, 0, s);
    return this.copy({ stores: l });
  }

  /** Takes name away (its items go back to the master list: the caller clears their store). */
  remove(name: string): StoreBook {
    const s = this.find(name);
    if (s === null) return this;
    const n = StoreBook.norm(s);
    const without = <V>(m: ReadonlyMap<string, V>): Map<string, V> => {
      const out = new Map(m);
      out.delete(n);
      return out;
    };
    return this.copy({
      stores: this.stores.filter((x) => x !== s),
      lastStore: new Map([...this.lastStore].filter(([, v]) => v !== s)),
      paths: without(this.paths),
      sorts: without(this.sorts),
      pending: without(this.pending),
    });
  }

  /** Remembers where these items went, so next time that store is suggested first. */
  pushed(items: Iterable<GroceryItem>, store: string): StoreBook {
    const s = this.find(store);
    if (s === null) return this;
    const last = new Map(this.lastStore);
    for (const g of items) last.set(g.key, s);
    return this.copy({ lastStore: last });
  }

  /** The store to suggest for item: where this item went last time, if that store still exists. */
  suggest(item: GroceryItem): string | null {
    return this.find(this.lastStore.get(item.key));
  }

  pathOf(store: string): AislePath {
    return this.paths.get(StoreBook.norm(store)) ?? AislePath.EMPTY;
  }

  sortOf(store: string): StoreSort {
    return this.sorts.get(StoreBook.norm(store)) ?? 'path';
  }

  sortBy(store: string, sort: StoreSort): StoreBook {
    return this.copy({ sorts: new Map([...this.sorts, [StoreBook.norm(store), sort]]) });
  }

  /** One check-off in store's list at `at`: trips that ended (a gap over AislePath.TRIP_GAP) are learned now. */
  checkedOff(store: string, item: GroceryItem, at: number): StoreBook {
    const n = StoreBook.norm(store);
    return this.settleOne(n, [...(this.pending.get(n) ?? []), new CheckOff(item.key, item.category, at)], at);
  }

  /** Learns every finished trip (also called when the list is opened, so an old trip doesn't wait forever). */
  settle(now: number): StoreBook {
    let b: StoreBook = this;
    for (const n of [...this.pending.keys()]) b = b.settleOne(n, this.pending.get(n)!, now);
    return b;
  }

  private settleOne(n: string, events: readonly CheckOff[], now: number): StoreBook {
    const trips = AislePath.tripsOf(events);
    let path = this.paths.get(n) ?? AislePath.EMPTY;
    const open: CheckOff[] = [];
    for (let i = 0; i < trips.length; i++) {
      const trip = trips[i]!;
      const last = i === trips.length - 1;
      if (last && now - trip[trip.length - 1]!.at <= AislePath.TRIP_GAP_MS) open.push(...trip);
      else path = path.learnTrip(trip);
    }
    const pending = new Map(this.pending);
    pending.set(n, open);
    for (const [k, v] of [...pending]) if (v.length === 0) pending.delete(k);
    return this.copy({ paths: new Map([...this.paths, [n, path]]), pending });
  }

  /** A drag in store's list. */
  placed(store: string, item: GroceryItem, before: string | null, after: string | null, shown: readonly GroceryItem[]): StoreBook {
    const n = StoreBook.norm(store);
    return this.copy({ paths: new Map([...this.paths, [n, this.pathOf(store).placed(item.key, item.category, before, after, shown)]]) });
  }

  /** items in store's order. JS sorts are stable, so equal names keep list order (Dart's sort promises nothing). */
  ordered(store: string, items: readonly GroceryItem[]): GroceryItem[] {
    switch (this.sortOf(store)) {
      case 'path':
        return this.pathOf(store).order(items);
      case 'az':
        return [...items].sort((a, b) => compareLower(a.name, b.name));
      case 'aisle':
        return [...items].sort((a, b) => AISLE_ORDER.indexOf(a.category) - AISLE_ORDER.indexOf(b.category) || compareLower(a.name, b.name));
    }
  }

  toJson(): Record<string, unknown> {
    return {
      v: 1,
      stores: [...this.stores],
      lastStore: Object.fromEntries(this.lastStore),
      paths: Object.fromEntries([...this.paths].map(([k, v]) => [k, v.toJson()])),
      sorts: Object.fromEntries(this.sorts),
      pending: Object.fromEntries([...this.pending].map(([k, v]) => [k, v.map((c) => c.toJson())])),
    };
  }

  static fromJson(j: unknown): StoreBook {
    if (!isMap(j)) return StoreBook.EMPTY;
    let b = StoreBook.EMPTY;
    const s = j['stores'];
    if (Array.isArray(s)) b = b.withNames(s.filter((x): x is string => typeof x === 'string'));
    const entries = (m: unknown): [string, unknown][] => (isMap(m) ? Object.entries(m) : []);
    return b.copy({
      lastStore: new Map(entries(j['lastStore']).filter((e): e is [string, string] => typeof e[1] === 'string')),
      paths: new Map(entries(j['paths']).map(([k, v]) => [k, AislePath.fromJson(v)])),
      sorts: new Map(entries(j['sorts']).map(([k, v]) => [k, storeSortFromWire(v)])),
      pending: new Map(
        entries(j['pending'])
          .filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
          .map(([k, v]) => [k, v.map((c) => CheckOff.fromJson(c)).filter((c): c is CheckOff => c !== null)]),
      ),
    });
  }
}
