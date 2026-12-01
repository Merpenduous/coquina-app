// Standalone family box (2026-12-01): titles list, add / move with the server's outcomes, pull, copy all on leaving.
import { expect, test } from 'vitest';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { family, familyMember, type Family } from '../../src/family/family';
import { FAMILY_ADD_BATCH, FamilyBox, FamilyBoxLists, type AddOutcome, type BoxEntry, type FamilyBoxRemote, type FetchedFamilyRecipe } from '../../src/family/familyBox';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe, type Recipe } from '../../src/model/models';
import { IngredientParser } from '../../src/parse/parsing';

const ing = (raw: string) => IngredientParser.parse(raw);
const fam = (...uids: string[]): Family => family('f1', 'Clarks', uids.map((u) => familyMember(u, u.toUpperCase(), null)));
const entry = (i: string, t: string, by: string | null): BoxEntry => ({ i, t, tg: [], m: null, s: null, ph: false, by });

test('entryFrom, items (by title, with who added it), members', () => {
  expect(FamilyBoxLists.entryFrom({ i: 'a', t: 'Soup', tg: ['x', 3], m: 30, ph: true, by: 'bob' })).toEqual({ i: 'a', t: 'Soup', tg: ['x'], m: 30, s: null, ph: true, by: 'bob' });
  expect(FamilyBoxLists.entryFrom({ i: 'a', t: ' ' })).toBeNull();
  const es = [entry('1', 'zucchini', 'bob'), entry('2', 'Apple pie', 'gone'), entry('3', 'Mine', 'ann')];
  expect(FamilyBoxLists.items(es, fam('ann', 'bob')).map((x) => [x.key, x.addedByName])).toEqual([
    ['2', 'a former member'],
    ['3', 'ANN'],
    ['1', 'BOB'],
  ]);
  expect(FamilyBoxLists.members(es, fam('ann', 'bob', 'cat'))).toEqual([
    { uid: 'ann', name: 'ANN', count: 1 },
    { uid: 'bob', name: 'BOB', count: 1 },
    { uid: 'cat', name: 'CAT', count: null },
  ]);
});

test("fieldsOf / decode round trip; pulledCopy drops everyone's marks", () => {
  const r = recipe('r1', 'Soup', { ingredients: [ing('1 onion')], servings: 4, rating: 5, notes: 'mine', favorite: true });
  const back = FamilyBoxLists.decode('x', FamilyBoxLists.fieldsOf(r))!;
  expect([back.title, back.servings, back.ingredients[0]!.raw]).toEqual(['Soup', 4, '1 onion']);
  const c = FamilyBoxLists.pulledCopy(back, null);
  expect([c.id, c.rating, c.notes, c.favorite]).toEqual(['', null, '', false]);
});

test('fingerprint: same recipe written differently matches; same name, other ingredients does not', () => {
  const a = recipe('a', 'Mac and Cheese', { ingredients: [ing('8 oz macaroni'), ing('2 cups cheddar')] });
  const b = recipe('b', ' mac  and cheese', { ingredients: [ing('2 cups cheddar'), ing('8 oz macaroni')] });
  const c = recipe('c', 'Mac and Cheese', { ingredients: [ing('1 lb shells')] });
  expect(FamilyBoxLists.fingerprint(a)).toBe(FamilyBoxLists.fingerprint(b));
  expect(FamilyBoxLists.fingerprint(a)).not.toBe(FamilyBoxLists.fingerprint(c));
  expect(FamilyBoxLists.fingerprint(recipe('d', 'Soup', { sourceUrl: 'https://www.x.com/soup/' }))).toBe(FamilyBoxLists.fingerprint(recipe('e', 'soup', { sourceUrl: 'http://x.com/soup' })));
});

class FakeRemote implements FamilyBoxRemote {
  entries: BoxEntry[] = [];
  calls: number[] = [];
  outcomes: (title: string) => AddOutcome = () => 'added';
  oldDeletes: string[] = [];
  pages: { id: string; fields: Record<string, unknown> }[][] = [];
  failOnCall: number | null = null;
  listenIndex(_f: string, cb: (e: BoxEntry[]) => void): Closeable {
    cb(this.entries);
    return { close: () => {} };
  }
  async add(_f: string, rs: readonly { fields: Record<string, unknown>; photoRef: string | null }[]) {
    this.calls.push(rs.length);
    if (this.failOnCall === this.calls.length) throw new Error('offline');
    return rs.map((r) => ({ outcome: this.outcomes(String(r.fields['title'])), id: 'x' }));
  }
  async remove(): Promise<void> {}
  async fetchRecipe(): Promise<FetchedFamilyRecipe> {
    return { fields: { title: 'Soup', steps: [{ text: 'Cook' }] }, photoJpeg: new Uint8Array([1]), addedBy: 'bob' };
  }
  async exportPage(_f: string, after: string | null) {
    const k = after === null ? 0 : Number(after);
    return { recipes: this.pages[k] ?? [], next: k + 1 < this.pages.length ? String(k + 1) : null };
  }
  async deleteOldList(_f: string, uid: string, part: number): Promise<void> {
    this.oldDeletes.push(`${uid}_${part}`);
  }
}

function setup(mine: Recipe[]) {
  const remote = new FakeRemote();
  const box = new Map(mine.map((r) => [r.id, r]));
  let txs = 0;
  const added: Recipe[] = [];
  const fb = new FamilyBox({
    remote,
    family: new MutableStateFlow<Family | null>(fam('ann', 'bob')),
    uid: new MutableStateFlow<string | null>('ann'),
    recipes: {
      get: (id) => box.get(id) ?? null,
      all: () => [...box.values()],
      save: (r) => {
        const s = { ...r, id: 'new' };
        box.set('new', s);
        return s;
      },
      addNew: (rs) => {
        for (const r of rs) {
          added.push(r);
          box.set(r.id, r);
        }
      },
      delete: (id) => void box.delete(id),
    },
    transaction: <R,>(b: () => R): R => {
      txs++;
      return b();
    },
    savePhoto: async () => '/mine/p.jpg',
  });
  fb.start();
  return { remote, box, fb, added, txs: () => txs };
}

test("starting takes down the first version's titles list of this person's box", () => {
  const s = setup([]);
  expect(s.remote.oldDeletes).toEqual(['ann_0', 'ann_1', 'ann_2', 'ann_3']);
});

test('add sends batches of FAMILY_ADD_BATCH and counts what the server did', async () => {
  const mine = Array.from({ length: FAMILY_ADD_BATCH + 3 }, (_, k) => recipe(`r${k}`, k === 0 ? 'Dup' : `R${k}`));
  const s = setup(mine);
  s.remote.outcomes = (t) => (t === 'Dup' ? 'duplicate' : t === 'R1' ? 'updated' : 'added');
  const sum = await s.fb.add(mine.map((r) => r.id));
  expect(s.remote.calls).toEqual([FAMILY_ADD_BATCH, 3]);
  expect(sum).toEqual({ added: FAMILY_ADD_BATCH + 1, updated: 1, duplicates: ['Dup'], moved: 0, failed: 0 });
  expect(s.box.size).toBe(mine.length);
});

test("move takes recipes out of the person's box only once the family copy is saved; a duplicate keeps theirs", async () => {
  const mine = [recipe('a', 'Soup'), recipe('b', 'Dup'), recipe('c', 'Pie')];
  const s = setup(mine);
  s.remote.outcomes = (t) => (t === 'Dup' ? 'duplicate' : 'added');
  const sum = await s.fb.add(['a', 'b', 'c'], { move: true });
  expect(sum.moved).toBe(2);
  expect([...s.box.keys()]).toEqual(['b']);
  expect(s.txs()).toBe(1);

  // the server fails on the second batch: nothing of that batch leaves the person's box
  const many = Array.from({ length: FAMILY_ADD_BATCH + 2 }, (_, k) => recipe(`m${k}`, `M${k}`));
  const t = setup(many);
  t.remote.failOnCall = 2;
  const part = await t.fb.add(many.map((r) => r.id), { move: true });
  expect(part.moved).toBe(FAMILY_ADD_BATCH);
  expect(part.failed).toBe(2);
  expect(t.box.size).toBe(2);
});

test('pull saves an independent copy with its photo', async () => {
  const s = setup([]);
  const item = { key: 'x', entry: { ...entry('x', 'Soup', 'bob'), ph: true }, addedByName: 'BOB' };
  const got = await s.fb.pull(item);
  expect(got.photo).toBe('/mine/p.jpg');
  expect((await s.fb.open(item)).title).toBe('Soup');
});

test('copyAll copies every page, skipping recipes the person already has, one write per page', async () => {
  const s = setup([recipe('own', 'Soup', { ingredients: [ing('1 onion')] })]);
  s.remote.pages = [
    [
      { id: '1', fields: { title: 'soup', ingredients: [{ raw: '2 onions', name: 'onion' }] } },
      { id: '2', fields: { title: 'Pie' } },
    ],
    [
      { id: '3', fields: { title: 'Stew' } },
      { id: '4', fields: { title: 'Pie' } },
    ],
  ];
  const n = await s.fb.copyAll();
  expect(n).toBe(2);
  expect(s.added.map((r) => r.title)).toEqual(['Pie', 'Stew']);
  expect(s.added.every((r) => r.id !== '' && r.boxId === 'my-box')).toBe(true);
});
