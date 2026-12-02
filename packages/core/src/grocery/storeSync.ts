// Todd (2026-12-01): "is there a reason stores aren't setup-able in web?" The store book (storeBook.ts) lived only on
// the phone, so the website could only guess stores from the list. Now a signed-in person's stores follow the account:
// users/{uid}/settings/stores, read and written by the phone (apps/mobile/src/services/storeSync.ts) and the website
// (coquina web/src/stores_sync.js, a copy of these rules). The phone keeps files/grocery-stores.json as its own copy.
//
// The doc: { v: 1, stores: { <key>: { name, order, sort, path, deleted, _ts: { name, order, sort, path, deleted } } },
// updatedAt }. <key> is the store's name as StoreBook.norm makes it ("azure standard"), so the same store set up on two
// devices is one entry. Each field is last-writer-wins on its own epoch-millis stamp (a field with no stamp counts as
// written at 0); an equal stamp goes to the value whose JSON text sorts higher, so every device reaches the same answer.
// A store is never removed from the doc: taking it away writes deleted: true (and drops its path), so the removal
// reaches devices that still have it. A rename is a removal plus a new store that keeps the old one's sort and path.
//
// Synced: the stores, their order, each store's list sort and its learned walking order (AislePath, as JSON text the
// website reads but never edits). Not synced: the scanner's own settings (scan to master list, continuous scan, beep,
// the custom beep), the names typed before, which store each item went to last time, and a trip not yet learned; those
// stay on the phone.
import { AislePath } from './aislePath';
import { StoreBook, storeSortFromWire, type StoreSort } from './storeBook';

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const STORE_SYNC_FIELDS = ['name', 'order', 'sort', 'path', 'deleted'] as const;
export type StoreSyncField = (typeof STORE_SYNC_FIELDS)[number];
type Stamps = Readonly<Record<StoreSyncField, number>>;
const ZERO: Stamps = { name: 0, order: 0, sort: 0, path: 0, deleted: 0 };

/** One store as the account has it. */
export interface StoreEntry {
  readonly name: string;
  /** Place in the person's list (smaller first; ties by key). */
  readonly order: number;
  readonly sort: StoreSort;
  /** The learned walking order as AislePath JSON text, or null when nothing is learned. */
  readonly path: string | null;
  readonly deleted: boolean;
  readonly ts: Stamps;
}
export type StoreEntries = ReadonlyMap<string, StoreEntry>;

const valueText = (e: StoreEntry, f: StoreSyncField): string => JSON.stringify(e[f]);
const byOrder = ([ka, a]: [string, StoreEntry], [kb, b]: [string, StoreEntry]): number =>
  a.order - b.order || (ka < kb ? -1 : ka > kb ? 1 : 0);

export const StoreSync = {
  /** A path this long is kept on the phone only (the doc stays well under Firestore's 1 MiB with 20 stores). */
  MAX_PATH_TEXT: 30_000,

  docPath: (uid: string): string => `users/${uid}/settings/stores`,

  key: (name: string): string => StoreBook.norm(name),

  /** Firestore refuses a map key like `__x__`, and an empty one. */
  syncable: (key: string): boolean => key !== '' && !/^__.*__$/.test(key),

  /** The doc's stores; anything malformed is skipped. A missing doc is an empty map. */
  fromDoc(d: unknown): Map<string, StoreEntry> {
    const out = new Map<string, StoreEntry>();
    if (!isMap(d) || !isMap(d['stores'])) return out;
    for (const [k, v] of Object.entries(d['stores'])) {
      if (!isMap(v) || typeof v['name'] !== 'string') continue;
      const name = StoreBook.clean(v['name']);
      if (name === null || StoreBook.norm(name) !== k) continue;
      const t = isMap(v['_ts']) ? v['_ts'] : {};
      const stamp = (f: StoreSyncField): number => {
        const x = t[f];
        return typeof x === 'number' && Number.isFinite(x) ? x : 0;
      };
      const o = v['order'];
      out.set(k, {
        name,
        order: typeof o === 'number' && Number.isFinite(o) ? o : 0,
        sort: storeSortFromWire(v['sort']),
        path: typeof v['path'] === 'string' && v['path'] !== '' ? v['path'] : null,
        deleted: v['deleted'] === true,
        ts: { name: stamp('name'), order: stamp('order'), sort: stamp('sort'), path: stamp('path'), deleted: stamp('deleted') },
      });
    }
    return out;
  },

  /** One store as the doc holds it. */
  entryDoc: (e: StoreEntry): Record<string, unknown> => ({
    name: e.name,
    order: e.order,
    sort: e.sort,
    path: e.path,
    deleted: e.deleted,
    _ts: { name: e.ts.name, order: e.ts.order, sort: e.ts.sort, path: e.ts.path, deleted: e.ts.deleted },
  }),

  /** A path as the doc holds it: null when nothing is learned, undefined when too long to sync. */
  pathText(p: AislePath): string | null | undefined {
    if (!p.learned) return null;
    const t = JSON.stringify(p.toJson());
    return t.length > StoreSync.MAX_PATH_TEXT ? undefined : t;
  },

  /**
   * base (the account's stores as last merged on this device; null before the first sync) with what changed on this
   * device since, stamped at `now`. On the first sync every store here counts as just set up (so the account gets it,
   * even one removed elsewhere before); its place, and a default sort or an empty path, go in unstamped, so where the
   * account already has the store, the account's win.
   *
   * `inferred`: keys of stores that joined only because an item on the list names them (StoreBook.withNames, e.g. the
   * list synced before the store doc after a rename elsewhere). They go in unstamped, so they never undo a removal or
   * a rename made on another device.
   */
  stamp(base: StoreEntries | null, book: StoreBook, now: number, inferred: ReadonlySet<string> = new Set()): Map<string, StoreEntry> {
    const out = new Map<string, StoreEntry>(base ?? []);
    const keys = book.stores.map(StoreBook.norm);
    const baseLive = [...out].filter(([, e]) => !e.deleted).sort(byOrder).map(([k]) => k);
    const here = new Set(keys);
    const known = new Set(baseLive);
    // Moved on this device (or a store renamed in its place): every store's place is written again, so the whole
    // order travels together. A store just added at the end moves nothing.
    const firstNew = keys.findIndex((k) => !known.has(k));
    const reordered =
      JSON.stringify(keys.filter((k) => known.has(k))) !== JSON.stringify(baseLive.filter((k) => here.has(k))) ||
      (firstNew >= 0 && keys.slice(firstNew).some((k) => known.has(k)));
    let next = Math.max(-1, ...[...out.values()].filter((e) => !e.deleted).map((e) => e.order));

    book.stores.forEach((name, i) => {
      const k = keys[i]!;
      const b = out.get(k);
      const sort = book.sortOf(name);
      const path = StoreSync.pathText(book.pathOf(name));
      if (b === undefined) {
        const quiet = inferred.has(k);
        out.set(k, {
          name,
          order: reordered ? i : ++next,
          sort,
          path: path ?? null,
          deleted: false,
          // The default sort and an empty path go in unstamped, so they never beat what another device set.
          ts: quiet ? ZERO : { name: now, deleted: now, order: reordered ? now : 0, sort: sort !== 'path' ? now : 0, path: path != null ? now : 0 },
        });
        return;
      }
      if (inferred.has(k)) return;
      const e = { ...b };
      const ts = { ...b.ts };
      const set = <F extends StoreSyncField>(f: F, v: StoreEntry[F]): void => {
        if (JSON.stringify(e[f]) === JSON.stringify(v)) return;
        (e as Record<StoreSyncField, unknown>)[f] = v;
        ts[f] = now;
      };
      const readded = b.deleted;
      set('deleted', false);
      set('name', name);
      set('sort', sort);
      if (path !== undefined) set('path', path);
      if (reordered) set('order', i);
      else if (readded) set('order', ++next);
      out.set(k, { ...e, ts });
    });

    for (const [k, b] of [...out]) {
      if (b.deleted || here.has(k)) continue;
      out.set(k, { ...b, deleted: true, path: null, ts: { ...b.ts, deleted: now, path: now } });
    }
    return out;
  },

  /** Last-writer-wins per field, store by store. Same answer whichever side is a or b. */
  merge(a: StoreEntries, b: StoreEntries): Map<string, StoreEntry> {
    const out = new Map<string, StoreEntry>();
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(k);
      const y = b.get(k);
      if (x === undefined || y === undefined) {
        out.set(k, (x ?? y)!);
        continue;
      }
      const e: Record<string, unknown> = {};
      const ts: Record<string, number> = {};
      for (const f of STORE_SYNC_FIELDS) {
        const takeY = y.ts[f] !== x.ts[f] ? y.ts[f] > x.ts[f] : valueText(y, f) > valueText(x, f);
        const src = takeY ? y : x;
        e[f] = src[f];
        ts[f] = src.ts[f];
      }
      out.set(k, { ...(e as Omit<StoreEntry, 'ts'>), ts: ts as Stamps });
    }
    return out;
  },

  /** The live stores in their order (at most StoreBook.MAX_STORES). */
  live(entries: StoreEntries): [string, StoreEntry][] {
    return [...entries].filter(([, e]) => !e.deleted).sort(byOrder).slice(0, StoreBook.MAX_STORES);
  },

  /** book with the account's stores: names, order, sorts and paths from entries; what goes to which store last time
   * and a trip in progress are kept for the stores still here. A path too long to sync stays as this phone has it. */
  toBook(entries: StoreEntries, book: StoreBook): StoreBook {
    // A store called "All" (made before the book refused that name) stays in the account but not in the List.
    const live = StoreSync.live(entries).filter(([, e]) => !StoreBook.isAllName(e.name));
    const names = new Map(live.map(([k, e]) => [k, e.name]));
    const paths = new Map<string, AislePath>();
    const sorts = new Map<string, StoreSort>();
    for (const [k, e] of live) {
      const mine = book.paths.get(k);
      if (mine !== undefined && StoreSync.pathText(mine) === undefined) paths.set(k, mine);
      else if (e.path !== null) {
        try {
          const p = AislePath.fromJson(JSON.parse(e.path));
          if (p.learned) paths.set(k, p);
        } catch {
          // unreadable: nothing learned
        }
      }
      if (e.sort !== 'path') sorts.set(k, e.sort);
    }
    const lastStore = new Map<string, string>();
    for (const [item, s] of book.lastStore) {
      const n = names.get(StoreBook.norm(s));
      if (n !== undefined) lastStore.set(item, n);
    }
    return new StoreBook({
      stores: live.map(([, e]) => e.name),
      lastStore,
      paths,
      sorts,
      pending: new Map([...book.pending].filter(([k]) => names.has(k))),
    });
  },

  /** The keys whose entry in merged differs from the account's (what to write). */
  changed(cloud: StoreEntries, merged: StoreEntries): string[] {
    const text = (e: StoreEntry | undefined): string => (e === undefined ? '' : JSON.stringify(StoreSync.entryDoc(e)));
    return [...merged.keys()].filter((k) => StoreSync.syncable(k) && text(cloud.get(k)) !== text(merged.get(k)));
  },

  /** Do two books show the same stores, order, sorts and paths? */
  sameStores(a: StoreBook, b: StoreBook): boolean {
    const view = (x: StoreBook): string =>
      JSON.stringify(x.stores.map((s) => [s, x.sortOf(s), x.pathOf(s).learned ? JSON.stringify(x.pathOf(s).toJson()) : null]));
    return a === b || view(a) === view(b);
  },
};
