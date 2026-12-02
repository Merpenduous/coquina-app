// Twin of coquina_flutter test/services/ai/ai_gate_test.dart: the one door for every advanced feature. No actions ->
// the example, nothing sent; first use -> the consent sheet (Allow / Not now), remembered per account; then the server.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AccountAgreements, AiGate, type Agreement, type AgreementsRemote } from '../../src/ai/aiGate';
import { FunctionsAiGateway } from '../../src/ai/functionsAiGateway';
import { AiResults, aiQuota, type AiGateway, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { nodeFiles } from '../data/nodeFiles';

class Inner implements AiGateway {
  asks = 0;
  answer: AiResult = AiResults.ok('{"ok":1}', 9);
  constructor(public quota: AiQuota | null) {}
  async ask(): Promise<AiResult> {
    this.asks++;
    return this.answer;
  }
  async remaining(): Promise<AiQuota | null> {
    return this.quota;
  }
}

class Remote implements AgreementsRemote {
  docs = new Map<string, Record<string, unknown>>();
  writes = 0;
  async read(uid: string) {
    return this.docs.get(uid) ?? null;
  }
  async write(uid: string, a: Agreement) {
    this.writes++;
    this.docs.set(uid, { ...(this.docs.get(uid) ?? {}), [a.versionField]: a.version });
  }
}

const buyer = aiQuota(0, 10, null, false, { balance: 10 });
const broke = aiQuota(0, 0, null, false, { balance: 0 });
const family = aiQuota(5, 300, null, true, { plusSource: 'FAMILY', balance: 0 });
const oldServer = aiQuota(0, 15, null, false);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-gate-')).replace(/\\/g, '/');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function gate(inner: Inner, o: { uid?: string | null; remote?: Remote; allow?: boolean } = {}): AiGate {
  const who = o.uid === undefined ? 'u1' : o.uid;
  const g = new AiGate(inner, new AccountAgreements(nodeFiles, AccountAgreements.fileIn(dir), o.remote ?? null), () => who);
  g.askConsent = async () => o.allow ?? true;
  return g;
}
const never = async (): Promise<boolean> => {
  throw new Error('must not ask');
};

test('first use asks once; Allow is remembered (phone and account); the request then goes through', async () => {
  const inner = new Inner(buyer);
  const remote = new Remote();
  const g = gate(inner, { remote });
  let asked = 0;
  g.askConsent = async () => (asked++, true);
  expect((await g.ask('SIMPLIFY', '{}')).kind).toBe('Ok');
  expect((await g.ask('TIDY', '{}')).kind).toBe('Ok');
  expect([asked, inner.asks, remote.writes]).toEqual([1, 2, 1]);
  // A reinstall (no phone file) with the same account: the account copy answers, no sheet.
  const again = new AiGate(inner, new AccountAgreements(nodeFiles, `${dir}/other.json`, remote), () => 'u1');
  again.askConsent = never;
  expect((await again.ask('SIMPLIFY', '{}')).kind).toBe('Ok');
  // And the phone copy alone survives a restart.
  const restart = new AiGate(inner, new AccountAgreements(nodeFiles, AccountAgreements.fileIn(dir)), () => 'u1');
  restart.askConsent = never;
  expect((await restart.ask('SIMPLIFY', '{}')).kind).toBe('Ok');
});

test('Not now: nothing is sent, the feature does not run, and it asks again next time', async () => {
  const inner = new Inner(buyer);
  const g = gate(inner, { allow: false });
  expect(await g.ask('SCAN', '{}')).toEqual(AiResults.error(FunctionsAiGateway.notAllowedMessage));
  expect(inner.asks).toBe(0);
  let asked = 0;
  g.askConsent = async () => (asked++, false);
  await g.ask('SCAN', '{}');
  expect(asked).toBe(1);
});

test('no way to ask counts as Not now, and a later sheet still gets asked', async () => {
  const inner = new Inner(buyer);
  const g = gate(inner);
  g.askConsent = null;
  expect(await g.ask('SIMPLIFY', '{}')).toEqual(AiResults.error(FunctionsAiGateway.notAllowedMessage));
  expect(inner.asks).toBe(0);
  let asked = 0;
  g.askConsent = async () => (asked++, true);
  expect((await g.ask('SIMPLIFY', '{}')).kind).toBe('Ok');
  expect(asked).toBe(1);
});

test('two features at once share one sheet', async () => {
  const inner = new Inner(buyer);
  const g = gate(inner);
  let asked = 0;
  g.askConsent = async () => {
    asked++;
    await new Promise((r) => setTimeout(r, 20));
    return true;
  };
  await Promise.all([g.ask('TIDY', '{}'), g.ask('TIDY', '{}')]);
  expect([asked, inner.asks]).toEqual([1, 2]);
});

test('no actions: the example opens, no consent sheet, nothing sent', async () => {
  const inner = new Inner(broke);
  const g = gate(inner);
  let opened = 0;
  g.onOutOfActions = () => opened++;
  g.askConsent = never;
  const r = await g.ask('SIMPLIFY', '{}');
  expect(r).toEqual(AiResults.limitReached(FunctionsAiGateway.outOfActionsMessage, null, true));
  expect([opened, inner.asks]).toEqual([1, 0]);
});

test('the family allowlist and an older server (no ledger) are never blocked on the phone', async () => {
  for (const q of [family, oldServer]) {
    const inner = new Inner(q);
    const g = gate(inner);
    g.onOutOfActions = () => {
      throw new Error('not out of actions');
    };
    expect((await g.ask('ORGANIZE', '{}')).kind).toBe('Ok');
    expect(inner.asks).toBe(1);
  }
});

test('the balance follows the answers: the last action spent, then the example', async () => {
  const inner = new Inner(aiQuota(0, 1, null, false, { balance: 1 }));
  inner.answer = AiResults.ok('{}', 0);
  const g = gate(inner);
  let opened = 0;
  g.onOutOfActions = () => opened++;
  expect((await g.ask('TIDY', '{}')).kind).toBe('Ok');
  expect(g.knownQuota('u1')!.balance).toBe(0);
  const r = await g.ask('TIDY', '{}');
  expect(r.kind === 'LimitReached' && r.outOfActions).toBe(true);
  expect([inner.asks, opened]).toEqual([1, 1]);
});

test('signed out: straight to the inner gateway', async () => {
  const inner = new Inner(buyer);
  const g = gate(inner, { uid: null });
  g.askConsent = never;
  await g.ask('SIMPLIFY', '{}');
  expect(inner.asks).toBe(1);
});

test('consent is per account', async () => {
  const inner = new Inner(buyer);
  let who = 'a';
  const g = new AiGate(inner, new AccountAgreements(nodeFiles, AccountAgreements.fileIn(dir)), () => who);
  let asked = 0;
  g.askConsent = async () => (asked++, true);
  await g.ask('SIMPLIFY', '{}');
  who = 'b';
  await g.ask('SIMPLIFY', '{}');
  who = 'a';
  await g.ask('SIMPLIFY', '{}');
  expect(asked).toBe(2);
});

test('the gate passes on whether the functions are deployed', () => {
  const f = new FunctionsAiGateway(async () => null, () => true);
  expect(new AiGate(f, new AccountAgreements(), () => 'u').serverMissing).toBe(false);
});

test('label reads are not blocked at 0 actions (the server charges per 50 reads and decides); every other kind still is', async () => {
  const inner = new Inner(broke);
  const g = gate(inner);
  let opened = 0;
  g.onOutOfActions = () => void opened++;
  const blocked = await g.ask('SCAN', '{}');
  expect(blocked.kind).toBe('LimitReached');
  expect(inner.asks).toBe(0);
  expect(opened).toBe(1);
  expect((await g.ask('LABEL', '{}')).kind).toBe('Ok');
  expect(inner.asks).toBe(1);
  expect(opened).toBe(1);
});

test("label at 0 actions: the server's 'balance' refusal comes through as the buy-a-pack answer", async () => {
  const inner = new Inner(broke);
  inner.answer = AiResults.limitReached(FunctionsAiGateway.outOfActionsMessage, null, true);
  const r = await gate(inner).ask('LABEL', '{}');
  expect(r.kind === 'LimitReached' && r.outOfActions).toBe(true);
  expect(inner.asks).toBe(1);
});

// AI economics review (Todd 2026-12-02): learning an import layout is free to a pack buyer, so 0 actions does not stop it
// here (the server decides); and a request that costs more than the actions left keeps the balance the server reports.
test('learnformat is not blocked at 0 actions; a refusal for "not enough" keeps the balance the server says is left', async () => {
  const inner = new Inner(broke);
  const g = gate(inner);
  expect((await g.ask('LEARN_FORMAT', '{}')).kind).toBe('Ok');
  expect(inner.asks).toBe(1);

  const one = new Inner(aiQuota(0, 1, null, false, { balance: 1 }));
  one.answer = AiResults.limitReached('This needs 2 actions and you have 1.', null, true, 1);
  const g1 = gate(one);
  await g1.ask('ADAPT', '{}');
  expect(g1.knownQuota('u1')?.balance).toBe(1);
  one.answer = AiResults.ok('{"steps":[]}', 0);
  expect((await g1.ask('SIMPLIFY', '{}')).kind).toBe('Ok');
  expect(one.asks).toBe(2);
  // an older server's refusal has no balance: none left, as before
  const old = new Inner(aiQuota(0, 1, null, false, { balance: 1 }));
  old.answer = AiResults.limitReached('Buy one', null, true);
  const g2 = gate(old);
  await g2.ask('ADAPT', '{}');
  expect(g2.knownQuota('u1')?.balance).toBe(0);
});
