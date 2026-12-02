// Todd (2026-12-02): "pulls into or from your own box should pull flags and everything as-is (keep original, keep
// changes)". Every copy between boxes, in every direction, is the recipe exactly as it stands: every field and every
// edit, the original steps beside the simplified ones, and its Tidy up flags (with their times). Nothing is reset or
// dropped on the way; only anyone's own marks stay theirs (a copy into My box takes the copier's own marks).
//
//   Me -> Family / Friend Group box (Add, Move)          Family box -> Me (Copy to > My box, Copy all on leaving)
//   Family box -> another box (Copy to)                  Me -> Cooking Class (Share, Copy to)
//   Cooking Class -> Me / Family box / another class     Family plan -> Me (Save a copy of a planned recipe)
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { DataContainer } from '../../src/data/dataContainer';
import { FamilyTables } from '../../src/data/familyRoute';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { jsonToFirestoreValue } from '../../src/sync/firestoreValues';
import { FakeFamilyRemote } from '../../src/family/fakeFamilyRemote';
import { family, familyMember, FamilyRecipes, type Family } from '../../src/family/family';
import { FamilyBox, FamilyBoxLists, type AddOutcome, type BoxEntry, type FamilyBoxRemote, type FetchedFamilyRecipe } from '../../src/family/familyBox';
import { FamilyService } from '../../src/family/familyService';
import { NO_MARKS, type PersonalMarks } from '../../src/family/sharedMarks';
import { FakeGroupsRemote } from '../../src/groups/fakeGroupsRemote';
import { GroupDocs, InMemoryGroupsCache } from '../../src/groups/groupDocs';
import { groupMember, GroupRecipes, type Group, type GroupResult } from '../../src/groups/groups';
import { GroupsRepository } from '../../src/groups/groupsRepository';
import { kx, type JsonElement } from '../../src/kotlin/jsonElement';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { copyRecipe, MY_BOX, recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { newId } from '../../src/grocery/merger';
import { IngredientParser } from '../../src/parse/parsing';
import { TidyRecords, type TidyRecord } from '../../src/tidy/tidyMarks';
import { nodeSql } from '../data/nodeSql';

const NOW = 1_700_000_000_000;
/** What Tidy up did to it, and when (each tool's own time must arrive unchanged). */
const FLAGS: TidyRecord = { cleanup: NOW - 3000, organize: NOW - 2000, simplify: NOW - 1000 };

/** A recipe after Tidy up and hand edits: cleaned-up title and lines, organized tags and meals, simplified steps kept
 * beside the original ones, and Todd's own fields. Plus the owner's private marks, which never go to a shared box. */
const tidied = (): Recipe =>
  recipe('', 'Chicken Noodle Soup', {
    description: 'Edited by hand after Clean up.',
    ingredients: [IngredientParser.parse('2 cups chicken stock'), IngredientParser.parse('1 cup egg noodles')],
    steps: [step('Bring the stock to a boil.'), step('Add the noodles.'), step('Simmer for 8 minutes.'), step('Season and serve.')],
    simplifiedSteps: [step('Boil the stock.'), step('Add noodles; simmer 8 minutes and serve.')],
    tags: ['soup', 'quick'],
    courses: ['LUNCH', 'DINNER'],
    protein: 'Chicken',
    servings: 4,
    yieldText: '4 bowls',
    prepMinutes: 5,
    cookMinutes: 15,
    totalMinutes: 20,
    sourceUrl: 'https://example.com/soup',
    sourceName: 'Example',
    photo: 'https://example.com/soup.jpg',
    favorite: true,
    rating: 5,
    easeRating: 4,
    notes: 'My private note.',
    cookedCount: 7,
  });

/** The recipe itself, without its id, box, times or anyone's marks: what every copy must carry unchanged. */
const content = (r: Recipe) => ({
  title: r.title,
  description: r.description,
  ingredients: r.ingredients,
  steps: r.steps,
  simplifiedSteps: r.simplifiedSteps,
  tags: r.tags,
  courses: r.courses,
  protein: r.protein,
  servings: r.servings,
  yieldText: r.yieldText,
  prepMinutes: r.prepMinutes,
  cookMinutes: r.cookMinutes,
  totalMinutes: r.totalMinutes,
  sourceUrl: r.sourceUrl,
  sourceName: r.sourceName,
  photo: r.photo,
});
const marksOf = (r: Recipe): PersonalMarks => ({ rating: r.rating, easeRating: r.easeRating, favorite: r.favorite, notes: r.notes });

const open: Closeable[] = [];
afterEach(() => open.splice(0).forEach((x) => x.close()));

/** One person's phone: a signed-in account with its own box (and outbox). */
function phone(uid: string) {
  const auth = new FakeAuthService();
  auth.setUser(authUser(uid, null, uid.toUpperCase(), null));
  const data = DataContainer.inMemory(nodeSql(), nodeSql(), { auth, clock: () => NOW });
  return { uid, auth, data };
}
type Phone = ReturnType<typeof phone>;

/** The phone's queued writes for one doc, merged (later fields win), as plain JSON. */
function queued(p: Phone, path: string, id: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const e of p.data.db.syncOutbox.nextAfter(0, 1000)) {
    if (e.collection !== path || e.docId !== id) continue;
    for (const [k, v] of (kx.parse(e.fieldsJson) as unknown as { content: Map<string, JsonElement> }).content) out[k] = kx.toModelJson(v);
  }
  return out;
}

/** A tidied recipe in [p]'s own box, with its flags (as Tidy up leaves them: synced like any mark). */
function tidiedIn(p: Phone): Recipe {
  const r = p.data.recipes.save(tidied());
  p.data.tidyMarks.adopt(r.id, FLAGS, NOW);
  return r;
}

/** The family box as the server keeps it (familyRecipes.js): fields without anyone's marks, `tidy` beside them. */
class BoxServer implements FamilyBoxRemote {
  readonly docs = new Map<string, { fields: Record<string, unknown>; tidy: TidyRecord | null; by: string }>();
  readonly sent: { fields: Record<string, unknown>; tidy?: Record<string, number>; fromBox?: { familyId: string; id: string } }[] = [];
  constructor(readonly caller: () => string) {}
  private static readonly PRIVATE = ['id', '_ts', '_m', 'isDeleted', 'photoRef', 'favorite', 'rating', 'easeRating', 'cookedCount', 'makeSecondsTotal', 'makeTimedCount', 'boxId', 'notes', 'tidy'];
  listenIndex(_f: string, cb: (e: BoxEntry[]) => void): Closeable {
    cb([...this.docs].map(([i, d]) => ({ i, t: String(d.fields['title']), tg: [], m: null, s: null, ph: false, by: d.by })));
    return { close: () => {} };
  }
  async add(_f: string, rs: readonly { fields: Record<string, unknown>; photoRef: string | null; move: boolean; tidy?: Record<string, number>; fromBox?: { familyId: string; id: string } }[]) {
    this.sent.push(...rs);
    return rs.map((r) => {
      const fields = Object.fromEntries(Object.entries(r.fields).filter(([k]) => !BoxServer.PRIVATE.includes(k)));
      const id = `box${this.docs.size + 1}`.padEnd(24, '0');
      this.docs.set(id, { fields, tidy: TidyRecords.parse(r.tidy), by: this.caller() });
      return { outcome: 'added' as AddOutcome, id };
    });
  }
  async listPending() {
    return { owner: true, pending: [] };
  }
  async decide() {
    return { approved: 0, declined: 0, duplicates: [], left: 0 };
  }
  async remove(): Promise<void> {}
  async update(): Promise<'updated'> {
    return 'updated';
  }
  async fetchRecipe(_f: string, id: string): Promise<FetchedFamilyRecipe> {
    const d = this.docs.get(id)!;
    return { fields: JSON.parse(JSON.stringify(d.fields)) as Record<string, unknown>, photoJpeg: null, addedBy: d.by, tidy: d.tidy };
  }
  async exportPage() {
    return { recipes: [...this.docs].map(([id, d]) => ({ id, fields: JSON.parse(JSON.stringify(d.fields)) as Record<string, unknown>, tidy: d.tidy })), next: null };
  }
  async deleteOldList(): Promise<void> {}
}

const fam = (fid: string): Family => family(fid, 'Home', [familyMember('ann', 'Ann', null), familyMember('bob', 'Bob', null)]);

/** [p]'s view of a family (or friend group) box, wired as the app wires it (cloud.ts boxOver). */
function boxFor(p: Phone, server: BoxServer, fid = 'f1'): FamilyBox {
  const b = new FamilyBox({
    remote: server,
    family: new MutableStateFlow<Family | null>(fam(fid)),
    uid: new MutableStateFlow<string | null>(p.uid),
    recipes: p.data.recipes,
    transaction: (block) => p.data.db.transaction(block),
    tidyOf: (id) => p.data.tidyMarks.get(id),
    adoptTidy: (id, t) => p.data.tidyMarks.adopt(id, t, p.data.clock()),
  });
  b.start();
  open.push(b);
  return b;
}

const itemOf = (b: FamilyBox, id: string) => b.items.value.find((x) => x.key === id)!;

/** [p] has the copy, exactly, with the flags (synced as the recipe's own `tidy` field). */
function expectExactCopy(p: Phone, copy: Recipe, of: Recipe) {
  const saved = p.data.recipes.get(copy.id)!;
  expect(content(saved)).toEqual(content(of));
  expect(saved.boxId).toBe(MY_BOX);
  expect(p.data.tidyMarks.get(copy.id)).toEqual(FLAGS);
  expect(queued(p, `users/${p.uid}/recipes`, copy.id)['tidy']).toEqual(FLAGS);
  const up = queued(p, `users/${p.uid}/recipes`, copy.id);
  expect((up['steps'] as { text: string }[]).map((x) => x.text)).toEqual(of.steps.map((x) => x.text));
  expect((up['simplifiedSteps'] as { text: string }[]).map((x) => x.text)).toEqual(of.simplifiedSteps!.map((x) => x.text));
}

let ann: Phone;
let bob: Phone;
beforeEach(() => {
  ann = phone('ann');
  bob = phone('bob');
});

test('Me -> Family box -> Me: an add carries every field and the flags; a pull by another member gets them back exactly', async () => {
  let caller = 'ann';
  const server = new BoxServer(() => caller);
  const mine = tidiedIn(ann);
  const annBox = boxFor(ann, server);
  expect((await annBox.add([mine.id])).added).toBe(1);
  // What went up: the recipe as it stands, the flags beside it; the owner's marks are left out by the server.
  const [id, doc] = [...server.docs][0]!;
  expect(server.sent[0]!.tidy).toEqual(FLAGS);
  expect(content(FamilyBoxLists.decode(id, doc.fields)!)).toEqual(content(mine));
  expect(doc.fields['notes']).toBeUndefined();
  expect(doc.fields['rating']).toBeUndefined();

  // Bob pulls it into his box: everything as it stands, the flags with their times, and Bob's own marks (not Ann's).
  caller = 'bob';
  const bobBox = boxFor(bob, server);
  const bobsMarks: PersonalMarks = { rating: 3, easeRating: 2, favorite: true, notes: 'Bob says more salt.' };
  const pulled = await bobBox.pull(itemOf(bobBox, id), bobsMarks);
  expectExactCopy(bob, pulled, mine);
  expect(marksOf(bob.data.recipes.get(pulled.id)!)).toEqual(bobsMarks);

  // And with no marks of his own: none (Ann's never travel).
  bob.data.recipes.delete(pulled.id);
  const plain = await bobBox.pull(itemOf(bobBox, id));
  expect(marksOf(bob.data.recipes.get(plain.id)!)).toEqual(NO_MARKS);
  expect(bob.data.tidyMarks.get(plain.id)).toEqual(FLAGS);
});

test('Me -> Family box as a Move: the flags and every field arrive before the recipe leaves My box', async () => {
  const server = new BoxServer(() => 'ann');
  const mine = tidiedIn(ann);
  const s = await boxFor(ann, server).add([mine.id], { move: true });
  expect(s.moved).toBe(1);
  expect(ann.data.recipes.get(mine.id)).toBeNull();
  const [id, doc] = [...server.docs][0]!;
  expect(doc.tidy).toEqual(FLAGS);
  expect(content(FamilyBoxLists.decode(id, doc.fields)!)).toEqual(content(mine));
});

test('Family box -> Me, Copy all on leaving: each copy exactly, with its flags and the leaver\'s own marks', async () => {
  const server = new BoxServer(() => 'ann');
  const mine = tidiedIn(ann);
  await boxFor(ann, server).add([mine.id]);
  const plain = ann.data.recipes.save(recipe('', 'Plain toast', { steps: [step('Toast it.')] }));
  await boxFor(ann, server).add([plain.id]);
  const [soupId] = [...server.docs.keys()];
  const bobBox = boxFor(bob, server);
  const bobsMarks: PersonalMarks = { rating: 4, easeRating: null, favorite: false, notes: 'Doubles well.' };
  expect(await bobBox.copyAll(undefined, (boxId) => (boxId === soupId ? bobsMarks : null))).toBe(2);
  const soup = bob.data.recipes.all().find((r) => r.title === mine.title)!;
  expectExactCopy(bob, soup, mine);
  expect(marksOf(soup)).toEqual(bobsMarks);
  const toast = bob.data.recipes.all().find((r) => r.title === 'Plain toast')!;
  expect(bob.data.tidyMarks.get(toast.id)).toBeNull();
  expect(marksOf(toast)).toEqual(NO_MARKS);
});

test('Family box -> Friend Group box (Copy to): the recipe as it stands and its flags, with where it came from', async () => {
  const family = new BoxServer(() => 'ann');
  const mine = tidiedIn(ann);
  await boxFor(ann, family).add([mine.id]);
  const [id] = [...family.docs.keys()];
  const bobFamily = boxFor(bob, family);
  const opened = await bobFamily.openWithTidy(itemOf(bobFamily, id!));
  expect(opened.tidy).toEqual(FLAGS);
  const friends = new BoxServer(() => 'bob');
  const friendBox = boxFor(bob, friends, 'friends1');
  expect(await friendBox.addCopy(opened.recipe, { familyId: 'f1', id: id! }, opened.tidy)).toBe('added');
  expect(friends.sent[0]!.tidy).toEqual(FLAGS);
  expect(friends.sent[0]!.fromBox).toEqual({ familyId: 'f1', id });
  const [, doc] = [...friends.docs][0]!;
  expect(content(FamilyBoxLists.decode('x', doc.fields)!)).toEqual(content(mine));
  expect(doc.tidy).toEqual(FLAGS);
});

// ------------------------------------------------------------------------------------------------ Cooking Classes

function classesFor(p: Phone, remote: FakeGroupsRemote): GroupsRepository {
  const g = new GroupsRepository(p.auth, () => remote, new InMemoryGroupsCache(), p.data.syncOutbox, () => NOW);
  open.push(g);
  return g;
}
const okGroup = (r: GroupResult): Group => {
  if (r.kind !== 'Ok') throw new Error(r.kind);
  return r.group!;
};

/** The class's copy as the server has it: what [p] queued for it, read back like the app reads a group doc. */
function classCopy(p: Phone, gid: string, id: string) {
  const fields = new Map(Object.entries(queued(p, `groups/${gid}/recipes`, id)).map(([k, v]) => [k, kx.from(v)] as const));
  return GroupDocs.parseRecipe(gid, id, fields, {})!;
}

test('Me -> Cooking Class -> Me: a share writes every field and the flags; Copy to > My box brings them back exactly', async () => {
  const remote = new FakeGroupsRemote({ now: () => NOW, currentMember: () => groupMember('ann', 'Ann') });
  const annClasses = classesFor(ann, remote);
  const g = okGroup(await annClasses.create('Class'));
  const mine = tidiedIn(ann);
  expect((await annClasses.shareRecipe(g.id, mine, ann.data.tidyMarks.get(mine.id))).kind).toBe('Ok');
  const there = classCopy(ann, g.id, mine.id);
  expect(there.tidy).toEqual(FLAGS);
  expect(content(there.recipe)).toEqual(content(mine));
  // The owner's private marks stay home.
  expect([there.recipe.notes, there.recipe.favorite, there.recipe.rating]).toEqual(['', false, null]);
  // Shown at once, flags and all, before the outbox drains.
  expect(annClasses.recipesNow(g.id).find((x) => x.recipe.id === mine.id)!.tidy).toEqual(FLAGS);

  // Bob copies the class's copy into his box (GroupsScreens' Copy to > My box): exact, flagged, his own marks on it.
  const bobsMarks: PersonalMarks = { rating: null, easeRating: 5, favorite: true, notes: 'Kids loved it.' };
  const copy = bob.data.recipes.save(GroupRecipes.myCopy(there, newId(), bobsMarks, 4));
  bob.data.tidyMarks.adopt(copy.id, there.tidy, NOW);
  expectExactCopy(bob, copy, mine);
  expect(marksOf(bob.data.recipes.get(copy.id)!)).toEqual({ ...bobsMarks, rating: 4 });
});

test('Cooking Class -> another class, and -> the family box: the copy as it stands, with the class copy\'s flags', async () => {
  const remote = new FakeGroupsRemote({ now: () => NOW, currentMember: () => groupMember('ann', 'Ann') });
  const annClasses = classesFor(ann, remote);
  const g1 = okGroup(await annClasses.create('Class one'));
  const g2 = okGroup(await annClasses.create('Class two'));
  const mine = tidiedIn(ann);
  await annClasses.shareRecipe(g1.id, mine, ann.data.tidyMarks.get(mine.id));
  const there = classCopy(ann, g1.id, mine.id);

  // CopyTo.tsx for someone else's recipe: a new copy shared by you, with the flags it had.
  const copy = { ...FamilyBoxLists.pulledCopy(there.recipe, null), id: newId() };
  await annClasses.shareRecipe(g2.id, copy, there.tidy);
  const second = classCopy(ann, g2.id, copy.id);
  expect(second.tidy).toEqual(FLAGS);
  expect(content(second.recipe)).toEqual(content(mine));

  const server = new BoxServer(() => 'ann');
  expect(await boxFor(ann, server).addCopy(there.recipe, null, there.tidy)).toBe('added');
  const [, doc] = [...server.docs][0]!;
  expect(doc.tidy).toEqual(FLAGS);
  expect(content(FamilyBoxLists.decode('x', doc.fields)!)).toEqual(content(mine));
});

test("a share without flags leaves the class copy's own flags alone (Tidy up on a class saves them itself)", async () => {
  const remote = new FakeGroupsRemote({ now: () => NOW, currentMember: () => groupMember('ann', 'Ann') });
  const annClasses = classesFor(ann, remote);
  const g = okGroup(await annClasses.create('Class'));
  const mine = ann.data.recipes.save(tidied());
  await annClasses.shareRecipe(g.id, mine);
  expect(queued(ann, `groups/${g.id}/recipes`, mine.id)['tidy']).toBeUndefined();
});

// ------------------------------------------------------------------------------------------------ the family plan

test('Family plan -> Me: a planned recipe\'s snapshot carries the whole recipe and its flags; Save a copy keeps them', async () => {
  const tidyOf = (p: Phone) => ({ get: (id: string) => p.data.tidyMarks.get(id), adopt: (id: string, t: TidyRecord, at: number) => p.data.tidyMarks.adopt(id, t, at) });
  const annRemote = new FakeFamilyRemote('ann', 'Ann');
  const annFamily = new FamilyService(annRemote, ann.auth, ann.data.familyRoute, new FamilyTables(ann.data.db), ann.data.recipes, ann.data.plan, ann.data.grocery, { now: () => NOW, tidy: tidyOf(ann) });
  annRemote.seed('f1', 'Home', { ann: 'Ann', bob: 'Bob' }, true);
  annFamily.start();
  open.push({ close: () => annFamily.close() });
  const mine = tidiedIn(ann);
  for (let i = 0; i < 200 && annFamily.family.value === null; i++) await new Promise((r) => setTimeout(r, 2));
  // Sounds good on it (planning it shares the same snapshot).
  expect(await annFamily.wish(mine)).not.toBeNull();
  const snap = annRemote.recipes.get('f1')!.get(mine.id)!;
  // Through Firestore and back.
  const doc = FamilyRecipes.fromDoc(mine.id, FamilyRecipes.toDoc(snap))!;
  expect(JSON.parse(doc.copy!).fields.notes).toBe(''); // nobody's marks in it

  const bobRemote = new FakeFamilyRemote('bob', 'Bob');
  const bobFamily = new FamilyService(bobRemote, bob.auth, bob.data.familyRoute, new FamilyTables(bob.data.db), bob.data.recipes, bob.data.plan, bob.data.grocery, { now: () => NOW, tidy: tidyOf(bob) });
  bobRemote.seed('f1', 'Home', { ann: 'Ann', bob: 'Bob' }, true);
  bobFamily.start();
  open.push({ close: () => bobFamily.close() });
  await bobRemote.putRecipe('f1', doc);
  for (let i = 0; i < 200 && !bobFamily.snapshots.value.has(mine.id); i++) await new Promise((r) => setTimeout(r, 2));
  const saved = bobFamily.saveToMyBox(mine.id)!;
  expect(saved.id).not.toBe(mine.id);
  expectExactCopy(bob, saved, mine);
  expect(marksOf(bob.data.recipes.get(saved.id)!)).toEqual(NO_MARKS);

  // Shared again by an app that doesn't know `copy` (a merge write: new sharedAt, the old copy text left behind):
  // the stale copy is ignored and the snapshot's own fields are used.
  const stale = FamilyRecipes.fromDoc(mine.id, { ...FamilyRecipes.toDoc(snap), title: 'Renamed soup', sharedAt: NOW + 5 })!;
  expect(FamilyRecipes.whole(stale)).toBeNull();
  expect(FamilyRecipes.toRecipe(stale).title).toBe('Renamed soup');
  expect(FamilyRecipes.toRecipe(stale).simplifiedSteps).toBeNull();
});

test('pulledCopy keeps the original steps, the simplified ones and every edit; only marks and box details go', () => {
  const r = copyRecipe(tidied(), { id: 'x', createdAt: 5, updatedAt: 6, makeSecondsTotal: 600, makeTimedCount: 2 });
  const c = FamilyBoxLists.pulledCopy(r, null);
  expect(content(c)).toEqual(content(r));
  expect([c.id, c.favorite, c.rating, c.easeRating, c.notes, c.cookedCount, c.makeSecondsTotal, c.createdAt]).toEqual(['', false, null, null, '', 0, 0, 0]);
});

test("a snapshot the website shared (its own copy text: the recipe doc's fields) saves as exactly in the app", () => {
  // web/src/model.js snapshotCopy: the doc's fields minus marks and stamps, flags beside, at = the snapshot's sharedAt.
  const mine = copyRecipe(tidied(), { id: 'web1' });
  const docFields = Object.fromEntries(
    [...SyncMappers.recipeFields(mine)].map(([k, v]) => [k, jsonToFirestoreValue(v)]).filter(([k]) => !['favorite', 'rating', 'easeRating', 'notes', 'cookedCount', 'boxId', 'makeSecondsTotal', 'makeTimedCount', 'photoRef'].includes(k as string)),
  );
  const at = NOW + 9;
  const snap = FamilyRecipes.fromDoc('web1', { title: mine.title, ingredients: ['2 cups chicken stock'], steps: ['Boil.'], sharedAt: at, copy: JSON.stringify({ at, fields: docFields, tidy: FLAGS }) })!;
  const whole = FamilyRecipes.whole(snap)!;
  expect(content(whole.recipe)).toEqual(content(mine));
  expect(whole.tidy).toEqual(FLAGS);
  expect(marksOf(whole.recipe)).toEqual(NO_MARKS);
});
