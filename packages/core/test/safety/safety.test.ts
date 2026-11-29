// Twin of the logic in coquina_flutter test/features/ideas/ugc_test.dart: reports carry exactly the fields the rules
// want, block / unblock follow the account, and a blocked person's shared recipes are hidden in every group.
import { expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { FakeGroupsRemote } from '../../src/groups/fakeGroupsRemote';
import { InMemoryGroupsCache } from '../../src/groups/groupDocs';
import { groupMember, groupRecipe } from '../../src/groups/groups';
import { GroupsRepository } from '../../src/groups/groupsRepository';
import { recipe } from '../../src/model/models';
import { ContentReports, InMemorySafetyRemote, ReportReasons, Safety, SafetyProblem } from '../../src/safety/safety';
import { nodeSql } from '../data/nodeSql';

const ann = authUser('ann', 'ann@example.com', 'Ann Lee', null);

test('a report carries exactly the fields the rules want', async () => {
  const auth = new FakeAuthService();
  auth.setUser(ann);
  const remote = new InMemorySafetyRemote();
  const safety = new Safety(auth, () => remote);
  await safety.report(ContentReports.withReason(ContentReports.of('idea', 'ideas/i1', { targetOwnerUid: 'bob' }), 'spam', 'Selling stuff'));
  expect(remote.reports.length).toBe(1);
  const [who, r] = remote.reports[0]!;
  expect(who).toBe('ann');
  expect(r.target).toBe('idea');
  expect(r.reason).toBe('spam');
  expect(r.note).toBe('Selling stuff');
  expect(new Set(Object.keys(ContentReports.fields(r, 'ann')))).toEqual(
    new Set(['reporterUid', 'targetType', 'targetPath', 'targetOwnerUid', 'reason', 'note', 'excerpt', 'kind', 'status']),
  );
  expect(ContentReports.fields(ContentReports.of('aiAnswer', 'ai/simplify', { note: `  ${'x'.repeat(600)} ` }), 'ann')['note']!.length).toBe(500);
  expect(ReportReasons.forTarget('aiAnswer')[0]).toBe('wrong');
  expect(ReportReasons.forTarget('groupRecipe')).not.toContain('wrong');
  remote.failReports = true;
  await expect(safety.report(ContentReports.of('idea', 'ideas/i2'))).rejects.toBeInstanceOf(SafetyProblem);
  auth.setUser(null);
  await expect(safety.report(ContentReports.of('idea', 'ideas/i2'))).rejects.toBeInstanceOf(SafetyProblem);
  safety.dispose();
});

test('the block list follows the signed-in account', async () => {
  const auth = new FakeAuthService();
  const remote = new InMemorySafetyRemote();
  const safety = new Safety(auth, () => remote);
  auth.setUser(ann);
  await safety.block('bob', 'Bob');
  expect(remote.blocked.get('ann')).toEqual(new Map([['bob', 'Bob']]));
  expect(safety.isBlocked('bob')).toBe(true);
  auth.setUser(authUser('cy', null, null, null));
  expect(safety.blocked.value.size).toBe(0);
  auth.setUser(ann);
  expect(safety.isBlocked('bob')).toBe(true);
  await safety.unblock('bob');
  expect(safety.isBlocked('bob')).toBe(false);
  safety.dispose();
});

test("a blocked person's shared recipes are hidden in every group", async () => {
  const auth = new FakeAuthService();
  auth.setUser(ann);
  const groupsRemote = new FakeGroupsRemote({ now: () => 1700000000000, currentMember: () => groupMember(auth.signedInUser.value!.uid, 'Ann') });
  const data = DataContainer.inMemory(nodeSql(), nodeSql(), { auth });
  const groups = new GroupsRepository(auth, () => groupsRemote, new InMemoryGroupsCache(), data.syncOutbox, () => 1700000000000);
  const remote = new InMemorySafetyRemote();
  const safety = new Safety(auth, () => remote);
  // cloud.ts: safety.blocked -> groups.setBlocked
  const link = safety.blocked.subscribe((m) => groups.setBlocked(new Set(m.keys())));
  const r = await groups.create('Supper Club');
  if (r.kind !== 'Ok' || r.group === null) throw new Error('not created');
  const g = r.group;
  groupsRemote.putRecipe(groupRecipe(g.id, recipe('r1', 'Bob pie'), 'bob', { ownerName: 'Bob', sharedAt: 2 }));
  groupsRemote.putRecipe(groupRecipe(g.id, recipe('r2', 'Cy soup'), 'cy', { ownerName: 'Cy', sharedAt: 1 }));
  const seen: string[][] = [];
  const sub = groups.observeRecipes(g.id, (l) => seen.push(l.map((it) => it.recipe.title)));
  expect(seen.at(-1)).toEqual(['Bob pie', 'Cy soup']);
  await safety.block('bob', 'Bob');
  expect(seen.at(-1)).toEqual(['Cy soup']);
  await safety.unblock('bob');
  expect(seen.at(-1)).toEqual(['Bob pie', 'Cy soup']);
  await expect(safety.block('ann', 'Me')).rejects.toBeInstanceOf(SafetyProblem);
  sub.close();
  link.close();
  safety.dispose();
  groups.close();
});
