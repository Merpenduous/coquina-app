// Twin of coquina_flutter test/services/groups/groups_repository_test.dart and group_docs_test.dart (Kotlin
// GroupsRepositoryTest, GroupDocsTest, FirestoreGroupsRemoteTest).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser, type AuthUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { kx, type JsonElement } from '../../src/kotlin/jsonElement';
import { FakeGroupsRemote } from '../../src/groups/fakeGroupsRemote';
import { FileGroupsCache, GroupDocs, GroupRemovalWrites, GroupsSnapshots, InMemoryGroupsCache } from '../../src/groups/groupDocs';
import { group, groupMember, groupRecipe, groupRecipeFromJson, groupRecipeToJson, GroupRecipes, GroupResults, Groups, InviteCodes, type Group, type GroupResult, type GroupsRemote } from '../../src/groups/groups';
import { GroupsRepository } from '../../src/groups/groupsRepository';
import { copyRecipe, MY_BOX, recipe } from '../../src/model/models';
import { IngredientParser } from '../../src/parse/parsing';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

const ann: AuthUser = authUser('ann', 'ann@example.com', 'Ann', null);
const bob: AuthUser = authUser('bob', 'bob@example.com', 'Bob', null);
let auth: FakeAuthService;
let remote: FakeGroupsRemote;
let data: DataContainer;
let groups: GroupsRepository;
const made: GroupsRepository[] = [];

const repo = (r: GroupsRemote | null = remote, cache = new InMemoryGroupsCache()): GroupsRepository => {
  const g = new GroupsRepository(auth, () => r, cache, data.syncOutbox, () => 1700000000000);
  made.push(g);
  return g;
};

beforeEach(() => {
  auth = new FakeAuthService();
  remote = new FakeGroupsRemote({
    now: () => 1700000000000,
    currentMember: () => {
      const u = auth.signedInUser.value;
      return u === null ? null : groupMember(u.uid, u.displayName ?? '?');
    },
  });
  data = DataContainer.inMemory(nodeSql(), nodeSql(), { auth });
  groups = repo();
});
afterEach(() => made.splice(0).forEach((g) => g.close()));

const ok = (r: GroupResult): Group => {
  if (r.kind !== 'Ok') throw new Error(`expected Ok, got ${GroupResults.toString(r)}`);
  return r.group!;
};
const fieldsOf = (fieldsJson: string): Map<string, JsonElement> => {
  const e = kx.parse(fieldsJson);
  return new Map((e as unknown as { content: Map<string, JsonElement> }).content);
};

test('signed out has only My box and needs sign-in', async () => {
  expect(groups.boxes.value.map((b) => b.id)).toEqual([MY_BOX]);
  expect(await groups.create('Family')).toEqual(GroupResults.needsSignIn);
  expect(await groups.join('ABCD2345')).toEqual(GroupResults.needsSignIn);
  expect(await groups.shareRecipe('g', recipe('r', 'Pie'))).toEqual(GroupResults.needsSignIn);
  expect(data.db.syncOutbox.count()).toBe(0);
});

test('create makes you owner with an invite and a box', async () => {
  auth.setUser(ann);
  const r = await groups.create('  Family  ');
  const g = ok(r);
  expect(g.name).toBe('Family');
  expect(Groups.isOwner(g, 'ann')).toBe(true);
  expect(g.members.map((m) => m.role)).toEqual(['OWNER']);
  expect(InviteCodes.isValidShape(g.inviteCode!)).toBe(true);
  expect(g.inviteExpiresAt).toBe(1700000000000 + InviteCodes.EXPIRY_MILLIS);
  expect(g.id.startsWith('group-')).toBe(false);
  expect(remote.inviteFor(g.inviteCode!)).toBe(g.id);
  expect(groups.boxes.value.map((b) => b.name)).toEqual(['My box', 'Family']);
  expect((await groups.create('   ')).kind).toBe('Failed');
});

test('join by code, leave, and owner admin', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Supper Club'));
  const code = g.inviteCode!;
  auth.setUser(bob);
  expect(await groups.join('nope')).toEqual(GroupResults.failed(GroupResults.BAD_CODE_MESSAGE));
  expect((await groups.join('ZZZZ2345')).kind).toBe('Failed');
  const joined = await groups.join(InviteCodes.display(code).toLowerCase());
  expect(joined.kind === 'Ok' && joined.message).toBe('You joined "Supper Club". Its recipes are under Recipes > Supper Club. The teacher adds them; you can vote and copy any to My box.');
  expect(groups.group(g.id)).not.toBeNull();
  expect((await groups.rename(g.id, 'Mine')).kind).toBe('Failed');
  expect((await groups.regenerateInvite(g.id)).kind).toBe('Failed');

  auth.setUser(ann);
  expect(Groups.isMember(groups.group(g.id)!, 'bob')).toBe(true);
  const rotated = ok(await groups.regenerateInvite(g.id));
  expect(rotated.inviteCode).not.toBe(code);
  expect(remote.inviteFor(code)).toBeNull();
  expect((await groups.leave(g.id)).kind).toBe('Failed');
  const before = groups.group(g.id)!.inviteCode!;
  const after = ok(await groups.removeMember(g.id, 'bob'));
  expect(remote.group(g.id)!.members.map((m) => m.uid)).toEqual(['ann']);
  expect(after.inviteCode).not.toBe(before);
  expect(after.inviteCode).toBe(remote.group(g.id)!.inviteCode);
  expect(groups.group(g.id)!.inviteCode).toBe(after.inviteCode);
  expect(remote.inviteFor(before)).toBeNull();
  auth.setUser(bob);
  expect(await groups.join(after.inviteCode!)).toEqual(GroupResults.failed(FakeGroupsRemote.REMOVED));
  auth.setUser(ann);
  expect((await groups.rename(g.id, 'Sunday Supper')).kind).toBe('Ok');
  expect(remote.group(g.id)!.name).toBe('Sunday Supper');
  expect((await groups.leave(g.id)).kind).toBe('Ok');
  expect(remote.group(g.id)).toBeNull();
  expect(groups.boxes.value.map((b) => b.id)).toEqual([MY_BOX]);
});

test('remove member takes the invite code from the remote, not the stale copy', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Supper Club'));
  auth.setUser(bob);
  await groups.join(g.inviteCode!);
  auth.setUser(ann);
  const serverCode = 'QRST2345';
  const rotating: GroupsRemote = Object.assign(Object.create(remote) as GroupsRemote, {
    removeMember: (groupId: string, uid: string, rotation?: { oldCode: string | null; newCode: string; expiresAt: number } | null) =>
      remote.removeMember(groupId, uid, { ...rotation!, newCode: serverCode }),
  });
  const g2 = repo(rotating);
  expect(Groups.isMember(g2.group(g.id)!, 'bob')).toBe(true);
  const after = ok(await g2.removeMember(g.id, 'bob'));
  expect(after.inviteCode).toBe(serverCode);
  expect(g2.group(g.id)!.inviteCode).toBe(serverCode);
  expect(after.members.map((m) => m.uid)).toEqual(['ann']);
});

test('offline join says so', async () => {
  auth.setUser(bob);
  remote.offline = true;
  expect(await groups.join('ABCD2345')).toEqual(GroupResults.failed(GroupResults.OFFLINE_JOIN_MESSAGE));
});

test('share and vote queue in the outbox and show at once', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  const mine = data.recipes.save(recipe('', 'Tomato soup', { favorite: true, rating: 2, notes: 'secret', photo: 'content://x', ingredients: [IngredientParser.parse('2 tomatoes')] }));
  const shared = await groups.shareRecipe(g.id, mine);
  expect(shared.kind === 'Ok' && shared.message).toBe('Shared with "Family".');
  const shown = groups.recipesNow(g.id)[0]!;
  expect([shown.recipe.title, shown.ownerUid, shown.ownerName]).toEqual(['Tomato soup', 'ann', 'Ann']);
  await groups.vote(g.id, mine.id, 5);
  expect(GroupRecipes.myVote(groups.recipesNow(g.id)[0]!, 'ann')).toBe(5);

  const queued = data.db.syncOutbox.next(10);
  const share = queued.find((it) => it.collection === `groups/${g.id}/recipes`)!;
  expect(share.docId).toBe(mine.id);
  const fields = fieldsOf(share.fieldsJson);
  expect(kx.toString(fields.get('ownerUid')!)).toBe('"ann"');
  expect(kx.toString(fields.get('title')!)).toBe('"Tomato soup"');
  expect(kx.booleanOrNull(fields.get('favorite'))).not.toBe(true);
  expect([undefined, '""'].includes(fields.get('notes') === undefined ? undefined : kx.toString(fields.get('notes')!))).toBe(true);
  expect([undefined, 'null'].includes(fields.get('rating') === undefined ? undefined : kx.toString(fields.get('rating')!))).toBe(true);
  expect([undefined, 'null'].includes(fields.get('photo') === undefined ? undefined : kx.toString(fields.get('photo')!))).toBe(true);
  const vote = queued.find((it) => it.collection === `groups/${g.id}/recipes/${mine.id}/ratings`)!;
  expect(vote.docId).toBe('ann');
  expect(kx.toString(fieldsOf(vote.fieldsJson).get('stars')!)).toBe('5');
  expect(data.recipes.get(mine.id)!.favorite).toBe(true);
});

test('no name on the sign-in: the group sees "A Coquina cook" as member and sharer, never part of the email', async () => {
  auth.setUser(authUser('cat', 'cat.fakename@example.com', null, null));
  const g = ok(await groups.create('Family'));
  expect(g.members.find((m) => m.uid === 'cat')!.name).toBe('A Coquina cook');
  const mine = data.recipes.save(recipe('', 'Tomato soup'));
  expect((await groups.shareRecipe(g.id, mine)).kind).toBe('Ok');
  expect(groups.recipesNow(g.id)[0]!.ownerName).toBe('A Coquina cook');
  const all = data.db.syncOutbox.next(50).map((it) => it.fieldsJson).join('\n');
  expect(all).not.toContain('cat.fakename');
  expect(all).toContain('A Coquina cook');
});

test('a full sign-in name shows to the group as the first name only', async () => {
  auth.setUser(authUser('dee', 'dee@example.com', 'Dee Fakename', null));
  const g = ok(await groups.create('Family'));
  expect(g.members.find((m) => m.uid === 'dee')!.name).toBe('Dee');
  const mine = data.recipes.save(recipe('', 'Pie'));
  await groups.shareRecipe(g.id, mine);
  expect(groups.recipesNow(g.id)[0]!.ownerName).toBe('Dee');
});

test("the server copy replaces the pending one, and others' votes average", async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  const r = recipe('r1', 'Pie');
  await groups.shareRecipe(g.id, r);
  await groups.vote(g.id, 'r1', 4);
  const pendingAt = groups.recipesNow(g.id)[0]!.sharedAt;
  const seen: number[] = [];
  const sub = groups.observeRecipes(g.id, (l) => seen.push(l[0] === undefined ? 0 : GroupRecipes.voteCount(l[0])));
  remote.putRecipe(groupRecipe(g.id, copyRecipe(r, { boxId: g.id }), 'ann', { ownerName: 'Ann', sharedAt: pendingAt, votes: { ann: 4, cat: 2 } }));
  sub.close();
  expect(seen[seen.length - 1]).toBe(2);
  const now = groups.recipesNow(g.id)[0]!;
  expect(GroupRecipes.average(now)).toBeCloseTo(3.0, 9);
  expect(GroupRecipes.myVote(now, 'ann')).toBe(4);
});

test('invite links become pending joins', () => {
  expect(groups.offerJoinLink('https://example.com')).toBe(false);
  expect(groups.offerJoinLink(null)).toBe(false);
  expect(groups.offerJoinLink('coquina://join/ABCD2345')).toBe(true);
  expect(groups.consumeJoinCode()).toBe('ABCD2345');
  expect(groups.pendingJoinCode.value).toBeNull();
});

test('groups come from the cache for the same account; no server says so', async () => {
  const cache = new InMemoryGroupsCache();
  cache.save('ann', { groups: [group('cached1', 'Cached', 'ann', { members: [groupMember('ann', 'Ann', { role: 'OWNER' })] })], recipes: {}, pendingShares: [], pendingVotes: [] });
  auth.setUser(ann);
  const offline = repo(null, cache);
  expect(offline.groups.value.map((g) => g.name)).toEqual(['Cached']);
  expect(offline.boxes.value.map((b) => b.name)).toEqual(['My box', 'Cached']);
  expect(await offline.create('Another')).toEqual(GroupResults.failed(GroupsRepository.noServer));
  auth.setUser(null);
  expect(offline.groups.value).toEqual([]);
});

test('unshare queues an isDeleted tombstone and hides the recipe at once; sharing again brings it back', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  const r = recipe('r1', 'Pie');
  await groups.shareRecipe(g.id, r);
  const sub = groups.observeRecipes(g.id, () => {});
  const sharedAt = groups.recipesNow(g.id)[0]!.sharedAt;
  remote.putRecipe(groupRecipe(g.id, copyRecipe(r, { boxId: g.id }), 'ann', { ownerName: 'Ann', sharedAt }));
  const out = await groups.unshareRecipe(g.id, 'r1');
  expect(out.kind === 'Ok' && out.message).toBe('Took "Pie" out of "Family".');
  expect(groups.recipesNow(g.id)).toEqual([]);
  const tomb = data.db.syncOutbox.next(10).filter((it) => it.collection === `groups/${g.id}/recipes`).pop()!;
  expect(tomb.docId).toBe('r1');
  expect([...fieldsOf(tomb.fieldsJson).keys()]).toEqual(['isDeleted']);
  await groups.shareRecipe(g.id, r);
  expect(groups.recipesNow(g.id).length).toBe(1);
  sub.close();
});

test("the owner may take out anyone's copy; another member may not", async () => {
  auth.setUser(bob);
  remote.seedGroup(
    group('g1', 'Family', 'ann', {
      members: [groupMember('ann', 'Ann', { role: 'OWNER' }), groupMember('bob', 'Bob'), groupMember('cat', 'Cat')],
      inviteCode: 'ABCD2345',
      inviteExpiresAt: 9007199254740991,
    }),
  );
  remote.putRecipe(groupRecipe('g1', recipe('r1', 'Pie', { boxId: 'g1' }), 'cat', { ownerName: 'Cat', sharedAt: 5 }));
  const sub = groups.observeRecipes('g1', () => {});
  expect(groups.recipesNow('g1').length).toBe(1);
  expect(await groups.unshareRecipe('g1', 'r1')).toEqual(GroupResults.failed(GroupsRepository.unshareNotYours));
  expect(groups.recipesNow('g1').length).toBe(1);
  sub.close();
  auth.setUser(ann);
  const sub2 = groups.observeRecipes('g1', () => {});
  expect(groups.group('g1')).not.toBeNull();
  expect(groups.recipesNow('g1').length).toBe(1);
  expect((await groups.unshareRecipe('g1', 'r1')).kind).toBe('Ok');
  expect(groups.recipesNow('g1')).toEqual([]);
  sub2.close();
});

test('only the teacher adds to a Cooking Class; a member keeps their earlier recipes and can still update them', async () => {
  // Todd (2026-12-02): "cooking class - add recipe is teacher only".
  remote.seedGroup(
    group('g1', 'Supper Club', 'ann', {
      members: [groupMember('ann', 'Ann', { role: 'OWNER' }), groupMember('bob', 'Bob')],
      inviteCode: 'ABCD2345',
      inviteExpiresAt: 9007199254740991,
    }),
  );
  // Bob shared Stew before the change: it stays, and he may still update it.
  remote.putRecipe(groupRecipe('g1', recipe('old', 'Stew', { boxId: 'g1' }), 'bob', { ownerName: 'Bob', sharedAt: 5 }));
  auth.setUser(bob);
  const sub = groups.observeRecipes('g1', () => {});
  const g = groups.group('g1')!;
  expect(Groups.canAdd(g, 'bob')).toBe(false);
  expect(Groups.canAdd(g, 'ann')).toBe(true);
  expect(Groups.canAdd(g, null)).toBe(false);
  expect(groups.canAddTo('g1')).toBe(false);
  expect(groups.canAddTo('nope')).toBe(false);
  const before = data.db.syncOutbox.count();
  expect(await groups.shareRecipe('g1', recipe('new', 'Pie'))).toEqual(GroupResults.failed('Only the teacher adds recipes to this class.'));
  expect(data.db.syncOutbox.count()).toBe(before); // nothing queued for the server to refuse
  expect(groups.recipesNow('g1').map((r) => r.recipe.id)).toEqual(['old']);
  expect((await groups.shareRecipe('g1', recipe('old', 'Stew, better'))).kind).toBe('Ok');
  expect(data.db.syncOutbox.count()).toBe(before + 1);
  // Taken out, it is gone: putting it back is adding it again, so it is the teacher's to do.
  expect((await groups.unshareRecipe('g1', 'old')).kind).toBe('Ok');
  expect(await groups.shareRecipe('g1', recipe('old', 'Stew'))).toEqual(GroupResults.failed(Groups.TEACHER_ONLY));
  sub.close();
  // The teacher adds.
  auth.setUser(ann);
  expect(groups.canAddTo('g1')).toBe(true);
  expect((await groups.shareRecipe('g1', recipe('t1', 'Bread'))).kind).toBe('Ok');
});

test('unshare and clearVote need sign-in and a group on this phone', async () => {
  expect(await groups.unshareRecipe('g', 'r')).toEqual(GroupResults.needsSignIn);
  expect(await groups.clearVote('g', 'r')).toEqual(GroupResults.needsSignIn);
  auth.setUser(ann);
  expect(await groups.unshareRecipe('nope', 'r')).toEqual(GroupResults.failed(GroupsRepository.gone));
  expect(await groups.clearVote('nope', 'r')).toEqual(GroupResults.failed(GroupsRepository.gone));
});

const ratingRows = (g: string, r: string) => data.db.syncOutbox.next(100).filter((it) => it.collection === `groups/${g}/recipes/${r}/ratings`);

test('clearVote drops the queued vote and its pending copy, and deletes it on the server', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  const r = recipe('r1', 'Pie');
  await groups.shareRecipe(g.id, r);
  const sub = groups.observeRecipes(g.id, () => {});
  remote.putRecipe(groupRecipe(g.id, copyRecipe(r, { boxId: g.id }), 'ann', { ownerName: 'Ann', sharedAt: 1, votes: { ann: 3, cat: 2 } }));
  await groups.vote(g.id, 'r1', 5);
  expect(ratingRows(g.id, 'r1').length).toBe(1);
  expect(GroupRecipes.myVote(groups.recipesNow(g.id)[0]!, 'ann')).toBe(5);
  expect((await groups.clearVote(g.id, 'r1')).kind).toBe('Ok');
  expect(ratingRows(g.id, 'r1')).toEqual([]);
  expect(GroupRecipes.myVote(groups.recipesNow(g.id)[0]!, 'ann')).toBeNull();
  expect(groups.recipesNow(g.id)[0]!.votes).toEqual({ cat: 2 });
  expect(data.db.syncOutbox.next(100).filter((it) => it.collection === `groups/${g.id}/recipes`).length).toBe(1);
  sub.close();
});

test('offline, clearVote fails and the vote keeps showing (still queued)', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  await groups.shareRecipe(g.id, recipe('r1', 'Pie'));
  await groups.vote(g.id, 'r1', 4);
  remote.offline = true;
  expect(await groups.clearVote(g.id, 'r1')).toEqual(GroupResults.failed(GroupsRepository.clearVoteFailed));
  expect(GroupRecipes.myVote(groups.recipesNow(g.id)[0]!, 'ann')).toBe(4);
  const rows = ratingRows(g.id, 'r1');
  expect(rows.map((it) => it.docId)).toEqual(['ann']);
  expect(kx.toString(fieldsOf(rows[0]!.fieldsJson).get('stars')!)).toBe('4');
});

test('the cache file is the Kotlin one and round-trips', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coquina-groups-')).replace(/\\/g, '/');
  try {
    const cache = new FileGroupsCache(nodeFiles, dir);
    expect(cache.fileFor('a.b/c_d-1')).toBe(`${dir}/groups/abc_d-1.json`);
    expect(cache.fileFor('../')).toBe(`${dir}/groups/user.json`);
    const s = {
      groups: [group('g', 'Fam', 'ann', { members: [groupMember('ann', 'Ann', { role: 'OWNER', joinedAt: 5 })], inviteCode: 'ABCD2345' })],
      recipes: { g: [groupRecipe('g', recipe('r1', 'Pie'), 'ann', { sharedAt: 3, votes: { ann: 4 } })] },
      pendingShares: [],
      pendingVotes: [{ groupId: 'g', recipeId: 'r1', stars: 4, at: 9 }],
    };
    cache.save('ann', s);
    expect(GroupsSnapshots.equals(cache.load('ann')!, s)).toBe(true);
    expect(cache.load('bob')).toBeNull();
    cache.clear('ann');
    expect(cache.load('ann')).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------------------------------ GroupDocs

const ts = (ms: number) => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1_000_000, toMillis: () => ms });

test('parses the group layout', () => {
  const g = GroupDocs.parseGroup('g1', {
    name: 'Fam',
    ownerUid: 'a',
    members: { a: { name: 'Ann', role: 'owner', joinedAt: ts(5) }, b: { name: '', role: 'member' }, c: true },
    memberUids: ['a', 'b', 'c'],
    inviteCode: 'ABCD2345',
    inviteExpiresAt: ts(99),
  })!;
  expect(g.name).toBe('Fam');
  expect(g.members.map((m) => m.uid)).toEqual(['a', 'b', 'c']);
  expect(Groups.member(g, 'a')!.role).toBe('OWNER');
  expect(Groups.member(g, 'a')!.joinedAt).toBe(5);
  expect(Groups.member(g, 'b')!.name).toBe('Member');
  expect(g.inviteExpiresAt).toBe(99);
  expect(GroupDocs.parseGroup('x', { name: 'No owner' })).toBeNull();
  expect(GroupDocs.millis({ seconds: 2, nanoseconds: 500_000_000 })).toBe(2500);
});

test('create data matches the rules; leaving and removal write what the rules allow', () => {
  const me = groupMember('a', 'Ann', { role: 'OWNER', joinedAt: 1 });
  const d = GroupDocs.groupData(group('g', 'Fam', 'a', { members: [me], inviteCode: 'ABCD2345', inviteExpiresAt: 10 }), me, 'now', ts);
  expect(new Set(Object.keys(d))).toEqual(new Set(['name', 'ownerUid', 'members', 'memberUids', 'inviteCode', 'inviteExpiresAt', 'createdAt']));
  expect(d['memberUids']).toEqual(['a']);
  expect(((d['members'] as Record<string, Record<string, unknown>>)['a']!)['role']).toBe('owner');
  expect(new Set(Object.keys(GroupDocs.inviteData('g', 'a', 10, 'now', ts)))).toEqual(new Set(['groupId', 'createdBy', 'expiresAt', 'createdAt']));
  const fv = { delete: () => 'DEL', arrayRemove: (...x: unknown[]) => ['REM', ...x], arrayUnion: (...x: unknown[]) => ['ADD', ...x] };
  expect(new Set(Object.keys(GroupRemovalWrites.leaveUpdate('bob', fv)))).toEqual(new Set(['members.bob', 'memberUids']));
  const u = GroupRemovalWrites.removalUpdate('bob', 'QRST6789', 5000, fv, ts);
  expect(new Set(Object.keys(u))).toEqual(new Set(['members.bob', 'memberUids', 'removedUids', 'inviteCode', 'inviteExpiresAt']));
  expect(u['inviteCode']).toBe('QRST6789');
  expect((u['inviteExpiresAt'] as { toMillis: () => number }).toMillis()).toBe(5000);
});

test('a shared recipe round-trips; deleted is hidden; votes parse 1..5', () => {
  const gr = groupRecipe('g', recipe('r1', 'Pie', { rating: 3, favorite: true }), 'a', { ownerName: 'Ann', sharedAt: 42 });
  const fields = GroupDocs.shareFields(gr);
  const back = GroupDocs.parseRecipe('g', 'r1', fields, { a: 5, b: 9 })!;
  expect([back.recipe.title, back.recipe.boxId, back.recipe.rating, back.recipe.favorite, back.ownerName, back.sharedAt]).toEqual(['Pie', 'g', null, false, 'Ann', 42]);
  expect(GroupRecipes.average(back)).toBeCloseTo(5.0, 9);
  expect(GroupDocs.parseRecipe('g', 'r1', new Map([...fields, ['isDeleted', kx.bool(true)]]), {})).toBeNull();
  expect(GroupDocs.parseVote({ stars: 4, at: 1 })).toBe(4);
  expect(GroupDocs.parseVote({ stars: 7 })).toBeNull();
});

test('recipesFresh reads a group nobody has open (Copy to duplicate check)', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Supper club'));
  remote.putRecipe(groupRecipe(g.id, recipe('x', 'Pie'), 'bob', { ownerName: 'Bob', sharedAt: 1, votes: {} }));
  expect(groups.recipesNow(g.id)).toEqual([]);
  const fresh = await groups.recipesFresh(g.id);
  expect(fresh.map((it) => it.recipe.title)).toEqual(['Pie']);
});

// Todd (2026-12-01): "tidy up needs to have a flag on every recipe for what's been done". A Cooking Class's shared copy
// carries the sharer's Tidy up flags as its `tidy` field (the sharer may write their copy; firestore.rules unchanged).
test("Tidy up flags on a group's copy: only the sharer's own, only the tidy field, and read back from the doc", async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  const mine = data.recipes.save(recipe('', 'Pie'));
  await groups.shareRecipe(g.id, mine);
  remote.putRecipe(groupRecipe(g.id, copyRecipe(recipe('theirs', 'Stew'), { boxId: g.id }), 'bob', { ownerName: 'Bob', sharedAt: 1 }));
  const before = data.db.syncOutbox.count();
  expect(groups.markTidy(g.id, [[mine.id, { cleanup: 5 }], ['theirs', { cleanup: 5 }]]).kind).toBe('Ok');
  const rows = data.db.syncOutbox.next(100).slice(before);
  expect(rows.map((r) => [r.collection, r.docId, [...fieldsOf(r.fieldsJson).keys()]])).toEqual([[`groups/${g.id}/recipes`, mine.id, ['tidy']]]);
  expect(kx.toString(fieldsOf(rows[0]!.fieldsJson).get('tidy')!)).toBe('{"cleanup":5}');
  // A copy's doc with flags: parsed, kept over a pending re-share, and through the cache's JSON.
  const doc = new Map(GroupDocs.shareFields(groupRecipe(g.id, mine, 'ann', { sharedAt: 9 })));
  doc.set('tidy', kx.obj({ organize: kx.long(7) }));
  const parsed = GroupDocs.parseRecipe(g.id, mine.id, doc, {})!;
  expect(parsed.tidy).toEqual({ organize: 7 });
  expect(GroupDocs.shareFields(parsed).has('tidy')).toBe(false); // a re-share never overwrites the flags
  expect(groupRecipeFromJson(groupRecipeToJson(parsed)).tidy).toEqual({ organize: 7 });
});

// Todd (2026-12-02): "sounds good filter by people in family or group". Rate's thumbs up on a Cooking Class recipe.
test('Sounds good on a group recipe: on and off through the remote, shown on the recipe, members only', async () => {
  auth.setUser(ann);
  const g = ok(await groups.create('Family'));
  const r = recipe('r1', 'Pie');
  await groups.shareRecipe(g.id, r);
  const sub = groups.observeRecipes(g.id, () => {});
  remote.putRecipe(groupRecipe(g.id, copyRecipe(r, { boxId: g.id }), 'ann', { ownerName: 'Ann', sharedAt: 1, soundsGood: { cat: 5 } }));
  await groups.soundsGood(g.id, 'r1', true);
  expect(groups.recipesNow(g.id)[0]!.soundsGood).toEqual({ cat: 5, ann: 1700000000000 });
  await groups.soundsGood(g.id, 'r1', false);
  expect(groups.recipesNow(g.id)[0]!.soundsGood).toEqual({ cat: 5 });
  await expect(groups.soundsGood(g.id, 'gone', true)).rejects.toThrow('no longer in the group');
  auth.setUser(bob);
  await expect(groups.soundsGood(g.id, 'r1', true)).rejects.toThrow();
  // kept through the JSON cache
  const round = groupRecipeFromJson(groupRecipeToJson(groupRecipe(g.id, r, 'ann', { soundsGood: { x: 2 } })));
  expect(round.soundsGood).toEqual({ x: 2 });
  expect(groupRecipeFromJson(groupRecipeToJson(groupRecipe(g.id, r, 'ann'))).soundsGood).toBeUndefined();
  sub.close();
});
