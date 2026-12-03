// Twin of coquina_flutter test/domain/groups/groups_test.dart: InviteCodesTest (4), GroupModelsTest (2),
// FakeGroupsRemoteTest (3) from Kotlin GroupsTest.kt, plus the Dart-only invite contract (Random(42) codes and
// Ratings.format strings printed on the JVM, the alphabet against functions/groups.js and firestore.rules).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, test } from 'vitest';
import { FakeGroupsRemote } from '../../src/groups/fakeGroupsRemote';
import {
  group,
  groupEquals,
  groupFromJson,
  groupMember,
  groupMemberFromJson,
  groupRecipe,
  groupRecipeEquals,
  groupRecipeFromJson,
  groupRecipeToJson,
  GroupRecipes,
  GroupResults,
  Groups,
  GroupsException,
  groupToJson,
  GroupNames,
  InviteCodes,
  inviteRotation,
  joinResponse,
  Ratings,
  copyGroup,
  type Group,
  type GroupMember,
} from '../../src/groups/groups';
import { kotlinJsonEncode } from '../../src/kotlin/json';
import { SerializationError } from '../../src/kotlin/kxDecode';
import { KotlinRandom } from '../../src/kotlin/random';
import { javaStringHash } from '../../src/kotlin/strings';
import { recipe } from '../../src/model/models';

describe('InviteCodesTest', () => {
  test('generatedCodesUseTheUnambiguousAlphabet', () => {
    const r = KotlinRandom.of(42);
    for (let i = 0; i < 500; i++) {
      const c = InviteCodes.generate(r);
      expect(c.length).toBe(8);
      expect(InviteCodes.isValidShape(c)).toBe(true);
      expect([...c].some((ch) => '01ILO'.includes(ch))).toBe(false);
    }
    expect(InviteCodes.ALPHABET.length).toBe(31);
  });

  test('secureRandomCodesAreValid', () => {
    for (let i = 0; i < 50; i++) expect(InviteCodes.isValidShape(InviteCodes.generate())).toBe(true);
  });

  test('normalizeAcceptsWhatPeopleType', () => {
    expect(InviteCodes.normalize('abcd 2345')).toBe('ABCD2345');
    expect(InviteCodes.normalize(' ABCD-2345 ')).toBe('ABCD2345');
    expect(InviteCodes.normalize('https://recipe-14bb2.web.app/join/ABCD2345')).toBe('ABCD2345');
    expect(InviteCodes.normalize('coquina://join/abcd2345/')).toBe('ABCD2345');
    expect(InviteCodes.normalize('ABCD234')).toBeNull();
    expect(InviteCodes.normalize('ABCD23456')).toBeNull();
    expect(InviteCodes.normalize('ABCD234O')).toBeNull();
    expect(InviteCodes.normalize('')).toBeNull();
    expect(InviteCodes.normalize(null)).toBeNull();
  });

  test('fromLinkOnlyTakesInviteLinks', () => {
    expect(InviteCodes.fromLink('https://recipe-14bb2.web.app/join/HJKM2345?utm=x')).toBe('HJKM2345');
    expect(InviteCodes.fromLink('coquina://join/HJKM2345#x')).toBe('HJKM2345');
    expect(InviteCodes.fromLink('https://example.com/join/HJKM2345')).toBeNull();
    expect(InviteCodes.fromLink('https://recipe-14bb2.web.app/privacy')).toBeNull();
    expect(InviteCodes.fromLink('coquina://join/<script>')).toBeNull();
    expect(InviteCodes.fromLink(null)).toBeNull();
  });

  test('linkShareTextAndDisplay', () => {
    expect(InviteCodes.link('ABCD2345')).toBe('https://coquina.cooking/join/ABCD2345');
    expect(InviteCodes.fromLink('https://coquina.cooking/join/abcd2345')).toBe('ABCD2345');
    expect(InviteCodes.fromLink('http://coquina.cooking/join/abcd2345/')).toBe('ABCD2345');
    // Links handed out before the move (2026-12-03) keep working.
    expect(InviteCodes.fromLink('https://coquina.classical.coffee/join/abcd2345')).toBe('ABCD2345');
    expect(InviteCodes.fromLink('http://coquina.classical.coffee/join/ABCD-2345?x=1')).toBe('ABCD2345');
    expect(InviteCodes.normalize('https://coquina.classical.coffee/join/abcd2345')).toBe('ABCD2345');
    expect(InviteCodes.fromLink('https://coquina.cooking.example.com/join/ABCD2345')).toBeNull();
    const text = InviteCodes.shareText('Family', 'ABCD2345');
    expect(text.includes('https://coquina.cooking/join/ABCD2345')).toBe(true);
    expect(InviteCodes.display('ABCD2345')).toBe('ABCD 2345');
    expect(InviteCodes.normalize(InviteCodes.display('ABCD2345'))).toBe('ABCD2345');
  });
});

describe('GroupModelsTest', () => {
  const pie = recipe('r1', 'Pie');

  test('averageVotesAndSummary', () => {
    const gr = groupRecipe('g', pie, 'a', { votes: { a: 5, b: 4, c: 4 } });
    expect(GroupRecipes.average(gr)!).toBeCloseTo(13.0 / 3, 9);
    expect(GroupRecipes.voteCount(gr)).toBe(3);
    expect(GroupRecipes.myVote(gr, 'a')).toBe(5);
    expect(GroupRecipes.myVote(gr, 'z')).toBeNull();
    expect(Ratings.summary(gr, 'a')).toBe('4.3 · 3 votes · you 5');
    expect(Ratings.summary(gr, 'z')).toBe('4.3 · 3 votes · tap to vote');
    const none = groupRecipe('g', pie, 'a');
    expect(GroupRecipes.average(none)).toBeNull();
    expect(Ratings.summary(none, 'a')).toBe('No votes yet · tap to vote');
    expect(Ratings.format(4.0)).toBe('4');
    expect(Ratings.format(4.5)).toBe('4.5');
    expect(Ratings.average([3, 0, 9])!).toBeCloseTo(3.0, 9);
    // A uid that is an Object.prototype name is not a vote.
    expect(GroupRecipes.myVote(none, 'toString')).toBeNull();
  });

  test('groupRolesAndNames', () => {
    const g = group('g', 'Fam', 'a', { members: [groupMember('b', 'Bee'), groupMember('a', 'Ann', { role: 'OWNER' })] });
    expect(Groups.isOwner(g, 'a')).toBe(true);
    expect(Groups.isOwner(g, 'b')).toBe(false);
    expect(Groups.isMember(g, 'b')).toBe(true);
    expect(Groups.isMember(g, null)).toBe(false);
    expect(Groups.sortedMembers(g).map((m) => m.uid)).toEqual(['a', 'b']);
    expect(GroupNames.clean('  Supper   Club ')).toBe('Supper Club');
    expect(GroupNames.clean('   ')).toBeNull();
    expect(GroupNames.clean('x'.repeat(100))!.length).toBe(GroupNames.MAX);
    expect(Groups.inviteValid(copyGroup(g, { inviteCode: 'ABCD2345', inviteExpiresAt: 10 }), 5)).toBe(true);
    expect(Groups.inviteValid(copyGroup(g, { inviteCode: 'ABCD2345', inviteExpiresAt: 10 }), 10)).toBe(false);
    expect(Groups.inviteValid(g, 0)).toBe(false);
  });
});

describe('FakeGroupsRemoteTest', () => {
  let me: GroupMember | null;
  let now: number;
  let remote: FakeGroupsRemote;

  beforeEach(() => {
    me = groupMember('owner', 'Ann');
    now = 1000;
    remote = new FakeGroupsRemote({ now: () => now, currentMember: () => me });
  });

  const group0 = (code = 'ABCD2345', expires = 10000): Group =>
    group('g1', 'Fam', 'owner', { members: [groupMember('owner', 'Ann', { role: 'OWNER' })], inviteCode: code, inviteExpiresAt: expires });

  async function assertFails(message: string, block: () => Promise<unknown>): Promise<void> {
    await expect(block()).rejects.toSatisfy((e: unknown) => e instanceof GroupsException && e.message === message);
  }

  test('joinWithValidExpiredAndGarbageCodes', async () => {
    await remote.createGroup(group0(), groupMember('owner', 'Ann'));
    me = groupMember('bob', 'Bob');
    await assertFails(GroupResults.BAD_CODE_MESSAGE, () => remote.join('garbage'));
    await assertFails(FakeGroupsRemote.NOT_FOUND, () => remote.join('ZZZZ2345'));
    expect(await remote.join('abcd 2345')).toEqual(joinResponse('g1', 'Fam', false));
    expect((await remote.join('ABCD2345')).alreadyMember).toBe(true);
    me = groupMember('cat', 'Cat');
    now = 10000;
    await assertFails(FakeGroupsRemote.EXPIRED, () => remote.join('ABCD2345'));
    expect(remote.group('g1')!.members.map((m) => m.uid)).toEqual(['owner', 'bob']);
  });

  test('onlyOwnerRenamesRemovesAndRotates', async () => {
    await remote.createGroup(group0(), groupMember('owner', 'Ann'));
    me = groupMember('bob', 'Bob');
    await remote.join('ABCD2345');
    await assertFails("Only the group's owner can do that.", () => remote.rename('g1', 'Mine'));
    await assertFails("Only the group's owner can remove people.", () => remote.removeMember('g1', 'owner'));
    me = groupMember('owner', 'Ann');
    await remote.replaceInvite('g1', 'ABCD2345', 'HJKM2345', 'owner', 50000);
    expect(remote.inviteFor('ABCD2345')).toBeNull();
    await remote.removeMember('g1', 'bob');
    await remote.rename('g1', 'Supper');
    expect(remote.group('g1')!.name).toBe('Supper');
    expect(remote.group('g1')!.members.map((m) => m.uid)).toEqual(['owner']);
  });

  test('removedMemberIsBarredAndTheInviteRotatesButLeaverCanRejoin', async () => {
    await remote.createGroup(group0(), groupMember('owner', 'Ann'));
    me = groupMember('bob', 'Bob');
    await remote.join('ABCD2345');
    me = groupMember('cat', 'Cat');
    await remote.join('ABCD2345');
    me = groupMember('owner', 'Ann');
    const written = await remote.removeMember('g1', 'bob', inviteRotation('ABCD2345', 'HJKM2345', 50000));
    expect(written).toEqual(inviteRotation('ABCD2345', 'HJKM2345', 50000));
    expect(remote.inviteFor('ABCD2345')).toBeNull();
    expect(remote.inviteFor('HJKM2345')).toBe('g1');
    expect(remote.group('g1')!.inviteCode).toBe('HJKM2345');
    me = groupMember('bob', 'Bob');
    await assertFails(FakeGroupsRemote.REMOVED, () => remote.join('HJKM2345'));
    me = groupMember('cat', 'Cat');
    expect(await remote.removeMember('g1', 'cat')).toBeNull();
    expect(remote.group('g1')!.inviteCode).toBe('HJKM2345');
    expect((await remote.join('HJKM2345')).alreadyMember).toBe(false);
  });
});

describe('dartOnly_inviteContract', () => {
  test('constantsAreKotlins', () => {
    expect(InviteCodes.ALPHABET).toBe('ABCDEFGHJKMNPQRSTUVWXYZ23456789');
    expect(InviteCodes.LENGTH).toBe(8);
    expect(InviteCodes.EXPIRY_DAYS).toBe(30);
    expect(InviteCodes.EXPIRY_MILLIS).toBe(2592000000);
    expect(InviteCodes.LINK_BASE).toBe('https://coquina.cooking/join/');
    expect(InviteCodes.OLD_LINK_BASE).toBe('https://recipe-14bb2.web.app/join/');
    expect(InviteCodes.LEGACY_LINK_BASES).toEqual(['https://coquina.classical.coffee/join/', 'https://recipe-14bb2.web.app/join/']);
    expect(InviteCodes.APP_LINK_BASE).toBe('coquina://join/');
    expect(InviteCodes.PLAY_URL).toBe('https://play.google.com/store/apps/details?id=digital.bluegrass.coquina');
    expect(GroupNames.MAX).toBe(40);
    expect(InviteCodes.shareText('Family', 'ABCD2345')).toBe(
      'Join "Family" on Coquina, our shared recipe box: https://coquina.cooking/join/ABCD2345\n' +
        'No link? Open Coquina > Groups > Join with a code, and type ABCD2345',
    );
  });

  // Reference codes from kotlin-stdlib 2.4.21 on JDK 21.0.13 (2026-11-24), copied from the Dart test.
  test('generateWithRandom42MatchesKotlinExactly', () => {
    const r = KotlinRandom.of(42);
    const codes = Array.from({ length: 500 }, () => InviteCodes.generate(r));
    expect(codes.slice(0, 5)).toEqual(['F7TQVN76', '76SSSFSV', 'W956HCC4', 'MP7SZ3SN', 'FC9DWZ6Z']);
    expect(codes[499]).toBe('BMPFVK4P');
    expect(javaStringHash(codes.join(''))).toBe(1938607923);
  });

  test('javaStringHash', () => {
    expect(javaStringHash('hello')).toBe(99162322);
  });

  // Reference strings from JDK 21.0.13 (Math.round(avg * 10) / 10.0, then toLong().toString() or Double.toString).
  test('ratingsFormatMatchesTheJvm', () => {
    const cases: [number, string][] = [
      [13.0 / 3, '4.3'], [4.25, '4.3'], [4.35, '4.4'], [4.95, '5'], [4.05, '4.1'], [1.0, '1'], [5.0, '5'],
      [2.5, '2.5'], [14.0 / 3, '4.7'], [11.0 / 3, '3.7'], [3.45, '3.5'], [0.05, '0.1'], [1.15, '1.2'], [2.675, '2.7'],
    ];
    for (const [avg, want] of cases) expect(Ratings.format(avg), String(avg)).toBe(want);
  });

  const firebase = resolve(__dirname, '../../../../../firebase');
  const groupsJs = resolve(firebase, 'functions/groups.js');
  const rulesFile = resolve(firebase, 'firestore.rules');
  test.skipIf(!existsSync(groupsJs) || !existsSync(rulesFile))('alphabetAndLengthMatchJoinGroupAndTheRules', () => {
    const js = readFileSync(groupsJs, 'utf8');
    expect(/const INVITE_ALPHABET = '([A-Z0-9]+)';/.exec(js)![1]).toBe(InviteCodes.ALPHABET);
    expect(Number(/const INVITE_LENGTH = (\d+);/.exec(js)![1])).toBe(InviteCodes.LENGTH);
    const rules = readFileSync(rulesFile, 'utf8');
    const ruleShape = new RegExp(/code\.matches\('([^']+)'\)/.exec(rules)![1]!);
    for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
      expect(ruleShape.test(ch.repeat(8)), ch).toBe(InviteCodes.ALPHABET.includes(ch));
      expect(InviteCodes.isValidShape(ch.repeat(8)), ch).toBe(InviteCodes.ALPHABET.includes(ch));
    }
    expect(ruleShape.test('ABCD234')).toBe(false);
    expect(ruleShape.test('ABCD23456')).toBe(false);
    const maxDays = Number(/duration\.value\((\d+), 'd'\)/.exec(rules)![1]);
    expect(InviteCodes.EXPIRY_DAYS).toBeLessThanOrEqual(maxDays);
  });

  test('jsonShapesAndDefaults', () => {
    const bare = group('g', 'Fam', 'a');
    expect(kotlinJsonEncode(groupToJson(bare))).toBe('{"id":"g","name":"Fam","ownerUid":"a"}');
    expect(kotlinJsonEncode(groupToJson(bare, true))).toBe(
      '{"id":"g","name":"Fam","ownerUid":"a","members":[],"inviteCode":null,"inviteExpiresAt":null,"createdAt":0}',
    );
    const full = group('g', 'Fam', 'a', {
      members: [groupMember('a', 'Ann', { role: 'OWNER', joinedAt: 5 }), groupMember('b', 'Bee', { photoUrl: 'p' })],
      inviteCode: 'ABCD2345',
      inviteExpiresAt: 2592000000,
      createdAt: 7,
    });
    expect(kotlinJsonEncode(groupToJson(full))).toBe(
      '{"id":"g","name":"Fam","ownerUid":"a","members":[{"uid":"a","name":"Ann","role":"OWNER","joinedAt":5},' +
        '{"uid":"b","name":"Bee","photoUrl":"p"}],"inviteCode":"ABCD2345","inviteExpiresAt":2592000000,"createdAt":7}',
    );
    expect(groupEquals(groupFromJson(groupToJson(full)), full)).toBe(true);
    expect(groupEquals(groupFromJson(groupToJson(full, true)), full)).toBe(true);
    expect(groupEquals(groupFromJson({ id: 'g', name: 'Fam', ownerUid: 'a', extra: 1 }), bare)).toBe(true);
    expect(() => groupFromJson({ id: 'g', name: 'Fam' })).toThrow(SerializationError);
    expect(() => groupMemberFromJson({ uid: 'a', name: 'A', role: 'ADMIN' })).toThrow(SerializationError);

    const gr = groupRecipe('g', recipe('r1', 'Pie'), 'a', { votes: { a: 5, b: 4 } });
    expect(kotlinJsonEncode(groupRecipeToJson(gr))).toBe('{"groupId":"g","recipe":{"id":"r1","title":"Pie"},"ownerUid":"a","votes":{"a":5,"b":4}}');
    expect(groupRecipeEquals(groupRecipeFromJson(groupRecipeToJson(gr)), gr)).toBe(true);
    expect(groupRecipeEquals(groupRecipeFromJson(groupRecipeToJson(gr, true)), gr)).toBe(true);
    // Dart's case is {'a': 4.0}; a JS number cannot say 4.0, so a fractional vote stands in for it.
    expect(() =>
      groupRecipeFromJson({ groupId: 'g', recipe: { id: 'r1', title: 'Pie' }, ownerUid: 'a', votes: { a: 4.5 } }),
    ).toThrow(SerializationError);
  });

  test('fakeListenersFireSynchronouslyAndStopOnClose', async () => {
    let me: GroupMember | null = groupMember('owner', 'Ann');
    const remote = new FakeGroupsRemote({ currentMember: () => me });
    const seen: string[][] = [];
    const groups = remote.listenGroups('owner', (gs) => seen.push(gs.map((g) => g.name)), () => {});
    expect(seen).toEqual([[]]);
    await remote.createGroup(group('g1', 'Fam', 'owner', { inviteCode: 'ABCD2345' }), groupMember('owner', 'Ann'));
    expect(seen[seen.length - 1]).toEqual(['Fam']);
    expect(remote.group('g1')!.members.map((m) => m.role)).toEqual(['OWNER']);
    expect(remote.inviteFor('ABCD2345')).toBe('g1');
    groups.close();
    await remote.rename('g1', 'Supper');
    expect(seen.length).toBe(2);

    const votes: Record<string, number>[] = [];
    const recipes = remote.listenRecipes('g1', (rs) => votes.push(rs.length === 0 ? {} : { ...rs[0]!.votes }), () => {});
    remote.putRecipe(groupRecipe('g1', recipe('r1', 'Pie'), 'owner'));
    remote.setVote('g1', 'r1', 'owner', 4);
    remote.setVote('g1', 'nope', 'owner', 4);
    expect(votes).toEqual([{}, {}, { owner: 4 }]);
    recipes.close();
    remote.setVote('g1', 'r1', 'owner', 5);
    expect(votes.length).toBe(3);

    remote.offline = true;
    await expect(remote.join('ABCD2345')).rejects.toSatisfy((e: unknown) => e instanceof GroupsException && e.transient);
    expect(remote.joinCalls).toBe(1);
    me = null;
    remote.offline = false;
    await expect(remote.join('ABCD2345')).rejects.toBeInstanceOf(GroupsException);
  });

  test('clearVoteAndInvites', async () => {
    let me: GroupMember | null = groupMember('owner', 'Ann');
    const remote = new FakeGroupsRemote({ currentMember: () => me });
    await remote.createGroup(group('g1', 'Fam', 'owner', { inviteCode: 'ABCD2345' }), groupMember('owner', 'Ann'));
    remote.putRecipe(groupRecipe('g1', recipe('r1', 'Pie'), 'owner', { votes: { owner: 4, bob: 2 } }));
    await expect(remote.clearVote('g1', 'r1', 'bob')).rejects.toBeInstanceOf(GroupsException);
    await remote.clearVote('g1', 'r1', 'owner');
    const got: string[][] = [];
    remote.listenRecipes('g1', (rs) => got.push(Object.keys(rs[0]!.votes)), () => {});
    expect(got).toEqual([['bob']]);

    const inbox: string[][] = [];
    remote.listenInvites('cat', (is) => inbox.push(is.map((i) => `${i.groupName}/${i.fromName}/${i.code}`)), () => {});
    await remote.invite('g1', 'cat');
    expect(inbox).toEqual([[], ['Fam/Ann/ABCD2345']]);
    expect(remote.sentInvites).toEqual([['g1', 'cat']]);
    await expect(remote.invite('g1', 'owner')).rejects.toSatisfy((e: unknown) => (e as Error).message === "They're already in the group.");
    await remote.dismissInvite('cat_g1');
    expect(inbox[inbox.length - 1]).toEqual([]);
    me = groupMember('zed', 'Zed');
    await expect(remote.invite('g1', 'cat')).rejects.toSatisfy((e: unknown) => (e as Error).message === "You're not in that group.");

    // 2026-12-01: by email. A known, unknown or member email all resolve the same; only a known one is delivered.
    me = groupMember('owner', 'Ann');
    remote.accounts.set('dan@example.com', 'dan');
    await remote.inviteByEmail('g1', 'DAN@example.com');
    await remote.inviteByEmail('g1', 'nobody@example.com');
    remote.accounts.set('ann@example.com', 'owner');
    await remote.inviteByEmail('g1', 'ann@example.com');
    expect(remote.sentInvites).toEqual([['g1', 'cat'], ['g1', 'dan']]);
  });

  test('noBreakSpaceIsDroppedAndOtherWhitespaceIsNot', () => {
    expect(InviteCodes.normalize('ABCD 2345')).toBe('ABCD2345');
    expect(InviteCodes.normalize('ABCD\t2345')).toBeNull();
    expect(InviteCodes.normalize(' abcd-2345 ')).toBe('ABCD2345');
    expect(InviteCodes.normalize('HTTP://RECIPE-14BB2.WEB.APP/JOIN/ab-cd-2345/')).toBe('ABCD2345');
    expect(InviteCodes.display('ABC')).toBe('ABC');
  });
});
