// The sync clock (sync/syncClock.ts) against the golden answers it shares with the website's web/src/sync_clock.js
// (the website keeps a byte-identical copy of the fixture and runs the same steps through its port).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { confirmedLowerBound, confirmedUpperBound, offsetWithin, stampAfter, SyncClock } from '../../src/sync/syncClock';

interface Step {
  op: string;
  value?: number;
  expect?: number | boolean | null;
  server?: number;
  sent?: number;
  received?: number;
  stamp?: number;
  at?: number;
  floor?: number | null;
}
interface Golden {
  stampAfter: { now: number; floor: number | null; expect: number }[];
  offsetWithin: { lower: number | null; upper: number | null; expect: number }[];
  confirmedLowerBound: { values: number[]; single: number; expect: number | null }[];
  confirmedUpperBound: { values: number[]; expect: number | null }[];
  scenarios: { name: string; steps: Step[] }[];
}

const golden = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'sync', 'sync_clock_golden.json'), 'utf8')) as Golden;

test('golden: stampAfter', () => {
  for (const c of golden.stampAfter) expect(stampAfter(c.now, c.floor), JSON.stringify(c)).toBe(c.expect);
});

test('golden: offsetWithin', () => {
  for (const c of golden.offsetWithin) expect(offsetWithin(c.lower, c.upper), JSON.stringify(c)).toBe(c.expect);
});

test('golden: confirmedLowerBound / confirmedUpperBound (rule 5: readings must agree)', () => {
  for (const c of golden.confirmedLowerBound) expect(confirmedLowerBound(c.values, c.single), JSON.stringify(c)).toBe(c.expect);
  for (const c of golden.confirmedUpperBound) expect(confirmedUpperBound(c.values), JSON.stringify(c)).toBe(c.expect);
});

test.each(golden.scenarios.map((s) => [s.name, s] as const))('golden scenario: %s', (_name, sc) => {
  let wall = 0;
  const clock = new SyncClock({ wall: () => wall });
  sc.steps.forEach((s, i) => {
    const where = `#${i} ${s.op}`;
    switch (s.op) {
      case 'wall':
        wall = s.value!;
        break;
      case 'tick':
        expect(clock.tick(), where).toBe(s.expect);
        break;
      case 'offset':
        expect(clock.offsetMs(), where).toBe(s.expect);
        break;
      case 'skew':
        expect(clock.skewToReport(), where).toBe(s.expect);
        break;
      case 'ownWrite':
        clock.sawOwnWrite(s.server!, s.sent!, s.received!);
        break;
      case 'serverTime':
        clock.sawServerTime(s.server!, s.received!);
        break;
      case 'observe':
        clock.observe(s.stamp!);
        break;
      case 'stampFor':
        expect(clock.stampFor(s.at!, s.floor), where).toBe(s.expect);
        break;
      case 'plausible':
        expect(clock.plausible(s.stamp!), where).toBe(s.expect);
        break;
      default:
        throw new Error(`unknown op ${s.op}`);
    }
  });
});
