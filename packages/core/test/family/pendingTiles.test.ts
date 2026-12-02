// Waiting recipes as faded tiles at the top of the family box (Todd, 2026-12-02), and Accept / Reject on one of them,
// against a fake server.
import { expect, test } from 'vitest';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { family, familyMember, type Family } from '../../src/family/family';
import { FamilyBox, FamilyBoxLists, type BoxEntry, type FamilyBoxRemote, type FetchedPendingRecipe, type PendingFamilyRecipe } from '../../src/family/familyBox';
import { PENDING_TILE_PREFIX, PendingTiles } from '../../src/family/pendingTiles';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe, type Recipe } from '../../src/model/models';
import { IngredientParser } from '../../src/parse/parsing';
import { step } from '../../src/model/units';
import { RecipeFilters, RecipeFinder, RecipeSearchIndex, RecipeSearchQueries } from '../../src/search/recipeSearch';
import { sortRecipes } from '../../src/search/libraryFilters';

const fam = (...uids: string[]): Family => family('f1', 'Ours', uids.map((u) => familyMember(u, u.toUpperCase(), null)));
const entry = (i: string, t: string, by: string | null, more: Partial<BoxEntry> = {}): BoxEntry => ({ i, t, tg: [], m: null, s: null, ph: false, by, ...more });
const waiting = (id: string, title: string, more: Partial<PendingFamilyRecipe> = {}): PendingFamilyRecipe => ({ id, title, submittedBy: 'bob', submittedByName: 'BOB', move: false, ph: false, ...more });
const fieldsOf = (r: Recipe): Record<string, unknown> => FamilyBoxLists.fieldsOf(r);

class FakeServer implements FamilyBoxRemote {
  entries: BoxEntry[] = [];
  owner = true;
  /** Everything waiting, with its whole recipe. */
  queue: { p: PendingFamilyRecipe; fields: Record<string, unknown> }[] = [];
  boxFields = new Map<string, Record<string, unknown>>();
  decided: { ids?: readonly string[]; all?: boolean; approve: boolean }[] = [];
  /** An older server: no pending read. */
  old = false;
  private onEntries: ((e: BoxEntry[]) => void) | null = null;
  listenIndex(_f: string, cb: (e: BoxEntry[]) => void): Closeable {
    this.onEntries = cb;
    cb(this.entries);
    return { close: () => {} };
  }
  private push(): void {
    this.onEntries?.([...this.entries]);
  }
  async listPending() {
    return { owner: this.owner, pending: this.queue.map((x) => x.p) };
  }
  async decide(_f: string, o: { ids?: readonly string[]; all?: boolean; approve: boolean }) {
    this.decided.push(o);
    const ids = new Set(o.all === true ? this.queue.map((x) => x.p.id) : (o.ids ?? []));
    const hit = this.queue.filter((x) => ids.has(x.p.id));
    this.queue = this.queue.filter((x) => !ids.has(x.p.id));
    if (o.approve) {
      for (const x of hit) {
        const was = this.entries.find((e) => e.i === x.p.id);
        this.entries = [...this.entries.filter((e) => e.i !== x.p.id), entry(x.p.id, x.p.title, was?.by ?? x.p.submittedBy, { a: was?.a ?? 1 })];
        this.boxFields.set(x.p.id, x.fields);
      }
      this.push();
    }
    return { approved: o.approve ? hit.length : 0, declined: o.approve ? 0 : hit.length, duplicates: [], left: this.queue.length };
  }
  async fetchPending(_f: string, id: string): Promise<FetchedPendingRecipe | null> {
    if (this.old) return null;
    const x = this.queue.find((q) => q.p.id === id);
    return x === undefined ? null : { fields: x.fields, edit: x.p.edit === true, submittedByName: x.p.submittedByName, photoBase64: null };
  }
  async fetchRecipe(_f: string, id: string) {
    const f = this.boxFields.get(id);
    if (f === undefined) throw new Error("That recipe isn't in the family box any more.");
    return { fields: f, photoJpeg: null, addedBy: null };
  }
  async add() {
    return [];
  }
  async remove(): Promise<void> {}
  async update(): Promise<'updated' | 'pending'> {
    return 'updated';
  }
  async exportPage() {
    return { recipes: [], next: null };
  }
  async deleteOldList(): Promise<void> {}
}

function setup(me: string, server = new FakeServer()) {
  const fb = new FamilyBox({
    remote: server,
    family: new MutableStateFlow<Family | null>(fam('ann', 'bob')),
    uid: new MutableStateFlow<string | null>(me),
    recipes: { get: () => null, all: () => [], save: (r) => r, addNew: () => {}, delete: () => {} },
  });
  fb.start();
  return { server, fb };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('tiles: one per waiting recipe in the order sent, apart from the box ids; the owner sees who sent it', () => {
  const items = FamilyBoxLists.items([entry('pie1', 'Pie', 'bob', { ph: true, m: 50, s: 8 })], fam('ann', 'bob'));
  const tiles = PendingTiles.tiles(
    [waiting('soup1', 'Soup', { m: 30, s: 4 }), waiting('pie1', 'Apple pie', { edit: true }), waiting('soup1', 'Soup again'), waiting('blank', '  ')],
    items,
    true,
  );
  expect(tiles.map((x) => [x.key, x.badge, x.byline])).toEqual([
    [`${PENDING_TILE_PREFIX}soup1`, 'Waiting', 'From BOB'],
    [`${PENDING_TILE_PREFIX}pie1`, 'Changes waiting', 'Changed by BOB'],
  ]);
  // A new recipe's tile: the sent title, minutes and servings. A change: its recipe's photo, the proposed title.
  expect([tiles[0]!.recipe.id, tiles[0]!.recipe.title, tiles[0]!.recipe.totalMinutes, tiles[0]!.recipe.servings, tiles[0]!.current]).toEqual([`${PENDING_TILE_PREFIX}soup1`, 'Soup', 30, 4, null]);
  expect([tiles[1]!.recipe.title, tiles[1]!.recipe.photoRef, tiles[1]!.recipe.totalMinutes, tiles[1]!.current?.key]).toEqual(['Apple pie', FamilyBoxLists.photoRefOf('pie1'), 50, 'pie1']);
  expect(PendingTiles.idOf(tiles[1]!.key)).toBe('pie1');
  expect(PendingTiles.idOf('pie1')).toBeNull();
});

test('a member sees their own as "Waiting for approval", with no sender named', () => {
  const tiles = PendingTiles.tiles([waiting('soup1', 'Soup'), waiting('pie1', 'Apple pie', { edit: true })], [], false);
  expect(tiles.map((x) => [x.badge, x.byline])).toEqual([
    ['Waiting for approval', 'Added by you'],
    ['Waiting for approval', 'Your change'],
  ]);
  // A change whose recipe left the box meanwhile is still a tile (current null).
  expect(tiles[1]!.current).toBeNull();
});

test('arrange: waiting tiles first (top left) whatever the sort and filters; search text narrows them by title', () => {
  const box = [recipe('a', 'Apple crumble', { createdAt: 3, rating: 5, favorite: true }), recipe('b', 'Beef stew', { createdAt: 9, rating: 1 })];
  const tiles = PendingTiles.tiles([waiting('z1', 'Zucchini soup'), waiting('a1', 'Almond cake')], [], true);
  const finder = new RecipeFinder(new RecipeSearchIndex());
  for (const sort of ['recent', 'alphabetical', 'stars', 'cookTime'] as const) {
    const shown = sortRecipes(finder.find(box, RecipeSearchQueries.empty).visible, sort);
    const grid = PendingTiles.arrange(tiles, shown, '');
    // In the order sent, not re-sorted (Zucchini before Almond even on A–Z).
    expect(grid.slice(0, 2).map((r) => r.title)).toEqual(['Zucchini soup', 'Almond cake']);
    expect(grid.length).toBe(4);
  }
  // Favorites on: only the favorite recipe of the box, but every waiting tile stays.
  const favs = finder.find(box, RecipeSearchQueries.toggle(RecipeSearchQueries.empty, RecipeFilters.favorites)).visible;
  expect(PendingTiles.arrange(tiles, favs, '').map((r) => r.title)).toEqual(['Zucchini soup', 'Almond cake', 'Apple crumble']);
  // Typed text: the waiting ones whose title has every word (folded), then the box's matches.
  const q = { ...RecipeSearchQueries.empty, text: 'SOUP' };
  expect(PendingTiles.arrange(tiles, finder.find(box, q).visible, q.text).map((r) => r.title)).toEqual(['Zucchini soup']);
  expect(PendingTiles.arrange(tiles, [], 'cake almond').map((r) => r.title)).toEqual(['Almond cake']);
  expect(PendingTiles.arrange(tiles, [], '  ').length).toBe(2);
  expect(PendingTiles.arrange([], box, '')).toEqual(box);
});

test('changes: what a waiting change does, in short lines', () => {
  const ing = (raw: string) => IngredientParser.parse(raw);
  const cur = recipe('p', 'Pie', { ingredients: [ing('2 apples'), ing('1 cup sugar')], steps: [step('Bake')], servings: 6, tags: ['Dessert'] });
  expect(PendingTiles.changes(cur, cur)).toEqual([]);
  const next = { ...cur, title: 'Apple pie', ingredients: [ing('3 apples'), ing('1 cup sugar'), ing('1 tsp cinnamon')], servings: 8, cookMinutes: 45 };
  expect(PendingTiles.changes(cur, next)).toEqual(['Title: “Pie” → “Apple pie”', 'Ingredients: 2 added, 1 removed', 'Servings: 6 → 8', 'Cook: none → 45 min']);
  const reordered = { ...cur, ingredients: [...cur.ingredients].reverse(), steps: [{ ...cur.steps[0]!, text: 'Bake 45 min' }], tags: ['dessert'] };
  expect(PendingTiles.changes(cur, reordered)).toEqual(['Ingredients reordered', 'Steps reworded']);
});

test('the owner opens a waiting recipe and accepts it: it leaves the queue and joins the box as a normal tile', async () => {
  const { server, fb } = setup('ann');
  const soup = recipe('x', 'Soup', { servings: 4 });
  server.queue = [{ p: waiting('soup1', 'Soup', { s: 4 }), fields: fieldsOf(soup) }, { p: waiting('tart1', 'Tart'), fields: fieldsOf(recipe('x', 'Tart')) }];
  await fb.refreshPending();
  expect(fb.isOwner.value).toBe(true);
  const tiles = PendingTiles.tiles(fb.pending.value, fb.items.value, fb.isOwner.value);
  expect(tiles.map((x) => x.pending.id)).toEqual(['soup1', 'tart1']);
  const opened = await fb.openPending(tiles[0]!.pending);
  expect([opened?.recipe.id, opened?.recipe.title, opened?.recipe.servings]).toEqual(['soup1', 'Soup', 4]);
  expect(await fb.decideOne('soup1', true)).toEqual({ approved: 1, declined: 0, duplicates: [] });
  expect(server.decided).toEqual([{ ids: ['soup1'], approve: true }]);
  await settle();
  expect(fb.pending.value.map((p) => p.id)).toEqual(['tart1']);
  expect(fb.items.value.map((x) => [x.key, x.entry.t, x.addedByName])).toEqual([['soup1', 'Soup', 'BOB']]);
  expect(PendingTiles.tiles(fb.pending.value, fb.items.value, true).map((x) => x.pending.id)).toEqual(['tart1']);
});

test('the owner rejects one: it disappears and never reaches the box', async () => {
  const { server, fb } = setup('ann');
  server.queue = [{ p: waiting('tart1', 'Tart'), fields: fieldsOf(recipe('x', 'Tart')) }];
  await fb.refreshPending();
  expect(await fb.decideOne('tart1', false)).toEqual({ approved: 0, declined: 1, duplicates: [] });
  expect(server.decided).toEqual([{ ids: ['tart1'], approve: false }]);
  expect(fb.pending.value).toEqual([]);
  expect(fb.items.value).toEqual([]);
});

test('a waiting change: the proposed version opens beside the current one; accepted, the box has the new version', async () => {
  const server = new FakeServer();
  server.entries = [entry('pie1', 'Pie', 'bob', { a: 5 })];
  server.boxFields.set('pie1', fieldsOf(recipe('pie1', 'Pie', { servings: 6 })));
  server.queue = [{ p: waiting('pie1', 'Apple pie', { edit: true }), fields: fieldsOf(recipe('pie1', 'Apple pie', { servings: 8 })) }];
  const { fb } = setup('ann', server);
  await fb.refreshPending();
  const [tile] = PendingTiles.tiles(fb.pending.value, fb.items.value, true);
  expect([tile!.badge, tile!.current?.key]).toEqual(['Changes waiting', 'pie1']);
  const proposed = (await fb.openPending(tile!.pending))!.recipe;
  const current = await fb.open(tile!.current!);
  expect(PendingTiles.changes(current, proposed)).toEqual(['Title: “Pie” → “Apple pie”', 'Servings: 6 → 8']);
  await fb.decideOne('pie1', true);
  await settle();
  expect(fb.pending.value).toEqual([]);
  expect(fb.items.value.map((x) => [x.entry.t, x.addedByName])).toEqual([['Apple pie', 'BOB']]);
  expect((await fb.open(fb.items.value[0]!)).servings).toBe(8);
});

test('a member: their own waiting tiles, nothing to decide; an older server gives no whole recipe (null), not an error', async () => {
  const server = new FakeServer();
  server.owner = false;
  server.old = true;
  server.queue = [{ p: waiting('soup1', 'Soup'), fields: fieldsOf(recipe('x', 'Soup')) }];
  const { fb } = setup('bob', server);
  await fb.refreshPending();
  expect(fb.isOwner.value).toBe(false);
  const tiles = PendingTiles.tiles(fb.pending.value, fb.items.value, fb.isOwner.value);
  expect(tiles.map((x) => x.badge)).toEqual(['Waiting for approval']);
  expect(await fb.openPending(tiles[0]!.pending)).toBeNull();
});
