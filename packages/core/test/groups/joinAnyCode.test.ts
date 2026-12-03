// One "Join with a code" box for group and family codes (Todd 2026-12-01).
import { expect, test } from 'vitest';
import { FamilyException } from '../../src/family/family';
import { FakeGroupsRemote } from '../../src/groups/fakeGroupsRemote';
import { group, GroupResults, type GroupResult } from '../../src/groups/groups';
import { formatCodeInput, joinAnyCode, JoinAnyText } from '../../src/groups/joinAnyCode';

const notFound = async (): Promise<GroupResult> => GroupResults.failed(FakeGroupsRemote.NOT_FOUND);
const neverFamily = async (): Promise<string> => {
  throw new Error('family must not be tried');
};

test('a group code joins the group and never tries the family', async () => {
  const g = group('g1', 'Supper Club', 'ann');
  const r = await joinAnyCode('ABCD-2345', async () => GroupResults.ok({ group: g, message: 'hi' }), neverFamily);
  expect(r).toEqual({ kind: 'Group', group: g, message: 'hi' });
});

test('a code no group has is tried as a family code, normalized', async () => {
  const seen: string[] = [];
  const r = await joinAnyCode(' wxyz-2345 ', notFound, async (c) => (seen.push(c), 'The Smiths'));
  expect(seen).toEqual(['WXYZ2345']);
  expect(r).toEqual({ kind: 'Family', name: 'The Smiths', message: JoinAnyText.joinedFamily('The Smiths') });
});

test('neither kind: one plain "isn\'t valid"', async () => {
  const r = await joinAnyCode('ZZZZ2345', notFound, async () => {
    throw new FamilyException("That invite code isn't valid.", 'not-found');
  });
  expect(r).toEqual({ kind: 'Failed', message: JoinAnyText.NOT_FOUND });
  expect(await joinAnyCode('ZZZZ2345', notFound, null)).toEqual({ kind: 'Failed', message: JoinAnyText.NOT_FOUND });
});

test('a group answer other than not-found is final', async () => {
  for (const m of [FakeGroupsRemote.EXPIRED, FakeGroupsRemote.REMOVED, GroupResults.BAD_CODE_MESSAGE]) {
    expect(await joinAnyCode('ABCD2345', async () => GroupResults.failed(m), neverFamily)).toEqual({ kind: 'Failed', message: m });
  }
  expect(await joinAnyCode('ABCD2345', async () => GroupResults.needsSignIn, neverFamily)).toEqual({ kind: 'NeedsSignIn' });
});

test('family errors: expired keeps the server words, offline says offline', async () => {
  const expired = await joinAnyCode('ABCD2345', notFound, async () => {
    throw new FamilyException('That invite has expired.', 'failed-precondition');
  });
  expect(expired).toEqual({ kind: 'Failed', message: 'That invite has expired.' });
  const offline = await joinAnyCode('ABCD2345', notFound, async () => {
    throw new FamilyException('x', 'unavailable');
  });
  expect(offline).toEqual({ kind: 'Failed', message: GroupResults.OFFLINE_JOIN_MESSAGE });
});

test('the code box puts the hyphen in as you type', () => {
  expect(formatCodeInput('wxyz')).toBe('WXYZ');
  expect(formatCodeInput('wxyz2')).toBe('WXYZ-2');
  expect(formatCodeInput('WXYZ2345')).toBe('WXYZ-2345');
  expect(formatCodeInput('wxyz 2345')).toBe('WXYZ-2345');
  expect(formatCodeInput('WXYZ-2345X')).toBe('WXYZ-2345');
  expect(formatCodeInput('WXYZ-')).toBe('WXYZ');
  expect(formatCodeInput('https://coquina.cooking/join/WXYZ2345')).toBe('https://coquina.cooking/join/WXYZ2345');
  expect(formatCodeInput('https://coquina.classical.coffee/join/WXYZ2345')).toBe('https://coquina.classical.coffee/join/WXYZ2345');
});

test("a friend group's code (2026-12-01) comes back as Friends, with its id", async () => {
  const r = await joinAnyCode('WXYZ-2345', notFound, async () => ({ friends: true as const, familyId: 'lt1', name: 'Life Together' }));
  expect(r).toEqual({ kind: 'Friends', familyId: 'lt1', name: 'Life Together', message: JoinAnyText.joinedFriends('Life Together') });
});
