// Todd (2026-12-01): "is there a reason stores aren't setup-able in web?" The store book follows the account
// (users/{uid}/settings/stores). Each test plays devices that sync through one cloud doc, the way the phone's
// services/storeSync.ts and the website's stores_sync.js do: stamp local changes, merge with the doc, write what differs.
import { describe, expect, test } from 'vitest';
import { memoryFiles } from '../../src/data/filePort';
import { AislePath, CheckOff } from '../../src/grocery/aislePath';
import { StoreBookFile } from '../../src/grocery/groceryList';
import { StoreBook } from '../../src/grocery/storeBook';
import { StoreSync, type StoreEntries, type StoreEntry } from '../../src/grocery/storeSync';
import { groceryItem } from '../../src/model/models';

const E = StoreBook.EMPTY;
const min = 60000;

interface Dev {
  book: StoreBook;
  base: StoreEntries | null;
}
const dev = (book: StoreBook = E): Dev => ({ book, base: null });

/** The doc as Firestore holds it, read back (so the format round-trips). */
const asDoc = (m: StoreEntries): unknown => JSON.parse(JSON.stringify({ v: 1, stores: Object.fromEntries([...m].map(([k, e]) => [k, StoreSync.entryDoc(e)])) }));

/** One sync of d against cloud at `now`; returns the cloud after its write. */
function sync(d: Dev, cloud: StoreEntries, now: number, inferred: ReadonlySet<string> = new Set()): StoreEntries {
  const local = StoreSync.stamp(d.base, d.book, now, inferred);
  const merged = StoreSync.merge(local, cloud);
  d.book = StoreSync.toBook(merged, d.book);
  d.base = merged;
  const out = new Map(cloud);
  for (const k of StoreSync.changed(cloud, merged)) out.set(k, merged.get(k)!);
  return StoreSync.fromDoc(asDoc(out));
}

/** A store set up on the website: as web/src/stores_sync.js writes it. */
const webStore = (name: string, order: number, at: number, extra: Partial<StoreEntry> = {}): [string, StoreEntry] => [
  StoreSync.key(name),
  { name, order, sort: 'path', path: null, deleted: false, ...extra, ts: { name: at, order: 0, sort: 0, path: 0, deleted: at, ...(extra.ts ?? {}) } },
];

const learned = (): AislePath =>
  AislePath.EMPTY.learnTrip([new CheckOff('milk', 'DAIRY_EGGS', 0), new CheckOff('bread', 'BAKERY', 5 * min), new CheckOff('apples', 'PRODUCE', 10 * min)]);
const withPath = (b: StoreBook, store: string): StoreBook => new StoreBook({ ...b, stores: b.stores, paths: new Map([...b.paths, [StoreBook.norm(store), learned()]]) });

describe('first sync', () => {
  test("phone only: the phone's stores, order, sorts and paths go up", () => {
    const a = dev(withPath(E.add('Kroger').add('Aldi').sortBy('Aldi', 'az'), 'Kroger'));
    const cloud = sync(a, new Map(), 1000);
    expect(StoreSync.live(cloud).map(([, e]) => e.name)).toEqual(['Kroger', 'Aldi']);
    expect(cloud.get('aldi')!.sort).toBe('az');
    expect(cloud.get('kroger')!.path).toBe(JSON.stringify(learned().toJson()));
    expect(a.book.stores).toEqual(['Kroger', 'Aldi']);
    expect(a.book.pathOf('Kroger').learned).toBe(true);
  });

  test('cloud only: a phone with no stores gets the account\'s', () => {
    const cloud = new Map([webStore('Meijer', 0, 500), webStore('Azure Standard', 1, 600, { sort: 'aisle', ts: { name: 600, order: 0, sort: 600, path: 0, deleted: 600 } })]);
    const b = dev();
    const after = sync(b, cloud, 1000);
    expect(b.book.stores).toEqual(['Meijer', 'Azure Standard']);
    expect(b.book.sortOf('Azure Standard')).toBe('aisle');
    expect(StoreSync.changed(cloud, after)).toEqual([]);
    expect(StoreSync.changed(cloud, b.base!)).toEqual([]); // nothing to write
  });

  test('both, overlapping: every store on either side is kept; the account wins order and sort of a shared one', () => {
    const cloud = new Map([webStore('kroger', 5, 500, { sort: 'aisle', ts: { name: 500, order: 500, sort: 500, path: 0, deleted: 500 } }), webStore('Meijer', 1, 500)]);
    const phone = dev(E.add('Kroger').add('Aldi'));
    const after = sync(phone, cloud, 1000);
    expect(new Set(phone.book.stores)).toEqual(new Set(['Kroger', 'Aldi', 'Meijer']));
    expect(phone.book.sortOf('Kroger')).toBe('aisle');
    expect(after.get('kroger')!.name).toBe('Kroger'); // the phone's spelling is newer
    expect(after.get('aldi')!.deleted).toBe(false);
    expect(StoreSync.live(after).length).toBe(3);
  });

  test('a store removed on the website before this phone ever synced comes back (never dropped on a first sync)', () => {
    const cloud = new Map([webStore('Walmart', 0, 500, { deleted: true, ts: { name: 400, order: 0, sort: 0, path: 0, deleted: 500 } })]);
    const phone = dev(E.add('Walmart'));
    const after = sync(phone, cloud, 1000);
    expect(phone.book.stores).toEqual(['Walmart']);
    expect(after.get('walmart')!.deleted).toBe(false);
  });

  test("a second phone's first sync keeps the path the first phone learned", () => {
    const a = dev(withPath(E.add('Kroger'), 'Kroger'));
    let cloud = sync(a, new Map(), 1000);
    const b = dev(E.add('Kroger'));
    cloud = sync(b, cloud, 2000);
    expect(b.book.pathOf('Kroger').learned).toBe(true);
    expect(cloud.get('kroger')!.path).not.toBeNull();
  });
});

describe('after the first sync', () => {
  const twoPhones = (): { a: Dev; b: Dev; cloud: StoreEntries } => {
    const a = dev(withPath(E.add('Kroger').add('Aldi').sortBy('Kroger', 'az'), 'Kroger'));
    let cloud = sync(a, new Map(), 1000);
    const b = dev();
    cloud = sync(b, cloud, 1100);
    return { a, b, cloud };
  };

  test('a rename reaches the other phone with its sort and path', () => {
    const { a, b, cloud: c0 } = twoPhones();
    a.book = a.book.rename('Kroger', 'Kroger Scottsville Rd');
    const c1 = sync(a, c0, 2000);
    expect(c1.get('kroger')!.deleted).toBe(true);
    expect(c1.get('kroger')!.path).toBeNull();
    sync(b, c1, 2100);
    expect(b.book.stores).toEqual(['Kroger Scottsville Rd', 'Aldi']);
    expect(b.book.sortOf('Kroger Scottsville Rd')).toBe('az');
    expect(b.book.pathOf('Kroger Scottsville Rd').learned).toBe(true);
  });

  test('a rename whose items arrive before the store doc: the name joins quietly and the account still wins', () => {
    const { a, b, cloud: c0 } = twoPhones();
    a.book = a.book.rename('Kroger', 'Kroger BG');
    const c1 = sync(a, c0, 2000);
    // b's list synced first: an item names "Kroger BG", so the book adds it (StoreBookFile.addFromList)
    b.book = b.book.withNames(['Kroger BG']);
    const c2 = sync(b, c1, 3000, new Set(['kroger bg']));
    expect(b.book.stores).toEqual(['Kroger BG', 'Aldi']);
    expect(b.book.sortOf('Kroger BG')).toBe('az');
    expect(b.book.pathOf('Kroger BG').learned).toBe(true);
    expect(c2.get('kroger bg')!.ts.name).toBe(2000);
  });

  test('a remove reaches the other phone, and an item still naming the store does not bring it back', () => {
    const { a, b, cloud: c0 } = twoPhones();
    a.book = a.book.remove('Aldi');
    const c1 = sync(a, c0, 2000);
    sync(b, c1, 2100);
    expect(b.book.stores).toEqual(['Kroger']);
    b.book = b.book.withNames(['Aldi']); // the list hasn't caught up yet
    const c2 = sync(b, c1, 2200, new Set(['aldi']));
    expect(b.book.stores).toEqual(['Kroger']);
    expect(c2.get('aldi')!.deleted).toBe(true);
  });

  test('a store removed and added again on purpose comes back, at the end', () => {
    const { a, cloud: c0 } = twoPhones();
    a.book = a.book.remove('Kroger');
    const c1 = sync(a, c0, 2000);
    a.book = a.book.add('Kroger');
    const c2 = sync(a, c1, 3000);
    expect(StoreSync.live(c2).map(([, e]) => e.name)).toEqual(['Aldi', 'Kroger']);
  });

  test('a move on one phone and a new store on the other: both kept, in the moved order', () => {
    const { a, b, cloud: c0 } = twoPhones();
    a.book = a.book.move('Aldi', -1);
    const c1 = sync(a, c0, 2000);
    b.book = b.book.add('Costco');
    const c2 = sync(b, c1, 2100);
    expect(b.book.stores).toEqual(['Aldi', 'Kroger', 'Costco']);
    sync(a, c2, 2200);
    expect(a.book.stores).toEqual(['Aldi', 'Kroger', 'Costco']);
  });

  test('a sort changed on the website and a path learned on the phone, same store: both kept', () => {
    const { a, cloud: c0 } = twoPhones();
    const web = new Map(c0);
    const k = web.get('aldi')!;
    web.set('aldi', { ...k, sort: 'aisle', ts: { ...k.ts, sort: 2000 } });
    a.book = withPath(a.book, 'Aldi');
    sync(a, web, 2100);
    expect(a.book.sortOf('Aldi')).toBe('aisle');
    expect(a.book.pathOf('Aldi').learned).toBe(true);
  });

  test('no change, no write', () => {
    const { a, cloud } = twoPhones();
    const local = StoreSync.stamp(a.base, a.book, 9999);
    expect(StoreSync.changed(cloud, StoreSync.merge(local, cloud))).toEqual([]);
  });
});

describe('the rules', () => {
  test('merge is the same whichever side goes first, ties included', () => {
    const x: StoreEntries = new Map([webStore('Kroger', 1, 100)]);
    const y: StoreEntries = new Map([webStore('kroger', 2, 100)]);
    expect(asDoc(StoreSync.merge(x, y))).toEqual(asDoc(StoreSync.merge(y, x)));
  });

  test('fromDoc skips what is malformed', () => {
    const m = StoreSync.fromDoc({
      stores: { kroger: { name: 'Kroger', order: 'x', sort: 'nope', _ts: { name: 'y' } }, wrong: { name: 'Meijer' }, aldi: 5, '': { name: '' } },
    });
    expect([...m.keys()]).toEqual(['kroger']);
    expect(m.get('kroger')).toMatchObject({ order: 0, sort: 'path', path: null, deleted: false, ts: { name: 0 } });
    expect(StoreSync.fromDoc(null).size).toBe(0);
    expect(StoreSync.syncable('__x__')).toBe(false);
  });

  test('the scanner settings and the typed names never go in the doc', () => {
    const doc = JSON.stringify(asDoc(StoreSync.stamp(null, E.add('Kroger'), 1)));
    for (const w of ['continuousScan', 'scanBeep', 'scansToMaster', 'history', 'lastStore', 'pending']) expect(doc).not.toContain(w);
  });

  test("what went to which store last time stays on the phone, renamed with the store", () => {
    const item = groceryItem('g1', 'milk', 'Milk');
    const b = E.add('Kroger').pushed([item], 'Kroger');
    const merged = new Map([webStore('KROGER', 0, 5)]);
    expect(StoreSync.toBook(merged, b).suggest(item)).toBe('KROGER');
  });
});

describe('StoreBookFile', () => {
  test('keeps the merged account copy with the book, per account', () => {
    const files = memoryFiles();
    const f = new StoreBookFile(files, '/f/grocery-stores.json');
    f.update((b) => b.add('Kroger'));
    f.setContinuousScan(true);
    const merged = StoreSync.merge(StoreSync.stamp(null, f.book.value, 10), new Map([webStore('Meijer', 3, 5)]));
    f.applySynced('u1', merged);
    const g = new StoreBookFile(files, '/f/grocery-stores.json');
    g.load();
    expect(g.book.value.stores).toEqual(['Kroger', 'Meijer']);
    expect(g.continuousScan.value).toBe(true);
    expect(asDoc(g.syncBase('u1')!)).toEqual(asDoc(merged));
    expect(g.syncBase('someone else')).toBeNull();
  });

  test('stores added from the list are remembered until the next sync', () => {
    const f = new StoreBookFile();
    f.update((b) => b.add('Kroger'));
    f.addFromList(['Kroger', 'Target', null]);
    expect([...f.takeInferred()]).toEqual(['target']);
    expect(f.takeInferred().size).toBe(0);
  });
});
