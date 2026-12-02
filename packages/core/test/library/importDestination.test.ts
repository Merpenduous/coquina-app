// Import goes to the box the Recipes tab shows (Todd, 2026-12-02): which box, the fallback to My box, and the send
// through the family box's own Move path (or a Cooking Class share).
import { expect, test } from 'vitest';
import { family, familyMember, type Family } from '../../src/family/family';
import { FamilyBox, type AddOutcome, type FamilyBoxRemote } from '../../src/family/familyBox';
import { GroupResults, type GroupResult } from '../../src/groups/groups';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { BoxRefs, ImportDestinations, sendImported, sentToBoxText, type ImportBoxes, type ImportSinks, type ImportTarget } from '../../src/library/importDestination';
import { IngredientParser } from '../../src/parse/parsing';
import { recipe, type Recipe } from '../../src/model/models';

const boxes: ImportBoxes = {
  signedIn: true,
  family: true,
  friends: [{ id: 'fg1', name: 'Supper Club' }],
  classes: [
    { id: 'c1', name: 'Knife Skills' },
    { id: 'c2', name: 'Teacher Only', canAdd: false },
  ],
};

test('resolve: the box asked for when the person can add there', () => {
  expect(ImportDestinations.resolve('', boxes)).toEqual({ target: { kind: 'me' }, wanted: '', fallback: null });
  expect(ImportDestinations.resolve('family', boxes).target).toEqual({ kind: 'family', name: 'Family' });
  expect(ImportDestinations.resolve(BoxRefs.friends('fg1'), boxes).target).toEqual({ kind: 'friends', id: 'fg1', name: 'Supper Club' });
  expect(ImportDestinations.resolve('c1', boxes).target).toEqual({ kind: 'class', id: 'c1', name: 'Knife Skills' });
});

test('resolve: falls back to My box, and says why', () => {
  const out = (wanted: string, b: ImportBoxes = boxes) => {
    const d = ImportDestinations.resolve(wanted, b);
    return [d.target.kind, d.wanted, d.fallback];
  };
  expect(out('family', { ...boxes, family: false })).toEqual(['me', 'family', "You're not in a family right now. It goes in My recipes instead."]);
  expect(out('family', { ...boxes, signedIn: false })).toEqual(['me', 'family', 'Sign in to add to a shared box. It goes in My recipes instead.']);
  expect(out(BoxRefs.friends('gone'))).toEqual(['me', 'friends:gone', "You're not in that group any more. It goes in My recipes instead."]);
  expect(out('nope')).toEqual(['me', 'nope', "You're not in that group any more. It goes in My recipes instead."]);
  expect(out('c2')).toEqual(['me', 'c2', 'Only the teacher adds recipes to Teacher Only. It goes in My recipes instead.']);
  // My box never falls back, signed in or not.
  expect(out('', { ...boxes, signedIn: false })).toEqual(['me', '', null]);
});

test('options: My box first, then the family, friend groups and the classes one may add to; signed out only My box', () => {
  expect(ImportDestinations.options(boxes).map(ImportDestinations.label)).toEqual(['My recipes', 'Family', 'Supper Club', 'Knife Skills']);
  expect(ImportDestinations.options({ ...boxes, signedIn: false })).toEqual([{ kind: 'me' }]);
  for (const t of ImportDestinations.options(boxes)) expect(ImportDestinations.resolve(BoxRefs.of(t), boxes).target).toEqual(t);
});

test('labels: "Adding to:" line and the save button', () => {
  expect(ImportDestinations.adding({ kind: 'family', name: 'Family' })).toBe('Adding to: Family');
  expect(ImportDestinations.adding({ kind: 'me' })).toBe('Adding to: My recipes');
  expect(ImportDestinations.saveLabel({ kind: 'me' })).toBe('Save to my box');
  expect(ImportDestinations.saveLabel({ kind: 'class', id: 'c1', name: 'Knife Skills' })).toBe('Save to Knife Skills');
  expect(BoxRefs.friendsId('friends:')).toBeNull();
  expect(BoxRefs.friendsId('family')).toBeNull();
});

const fam = (kind?: string): Family => ({ ...family('f1', 'Ours', [familyMember('ann', 'ANN', null), familyMember('bob', 'BOB', null)]), ...(kind ? { kind } : {}) }) as Family;

function remote(outcome: (title: string) => AddOutcome, fail = false) {
  const sent: { title: unknown; move: boolean; photoJpeg?: string }[] = [];
  const r: FamilyBoxRemote = {
    listenIndex: (_f, cb) => (cb([]), { close: () => {} }),
    add: async (_f, rs) => {
      if (fail) throw new Error("You're not in that family any more.");
      sent.push(...rs.map((x) => ({ title: x.fields['title'], move: x.move, photoJpeg: x.photoJpeg })));
      return rs.map((x) => ({ outcome: outcome(String(x.fields['title'])), id: 'boxid' }));
    },
    listPending: async () => ({ owner: true, pending: [] }),
    decide: async () => ({ approved: 0, declined: 0, duplicates: [], left: 0 }),
    remove: async () => {},
    update: async () => 'updated',
    fetchRecipe: async () => ({ fields: {}, photoJpeg: null, addedBy: null }),
    exportPage: async () => ({ recipes: [], next: null }),
    deleteOldList: async () => {},
  };
  return { r, sent };
}

function world(mine: Recipe[], outcome: (title: string) => AddOutcome = () => 'added', o: { fail?: boolean; encode?: boolean } = {}) {
  const myBox = new Map(mine.map((r) => [r.id, r]));
  const { r, sent } = remote(outcome, o.fail === true);
  const fb = new FamilyBox({
    remote: r,
    family: new MutableStateFlow<Family | null>(fam()),
    uid: new MutableStateFlow<string | null>('ann'),
    recipes: { get: (id) => myBox.get(id) ?? null, all: () => [...myBox.values()], save: (x) => x, addNew: () => {}, delete: (id) => void myBox.delete(id) },
    ...(o.encode === true ? { encodePhoto: async () => new Uint8Array([0xff, 0xd8, 1]) } : {}),
  });
  fb.start();
  const shares: [string, string][] = [];
  let shareResult: GroupResult = GroupResults.ok();
  const sinks: ImportSinks = {
    box: (t) => (t.kind === 'family' ? fb : null),
    shareWithGroup: async (gid, x) => {
      shares.push([gid, x.id]);
      return shareResult;
    },
    recipe: (id) => myBox.get(id) ?? null,
  };
  return { myBox, sent, sinks, shares, setShare: (g: GroupResult) => (shareResult = g) };
}

const FAMILY: ImportTarget = { kind: 'family', name: 'Family' };
const ing = (raw: string) => IngredientParser.parse(raw);

test('family: the recipe goes through Move to family and leaves My box (no copy left behind)', async () => {
  const w = world([recipe('r1', 'Soup', { ingredients: [ing('1 onion')] })]);
  const d = await sendImported(FAMILY, ['r1'], w.sinks);
  expect(w.sent).toEqual([{ title: 'Soup', move: true, photoJpeg: undefined }]);
  expect([...w.myBox.keys()]).toEqual([]);
  expect(d).toEqual({ text: 'Added to the family box.', inMyBox: [] });
});

test("family: a member's recipe waits for the owner in My box", async () => {
  const w = world([recipe('r1', 'Soup')], () => 'pending');
  const d = await sendImported(FAMILY, ['r1'], w.sinks);
  expect(d.inMyBox).toEqual(['r1']);
  expect(d.text).toBe("Sent to the family's owner for approval. It waits in My recipes until then.");
});

test('family: a recipe the box already has is not left in My box as a stray copy, unless its photo is only here', async () => {
  const w = world([recipe('r1', 'Soup'), recipe('r2', 'Snapped', { photo: 'file:///data/files/recipe-photos/s.jpg' })], () => 'duplicate', { encode: true });
  const d = await sendImported(FAMILY, ['r1', 'r2'], w.sinks);
  expect(d.inMyBox).toEqual(['r2']);
  expect(d.text).toBe('2 recipes already in the family box. 1 recipe stayed in My recipes too: their photos are only on this phone.');
});

test('family: a phone-only photo (Snap) goes along and the recipe still leaves My box', async () => {
  const w = world([recipe('r1', 'Snapped', { photo: 'file:///data/files/recipe-photos/s.jpg' })], () => 'added', { encode: true });
  const d = await sendImported(FAMILY, ['r1'], w.sinks);
  expect(w.sent[0]!.photoJpeg).toBe('/9gB');
  expect(d.inMyBox).toEqual([]);
});

test("family: the box can't be reached -> it stays in My box and says so; the box gone -> the same", async () => {
  const w = world([recipe('r1', 'Soup')], () => 'added', { fail: true });
  const d = await sendImported(FAMILY, ['r1'], w.sinks);
  expect(d).toEqual({ text: "It's in My recipes: You're not in that family any more. Use Select, Move to try again later.", inMyBox: ['r1'] });
  const gone = await sendImported({ kind: 'friends', id: 'x', name: 'Supper Club' }, ['r1'], w.sinks);
  expect(gone).toEqual({ text: "It's in My recipes: Supper Club isn't available right now.", inMyBox: ['r1'] });
});

test('Cooking Class: saved in My box and shared with the group; a failed share says so', async () => {
  const w = world([recipe('r1', 'Soup')]);
  const cls: ImportTarget = { kind: 'class', id: 'c1', name: 'Knife Skills' };
  expect(await sendImported(cls, ['r1'], w.sinks)).toEqual({ text: 'Saved in My recipes and shared with Knife Skills.', inMyBox: ['r1'] });
  expect(w.shares).toEqual([['c1', 'r1']]);
  w.setShare(GroupResults.needsSignIn);
  expect((await sendImported(cls, ['r1'], w.sinks)).text).toBe("It's in My recipes: sharing with Knife Skills didn't work. Share it from the recipe page later.");
});

test('My box: nothing is sent', async () => {
  const w = world([recipe('r1', 'Soup')]);
  expect(await sendImported({ kind: 'me' }, ['r1'], w.sinks)).toEqual({ text: '', inMyBox: ['r1'] });
  expect(w.sent).toEqual([]);
});

test('sentToBoxText: many recipes, a friend group by name', () => {
  const s = { added: 3, updated: 1, pending: 0, duplicates: ['a'], moved: 4, photoKept: [], failed: 2 };
  expect(sentToBoxText({ kind: 'friends', id: 'g', name: 'Supper Club' }, s, 7)).toBe(
    "4 recipes added to Supper Club. 1 recipe already in Supper Club. 2 recipes didn't go; they're in My recipes. Use Select, Move to try again.",
  );
});

// Todd (2026-12-02): "shared recipe open in the last box you used". Right after a start the family and groups load a
// moment later; the box remembered from last time waits for them instead of counting as gone.
test('resolve while the boxes load: the remembered box waits (named as last shown); once loaded, it is there or falls back', () => {
  const none: ImportBoxes = { signedIn: true, family: false, friends: [], classes: [], loaded: false };
  expect(ImportDestinations.resolve('family', none)).toEqual({ target: { kind: 'family', name: 'Family' }, wanted: 'family', fallback: null, waiting: true });
  expect(ImportDestinations.resolve(BoxRefs.friends('fg1'), none, 'Supper Club')).toEqual({ target: { kind: 'friends', id: 'fg1', name: 'Supper Club' }, wanted: 'friends:fg1', fallback: null, waiting: true });
  expect(ImportDestinations.resolve('c1', none).target).toEqual({ kind: 'class', id: 'c1', name: 'your group' });
  // My box never waits; signed out never waits
  expect(ImportDestinations.resolve('', none).waiting).toBeUndefined();
  expect(ImportDestinations.resolve('family', { ...none, signedIn: false }).fallback).toBe('Sign in to add to a shared box. It goes in My recipes instead.');
  // there as soon as it is listed, even before everything has loaded
  expect(ImportDestinations.resolve('family', { ...none, family: true })).toEqual({ target: { kind: 'family', name: 'Family' }, wanted: 'family', fallback: null });
  // loaded and not there: My box, and why (a box left since)
  expect(ImportDestinations.resolve('family', { ...none, loaded: true }).fallback).toBe("You're not in a family right now. It goes in My recipes instead.");
  expect(ImportDestinations.resolve(BoxRefs.friends('gone'), { ...none, loaded: true }, 'Old Club').target).toEqual({ kind: 'me' });
  // a teacher-only class never waits once it is listed
  expect(ImportDestinations.resolve('c2', { ...boxes, loaded: false }).fallback).toBe('Only the teacher adds recipes to Teacher Only. It goes in My recipes instead.');
  expect(ImportDestinations.remembered('friends:', null)).toBeNull();
  expect(ImportDestinations.remembered('', 'x')).toBeNull();
});
