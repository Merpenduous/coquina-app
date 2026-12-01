// Family recipe box (2026-12-01): each member's titles-only list, the family box items, publishing only what changed,
// and pulling a copy.
import { expect, test } from 'vitest';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { family, familyMember, type Family } from '../../src/family/family';
import { BOX_PART_SIZE, FamilyBox, FamilyBoxLists, type BoxList, type FamilyBoxRemote, type FetchedFamilyRecipe } from '../../src/family/familyBox';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe, type Recipe } from '../../src/model/models';

const fam = (...uids: string[]): Family => family('f1', 'Clarks', uids.map((u) => familyMember(u, u.toUpperCase(), null)));

test('entryOf: title, tags, time and servings; a photo only when one can be sent', () => {
  const r = recipe('r1', '  Soup  ', { tags: ['easy', 'x'.repeat(60)], prepMinutes: 10, cookMinutes: 20, servings: 4, photo: '/data/files/a.jpg' });
  expect(FamilyBoxLists.entryOf(r)).toEqual({ i: 'r1', t: 'Soup', tg: ['easy', 'x'.repeat(40)], m: 30, s: 4, ph: false });
  expect(FamilyBoxLists.entryOf({ ...r, photoRef: 'users/a/recipes/r1/' + 'a'.repeat(32) + '.jpg' }).ph).toBe(true);
  expect(FamilyBoxLists.entryOf({ ...r, photo: 'https://x.com/a.jpg' }).ph).toBe(true);
});

test('build: hidden, other boxes and untitled left out; id order; parts of BOX_PART_SIZE', () => {
  const rs = [recipe('b', 'B'), recipe('a', 'A'), recipe('c', 'C', { boxId: 'library' }), recipe('d', '  '), recipe('e', 'E')];
  expect(FamilyBoxLists.build(rs, new Set(['e'])).map((p) => p.map((x) => x.i))).toEqual([['a', 'b']]);
  const many = Array.from({ length: BOX_PART_SIZE + 5 }, (_, k) => recipe(`r${String(k).padStart(5, '0')}`, `R${k}`));
  const parts = FamilyBoxLists.build(many);
  expect(parts.map((p) => p.length)).toEqual([BOX_PART_SIZE, 5]);
  expect(FamilyBoxLists.build([])).toEqual([]);
});

test('toDoc / fromDoc round trip; a doc whose id names someone else is refused', () => {
  const l: BoxList = { owner: 'ann', part: 1, parts: 2, at: 5, entries: [{ i: 'r1', t: 'Soup', tg: ['easy'], m: 30, s: null, ph: true }, { i: 'r2', t: 'Stew', tg: [], m: null, s: 2, ph: false }] };
  const doc = FamilyBoxLists.toDoc(l);
  expect(doc['entries']).toEqual([{ i: 'r1', t: 'Soup', tg: ['easy'], m: 30, ph: true }, { i: 'r2', t: 'Stew', s: 2 }]);
  expect(FamilyBoxLists.fromDoc('ann_1', doc)).toEqual(l);
  expect(FamilyBoxLists.fromDoc('bob_1', doc)).toBeNull();
  expect(FamilyBoxLists.fromDoc('ann_1', { ...doc, entries: [{ i: 'x', t: ' ' }, 7, { i: 'y', t: 'Ok' }] })!.entries.map((e) => e.i)).toEqual(['y']);
});

test('items: other current members only, by title, with the owner\'s name; members with no list say null', () => {
  const lists: BoxList[] = [
    { owner: 'ann', part: 0, parts: 1, at: 0, entries: [{ i: 'a1', t: 'Mine', tg: [], m: null, s: null, ph: false }] },
    { owner: 'bob', part: 0, parts: 1, at: 0, entries: [{ i: 'b1', t: 'zucchini bake', tg: [], m: null, s: null, ph: false }, { i: 'b2', t: 'Apple pie', tg: [], m: null, s: null, ph: false }] },
    { owner: 'gone', part: 0, parts: 1, at: 0, entries: [{ i: 'g1', t: 'Old', tg: [], m: null, s: null, ph: false }] },
  ];
  const items = FamilyBoxLists.items(lists, fam('ann', 'bob', 'cat'), 'ann');
  expect(items.map((x) => [x.key, x.ownerName])).toEqual([['bob:b2', 'BOB'], ['bob:b1', 'BOB']]);
  expect(FamilyBoxLists.members(lists, fam('ann', 'bob', 'cat'), 'ann')).toEqual([{ uid: 'bob', name: 'BOB', count: 2 }, { uid: 'cat', name: 'CAT', count: null }]);
  expect(FamilyBoxLists.tileRecipe(items[0]!).id).toBe('bob:b2');
});

test('decode reads the callable\'s Firestore data; pulledCopy drops the owner\'s own marks', () => {
  const r = FamilyBoxLists.decode('r1', { title: 'Soup', ingredients: [{ raw: '1 onion', name: 'onion' }], steps: [{ text: 'Cook' }], servings: 4, createdAt: 100 })!;
  expect(r.title).toBe('Soup');
  expect(r.ingredients[0]!.raw).toBe('1 onion');
  expect(r.servings).toBe(4);
  expect(FamilyBoxLists.decode('r1', { ingredients: 'nope' })).toBeNull();
  const own = { ...r, favorite: true, rating: 5, notes: 'mine', cookedCount: 3, photoRef: 'x', photo: '/phone/a.jpg' };
  const c = FamilyBoxLists.pulledCopy(own, null);
  expect([c.id, c.favorite, c.rating, c.notes, c.cookedCount, c.photoRef, c.photo]).toEqual(['', false, null, '', 0, null, null]);
  expect(FamilyBoxLists.pulledCopy(own, '/mine/b.jpg').photo).toBe('/mine/b.jpg');
});

class FakeBoxRemote implements FamilyBoxRemote {
  lists = new Map<string, BoxList>();
  puts: BoxList[] = [];
  deletes: string[] = [];
  fetched: Record<string, unknown> = { title: 'Soup', ingredients: [{ raw: '1 onion' }], steps: [{ text: 'Cook' }], servings: 2 };
  photo: Uint8Array | null = null;
  private listener: ((l: BoxList[]) => void) | null = null;
  listenLists(_fid: string, onLists: (l: BoxList[]) => void): Closeable {
    this.listener = onLists;
    onLists([...this.lists.values()]);
    return { close: () => (this.listener = null) };
  }
  async putList(_fid: string, l: BoxList): Promise<void> {
    this.puts.push(l);
    this.lists.set(FamilyBoxLists.docId(l.owner, l.part), l);
    this.listener?.([...this.lists.values()]);
  }
  async deleteList(_fid: string, owner: string, part: number): Promise<void> {
    this.deletes.push(FamilyBoxLists.docId(owner, part));
    this.lists.delete(FamilyBoxLists.docId(owner, part));
    this.listener?.([...this.lists.values()]);
  }
  async fetchRecipe(): Promise<FetchedFamilyRecipe> {
    return { fields: this.fetched, photoJpeg: this.photo };
  }
}

function setup(o: { syncs?: boolean } = {}) {
  const remote = new FakeBoxRemote();
  const familyFlow = new MutableStateFlow<Family | null>(fam('ann', 'bob'));
  const uid = new MutableStateFlow<string | null>('ann');
  const syncs = new MutableStateFlow(o.syncs ?? true);
  const mine = new MutableStateFlow<Recipe[]>([recipe('a1', 'Soup'), recipe('a2', 'Stew')]);
  const saved: Recipe[] = [];
  let pending: (() => void) | null = null;
  const box = new FamilyBox({
    remote,
    family: familyFlow,
    uid,
    personalSyncs: syncs,
    recipes: { observe: (cb) => mine.subscribe(cb), save: (r) => (saved.push({ ...r, id: 'new' }), { ...r, id: 'new' }) },
    savePhoto: async () => '/mine/p.jpg',
    now: () => 9,
    timers: { set: (f) => ((pending = f), 1), clear: () => (pending = null) },
  });
  const settle = async (): Promise<void> => {
    const f = pending;
    pending = null;
    f?.();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { remote, familyFlow, uid, syncs, mine, saved, box, settle };
}

test('publishes the list once things settle, then only what changed; nothing when the person\'s box does not sync', async () => {
  const s = setup();
  s.box.start();
  await s.settle();
  expect(s.remote.puts.map((l) => [l.owner, l.part, l.entries.map((e) => e.i)])).toEqual([['ann', 0, ['a1', 'a2']]]);
  // the same box again: no write
  s.mine.value = [...s.mine.value];
  await s.settle();
  expect(s.remote.puts.length).toBe(1);
  // a rename: one write
  s.mine.value = [recipe('a1', 'Soup!'), recipe('a2', 'Stew')];
  await s.settle();
  expect(s.remote.puts.length).toBe(2);
  // an empty box drops the part
  s.mine.value = [];
  await s.settle();
  expect(s.remote.deletes).toEqual(['ann_0']);
  s.box.close();

  const off = setup({ syncs: false });
  off.box.start();
  await off.settle();
  expect(off.remote.puts).toEqual([]);
  off.box.close();
});

test('items show the other members\' recipes; leaving the family empties the box', async () => {
  const s = setup();
  s.remote.lists.set('bob_0', { owner: 'bob', part: 0, parts: 1, at: 0, entries: [{ i: 'b1', t: 'Pie', tg: [], m: null, s: null, ph: true }] });
  s.box.start();
  expect(s.box.items.value.map((x) => x.key)).toEqual(['bob:b1']);
  expect(s.box.members.value).toEqual([{ uid: 'bob', name: 'BOB', count: 1 }]);
  s.familyFlow.value = null;
  expect(s.box.items.value).toEqual([]);
  s.box.close();
});

test('pull saves an independent copy with the photo saved on this phone', async () => {
  const s = setup();
  s.remote.photo = new Uint8Array([1, 2, 3]);
  s.box.start();
  const item = { key: 'bob:b1', owner: 'bob', ownerName: 'BOB', entry: { i: 'b1', t: 'Soup', tg: [], m: null, s: null, ph: true } };
  const got = await s.box.pull(item);
  expect(got.id).toBe('new');
  expect(s.saved[0]!.title).toBe('Soup');
  expect(s.saved[0]!.photo).toBe('/mine/p.jpg');
  expect((await s.box.open(item)).id).toBe('b1');
  s.box.close();
});


test("a family box that is one member's: only their recipes, for everyone (them too); others stop listing theirs", async () => {
  const lists: BoxList[] = [
    { owner: 'ann', part: 0, parts: 1, at: 0, entries: [{ i: 'a1', t: 'Mine', tg: [], m: null, s: null, ph: false }] },
    { owner: 'bob', part: 0, parts: 1, at: 0, entries: [{ i: 'b1', t: 'Pie', tg: [], m: null, s: null, ph: false }] },
  ];
  const f = { ...fam('ann', 'bob'), boxOwnerUid: 'ann' };
  expect(FamilyBoxLists.items(lists, f, 'ann').map((x) => x.key)).toEqual(['ann:a1']);
  expect(FamilyBoxLists.items(lists, f, 'bob').map((x) => x.key)).toEqual(['ann:a1']);
  expect(FamilyBoxLists.members(lists, f, 'bob')).toEqual([{ uid: 'ann', name: 'ANN', count: 1 }]);

  // bob's phone, while the box is ann's: no list of his goes up, and his old one comes down
  const s = setup();
  s.uid.value = 'bob';
  s.remote.lists.set('bob_0', lists[1]!);
  s.familyFlow.value = f;
  s.box.start();
  await s.settle();
  expect(s.remote.puts).toEqual([]);
  expect(s.remote.deletes).toEqual(['bob_0']);
  s.box.close();
});
