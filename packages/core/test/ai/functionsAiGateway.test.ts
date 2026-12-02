// Twin of coquina_flutter test/services/ai/functions_ai_gateway_test.dart (Kotlin FunctionsAiGatewayTest): mapping of
// callable answers and failures, with a fake callable. Answers arrive as a Functions SDK gives them: numbers, strings,
// objects.
import { expect, test } from 'vitest';
import { AI_KINDS, AiResults, aiQuota, AiQuotas, type AiResult } from '../../src/cloud/cloudContracts';
import { AiCallErrors, AiCallException, AiResponses, FunctionsAiGateway, type AiCallError } from '../../src/ai/functionsAiGateway';
import { LocalDate } from '../../src/kotlin/time';

type Answer = (name: string, data: Record<string, unknown> | null) => unknown;
const RID = '0b6c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3';

function gateway(answer: Answer, o: { signedIn?: boolean; retryDelays?: number[] } = {}) {
  const calls: [string, Record<string, unknown> | null][] = [];
  const gw = new FunctionsAiGateway(
    async (name, data) => {
      calls.push([name, data]);
      return answer(name, data);
    },
    () => o.signedIn ?? true,
    { retryDelays: o.retryDelays ?? [], newRequestId: () => RID },
  );
  return { calls, gw };
}
const fail = (e: AiCallError): Answer => () => {
  throw new AiCallException(e);
};

test('ok answer maps text and remaining', async () => {
  const { calls, gw } = gateway(() => ({ ok: true, text: '{"steps":[]}', remaining: 18, resetsOn: '2026-12-01' }));
  expect(await gw.ask('SIMPLIFY', '{"title":"Soup"}')).toEqual(AiResults.ok('{"steps":[]}', 18));
  expect(calls).toEqual([[FunctionsAiGateway.aiRequest, { kind: 'simplify', payload: '{"title":"Soup"}', requestId: RID }]]);
});

test('limit answer keeps the server message and reset date', async () => {
  const msg = "You've used all 30 advanced feature uses for November. They reset on December 1.";
  const { gw } = gateway(() => ({ ok: false, reason: 'limit', message: msg, remaining: 0, resetsOn: '2026-12-01' }));
  expect(await gw.ask('ASK', '{}')).toEqual(AiResults.limitReached(msg, LocalDate.of(2026, 12, 1)));
});

test('global cap is a limit too; the daily cap has no monthly reset date', async () => {
  expect(await gateway(() => ({ ok: false, reason: 'global', message: 'Resting', resetsOn: 'bad-date' })).gw.ask('ASK', '{}')).toEqual(
    AiResults.limitReached('Resting', null),
  );
  const msg = "That's all 15 advanced feature uses for today. More tomorrow.";
  expect(await gateway(() => ({ ok: false, reason: 'daily', message: msg, remaining: 10, resetsOn: '2026-12-01' })).gw.ask('ASK', '{}')).toEqual(
    AiResults.limitReached(msg, null),
  );
  expect(AiResponses.toResult({ ok: false, reason: 'daily' })).toEqual(AiResults.limitReached(FunctionsAiGateway.limitFallbackMessage, null));
});

test('signed out never calls the server', async () => {
  const { calls, gw } = gateway(() => {
    throw new Error('must not be called');
  }, { signedIn: false });
  expect(await gw.ask('SIMPLIFY', '{}')).toEqual(AiResults.error(FunctionsAiGateway.signInMessage));
  expect(await gw.remaining()).toBeNull();
  expect(calls).toEqual([]);
});

test('errors become friendly messages', async () => {
  const cases: [AiCallError, AiResult][] = [
    ['UNAUTHENTICATED', AiResults.error(FunctionsAiGateway.signInMessage)],
    ['UNAVAILABLE', AiResults.error(FunctionsAiGateway.offlineMessage)],
    ['PERMISSION_DENIED', AiResults.error(FunctionsAiGateway.verifyMessage())],
    ['RESOURCE_EXHAUSTED', AiResults.limitReached(FunctionsAiGateway.limitFallbackMessage, null)],
    ['INVALID_ARGUMENT', AiResults.error(FunctionsAiGateway.genericMessage)],
    ['OTHER', AiResults.error(FunctionsAiGateway.genericMessage)],
  ];
  for (const [e, want] of cases) expect(await gateway(fail(e)).gw.ask('ASK', '{}')).toEqual(want);
  const crash = gateway(() => {
    throw new Error('token=secret');
  });
  expect(await crash.gw.ask('ASK', '{}')).toEqual(AiResults.error(FunctionsAiGateway.genericMessage));
  expect(FunctionsAiGateway.verifyMessage('the App Store')).toContain('from the App Store and');
});

test('unavailable details tell refused from model down from offline; codes map like the Android SDK', () => {
  expect(AiCallErrors.withDetails('UNAVAILABLE', { reason: 'refused' })).toBe('REFUSED');
  expect(AiCallErrors.withDetails('UNAVAILABLE', { reason: 'model' })).toBe('MODEL_DOWN');
  expect(AiCallErrors.withDetails('UNAVAILABLE', null)).toBe('UNAVAILABLE');
  expect(AiCallErrors.withDetails('UNAVAILABLE', 'refused')).toBe('UNAVAILABLE');
  expect(AiCallErrors.withDetails('TIMEOUT', { reason: 'refused' })).toBe('TIMEOUT');
  expect(AiResponses.fromError('REFUSED')).toEqual(AiResults.error(FunctionsAiGateway.refusedMessage));
  expect(AiResponses.fromError('MODEL_DOWN')).toEqual(AiResults.error(FunctionsAiGateway.modelDownMessage));
  expect(AiCallErrors.mapCode('functions/not-found')).toBe('NOT_DEPLOYED');
  expect(AiCallErrors.mapCode('unimplemented')).toBe('NOT_DEPLOYED');
  expect(AiCallErrors.mapCode('deadline-exceeded')).toBe('TIMEOUT');
  expect(AiCallErrors.mapCode('internal')).toBe('UNAVAILABLE');
  expect(AiCallErrors.mapCode('weird')).toBe('OTHER');
});

test('a passing blip is tried again with the same requestId; a refused answer, model down or a timeout never', async () => {
  let n = 0;
  const { calls, gw } = gateway(() => {
    if (++n < 3) throw new AiCallException('UNAVAILABLE');
    return { ok: true, text: 'x', remaining: 3 };
  }, { retryDelays: [0, 0] });
  expect(await gw.ask('TIDY', '{}')).toEqual(AiResults.ok('x', 3));
  expect(calls.length).toBe(3);
  // Todd 2026-12-01: every retry carries the first call's requestId, so the server charges it once.
  expect(new Set(calls.map((c) => c[1]?.['requestId']))).toEqual(new Set([RID]));
  for (const once of ['REFUSED', 'TIMEOUT', 'RESOURCE_EXHAUSTED', 'MODEL_DOWN'] as const) {
    const { calls, gw } = gateway(fail(once), { retryDelays: [0, 0] });
    await gw.ask('TIDY', '{}');
    expect(calls.length).toBe(1);
  }
  const down = gateway(fail('MODEL_DOWN'), { retryDelays: [0, 0] });
  expect(await down.gw.ask('TIDY', '{}')).toEqual(AiResults.error(FunctionsAiGateway.modelDownMessage));
  expect(down.calls.length).toBe(1);
  expect(FunctionsAiGateway.appRetryDelays.length).toBeGreaterThan(0);
});

test('functions not deployed says not ready, and the next success clears it', async () => {
  let deployed = false;
  const { gw } = gateway((name) => {
    if (!deployed) throw new AiCallException('NOT_DEPLOYED');
    if (name === FunctionsAiGateway.getQuota) return { used: 1, limit: 30, plus: false };
    return { ok: true, text: '{"stub":true}' };
  });
  expect(await gw.remaining()).toBeNull();
  expect(gw.serverMissing).toBe(true);
  expect(await gw.ask('SIMPLIFY', '{}')).toEqual(AiResults.error(FunctionsAiGateway.notReadyMessage));
  deployed = true;
  expect((await gw.remaining())?.limit).toBe(30);
  expect(gw.serverMissing).toBe(false);
});

test('malformed answers are generic errors', async () => {
  for (const bad of [null, 'text', { ok: true }, { ok: 'yes' }, { ok: false, reason: 'weird' }, [1]]) {
    expect((await gateway(() => bad).gw.ask('ASK', '{}')).kind).toBe('Error');
  }
});

test('quota maps numbers of any type, the daily cap when both are present, and Plus source', async () => {
  const { calls, gw } = gateway(() => ({ used: 12, limit: 30, remaining: 18.0, plus: false, resetsOn: '2026-12-01' }));
  const q = await gw.remaining();
  expect(q).toEqual(aiQuota(12, 30, LocalDate.of(2026, 12, 1), false, { plusSource: 'NONE' }));
  expect(AiQuotas.remaining(q!)).toBe(18);
  expect(calls[0]![0]).toBe(FunctionsAiGateway.getQuota);

  const d = AiResponses.toQuota({ used: 4, limit: 30, plus: false, usedToday: 4, dailyLimit: 15.0 })!;
  expect([d.usedToday, d.dailyLimit, AiQuotas.remainingToday(d)]).toEqual([4, 15, 11]);
  const old = AiResponses.toQuota({ used: 4, limit: 30, plus: false })!;
  expect([old.usedToday, old.dailyLimit]).toEqual([null, null]);
  const half = AiResponses.toQuota({ used: 4, limit: 30, plus: false, usedToday: 4 })!;
  expect([half.usedToday, half.dailyLimit]).toEqual([null, null]);

  const p = (plus: boolean, source: unknown) => AiResponses.toQuota({ used: 1, limit: plus ? 300 : 30, plus, source })!;
  expect(p(true, 'family').plusSource).toBe('FAMILY');
  expect(p(true, 'Play').plusSource).toBe('PLAY');
  expect(p(true, null).plusSource).toBeNull();
  expect(p(false, null).plusSource).toBe('NONE');
  expect(AiResponses.toQuota({ used: 2.9, limit: 30, plus: false })!.used).toBe(2);
});

test('quota unknown on failure', async () => {
  expect(await gateway(fail('UNAVAILABLE')).gw.remaining()).toBeNull();
  expect(await gateway(() => ({ limit: 30 })).gw.remaining()).toBeNull();
});

test('adapt is sent as adapt, and an older server says not switched on yet', async () => {
  const { calls, gw } = gateway(() => ({ ok: true, text: '{}', remaining: 4 }));
  expect(await gw.ask('ADAPT', '{"title":"Soup"}')).toEqual(AiResults.ok('{}', 4));
  expect(calls[0]![1]).toEqual({ kind: 'adapt', payload: '{"title":"Soup"}', requestId: RID });
  for (const e of ['INVALID_ARGUMENT', 'NOT_DEPLOYED'] as const) {
    expect(await gateway(fail(e)).gw.ask('ADAPT', '{}')).toEqual(AiResults.error(FunctionsAiGateway.notOnYetMessage));
  }
});

test('every app kind has a server kind', () => {
  const server = new Set(['simplify', 'ask', 'substitute', 'tags', 'remix', 'mealplan', 'cleanup', 'mealtrain', 'organize', 'tidy', 'scan', 'learnformat', 'adapt', 'tidybatch', 'adaptsave', 'standardize', 'filecollections', 'compare', 'label']);
  for (const k of AI_KINDS) expect(server.has(FunctionsAiGateway.serverKind(k))).toBe(true);
});

test('adapt refusals keep the server reason and why; counted and givenBack come through', async () => {
  const { gw } = gateway(() => ({ ok: false, reason: 'notAdaptable', message: "This recipe can't be adapted for that. X. No use was counted.", why: ' X. ', counted: false, balance: 3 }));
  expect(await gw.ask('ADAPT', '{}')).toEqual(AiResults.error("This recipe can't be adapted for that. X. No use was counted.", { reason: 'notAdaptable', detail: 'X.' }));
  expect(AiResponses.toResult({ ok: false, reason: 'consent', message: 'Read it first.' })).toEqual(AiResults.error('Read it first.', { reason: 'consent' }));
  expect(AiResponses.toResult({ ok: false, message: 'x' })).toEqual(AiResults.error('x'));
  expect(AiResponses.toResult({ ok: true, text: 't', counted: false, givenBack: -2 })).toEqual(AiResults.ok('t', null, { counted: false, givenBack: 0 }));
  expect(AiResponses.toResult({ ok: false, reason: 'balance', message: 'Buy one' })).toEqual(AiResults.limitReached('Buy one', null, true));
});

// Todd's change (2026-12-01): Tidy everything's gateway marks every request and quota read.
test('a bulk gateway sends bulk: everything with each request and quota read; a plain one never', async () => {
  const calls: [string, Record<string, unknown> | null][] = [];
  const gw = new FunctionsAiGateway(
    async (name, data) => {
      calls.push([name, data]);
      return name === FunctionsAiGateway.getQuota ? { used: 3, limit: 5003, plus: true, source: 'family', ledger: true, balance: 0 } : { ok: true, text: '{}', remaining: 4999 };
    },
    () => true,
    { bulk: 'everything', newRequestId: () => RID },
  );
  expect(await gw.ask('TIDY', '{"t":1}')).toEqual(AiResults.ok('{}', 4999));
  const q = await gw.remaining();
  expect(q !== null && AiQuotas.remaining(q)).toBe(5000);
  expect(q?.dailyLimit).toBeNull();
  expect(calls).toEqual([
    [FunctionsAiGateway.aiRequest, { kind: 'tidy', payload: '{"t":1}', requestId: RID, bulk: 'everything' }],
    [FunctionsAiGateway.getQuota, { bulk: 'everything' }],
  ]);
  const plain = gateway(() => ({ used: 1, limit: 2, plus: true }));
  await plain.gw.remaining();
  expect(plain.calls).toEqual([[FunctionsAiGateway.getQuota, null]]);
});

test('each ask gets its own requestId by default (a version-4 UUID), and the wait outlasts the server', async () => {
  const calls: (Record<string, unknown> | null)[] = [];
  const gw = new FunctionsAiGateway(async (_n, data) => { calls.push(data); return { ok: true, text: '{}' }; }, () => true);
  await gw.ask('TIDY', '{}');
  await gw.ask('TIDY', '{}');
  const ids = calls.map((c) => c?.['requestId']);
  expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(ids[0]).not.toBe(ids[1]);
  expect(FunctionsAiGateway.askTimeoutSeconds).toBeGreaterThan(180);
});

// AI economics review (Todd 2026-12-02): getQuota's `costs` (the price of each feature on the model it runs on now).
test('getQuota costs: kept when well formed, the defaults otherwise; the words before the tap', async () => {
  const { ActionCosts, ACTION_COST_DEFAULTS } = await import('../../src/cloud/cloudContracts');
  const q = AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5, costs: { adapt: 2, scan: 2, learnformat: 0, simplify: 1 } })!;
  expect(q.costs).toEqual({ adapt: 2, scan: 2, learnformat: 0, simplify: 1 });
  expect(ActionCosts.of(q, 'adapt')).toBe(2);
  const sonnet = AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5, costs: { adapt: 1 } })!;
  expect(ActionCosts.of(sonnet, 'adapt')).toBe(1);
  expect(AiQuotas.equals(q, sonnet)).toBe(false);
  expect(AiQuotas.equals(q, AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5, costs: { simplify: 1, adapt: 2, learnformat: 0, scan: 2 } }))).toBe(true);
  // an older server: no costs, so today's prices
  const old = AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5 })!;
  expect(old.costs).toBeUndefined();
  expect(old).toEqual(aiQuota(0, 5, null, false, { plusSource: 'NONE', balance: 5 }));
  expect(ActionCosts.of(old, 'adapt')).toBe(ACTION_COST_DEFAULTS.adapt);
  expect(ActionCosts.of(null, 'learnformat')).toBe(0);
  // junk is dropped
  const junk = AiResponses.toQuota({ used: 0, limit: 5, plus: false, costs: { adapt: -1, scan: 1.5, Bad: 2, tidy: '1' } })!;
  expect(junk.costs).toBeUndefined();
  expect(ActionCosts.of(junk, 'adapt')).toBe(2);
  expect([0, 1, 2].map(ActionCosts.words)).toEqual(['free', '1 action', '2 actions']);
});

test("a 'balance' refusal carries the actions the server says are left", () => {
  expect(AiResponses.toResult({ ok: false, reason: 'balance', message: 'This needs 2 actions and you have 1.', balance: 1, cost: 2 }))
    .toEqual(AiResults.limitReached('This needs 2 actions and you have 1.', null, true, 1));
});

// Packs-only economics (Todd 2026-12-02): Snap is 2 actions, 3 for three photos while it runs on Opus.
test('Snap price words follow the server: "2 actions (3 for three photos)" on Opus, "2 actions" when equal', async () => {
  const { ActionCosts } = await import('../../src/cloud/cloudContracts');
  const opus = AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5, costs: { scan: 2, scan3: 3 } })!;
  expect(opus.costs).toEqual({ scan: 2, scan3: 3 });
  expect(ActionCosts.snapWords(opus)).toBe('2 actions (3 for three photos)');
  expect([1, 2, 3].map((n) => ActionCosts.snap(opus, n))).toEqual([2, 2, 3]);
  const sonnet = AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5, costs: { scan: 2, scan3: 2 } })!;
  expect(ActionCosts.snapWords(sonnet)).toBe('2 actions');
  expect(ActionCosts.snapWords(null)).toBe('2 actions (3 for three photos)');
});
