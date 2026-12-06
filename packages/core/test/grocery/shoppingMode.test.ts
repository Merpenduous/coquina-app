// Shopping mode (Todd 2026-12-03): the popup rules (who and what makes one, stacking, the person's own adds from this
// device or another, Me vs the family's list), the auto-end, who added a line (addedBy) and the sync fallback while the
// server doesn't take that field yet.
import { describe, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { GroceryRepository } from '../../src/data/repositories';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import {
  AddPopup,
  addedByLine,
  AddWatch,
  firstName,
  itemsText,
  Shopping,
  SHOPPING_AWAY_MS,
  SHOPPING_MAX_MS,
  SHOPPING_SETTLE_MS,
  ShoppingWords,
  type ListAdd,
  type ShoppingState,
  type WatchedLine,
} from '../../src/grocery/shoppingMode';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { groceryItem, groceryItemFromJson, groceryItemToJson } from '../../src/model/models';
import { FamilyNotifyDevices, type DeviceDocs, type PushTokens } from '../../src/notify/familyNotify';
import { SettingsStore } from '../../src/settings/settingsStore';
import { addedByFallback, withoutAddedBy } from '../../src/sync/addedByFallback';
import { kx } from '../../src/kotlin/jsonElement';
import { StampedDocs } from '../../src/sync/fieldMerge';
import { nodeSql } from '../data/nodeSql';
import { Denied, FakeSyncRemote } from '../sync/fakeSyncRemote';

const MIN = 60 * 1000;
const line = (id: string, name: string, f: Partial<WatchedLine> = {}): WatchedLine => ({ id, name, checked: false, store: null, addedBy: null, ...f });
const shopping = { me: 'me', shared: true, shopping: true };

describe('auto-end', () => {
  test('ends after 2 hours, however much it is used', () => {
    const s = Shopping.start(1000);
    expect(Shopping.endsWhy(s, 1000 + SHOPPING_MAX_MS - 1)).toBeNull();
    expect(Shopping.endsWhy(s, 1000 + SHOPPING_MAX_MS)).toBe('max');
    expect(SHOPPING_MAX_MS).toBe(2 * 60 * MIN);
  });

  test('ends once the List has been out of sight for 30 minutes; coming back in time keeps it on', () => {
    let s: ShoppingState | null = Shopping.start(0);
    s = Shopping.away(s, 10 * MIN);
    expect(Shopping.endsWhy(s, 10 * MIN + SHOPPING_AWAY_MS - 1)).toBeNull();
    expect(Shopping.endsWhy(s, 10 * MIN + SHOPPING_AWAY_MS)).toBe('away');
    // Away again later counts from the first time it went (not re-stamped while away).
    expect(Shopping.away(s, 20 * MIN)!.awaySince).toBe(10 * MIN);
    s = Shopping.back(s);
    expect(s!.awaySince).toBeNull();
    expect(Shopping.endsWhy(s, 60 * MIN)).toBeNull();
    expect(SHOPPING_AWAY_MS).toBe(30 * MIN);
  });

  test('off stays off', () => {
    expect(Shopping.away(null, 5)).toBeNull();
    expect(Shopping.back(null)).toBeNull();
    expect(Shopping.endsWhy(null, 5)).toBeNull();
    expect(Shopping.msLeft(null, 5)).toBeNull();
    expect(Shopping.until(null, 5)).toBeNull();
  });

  test('time left and shoppingUntil follow the nearer end', () => {
    const s = Shopping.start(0);
    expect(Shopping.msLeft(s, 0)).toBe(SHOPPING_MAX_MS);
    // In sight: told the server half an hour on (the heartbeat moves it), never past the two hours.
    expect(Shopping.until(s, 0)).toBe(SHOPPING_AWAY_MS);
    expect(Shopping.until(s, 100 * MIN)).toBe(SHOPPING_MAX_MS);
    const away = Shopping.away(s, 10 * MIN);
    expect(Shopping.msLeft(away, 15 * MIN)).toBe(25 * MIN);
    expect(Shopping.until(away, 15 * MIN)).toBe(40 * MIN);
    expect(Shopping.until(away, 40 * MIN)).toBeNull();
    expect(Shopping.endedText('max')).toBe(ShoppingWords.endedMax);
    expect(Shopping.endedText('away')).toBe(ShoppingWords.endedAway);
  });
});

describe('who and what pops up', () => {
  test('the first look only learns what is there', () => {
    const w = new AddWatch();
    expect(w.see([line('a', 'Milk', { addedBy: 'sarah' })], shopping)).toEqual([]);
  });

  test("another member's new line pops, with its store; lines already there don't", () => {
    const w = new AddWatch();
    w.see([line('a', 'Milk')], shopping);
    const adds = w.see([line('a', 'Milk'), line('b', 'Eggs', { addedBy: 'sarah', store: 'Kroger' })], shopping);
    expect(adds).toEqual([{ id: 'b', name: 'Eggs', store: 'Kroger', by: 'sarah' }]);
    // Seen once: not again.
    expect(w.see([line('a', 'Milk'), line('b', 'Eggs', { addedBy: 'sarah' })], shopping)).toEqual([]);
  });

  test("never the person's own adds: this device, or another of theirs (same uid)", () => {
    const w = new AddWatch();
    w.see([], shopping);
    expect(w.see([line('mine', 'Bread', { addedBy: 'me' })], shopping)).toEqual([]);
  });

  test("the website's own new lines (mine) never pop, even when they come back without addedBy", () => {
    const w = new AddWatch();
    w.see([], shopping);
    expect(w.see([line('web1', 'Bread')], { ...shopping, mine: new Set(['web1']) })).toEqual([]);
  });

  test('a line without addedBy (older app, or before the server takes it) pops with no name', () => {
    const w = new AddWatch();
    w.see([], shopping);
    const adds = w.see([line('x', 'Butter')], shopping);
    expect(adds).toEqual([{ id: 'x', name: 'Butter', store: null, by: null }]);
    expect(AddPopup.text(adds, () => 'Sarah Smith')).toBe('Someone added Butter');
  });

  test('checked lines and removals pop nothing', () => {
    const w = new AddWatch();
    w.see([line('a', 'Milk'), line('b', 'Eggs')], shopping);
    expect(w.see([line('a', 'Milk', { checked: true }), line('c', 'Done', { checked: true, addedBy: 'sarah' })], shopping)).toEqual([]);
  });

  test('on Me (the person\'s own list) nothing pops, and those lines never pop later either', () => {
    const w = new AddWatch();
    const me = { ...shopping, shared: false };
    w.see([], me);
    expect(w.see([line('a', 'Milk', { addedBy: 'sarah' })], me)).toEqual([]);
    expect(w.see([line('a', 'Milk', { addedBy: 'sarah' })], shopping)).toEqual([]);
  });

  test('not shopping: nothing pops, and what came meanwhile is learned', () => {
    const w = new AddWatch();
    const off = { ...shopping, shopping: false };
    w.see([], off);
    expect(w.see([line('a', 'Milk', { addedBy: 'sarah' })], off)).toEqual([]);
    expect(w.see([line('a', 'Milk', { addedBy: 'sarah' }), line('b', 'Eggs', { addedBy: 'tom' })], shopping)).toEqual([
      { id: 'b', name: 'Eggs', store: null, by: 'tom' },
    ]);
  });

  test('after the place changes, the list filling in from the server is learned, not popped', () => {
    const w = new AddWatch();
    w.see([line('a', 'Milk')], shopping, 0);
    w.reset(1000 + SHOPPING_SETTLE_MS);
    w.see([], shopping, 1000);
    expect(w.see([line('f1', 'Eggs', { addedBy: 'sarah' })], shopping, 2000)).toEqual([]);
    expect(w.see([line('f1', 'Eggs', { addedBy: 'sarah' }), line('f2', 'Jam', { addedBy: 'sarah' })], shopping, 1000 + SHOPPING_SETTLE_MS)).toHaveLength(1);
  });

  test('reset (shopping started, place changed) learns again first', () => {
    const w = new AddWatch();
    w.see([], shopping);
    w.reset();
    expect(w.see([line('a', 'Milk', { addedBy: 'sarah' })], shopping)).toEqual([]);
  });
});

describe('the popup', () => {
  const names: Record<string, string> = { sarah: 'Sarah Jane Smith', tom: 'Tom', blank: '  ' };
  const nameOf = (uid: string): string | null => names[uid] ?? null;
  const add = (id: string, name: string, by: string | null, store: string | null = null): ListAdd => ({ id, name, store, by });

  test('one line: first name, the line, and its store when it has one', () => {
    expect(AddPopup.text([add('1', 'eggs', 'sarah', 'Kroger')], nameOf)).toBe('Sarah added eggs · Kroger');
    expect(AddPopup.text([add('1', 'eggs', 'sarah')], nameOf)).toBe('Sarah added eggs');
    expect(AddPopup.parts([add('1', 'eggs', 'sarah', 'Kroger')], nameOf)).toEqual({ line: 'Sarah added eggs', store: 'Kroger' });
  });

  test('adds while it is open stack into one', () => {
    let p = AddPopup.stack(null, [add('1', 'eggs', 'sarah')]);
    p = AddPopup.stack(p, [add('2', 'milk', 'sarah'), add('1', 'eggs', 'sarah')]);
    p = AddPopup.stack(p, [add('3', 'bread', 'sarah'), add('4', 'jam', 'sarah')]);
    expect(p.map((a) => a.id)).toEqual(['1', '2', '3', '4']);
    expect(AddPopup.text(p, nameOf)).toBe('Sarah added eggs, milk and 2 more');
    expect(AddPopup.text(p.slice(0, 2), nameOf)).toBe('Sarah added eggs and milk');
  });

  test('the store shows only when every line is for it', () => {
    expect(AddPopup.text([add('1', 'eggs', 'sarah', 'Kroger'), add('2', 'milk', 'sarah', 'Kroger')], nameOf)).toBe('Sarah added eggs and milk · Kroger');
    expect(AddPopup.text([add('1', 'eggs', 'sarah', 'Kroger'), add('2', 'milk', 'sarah', 'Aldi')], nameOf)).toBe('Sarah added eggs and milk');
    expect(AddPopup.text([add('1', 'eggs', 'sarah', 'Kroger'), add('2', 'milk', 'sarah')], nameOf)).toBe('Sarah added eggs and milk');
  });

  test('several people; an unknown or nameless member is Someone, dropped beside a name', () => {
    expect(AddPopup.text([add('1', 'eggs', 'sarah'), add('2', 'milk', 'tom')], nameOf)).toBe('Sarah and Tom added eggs and milk');
    expect(AddPopup.text([add('1', 'eggs', 'sarah'), add('2', 'milk', null)], nameOf)).toBe('Sarah added eggs and milk');
    expect(AddPopup.text([add('1', 'eggs', 'gone')], nameOf)).toBe('Someone added eggs');
    expect(AddPopup.text([add('1', 'eggs', 'blank')], nameOf)).toBe('Someone added eggs');
    expect(AddPopup.text([add('1', 'a', 'sarah'), add('2', 'b', 'tom'), add('3', 'c', 'x')], (u) => (u === 'x' ? 'Ann' : nameOf(u)))).toBe('Sarah, Tom and others added a, b and 1 more');
  });

  test('first names and item lists', () => {
    expect(firstName('Sarah Jane Smith')).toBe('Sarah');
    expect(firstName('  ')).toBeNull();
    expect(firstName(null)).toBeNull();
    expect(itemsText([])).toBe('something');
    expect(itemsText(['a', 'b', 'c'])).toBe('a, b and 1 more');
  });
});

describe('who added a line (addedBy)', () => {
  test('travels in the synced JSON only when known', () => {
    const plain = groceryItem('g1', 'milk', 'Milk');
    expect('addedBy' in plain).toBe(false);
    expect(groceryItemToJson(plain, true)).not.toHaveProperty('addedBy');
    const by = groceryItem('g1', 'milk', 'Milk', { addedBy: 'sarah' });
    expect(groceryItemToJson(by)).toMatchObject({ addedBy: 'sarah' });
    expect(groceryItemFromJson(groceryItemToJson(by)).addedBy).toBe('sarah');
    expect(groceryItemFromJson({ id: 'g', key: 'k', name: 'n', addedBy: 7 }).addedBy ?? null).toBeNull();
    expect(SyncMappers.groceryFields(by, 0).get('addedBy')).toEqual(kx.str('sarah'));
  });

  test("marked on lines new to a shared list, kept on lines already there and on others' lines", () => {
    const had = new Set(['old']);
    const items = [groceryItem('old', 'a', 'A'), groceryItem('new', 'b', 'B'), groceryItem('theirs', 'c', 'C', { addedBy: 'sarah' })];
    const out = GroceryRepository.markAdded(items, had, 'me');
    expect(out.map((g) => g.addedBy ?? null)).toEqual([null, 'me', 'sarah']);
    expect(GroceryRepository.markAdded(items, had, null)).toBe(items);
  });

  test('the repository marks new lines while the tables hold the family list, not the person\'s own', () => {
    const auth = new FakeAuthService();
    auth.setUser(authUser('me', null, 'Me', null));
    const c = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => 6000, auth });
    c.grocery.addItems([groceryItem('own', 'milk', 'Milk')]);
    expect(c.grocery.all()[0]!.addedBy ?? null).toBeNull();
    c.familyRoute.route('me', 'f1');
    c.grocery.addItems([groceryItem('fam', 'eggs', 'Eggs')]);
    expect(c.grocery.all().find((g) => g.id === 'fam')!.addedBy).toBe('me');
    // And it goes up with the line.
    const queued = c.db.syncOutbox.nextAfter(0, 100).filter((r) => r.docId === 'fam');
    expect(queued.some((r) => r.fieldsJson.includes('"addedBy":"me"'))).toBe(true);
  });
});

describe('until the server takes addedBy', () => {
  test('a refused grocery push goes again without it; anything else refused stays refused', async () => {
    const fake = new FakeSyncRemote();
    let refuse = true;
    const inner = { ...fake, push: async (...a: Parameters<FakeSyncRemote['push']>) => {
      if (refuse && a[2].fields.has('addedBy')) throw new Denied();
      return fake.push(...a);
    }, isPermissionDenied: (e: unknown) => e instanceof Denied, isTransient: () => false, isNonTransient: (e: unknown) => e instanceof Denied,
    fetch: (p: string) => fake.fetch(p), fetchFromServer: (p: string) => fake.fetchFromServer(p), listen: fake.listen.bind(fake) };
    const r = addedByFallback(inner);
    const doc = StampedDocs.stamped({ name: kx.str('Eggs'), addedBy: kx.str('me') }, 10);
    const merged = await r.push('families/f1/grocery', 'g1', doc);
    expect(merged.fields.has('addedBy')).toBe(false);
    expect(fake.doc('families/f1/grocery', 'g1')!.fields.get('name')).toEqual(kx.str('Eggs'));
    // Once the rules take it, it goes as it is.
    refuse = false;
    expect((await r.push('families/f1/grocery', 'g2', doc)).fields.get('addedBy')).toEqual(kx.str('me'));
    // Not a grocery doc, or nothing to drop: the refusal stands.
    refuse = true;
    await expect(r.push('families/f1/plan', 'p1', doc)).rejects.toBeInstanceOf(Denied);
    await expect(r.push('families/f1/grocery', 'g3', StampedDocs.stamped({ addedBy: kx.str('me') }, 1))).rejects.toBeInstanceOf(Denied);
    expect(withoutAddedBy(StampedDocs.stamped({ name: kx.str('x') }, 1))).toBeNull();
  });
});

describe('the push to a locked phone (shoppingUntil)', () => {
  class Push implements PushTokens {
    asked = 0;
    async askPermission(): Promise<boolean> {
      this.asked++;
      return true;
    }
    async token(): Promise<string | null> {
      return 'tok-1';
    }
    onTokenRefresh(): () => void {
      return () => {};
    }
    onForeground(): () => void {
      return () => {};
    }
  }
  class Docs implements DeviceDocs {
    readonly shop: [string, string, number | null][] = [];
    async put(): Promise<void> {}
    async remove(): Promise<void> {}
    async shopping(uid: string, id: string, until: number | null): Promise<void> {
      this.shop.push([uid, id, until]);
    }
  }

  test('writes this phone\'s shoppingUntil in a family only, and clears it', async () => {
    const push = new Push();
    const docs = new Docs();
    const user = new MutableStateFlow(authUser('me', null, 'Me', null));
    const family = new MutableStateFlow<string | null>(null);
    const d = new FamilyNotifyDevices(push, docs, user, SettingsStore.inMemory(), 'android', family);
    await d.setShopping(5000);
    expect(docs.shop).toEqual([]);
    family.value = 'f1';
    await d.setShopping(5000);
    await d.setShopping(null);
    const id = FamilyNotifyDevices.idOf('tok-1');
    expect(docs.shop).toEqual([['me', id, 5000], ['me', id, null]]);
    expect(push.asked).toBe(1);
  });

  test('a phone without the field (older DeviceDocs) or a refusal changes nothing', async () => {
    const docs: DeviceDocs = { put: async () => {}, remove: async () => {}, shopping: async () => {
      throw new Denied();
    } };
    const d = new FamilyNotifyDevices(new Push(), docs, new MutableStateFlow(authUser('me', null, 'Me', null)), SettingsStore.inMemory(), 'ios', new MutableStateFlow<string | null>('f1'));
    await expect(d.setShopping(1)).resolves.toBeUndefined();
    const old = new FamilyNotifyDevices(new Push(), { put: async () => {}, remove: async () => {} }, new MutableStateFlow(authUser('me', null, 'Me', null)), SettingsStore.inMemory(), 'ios', new MutableStateFlow<string | null>('f1'));
    await expect(old.setShopping(1)).resolves.toBeUndefined();
  });
});

describe('addedByLine (feedback 2026-12-06: who added a family list line)', () => {
  const names = new Map([['u-sarah', 'Sarah Jane Smith'], ['u-blank', '  ']]);
  const nameOf = (uid: string): string | null => names.get(uid) ?? null;
  const fam = { me: 'u-me', shared: true };

  test('names the member by first name, and says you for your own', () => {
    expect(addedByLine('u-sarah', fam, nameOf)).toBe('Added by Sarah');
    expect(addedByLine('u-me', fam, nameOf)).toBe('Added by you');
  });

  test('says nothing on your own list, without addedBy, or for someone not known', () => {
    expect(addedByLine('u-sarah', { me: 'u-me', shared: false }, nameOf)).toBeNull();
    expect(addedByLine(null, fam, nameOf)).toBeNull();
    expect(addedByLine(undefined, fam, nameOf)).toBeNull();
    expect(addedByLine('', fam, nameOf)).toBeNull();
    expect(addedByLine('u-gone', fam, nameOf)).toBeNull();
    expect(addedByLine('u-blank', fam, nameOf)).toBeNull();
  });
});
