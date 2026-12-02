// 2026-12-02 (AI economics review): the one-time free starter actions. getQuota's starterBalance / starterKinds, the words
// on the packs screen (never "unlimited"), and the gate counting starter actions only for the features they cover.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AccountAgreements, AiGate } from '../../src/ai/aiGate';
import { AiResponses, FunctionsAiGateway } from '../../src/ai/functionsAiGateway';
import { PackWords, STARTER_ACTIONS, StarterWords } from '../../src/billing/packs';
import { AiQuotas, AiResults, aiQuota, type AiGateway, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { nodeFiles } from '../data/nodeFiles';

const KINDS_TODAY = ['simplify', 'organize', 'tidy', 'tidybatch', 'standardize', 'filecollections', 'compare'];

test('getQuota: starterBalance and starterKinds are read; an older server sends neither', () => {
  const q = AiResponses.toQuota({ used: 0, limit: 12, remaining: 12, plus: false, source: null, ledger: true, balance: 12,
    packBalance: 2, starterBalance: 10, starterGranted: 10, starterKinds: [...KINDS_TODAY, 7] })!;
  expect([q.balance, q.starterBalance, q.starterKinds]).toEqual([12, 10, KINDS_TODAY]);
  const old = AiResponses.toQuota({ used: 0, limit: 5, plus: false, ledger: true, balance: 5 })!;
  expect([old.balance, old.starterBalance, old.starterKinds]).toEqual([5, null, null]);
  expect(AiQuotas.equals(q, { ...q })).toBe(true);
  expect(AiQuotas.equals(q, { ...q, starterBalance: 9 })).toBe(false);
});

test('spendableFor: starter actions count only for the kinds they cover', () => {
  const q = aiQuota(0, 12, null, false, { balance: 12, starterBalance: 10, starterKinds: KINDS_TODAY });
  expect(AiQuotas.spendableFor(q, 'tidy')).toBe(12);
  expect(AiQuotas.spendableFor(q, 'scan')).toBe(2);
  const starterOnly = aiQuota(0, 10, null, false, { balance: 10, starterBalance: 10, starterKinds: KINDS_TODAY });
  expect(AiQuotas.spendableFor(starterOnly, 'adapt')).toBe(0);
  // Unknown split (an older server, or right after an answer): all of balance, the server decides.
  expect(AiQuotas.spendableFor(aiQuota(0, 3, null, false, { balance: 3 }), 'scan')).toBe(3);
});

test('words: the offer, what the free actions cover, and never "unlimited"', () => {
  expect(STARTER_ACTIONS).toBe(10);
  expect(StarterWords.offer).toBe('Every person gets 10 free actions to try, once, after signing in.');
  expect(StarterWords.features(KINDS_TODAY)).toEqual(['Clean up', 'Organize', 'File for me', 'Simplify', 'Standardize', 'Compare']);
  const all = aiQuota(0, 10, null, false, { balance: 10, starterBalance: 10, starterKinds: KINDS_TODAY });
  expect(StarterWords.line(all)).toBe(
    'These are free actions to try, for Clean up, Organize, File for me, Simplify, Standardize and Compare. Other features need a pack.');
  const some = aiQuota(0, 80, null, false, { balance: 80, starterBalance: 3, starterKinds: ['simplify', 'adapt'] });
  expect(StarterWords.line(some)).toBe('Of these, 3 are free actions to try, for Simplify and Adapt. Other features need a pack.');
  expect(StarterWords.line(aiQuota(0, 1, null, false, { balance: 1, starterBalance: 1, starterKinds: ['tidy'] })))
    .toBe('This is a free action to try, for Clean up. Other features need a pack.');
  expect(StarterWords.line(aiQuota(0, 5, null, false, { balance: 5, starterBalance: 0, starterKinds: KINDS_TODAY }))).toBeNull();
  expect(StarterWords.line(aiQuota(0, 5, null, false, { balance: 5 }))).toBeNull();
  expect(StarterWords.line(null)).toBeNull();
  expect(PackWords.family).toBe('Covered by your family');
  // This month's free allowance used up: they rest until the date getQuota gives, and don't expire.
  const resting = aiQuota(0, 10, null, false, { balance: 10, starterBalance: 10, starterKinds: [], starterPausedUntil: '2027-01-01' });
  expect(StarterWords.line(resting)).toBe("Your 10 free actions are resting until January 1: this month's free allowance is used up. They don't expire.");
  expect(AiQuotas.spendableFor(resting, 'tidy')).toBe(0);
  expect(AiResponses.toQuota({ used: 0, limit: 10, plus: false, ledger: true, balance: 10, starterBalance: 10, starterKinds: [],
    starterPausedUntil: '2027-01-01' })!.starterPausedUntil).toBe('2027-01-01');
  for (const w of [StarterWords.offer, StarterWords.line(all)!, PackWords.family, FunctionsAiGateway.starterNotCoveredMessage]) {
    expect(w.toLowerCase()).not.toContain('unlimited');
  }
});

class Inner implements AiGateway {
  asks = 0;
  answer: AiResult = AiResults.ok('{"ok":1}', 9);
  reads = 0;
  constructor(public quota: AiQuota | null) {}
  async ask(): Promise<AiResult> {
    this.asks++;
    return this.answer;
  }
  async remaining(): Promise<AiQuota | null> {
    this.reads++;
    return this.quota;
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-starter-')).replace(/\\/g, '/');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('the gate: starter-only accounts run covered features; others say plainly the starter does not cover them', async () => {
  const inner = new Inner(aiQuota(0, 10, null, false, { balance: 10, starterBalance: 10, starterKinds: KINDS_TODAY }));
  const g = new AiGate(inner, new AccountAgreements(nodeFiles, AccountAgreements.fileIn(dir)), () => 'u1');
  g.askConsent = async () => true;
  let opened = 0;
  g.onOutOfActions = () => void opened++;
  expect((await g.ask('SIMPLIFY', '{}')).kind).toBe('Ok');
  expect(inner.asks).toBe(1);
  // After an answer the split is unknown, so the server is asked for Snap and says so itself.
  inner.answer = AiResults.limitReached(FunctionsAiGateway.starterNotCoveredMessage, null, true);
  expect((await g.ask('SCAN', '{}')).kind).toBe('LimitReached');
  expect(inner.asks).toBe(2);
  // The refusal makes the gate read getQuota again; from then on Snap is stopped before anything is sent.
  const readsBefore = inner.reads;
  expect(await g.ask('SCAN', '{}')).toEqual(AiResults.limitReached(FunctionsAiGateway.starterNotCoveredMessage, null, true));
  expect(inner.reads).toBe(readsBefore + 1);
  expect([inner.asks, opened]).toEqual([2, 1]);
});
