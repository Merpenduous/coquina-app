// Twin of the CookTogetherTest group of coquina_flutter test/domain/cooktogether/cook_together_test.dart (itself the
// port of Kotlin CookTogetherTest.kt: 16 tests, same names, inputs and expected values). The ProgressWriter tests run
// under test/virtualTime.ts, which follows kotlinx-coroutines-test's runCurrent / advanceTimeBy.
import { expect, test } from 'vitest';
import {
  CookProgresses,
  CookSessions,
  CookTogetherCards,
  CookTogetherIds,
  CookTogetherLimits,
  listedSessions,
  newestOpen,
  ProgressUpdates,
  SessionRecipes,
  Stuck,
  type CookSession,
  type CookSessionStatus,
  type ProgressUpdate,
} from '../../src/cooktogether/cookTogether';
import { FakeCookTogetherRemote } from '../../src/cooktogether/fakeCookTogetherRemote';
import { ProgressWriter } from '../../src/cooktogether/progressWriter';
import { recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { VirtualTime } from '../virtualTime';

const T0 = 1700000000000;
const session = (f: { status?: CookSessionStatus; startedAt?: number; endsAt?: number } = {}): CookSession =>
  CookSessions.of('s1', 'g1', 'r1', SessionRecipes.of('Soup', 4, ['1 onion'], ['Chop', 'Simmer', 'Blend']), 'ann', 'Ann',
    f.startedAt ?? T0, f.endsAt ?? T0 + CookTogetherLimits.sessionMillis, f.status ?? 'OPEN');

const isFailure = async (call: () => Promise<unknown>): Promise<boolean> => {
  try {
    await call();
    return false;
  } catch {
    return true;
  }
};

function writer(time: VirtualTime, write: (u: ProgressUpdate) => void = () => {}): [ProgressWriter, ProgressUpdate[]] {
  const writes: ProgressUpdate[] = [];
  const w = new ProgressWriter('Bob', (u) => {
    write(u);
    writes.push(u);
  }, 1000, time);
  return [w, writes];
}

// ---------------------------------------------------------------- progress writer (debounce)

test('stepChangesWithinTheWindowCoalesceIntoOneWriteOfTheLatest', async () => {
  const time = new VirtualTime();
  const [w, writes] = writer(time);
  w.step(1, 5);
  await time.advanceTimeBy(300);
  w.step(2, 5);
  await time.advanceTimeBy(300);
  w.step(3, 5);
  await time.runCurrent();
  expect(writes).toEqual([]);
  await time.advanceTimeBy(1001);
  await time.runCurrent();
  expect(writes).toEqual([ProgressUpdates.of('Bob', 3, 5, false)]);
});

test('separatedChangesEachWriteAndUnchangedIsNotRewritten', async () => {
  const time = new VirtualTime();
  const [w, writes] = writer(time);
  for (const s of [1, 2, 2]) {
    w.step(s, 5);
    await time.advanceTimeBy(1100);
    await time.runCurrent();
  }
  expect(writes.map((it) => it.step)).toEqual([1, 2]);
});

test('startWritesAtOnce', async () => {
  const time = new VirtualTime();
  const [w, writes] = writer(time);
  w.start(0, 4);
  await time.runCurrent();
  expect(writes).toEqual([ProgressUpdates.of('Bob', 0, 4, false)]);
});

test('flushSendsWhatIsWaitingWithoutWaiting', async () => {
  const time = new VirtualTime();
  const [w, writes] = writer(time);
  w.step(2, 5);
  w.flush();
  await time.runCurrent();
  expect(writes.map((it) => it.step)).toEqual([2]);
  await time.advanceTimeBy(2000);
  await time.runCurrent();
  expect(writes).toHaveLength(1);
  w.flush();
  await time.runCurrent();
  expect(writes).toHaveLength(1);
});

test('doneWritesAtOnceCancelsThePendingStepAndStaysDone', async () => {
  const time = new VirtualTime();
  const [w, writes] = writer(time);
  w.step(2, 5);
  w.done(5);
  await time.runCurrent();
  expect(writes).toEqual([ProgressUpdates.of('Bob', 5, 5, true)]);
  await time.advanceTimeBy(2000);
  await time.runCurrent();
  expect(writes).toHaveLength(1);
  w.step(4, 5);
  await time.advanceTimeBy(1100);
  await time.runCurrent();
  expect(writes.at(-1)!.done).toBe(true);
  expect(writes.at(-1)!.step).toBe(4);
});

test('aFailedWriteIsRetriedByTheNextIdenticalUpdate', async () => {
  const time = new VirtualTime();
  let fail = true;
  const [w, writes] = writer(time, () => {
    if (fail) throw new Error('offline');
  });
  w.start(1, 3);
  await time.runCurrent();
  fail = false;
  w.start(1, 3);
  await time.runCurrent();
  expect(writes.map((it) => it.step)).toEqual([1]);
});

test('updatesAreClampedToWhatTheRulesAccept', () => {
  const b = ProgressUpdates.bounded(ProgressUpdates.of(`  ${'n'.repeat(100)}`, 300, 250, false));
  expect(b.name).toHaveLength(60);
  expect(b.totalSteps).toBe(200);
  expect(b.step).toBe(200);
  expect(ProgressUpdates.bounded(ProgressUpdates.of('x', -3, 4, false)).step).toBe(0);
  expect(ProgressUpdates.bounded(ProgressUpdates.of('  ', 0, 1, false)).name).toBe('Cook');
});

// ---------------------------------------------------------------- stuck

test('stuckAfterFiveQuietMinutesUnlessDone', () => {
  const p = CookProgresses.of('bob', 'Bob', 1, 5, false, T0);
  expect(Stuck.isStuck(p, T0 + 4 * 60000)).toBe(false);
  expect(Stuck.isStuck(p, T0 + 5 * 60000 - 1)).toBe(false);
  expect(Stuck.isStuck(p, T0 + 5 * 60000)).toBe(true);
  expect(Stuck.isStuck(p, T0 + 30 * 60000)).toBe(true);
  expect(Stuck.isStuck({ ...p, done: true }, T0 + 30 * 60000)).toBe(false);
  expect(Stuck.isStuck({ ...p, updatedAt: 0 }, T0)).toBe(false);
});

test('progressLabelAndFraction', () => {
  expect(CookProgresses.label(CookProgresses.of('b', 'Bob', 1, 5, false, T0))).toBe('Step 2 of 5');
  expect(CookProgresses.label(CookProgresses.of('b', 'Bob', 5, 5, false, T0))).toBe('Step 5 of 5');
  expect(CookProgresses.label(CookProgresses.of('b', 'Bob', 5, 5, true, T0))).toBe('Done');
  expect(CookProgresses.fraction(CookProgresses.of('b', 'Bob', 1, 5, false, T0))).toBeCloseTo(0.4, 3);
  expect(CookProgresses.fraction(CookProgresses.of('b', 'Bob', 0, 5, true, T0))).toBeCloseTo(1.0, 3);
});

// ---------------------------------------------------------------- host vs cook on the card

test('hostStartsCooksJoin', () => {
  const open = session();
  expect(CookTogetherCards.of(true, null, T0)).toEqual({ kind: 'HostCanStart' });
  expect(CookTogetherCards.of(true, open, T0 + 1)).toEqual({ kind: 'HostRunning', session: open });
  expect(CookTogetherCards.of(false, open, T0 + 1)).toEqual({ kind: 'CookCanJoin', session: open });
  expect(CookTogetherCards.of(false, null, T0)).toEqual({ kind: 'CookWaiting' });
});

test('anExpiredOrEndedSessionIsNotJoinable', () => {
  const late = T0 + CookTogetherLimits.sessionMillis;
  expect(CookTogetherCards.of(false, session(), late).kind).toBe('CookWaiting');
  expect(CookTogetherCards.of(true, session(), late).kind).toBe('HostCanStart');
  expect(CookTogetherCards.of(false, session({ status: 'ENDED' }), T0 + 1).kind).toBe('CookWaiting');
  expect(CookSessions.isOpen(session({ endsAt: T0 + 48 * 3600000 }), late)).toBe(false);
});

test('listedSessionsDropsEndedAndPastEndsAt_soANeverEndedSessionIsNotDownloadedForever', () => {
  const live = session();
  const ended = { ...session({ status: 'ENDED' }), id: 'e' };
  const stale = { ...session({ startedAt: T0 - 48 * 3600000, endsAt: T0 - 42 * 3600000 }), id: 'old' };
  expect(listedSessions([live, ended, stale], T0 + 100).map((it) => it.id)).toEqual(['s1']);
  const fake = new FakeCookTogetherRemote({ now: () => T0 + 100 });
  fake.seedSession({ ...stale, groupId: 'g1' });
  fake.seedSession(live);
  let seen: string[] = [];
  fake.listenOpenSessions('g1', (it) => (seen = it.map((s) => s.id)), () => {});
  expect(seen).toEqual(['s1']);
});

test('newestOpenPicksTheLatestLiveSession', () => {
  const a = { ...session(), id: 'a', startedAt: T0 };
  const b = { ...session(), id: 'b', startedAt: T0 + 10 };
  const ended = { ...session({ status: 'ENDED' }), id: 'c', startedAt: T0 + 20 };
  expect(newestOpen([a, b, ended], T0 + 100)?.id).toBe('b');
  expect(newestOpen([ended], T0 + 100)).toBeNull();
});

// ---------------------------------------------------------------- snapshot

test('snapshotIsBoundedAndRoundTripsForCookMode', () => {
  const r = recipe('r1', `  ${'T'.repeat(300)}`, {
    servings: 4,
    ingredients: [...Array.from({ length: 200 }, (_, i) => ingredient(`${i + 1} cups flour`)), ingredient('   ')],
    steps: Array.from({ length: 250 }, (_, i) => step(`Step ${i + 1} ${'x'.repeat(2000)}`)),
  });
  const s = SessionRecipes.from(r);
  expect(s.title).toHaveLength(CookTogetherLimits.titleMax);
  expect(s.ingredients).toHaveLength(CookTogetherLimits.maxIngredients);
  expect(s.steps).toHaveLength(CookTogetherLimits.maxSteps);
  expect(s.steps.every((it) => it.length <= CookTogetherLimits.lineMax)).toBe(true);
  const back = SessionRecipes.toRecipe(s, 'ct_g_s');
  expect(back.id).toBe('ct_g_s');
  expect(back.servings).toBe(4);
  expect(back.steps).toHaveLength(200);
  expect(back.ingredients[0]!.raw).toBe('1 cups flour');
  expect(back.ingredients[0]!.amount).not.toBeNull();
});

test('savedRecipeIdIsOnePerSession', () => {
  expect(CookTogetherIds.savedRecipeId('g1', 's1')).toBe('ct_g1_s1');
  expect(CookTogetherIds.savedRecipeId('g1', 's1') === CookTogetherIds.savedRecipeId('g1', 's2')).toBe(false);
});

// ---------------------------------------------------------------- the fake follows the rules

test('fakeRemoteEnforcesHostAndOwnProgress', async () => {
  let me: string | null = 'bob';
  const remote = new FakeCookTogetherRemote({ now: () => T0, currentUid: () => me, isGroupOwner: (_g, uid) => uid === 'ann' });
  const snap = SessionRecipes.of('Soup', null, [], ['a', 'b']);
  expect(await isFailure(() => remote.startSession('g1', 'r1', snap, 'bob', 'Bob', T0 + 1))).toBe(true);
  me = 'ann';
  const id = await remote.startSession('g1', 'r1', snap, 'ann', 'Ann', T0 + CookTogetherLimits.sessionMillis);
  me = 'bob';
  expect(await isFailure(() => remote.writeProgress('g1', id, 'cat', ProgressUpdates.of('Cat', 0, 2, false)))).toBe(true);
  await remote.writeProgress('g1', id, 'bob', ProgressUpdates.of('Bob', 1, 2, false));
  expect(await isFailure(() => remote.endSession('g1', id))).toBe(true);
  me = 'ann';
  await remote.endSession('g1', id);
  me = 'bob';
  expect(await isFailure(() => remote.writeProgress('g1', id, 'bob', ProgressUpdates.of('Bob', 2, 2, true)))).toBe(true);
});
