// Twin of coquina_flutter test/services/cooktogether/cook_together_repository_test.dart (Kotlin
// CookTogetherRepositoryTest and StartConfirmTest).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { CookSessions, CookTogetherException, CookTogetherIds, ProgressUpdates, type SessionRecipe } from '../../src/cooktogether/cookTogether';
import { CookTogetherDocs, CookTogetherServer } from '../../src/cooktogether/cookTogetherDocs';
import { CookTogetherRepository } from '../../src/cooktogether/cookTogetherRepository';
import { FakeCookTogetherRemote } from '../../src/cooktogether/fakeCookTogetherRemote';
import { DataContainer } from '../../src/data/dataContainer';
import { FakeGroupsRemote } from '../../src/groups/fakeGroupsRemote';
import { InMemoryGroupsCache } from '../../src/groups/groupDocs';
import { group, groupMember, Groups } from '../../src/groups/groups';
import { GroupsRepository } from '../../src/groups/groupsRepository';
import { copyRecipe, recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { nodeSql } from '../data/nodeSql';

const t0 = 1700000000000;
const ann = authUser('ann', 'ann@example.com', 'Ann', null);
const bob = authUser('bob', 'bob@example.com', 'Bob', null);
const family = group('g1', 'Family', 'ann', {
  members: [groupMember('ann', 'Ann', { role: 'OWNER' }), groupMember('bob', 'Bob')],
  inviteCode: 'ABCD2345',
  inviteExpiresAt: 9007199254740991,
});
const soup = recipe('r1', 'Tomato Soup', { servings: 4, ingredients: [ingredient('2 lb tomatoes')], steps: [step('Chop'), step('Simmer'), step('Blend')] });

let auth: FakeAuthService;
let groupsRemote: FakeGroupsRemote;
let remote: FakeCookTogetherRemote;
let data: DataContainer;
let groups: GroupsRepository;
let ct: CookTogetherRepository;

beforeEach(() => {
  auth = new FakeAuthService();
  auth.setUser(ann);
  groupsRemote = new FakeGroupsRemote({
    now: () => t0,
    currentMember: () => {
      const u = auth.signedInUser.value;
      return u === null ? null : groupMember(u.uid, u.displayName ?? '?');
    },
  });
  remote = new FakeCookTogetherRemote({
    now: () => t0,
    currentUid: () => auth.signedInUser.value?.uid ?? null,
    isGroupOwner: (g, uid) => {
      const x = groupsRemote.group(g);
      return x !== null && Groups.isOwner(x, uid);
    },
    isGroupMember: (g, uid) => {
      const x = groupsRemote.group(g);
      return x !== null && Groups.isMember(x, uid);
    },
  });
  data = DataContainer.inMemory(nodeSql(), nodeSql(), { auth, clock: () => t0 });
  groups = new GroupsRepository(auth, () => groupsRemote, new InMemoryGroupsCache(), data.syncOutbox, () => t0);
  ct = new CookTogetherRepository(auth, () => remote, groups, data.recipes, () => t0);
  groupsRemote.seedGroup(family);
});
afterEach(() => groups.close());

const started = async (): Promise<string> => {
  const r = await ct.start('g1', soup);
  if (r.kind !== 'Ok' || r.sessionId === null) throw new Error(`not started: ${JSON.stringify(r)}`);
  return r.sessionId;
};

test('theHostStartsASessionWithASnapshot', async () => {
  expect(groups.group('g1')).not.toBeNull();
  expect((await ct.start('g1', soup)).kind).toBe('Ok');
  const all = remote.allSessions();
  expect(all.length).toBe(1);
  const s = all[0]!;
  expect(s.hostUid).toBe('ann');
  expect(s.hostName).toBe('Ann');
  expect(s.recipeId).toBe('r1');
  expect(s.recipe.steps).toEqual(['Chop', 'Simmer', 'Blend']);
  expect(s.status).toBe('OPEN');
  expect(s.endsAt).toBe(t0 + 6 * 3600000);
});

test('onlyOneOpenSessionPerGroupInTheApp', async () => {
  expect((await ct.start('g1', soup)).kind).toBe('Ok');
  expect(await ct.start('g1', soup)).toEqual({ kind: 'Failed', message: CookTogetherRepository.alreadyRunning });
  expect(remote.allSessions().length).toBe(1);
});

test('aCookCannotStartOne', async () => {
  auth.setUser(bob);
  groupsRemote.seedGroup(family);
  expect(await ct.start('g1', soup)).toEqual({ kind: 'Failed', message: CookTogetherRepository.hostOnly });
  expect(remote.allSessions()).toEqual([]);
});

test('aRecipeWithoutStepsIsRefused', async () => {
  expect((await ct.start('g1', copyRecipe(soup, { steps: [] }))).kind).toBe('Failed');
});

test('saveToMyRecipesNeverDuplicates', async () => {
  const id = await started();
  const session = remote.session('g1', id)!;
  auth.setUser(bob);
  expect(ct.isSaved(session)).toBe(false);
  const first = ct.saveToMyRecipes(session);
  expect(first.kind).toBe('Saved');
  expect(first.recipeId).toBe(CookTogetherIds.savedRecipeId('g1', id));
  const second = ct.saveToMyRecipes(session);
  expect(second).toEqual({ kind: 'AlreadySaved', recipeId: first.recipeId });
  expect(data.recipes.all().filter((it) => it.title === 'Tomato Soup' && it.id === first.recipeId).length).toBe(1);
  expect(ct.isSaved(session)).toBe(true);
  const saved = data.recipes.get(first.recipeId)!;
  expect(saved.steps.length).toBe(3);
  expect(saved.sourceName).toBe('Cook Together with Ann');
});

test('deletingTheSavedCopyLetsItBeSavedAgainOnce', async () => {
  const id = await started();
  const session = remote.session('g1', id)!;
  const saved = ct.saveToMyRecipes(session);
  data.recipes.delete(saved.recipeId);
  expect(ct.saveToMyRecipes(session).kind).toBe('Saved');
  expect(ct.saveToMyRecipes(session).kind).toBe('AlreadySaved');
});

test('theProgressWriterWritesTheCooksOwnDoc', async () => {
  const id = await started();
  auth.setUser(bob);
  const w = ct.progressWriter('g1', id);
  expect(w).not.toBeNull();
  w!.start(0, 3);
  await vi.waitFor(() => expect(remote.progressWrites.length).toBe(1));
  expect(remote.progressWrites[0]![0]).toBe('bob');
  expect(ProgressUpdates.equals(remote.progressWrites[0]![1], ProgressUpdates.of('Bob', 0, 3, false))).toBe(true);
});

test('signedOutHasNoWriter', () => {
  auth.setUser(null);
  expect(ct.progressWriter('g1', 's1')).toBeNull();
});

test('the host watches progress by name', async () => {
  const id = await started();
  const seen: string[][] = [];
  const sub = ct.observeProgress('g1', id, (p) => seen.push(p.map((it) => it.name)));
  auth.setUser(bob);
  await remote.writeProgress('g1', id, 'bob', ProgressUpdates.of('bob', 1, 3, false));
  auth.setUser(ann);
  await remote.writeProgress('g1', id, 'ann', ProgressUpdates.of('Ann', 0, 3, false));
  expect(seen.at(-1)).toEqual(['Ann', 'bob']);
  sub.close();
  const one: (string | null)[] = [];
  ct.observeOpenSession('g1', (s) => one.push(s?.id ?? null)).close();
  expect(one).toEqual([id]);
  expect(CookSessions.isOpen(remote.session('g1', id)!, t0)).toBe(true);
});

// ---------------------------------------------------------------- docs <-> domain

test('docsUseTheExactKeysTheRulesWant', () => {
  const snap: SessionRecipe = { title: 'Soup', servings: null, ingredients: ['1 onion'], steps: ['Chop'] };
  const d = CookTogetherDocs.sessionData('r1', snap, 'ann', 'Ann', t0, 'SERVER_TIME', (ms) => ({ ms }));
  expect(new Set(Object.keys(d))).toEqual(new Set(CookTogetherDocs.sessionKeys));
  expect(new Set(Object.keys(d['recipe'] as object))).toEqual(new Set(CookTogetherDocs.recipeKeys));
  expect(d['status']).toBe('open');
  expect(d['startedAt']).toBe('SERVER_TIME');
  expect(d['endsAt']).toEqual({ ms: t0 });
  const p = CookTogetherDocs.progressData(ProgressUpdates.of('Bob', 9, 3, true), 'SERVER_TIME');
  expect(new Set(Object.keys(p))).toEqual(new Set(CookTogetherDocs.progressKeys));
  expect(p['step']).toBe(3); // clamped to totalSteps
  expect(Number.isInteger(p['step'])).toBe(true);
  expect(p['done']).toBe(true);
});

test('docsParseBack', () => {
  const ts = (ms: number) => ({ toMillis: () => ms });
  const d: Record<string, unknown> = {
    recipeId: 'r1',
    recipe: { title: 'Soup', servings: 4, ingredients: ['1 onion'], steps: ['Chop', 'Blend'] },
    hostUid: 'ann',
    hostName: 'Ann',
    startedAt: ts(t0),
    endsAt: ts(t0 + 1000),
    status: 'ended',
  };
  const s = CookTogetherDocs.parseSession('g1', 's1', d, 5)!;
  expect(s.status).toBe('ENDED');
  expect(CookSessions.totalSteps(s)).toBe(2);
  expect(s.startedAt).toBe(t0);
  // A pending server time (local write) reads as "now".
  const { startedAt: _s, ...noStart } = d;
  expect(CookTogetherDocs.parseSession('g1', 's1', noStart, 5)!.startedAt).toBe(5);
  const { hostUid: _h, ...noHost } = d;
  expect(CookTogetherDocs.parseSession('g1', 's1', noHost, 5)).toBeNull();
  const p = CookTogetherDocs.parseProgress('bob', { name: 'Bob', step: 2, totalSteps: 3, done: false, updatedAt: ts(t0) }, 0)!;
  expect(p.step).toBe(2);
  expect(p.updatedAt).toBe(t0);
});

// ---------------------------------------------------------------- StartConfirmTest

const fakeTimers = () => {
  const due: { at: number; fn: () => void; id: number }[] = [];
  let now = 0;
  let next = 1;
  return {
    set: (fn: () => void, ms: number) => {
      const id = next++;
      due.push({ at: now + ms, fn, id });
      return id;
    },
    clear: (h: unknown) => {
      const i = due.findIndex((d) => d.id === h);
      if (i >= 0) due.splice(i, 1);
    },
    async elapse(ms: number) {
      now += ms;
      for (const d of due.filter((x) => x.at <= now)) {
        due.splice(due.indexOf(d), 1);
        d.fn();
      }
      for (let i = 0; i < 10; i++) await Promise.resolve();
    },
  };
};

test('aConfirmedStart_returnsNormally_andIsNotWithdrawn', async () => {
  const timers = fakeTimers();
  let withdrawn = false;
  let finished = false;
  let resolveWrite: () => void = () => {};
  const write = new Promise<void>((r) => (resolveWrite = r));
  void CookTogetherServer.awaitServer(10000, () => write, () => (withdrawn = true), timers).then(() => (finished = true));
  await timers.elapse(2000);
  resolveWrite();
  await timers.elapse(1000);
  expect(finished).toBe(true);
  expect(withdrawn).toBe(false);
});

test('anUnconfirmedStart_isWithdrawn_andReportsOffline', async () => {
  const timers = fakeTimers();
  let withdrawn = false;
  let err: unknown = null;
  void CookTogetherServer.awaitServer(10000, () => new Promise<void>(() => {}), () => (withdrawn = true), timers).catch((e) => (err = e));
  await timers.elapse(11000);
  expect(err).toBeInstanceOf(CookTogetherException);
  expect((err as Error).message).toBe(CookTogetherServer.offline);
  expect(withdrawn).toBe(true); // the queued write is cancelled
});

test('aRefusal_passesThrough_withoutWithdrawing', async () => {
  const timers = fakeTimers();
  let withdrawn = false;
  let err: unknown = null;
  void CookTogetherServer.awaitServer(10000, () => Promise.reject(new CookTogetherException('refused')), () => (withdrawn = true), timers).catch((e) => (err = e));
  await timers.elapse(0);
  expect((err as Error).message).toBe('refused');
  expect(withdrawn).toBe(false);
});
