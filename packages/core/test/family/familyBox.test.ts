// Standalone family box (2026-12-01): titles list, add / move with the server's outcomes, pull, copy all on leaving.
import { expect, test } from 'vitest';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { family, familyMember, type Family } from '../../src/family/family';
import { FAMILY_ADD_BATCH, FamilyBox, FamilyBoxLists, type AddOutcome, type BoxEntry, type FamilyBoxRemote, type FetchedFamilyRecipe, type PendingFamilyRecipe } from '../../src/family/familyBox';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe, type Recipe } from '../../src/model/models';
import { RecipeFilters, type RecipeFilter, RecipeFinder, RecipeSearchIndex, RecipeSearchQueries } from '../../src/search/recipeSearch';
import { IngredientParser } from '../../src/parse/parsing';
import type { TidyRecord } from '../../src/tidy/tidyMarks';

const ing = (raw: string) => IngredientParser.parse(raw);
const fam = (...uids: string[]): Family => family('f1', 'Clarks', uids.map((u) => familyMember(u, u.toUpperCase(), null)));
const entry = (i: string, t: string, by: string | null): BoxEntry => ({ i, t, tg: [], m: null, s: null, ph: false, by });

test('entryFrom, items (by title, with who added it), members', () => {
  expect(FamilyBoxLists.entryFrom({ i: 'a', t: 'Soup', tg: ['x', 3], m: 30, ph: true, by: 'bob' })).toEqual({ i: 'a', t: 'Soup', tg: ['x'], m: 30, s: null, ph: true, by: 'bob', g: [], a: null, c: [], e: null, p: null });
  expect(FamilyBoxLists.entryFrom({ i: 'a', t: 'Soup', g: ['onion', 2], a: 99 })).toMatchObject({ g: ['onion'], a: 99 });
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
  pages: { id: string; fields: Record<string, unknown>; tidy?: TidyRecord | null }[][] = [];
  sentAdds: { fields: Record<string, unknown>; tidy?: Record<string, number>; move?: boolean; ownId?: string }[] = [];
  tidyCalls: { id: string; tidy: TidyRecord }[][] = [];
  async markTidy(_f: string, marks: readonly { id: string; tidy: TidyRecord }[]): Promise<void> {
    this.tidyCalls.push([...marks]);
  }
  failOnCall: number | null = null;
  pendingList: PendingFamilyRecipe[] = [];
  owner = false;
  decided: { ids?: readonly string[]; all?: boolean; approve: boolean }[] = [];
  private onEntries: ((e: BoxEntry[]) => void) | null = null;
  listenIndex(_f: string, cb: (e: BoxEntry[]) => void): Closeable {
    this.onEntries = cb;
    cb(this.entries);
    return { close: () => {} };
  }
  push(entries: BoxEntry[]): void {
    this.entries = entries;
    this.onEntries?.(entries);
  }
  async listPending() {
    return { owner: this.owner, pending: this.pendingList };
  }
  async decide(_f: string, o: { ids?: readonly string[]; all?: boolean; approve: boolean }) {
    this.decided.push(o);
    const n = o.all === true ? this.pendingList.length : (o.ids ?? []).length;
    this.pendingList = [];
    return { approved: o.approve ? n : 0, declined: o.approve ? 0 : n, duplicates: [], left: 0 };
  }
  async add(_f: string, rs: readonly { fields: Record<string, unknown>; photoRef: string | null; move: boolean; photoJpeg?: string; tidy?: Record<string, number>; ownId?: string }[]): Promise<{ outcome: AddOutcome; id: string | null }[]> {
    this.calls.push(rs.length);
    this.sentAdds.push(...rs);
    if (this.failOnCall === this.calls.length) throw new Error('offline');
    return rs.map((r) => ({ outcome: this.outcomes(String(r.fields['title'])), id: 'x' }));
  }
  async remove(): Promise<void> {}
  updates: { id: string; fields: Record<string, unknown> }[] = [];
  updateOutcome: 'updated' | 'pending' = 'updated';
  async update(_f: string, id: string, fields: Record<string, unknown>): Promise<'updated' | 'pending'> {
    this.updates.push({ id, fields });
    return this.updateOutcome;
  }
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

function setup(mine: Recipe[], tidyOf?: (id: string) => TidyRecord | null) {
  const remote = new FakeRemote();
  const box = new Map(mine.map((r) => [r.id, r]));
  let txs = 0;
  const added: Recipe[] = [];
  const cooks: [string, string][] = [];
  // Plan follows (plan/planFollow.ts): [kind, from, to, box, the person's copy still there when called].
  const plans: [string, string, string, string | null, boolean][] = [];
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
    tidyOf,
    moveCooks: (from, to) => void cooks.push([from, to]),
    plan: {
      moved: (from, to, fid) => plans.push(['moved', from, to, fid, box.has(from)]),
      copiedBack: (from, to) => plans.push(['back', from, to, null, box.has(to)]),
    },
  });
  fb.start();
  return { remote, box, fb, added, cooks, plans, txs: () => txs };
}

test('items: newest added first (old entries without a time after, by title); tiles carry ingredient names and the time', () => {
  const es: BoxEntry[] = [{ ...entry('1', 'Old b', 'ann') }, { ...entry('2', 'Newer', 'ann'), a: 200, g: ['chicken'] }, { ...entry('3', 'New', 'ann'), a: 100 }, { ...entry('4', 'Old a', 'ann') }];
  const items = FamilyBoxLists.items(es, fam('ann'));
  expect(items.map((x) => x.entry.t)).toEqual(['Newer', 'New', 'Old a', 'Old b']);
  const tile = FamilyBoxLists.tileRecipe(items[0]!);
  expect([tile.ingredients.map((i) => i.name), tile.createdAt]).toEqual([['chicken'], 200]);
});

test('update: the edited recipe goes up without a phone photo ref; a pending answer re-reads what waits', async () => {
  const s = setup([]);
  const item = FamilyBoxLists.items([entry('box1', 'Soup', 'ann')], fam('ann'))[0]!;
  const edited = recipe('box1', 'Better soup', { photoRef: 'users/ann/recipes/r/abc.jpg', notes: 'mine' });
  expect(await s.fb.update(item, edited)).toBe('updated');
  expect(s.remote.updates[0]!.id).toBe('box1');
  expect(s.remote.updates[0]!.fields['title']).toBeDefined();
  expect(JSON.stringify(s.remote.updates[0]!.fields)).not.toContain('abc.jpg');
  s.remote.updateOutcome = 'pending';
  s.remote.pendingList = [{ id: 'box1', title: 'Better soup', submittedBy: 'ann', submittedByName: 'ANN', move: false, ph: false, edit: true }];
  expect(await s.fb.update(item, edited)).toBe('pending');
  await new Promise((r) => setTimeout(r, 0));
  expect(s.fb.pending.value.map((p) => p.edit)).toEqual([true]);
});

test("starting takes down the first version's titles list of this person's box (a remote that can't look first)", async () => {
  const s = setup([]);
  await new Promise((r) => setTimeout(r, 0));
  expect(s.remote.oldDeletes).toEqual(['ann_0', 'ann_1', 'ann_2', 'ann_3']);
});

test('add sends batches of FAMILY_ADD_BATCH and counts what the server did', async () => {
  const mine = Array.from({ length: FAMILY_ADD_BATCH + 3 }, (_, k) => recipe(`r${k}`, k === 0 ? 'Dup' : `R${k}`));
  const s = setup(mine);
  s.remote.outcomes = (t) => (t === 'Dup' ? 'duplicate' : t === 'R1' ? 'updated' : 'added');
  const sum = await s.fb.add(mine.map((r) => r.id));
  expect(s.remote.calls).toEqual([FAMILY_ADD_BATCH, 3]);
  expect(sum).toEqual({ added: FAMILY_ADD_BATCH + 1, updated: 1, pending: 0, duplicates: ['Dup'], moved: 0, failed: 0, photoKept: [] });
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

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test("a member's move waits for the owner: the recipe stays until approved as theirs, and stays for good when declined", async () => {
  const s = setup([recipe('a', 'Soup'), recipe('b', 'Pie')]);
  s.remote.add = async (_f, rs) => rs.map((r) => ({ outcome: 'pending' as AddOutcome, id: r.fields['title'] === 'Soup' ? 'boxA' : 'boxB' }));
  s.remote.pendingList = [
    { id: 'boxA', title: 'Soup', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false },
    { id: 'boxB', title: 'Pie', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false },
  ];
  const sum = await s.fb.add(['a', 'b'], { move: true });
  expect([sum.pending, sum.moved]).toEqual([2, 0]);
  await tick();
  expect(s.fb.pending.value.length).toBe(2);
  expect(s.box.size).toBe(2);
  // the owner approves Soup (now in the box as ann's) and declines Pie
  s.remote.pendingList = [];
  s.remote.push([entry('boxA', 'Soup', 'ann')]);
  await tick();
  await tick();
  expect([...s.box.keys()]).toEqual(['b']);
  // nothing left to settle
  await s.fb.refreshPending();
  expect([...s.box.keys()]).toEqual(['b']);
});

test("approved but someone else's copy won: the mover keeps theirs", async () => {
  const s = setup([recipe('a', 'Soup')]);
  s.remote.add = async () => [{ outcome: 'pending' as AddOutcome, id: 'boxA' }];
  s.remote.pendingList = [{ id: 'boxA', title: 'Soup', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false }];
  await s.fb.add(['a'], { move: true });
  s.remote.pendingList = [];
  s.remote.push([entry('boxA', 'Soup', 'bob')]);
  await tick();
  await tick();
  expect(s.box.has('a')).toBe(true);
});

test('the owner decides some or all', async () => {
  const s = setup([]);
  s.remote.owner = true;
  s.remote.pendingList = [{ id: 'x', title: 'Soup', submittedBy: 'bob', submittedByName: 'BOB', move: false, ph: false }];
  await s.fb.refreshPending();
  expect(s.fb.isOwner.value).toBe(true);
  expect(await s.fb.decide({ all: true, approve: true })).toEqual({ approved: 1, declined: 0, duplicates: [] });
  expect(await s.fb.decide({ ids: ['y'], approve: false })).toEqual({ approved: 0, declined: 1, duplicates: [] });
  expect(s.remote.decided).toEqual([{ all: true, approve: true }, { ids: ['y'], approve: false }]);
  expect(s.fb.pending.value).toEqual([]);
});

test('a move never removes a recipe whose photo is only on this phone; backed-up and photo-less ones go', async () => {
  const mine = [
    recipe('a', 'Phone photo', { photo: 'file:///data/files/recipe-photos/a.jpg' }),
    recipe('b', 'Backed up', { photo: 'file:///data/files/recipe-photos/b.jpg', photoRef: 'users/ann/recipes/b/' + 'a'.repeat(32) + '.jpg' }),
    recipe('c', 'No photo'),
    recipe('d', 'Web photo', { photo: 'https://x.com/d.jpg' }),
  ];
  const s = setup(mine);
  const sum = await s.fb.add(['a', 'b', 'c', 'd'], { move: true });
  expect(sum.moved).toBe(3);
  expect(sum.photoKept).toEqual(['Phone photo']);
  expect([...s.box.keys()]).toEqual(['a']);
});

test('with a photo encoder, a phone-only photo goes along (at most FAMILY_PHOTO_BATCH a call) and the move completes', async () => {
  const mine = Array.from({ length: 10 }, (_, k) => recipe(`p${k}`, `P${k}`, { photo: `file:///data/files/recipe-photos/p${k}.jpg` }));
  const remote = new FakeRemote();
  const sent: { photoJpeg?: string }[][] = [];
  remote.add = async (_f, rs) => {
    sent.push(rs.map((r) => ({ photoJpeg: r.photoJpeg })));
    return rs.map(() => ({ outcome: 'added' as AddOutcome, id: 'x' }));
  };
  const box = new Map(mine.map((r) => [r.id, r]));
  const fb = new FamilyBox({
    remote,
    family: new MutableStateFlow<Family | null>(fam('ann')),
    uid: new MutableStateFlow<string | null>('ann'),
    recipes: { get: (id) => box.get(id) ?? null, all: () => [...box.values()], save: (r) => r, addNew: () => {}, delete: (id) => void box.delete(id) },
    encodePhoto: async () => new Uint8Array([0xff, 0xd8, 1, 2, 3]),
  });
  fb.start();
  const sum = await fb.add(mine.map((r) => r.id), { move: true });
  expect(sent.map((b) => b.length)).toEqual([8, 2]);
  expect(sent[0]![0]!.photoJpeg).toBe('/9gBAgM=');
  expect([sum.moved, sum.photoKept.length, box.size]).toEqual([10, 0, 0]);
});

test("editable: the owner gets every family recipe whole, a member only the ones they added (Tidy up on the family box)", async () => {
  const s = setup([]);
  s.remote.push([entry('mine1', 'Soup', 'ann'), entry('bobs1', 'Pie', 'bob')]);
  s.remote.pages = [[{ id: 'mine1', fields: { title: 'Soup' } }, { id: 'bobs1', fields: { title: 'Pie' } }]];
  await s.fb.refreshPending();
  expect((await s.fb.editable()).map((x) => [x.item.key, x.recipe.title])).toEqual([['mine1', 'Soup']]);
  s.remote.owner = true;
  await s.fb.refreshPending();
  expect((await s.fb.editable()).map((x) => x.recipe.title).sort()).toEqual(['Pie', 'Soup']);
});

// Todd (2026-12-01): "tidy up needs to have a flag on every recipe for what's been done".
test('Tidy up flags: editable hands out the box\'s flags, markTidy sends them by box id, an add brings the own ones', async () => {
  const s = setup([recipe('own', 'Soup')], (id) => (id === 'own' ? { cleanup: 5 } : null));
  s.remote.owner = true;
  s.remote.push([entry('mine1', 'Soup', 'ann'), entry('bobs1', 'Pie', 'bob')]);
  s.remote.pages = [[{ id: 'mine1', fields: { title: 'Soup' }, tidy: { organize: 3, junk: 1 } as TidyRecord }, { id: 'bobs1', fields: { title: 'Pie' } }]];
  await s.fb.refreshPending();
  const xs = await s.fb.editable();
  expect(xs.map((x) => [x.item.key, x.tidy])).toEqual([['mine1', { organize: 3 }], ['bobs1', null]]);
  await s.fb.markTidy([[xs[1]!.item, { cleanup: 9 }]]);
  expect(s.remote.tidyCalls).toEqual([[{ id: 'bobs1', tidy: { cleanup: 9 } }]]);
  await s.fb.add(['own']);
  expect(s.remote.sentAdds.map((r) => r.tidy)).toEqual([{ cleanup: 5 }]);
});

test('allRecipes reads every page for a group cookbook and saves nothing', async () => {
  const s = setup([recipe('own', 'Soup')]);
  s.remote.pages = [[{ id: '1', fields: { title: 'Pie' } }, { id: '2', fields: { title: 'Stew' } }], [{ id: '3', fields: { title: 'Bread' } }]];
  const seen: number[] = [];
  const rs = await s.fb.allRecipes((n) => seen.push(n));
  expect(rs.map((r) => [r.id, r.title])).toEqual([['1', 'Pie'], ['2', 'Stew'], ['3', 'Bread']]);
  expect(seen).toEqual([2, 3]);
  expect(s.added).toEqual([]);
});

test('photosOf asks 12 at a time and keeps what came back', async () => {
  const s = setup([]);
  const asked: number[] = [];
  (s.remote as { fetchPhotos?: FamilyBoxRemote['fetchPhotos'] }).fetchPhotos = async (_f: string, ids: readonly string[]) => {
    asked.push(ids.length);
    return Object.fromEntries(ids.filter((id) => id !== 'x3').map((id) => [id, { url: `https://e.com/${id}.jpg` }]));
  };
  const ids = Array.from({ length: 14 }, (_, i) => `x${i}`);
  const got = await s.fb.photosOf(ids);
  expect(asked).toEqual([12, 2]);
  expect(got.size).toBe(13);
  expect(got.get('x0')).toEqual({ url: 'https://e.com/x0.jpg' });
});

// Todd (2026-12-01): on the Group button, "Show 951 recipes", then Course > Lunch gave "No recipes match".
test('the Course and Ease chips find family-box recipes: saved courses (c) and course tags both count', () => {
  const es: BoxEntry[] = [
    { ...entry('1', 'Chili', 'ann'), c: ['LUNCH'], e: 5 },
    { ...entry('2', 'Wrap', 'ann'), tg: ['Lunch Recipes'] },
    { ...entry('3', 'Roast', 'ann'), c: ['DINNER'], e: 3 },
    { ...entry('4', 'Old index entry', 'ann') },
  ];
  const tiles = FamilyBoxLists.items(es, fam('ann')).map((it) => FamilyBoxLists.tileRecipe(it));
  const finder = new RecipeFinder(new RecipeSearchIndex());
  const titles = (f: Parameters<typeof RecipeFilters.ease>[0] | null, course?: 'LUNCH' | 'DINNER') =>
    finder.find(tiles, { ...RecipeSearchQueries.empty, filters: [course !== undefined ? RecipeFilters.byCourse(course) : RecipeFilters.ease(f!)] }).visible.map((r) => r.title).sort();
  expect(titles(null, 'LUNCH')).toEqual(['Chili', 'Wrap']);
  expect(titles(null, 'DINNER')).toEqual(['Roast']);
  expect(titles('easy')).toEqual(['Chili']);
});

test('entryFrom keeps courses and ease, drops unknown courses', () => {
  const e = FamilyBoxLists.entryFrom({ i: 'a', t: 'Soup', c: ['LUNCH', 'BRUNCH', 5], e: 2 })!;
  expect([e.c, e.e]).toEqual([['LUNCH'], 2]);
  expect(FamilyBoxLists.entryFrom({ i: 'a', t: 'Soup' })!.c).toEqual([]);
});

test('the Lifestyle chip finds a family-box recipe by its diet tag', () => {
  const es: BoxEntry[] = [{ ...entry('1', 'Bread', 'ann'), tg: ['Bread', 'Gluten-free'] }, { ...entry('2', 'Pie', 'ann'), tg: ['Dessert'] }];
  const tiles = FamilyBoxLists.items(es, fam('ann')).map((it) => FamilyBoxLists.tileRecipe(it));
  const finder = new RecipeFinder(new RecipeSearchIndex());
  expect(finder.find(tiles, { ...RecipeSearchQueries.empty, filters: [RecipeFilters.diet('Gluten-free')] }).visible.map((r) => r.title)).toEqual(['Bread']);
});

// Todd (2026-12-01): "make Me, Family and Group views the exact same, you're literally just switching boxes".
// One recipe seen three ways: in My box, in a family/friend box (the titles index, as functions/familyRecipes.js entryOf
// writes it) and in a cooking-class group (the full recipe). Every filter must answer the same in all three.
test('every filter gives the same answer for My box, a family box and a group box', () => {
  const mk = (id: string, title: string, f: Partial<Recipe>): Recipe => recipe(id, title, f);
  const mine: Recipe[] = [
    mk('1', 'Chicken wrap', { courses: ['LUNCH'], easeRating: 5, protein: null, tags: ['Wraps', 'Gluten-free'], totalMinutes: 20, ingredients: [ing('chicken breast'), ing('tortilla')] }),
    mk('2', 'Beef stew', { courses: ['DINNER'], easeRating: 2, tags: ['Dinner Recipes', 'Winter', 'Dairy-free'], prepMinutes: 20, cookMinutes: 90, ingredients: [ing('beef chuck'), ing('onion')] }),
    mk('3', 'Tofu bowl', { courses: ['LUNCH', 'DINNER'], easeRating: 3, protein: 'Tofu', tags: ['Vegan'], totalMinutes: 45, ingredients: [ing('tofu'), ing('rice')] }),
    mk('4', 'Toast', { tags: ['Breakfast'], ingredients: [ing('bread')] }),
  ];
  // As the server's entryOf writes the index entry.
  const entryOf = (r: Recipe): BoxEntry => ({
    i: r.id, t: r.title, by: 'ann', ph: false, s: r.servings,
    tg: r.tags.slice(0, 24), c: [...r.courses], e: r.easeRating, p: r.protein,
    m: r.totalMinutes ?? (r.prepMinutes !== null || r.cookMinutes !== null ? (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) : null),
    g: [...new Set(r.ingredients.map((i) => i.name))].slice(0, 60), a: 1,
  });
  const family = FamilyBoxLists.items(mine.map(entryOf), fam('ann')).map((it) => FamilyBoxLists.tileRecipe(it));
  const group = mine.map((r) => ({ ...r }));
  const finder = new RecipeFinder(new RecipeSearchIndex());
  const run = (list: Recipe[], filters: RecipeFilter[], text = ''): string[] =>
    finder.find(list, { ...RecipeSearchQueries.empty, text, filters }).visible.map((r) => r.id).sort();
  const cases = [
    [RecipeFilters.byCourse('LUNCH')], [RecipeFilters.byCourse('DINNER')], [RecipeFilters.byCourse('BREAKFAST')],
    [RecipeFilters.ease('easy')], [RecipeFilters.ease('medium')], [RecipeFilters.ease('effort')],
    [RecipeFilters.time('quick')], [RecipeFilters.time('average')], [RecipeFilters.time('long')], [RecipeFilters.under30],
    [RecipeFilters.protein('Chicken')], [RecipeFilters.protein('Beef')], [RecipeFilters.protein('Tofu')], [RecipeFilters.protein('Vegetarian')],
    [RecipeFilters.diet('Gluten-free')], [RecipeFilters.diet('Vegan')], [RecipeFilters.diet('Dairy-free')],
    [RecipeFilters.ingredient('onion')], [RecipeFilters.ingredient('rice')],
    [RecipeFilters.tag('Winter')], [RecipeFilters.tag('Wraps')],
    [RecipeFilters.byCourse('LUNCH'), RecipeFilters.ease('easy')],
    [],
  ];
  for (const f of cases) {
    const want = run(mine, f);
    expect(run(family, f), f.map(RecipeFilters.toString).join('+')).toEqual(want);
    expect(run(group, f)).toEqual(want);
  }
  expect(run(mine, [RecipeFilters.byCourse('LUNCH')])).toEqual(['1', '3']);
  for (const text of ['stew', 'onion', 'wrap']) expect(run(family, [], text)).toEqual(run(mine, [], text));
});

test('entriesOfDocs: old numbered parts and v 4 buckets alike, one entry per id, a split marker adds nothing', () => {
  const docs = [
    { part: 0, entries: [{ i: 'a1', t: 'Soup', by: 'bob' }, { i: 'b2', t: ' ' }] },
    { bucket: '', split: true, entries: [], v: 4 },
    { bucket: 'a', entries: [{ i: 'a1', t: 'Soup', by: 'bob' }, { i: 'a9', t: 'Pie' }], v: 4 },
    null,
    { nothing: true },
  ];
  expect(FamilyBoxLists.entriesOfDocs(docs).map((e) => e.i)).toEqual(['a1', 'a9']);
});

// Todd (2026-12-02): "moving to family box should move everything" (private marks, flags, notes, ratings).
test('move sends the whole recipe with its own marks and cook history, and its id; an Add sends no id', async () => {
  const r = recipe('a', 'Soup', { rating: 5, easeRating: 4, favorite: true, notes: 'less salt', cookedCount: 3, makeSecondsTotal: 3600, makeTimedCount: 2, tags: ['winter'] });
  const s = setup([r, recipe('b', 'Pie')]);
  await s.fb.add(['a'], { move: true });
  const sent = s.remote.sentAdds[0]!;
  expect(sent.ownId).toBe('a');
  expect(sent.move).toBe(true);
  for (const [k, v] of Object.entries({ rating: 5, easeRating: 4, favorite: true, notes: 'less salt', cookedCount: 3, makeSecondsTotal: 3600, makeTimedCount: 2 })) expect(sent.fields[k]).toEqual(v);
  expect(sent.fields['tags']).toEqual(['winter']);
  await s.fb.add(['b']);
  expect(s.remote.sentAdds[1]!.ownId).toBeUndefined();
});

test("move: this phone's cooks follow the recipe to its id in the box; none move for a duplicate or a failed one", async () => {
  const s = setup([recipe('a', 'Soup'), recipe('b', 'Dup'), recipe('c', 'Bad')]);
  s.remote.add = async (_f, rs) => rs.map((x): { outcome: AddOutcome; id: string | null } => {
    const t = String(x.fields['title']);
    return { outcome: t === 'Dup' ? 'duplicate' : t === 'Bad' ? 'invalid' : 'added', id: t === 'Soup' ? 'boxA' : null };
  });
  await s.fb.add(['a', 'b', 'c'], { move: true });
  expect(s.cooks).toEqual([['a', 'boxA']]);
  expect([...s.box.keys()]).toEqual(['b', 'c']);
});

test("a member's approved move: its cooks follow when it leaves My box; declined, they stay", async () => {
  const s = setup([recipe('a', 'Soup'), recipe('b', 'Pie')]);
  s.remote.add = async (_f, rs) => rs.map((r) => ({ outcome: 'pending' as AddOutcome, id: r.fields['title'] === 'Soup' ? 'boxA' : 'boxB' }));
  s.remote.pendingList = [
    { id: 'boxA', title: 'Soup', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false },
    { id: 'boxB', title: 'Pie', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false },
  ];
  await s.fb.add(['a', 'b'], { move: true });
  await tick();
  expect(s.cooks).toEqual([]);
  s.remote.pendingList = [];
  s.remote.push([entry('boxA', 'Soup', 'ann')]);
  await tick();
  await tick();
  expect(s.cooks).toEqual([['a', 'boxA']]);
  expect([...s.box.keys()]).toEqual(['b']);
});

test('copyAll brings back what a move carried: the marks with the cook history, and the cooks', async () => {
  const s = setup([]);
  s.remote.pages = [[{ id: 'boxA', fields: { title: 'Soup' } }, { id: 'boxB', fields: { title: 'Pie' } }]];
  const marks = { rating: 5, easeRating: null, favorite: true, notes: 'less salt', cookedCount: 3, makeSecondsTotal: 3600, makeTimedCount: 2 };
  await s.fb.copyAll(undefined, (id) => (id === 'boxA' ? marks : null));
  const soup = s.added.find((r) => r.title === 'Soup')!;
  expect([soup.rating, soup.favorite, soup.notes, soup.cookedCount, soup.makeSecondsTotal, soup.makeTimedCount]).toEqual([5, true, 'less salt', 3, 3600, 2]);
  const pie = s.added.find((r) => r.title === 'Pie')!;
  expect(s.cooks).toEqual([['boxA', soup.id], ['boxB', pie.id]]);
});

test("move: the plan follows the recipe to its id in the box, before the person's copy goes; not for a duplicate or a failed one", async () => {
  const s = setup([recipe('a', 'Soup'), recipe('b', 'Dup'), recipe('c', 'Bad')]);
  s.remote.add = async (_f, rs) => rs.map((x): { outcome: AddOutcome; id: string | null } => {
    const t = String(x.fields['title']);
    return { outcome: t === 'Dup' ? 'duplicate' : t === 'Bad' ? 'invalid' : 'added', id: t === 'Soup' ? 'boxA' : null };
  });
  await s.fb.add(['a', 'b', 'c'], { move: true });
  expect(s.plans).toEqual([['moved', 'a', 'boxA', 'f1', true]]);
  // An Add (no move) leaves the plan alone.
  const t = setup([recipe('a', 'Soup')]);
  t.remote.add = async (_f, rs) => rs.map(() => ({ outcome: 'added' as AddOutcome, id: 'boxA' }));
  await t.fb.add(['a']);
  expect(t.plans).toEqual([]);
});

test("a member's approved move: the plan follows when it leaves My box; declined, it stays on the person's recipe", async () => {
  const s = setup([recipe('a', 'Soup'), recipe('b', 'Pie')]);
  s.remote.add = async (_f, rs) => rs.map((r) => ({ outcome: 'pending' as AddOutcome, id: r.fields['title'] === 'Soup' ? 'boxA' : 'boxB' }));
  s.remote.pendingList = [
    { id: 'boxA', title: 'Soup', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false },
    { id: 'boxB', title: 'Pie', submittedBy: 'ann', submittedByName: 'ANN', move: true, ph: false },
  ];
  await s.fb.add(['a', 'b'], { move: true });
  await tick();
  expect(s.plans).toEqual([]);
  s.remote.pendingList = [];
  s.remote.push([entry('boxA', 'Soup', 'ann')]);
  await tick();
  await tick();
  expect(s.plans).toEqual([['moved', 'a', 'boxA', 'f1', true]]);
});

test('copyAll on leaving: the plan names the copies, or the recipe My box already had', async () => {
  const mine = recipe('m1', 'Pie');
  const s = setup([mine]);
  s.remote.pages = [[{ id: 'boxA', fields: { title: 'Soup' } }], [{ id: 'boxB', fields: { title: 'Pie' } }]];
  await s.fb.copyAll();
  const soup = s.added.find((r) => r.title === 'Soup')!;
  expect(s.plans).toEqual([['back', 'boxA', soup.id, null, true], ['back', 'boxB', 'm1', null, true]]);
});
