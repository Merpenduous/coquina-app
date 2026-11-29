// Twin of coquina_flutter test/domain/cooktogether/cook_together_parity_test.dart: cook_together_parity.json was
// written by a Kotlin probe against the frozen CookTogether.kt, ProgressWriter.kt and FakeCookTogetherRemote.kt on JDK
// 21 (kotlinx-coroutines-test for the writer traces).
//
// Accepted deviation: times are JS numbers, exact to 2^53. The probe also fed Long.MAX_VALUE / MIN_VALUE to closesAt,
// isOpen and isStuck to see Kotlin's Long overflow; no real timestamp is near that, so a row with an input past 2^53 may
// differ (counted and logged, never a failure). Every other row must match.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  CookProgresses,
  CookSessions,
  CookTogetherCards,
  CookTogetherException,
  CookTogetherLimits,
  listedSessions,
  newestOpen,
  ProgressUpdates,
  SessionRecipes,
  Stuck,
  type Closeable,
  type CookSession,
  type CookSessionStatus,
} from '../../src/cooktogether/cookTogether';
import { FakeCookTogetherRemote } from '../../src/cooktogether/fakeCookTogetherRemote';
import { ProgressWriter } from '../../src/cooktogether/progressWriter';
import { kotlinDoubleToString } from '../../src/kotlin/numbers';
import { recipe, recipeToString } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { VirtualTime } from '../virtualTime';

const T0 = 1700000000000;
const H6 = CookTogetherLimits.sessionMillis;
const soup = SessionRecipes.of('Soup', 4, ['1 onion'], ['Chop', 'Simmer', 'Blend']);

const path = process.env.COOK_TOGETHER_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'cooktogether', 'cook_together_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const rows = (key: string): unknown[] => data[key] as unknown[];
const list = (xs: string[]): string => `[${xs.join(', ')}]`;
const huge = (r: unknown[]): boolean => r.some((x) => typeof x === 'number' && Math.abs(x) > Number.MAX_SAFE_INTEGER);

test('progress: label, fraction (float32) and toString', () => {
  const bad: string[] = [];
  for (const row of rows('progress')) {
    const r = row as [number, number, boolean, string, string, string];
    const p = CookProgresses.of('u', 'Bob', r[0], r[1], r[2], T0);
    const got = [CookProgresses.label(p), kotlinDoubleToString(CookProgresses.fraction(p)), CookProgresses.toString(p)];
    if (got[0] !== r[3] || got[1] !== r[4] || got[2] !== r[5]) bad.push(`${JSON.stringify(r)} -> ${JSON.stringify(got)}`);
  }
  expect(bad).toEqual([]);
  expect(rows('progress')).toHaveLength(320);
});

test('bounded: names, steps and totals', () => {
  const bad: string[] = [];
  for (const row of rows('bounded')) {
    const r = row as [string, number, number, boolean, string, string];
    const b = ProgressUpdates.bounded(ProgressUpdates.of(r[0], r[1], r[2], r[3]));
    if (ProgressUpdates.toString(b) !== r[4] || b.name !== r[5]) bad.push(`${JSON.stringify(r)} -> ${JSON.stringify(ProgressUpdates.toString(b))}`);
  }
  expect(bad).toEqual([]);
});

test('snapshot: SessionRecipe.from and toRecipe', () => {
  const bad: string[] = [];
  let backs = 0;
  for (const row of rows('snapshot')) {
    const r = row as Record<string, unknown>;
    const rec = recipe('r1', r['title'] as string, {
      servings: (r['servings'] as number | null) ?? null,
      ingredients: (r['ingredients'] as string[]).map((l) => ingredient(l)),
      steps: (r['steps'] as string[]).map((l) => step(l)),
    });
    const s = SessionRecipes.from(rec);
    if (SessionRecipes.toString(s) !== r['from']) bad.push(`from ${JSON.stringify(r['title'])}: ${JSON.stringify(SessionRecipes.toString(s))}`);
    if (r['back'] != null) {
      backs++;
      const got = recipeToString(SessionRecipes.toRecipe(s, 'ct_g_s'));
      if (got !== r['back']) bad.push(`back ${JSON.stringify(r['title'])}: ${JSON.stringify(got)}\n  want ${JSON.stringify(r['back'])}`);
    }
  }
  expect(bad).toEqual([]);
  expect(backs).toBeGreaterThan(100);
});

test('sessions: closesAt and isOpen', () => {
  const bad: string[] = [];
  let deviations = 0;
  for (const row of rows('sessions')) {
    const r = row as [number, number, CookSessionStatus, number, number, boolean];
    const c = CookSessions.of('s1', 'g1', 'r1', soup, 'ann', 'Ann', r[0], r[1], r[2]);
    const ok = CookSessions.closesAt(c) === r[4] && CookSessions.isOpen(c, r[3]) === r[5];
    if (!ok && huge(r)) deviations++;
    else if (!ok) bad.push(`${JSON.stringify(r)} -> ${CookSessions.closesAt(c)} ${CookSessions.isOpen(c, r[3])}`);
  }
  if (deviations > 0) console.info(`sessions: ${deviations} Long-overflow rows differ (accepted)`);
  expect(bad).toEqual([]);
});

test('cards: CookTogetherCard.of and the session toString', () => {
  const variants: (CookSession | null)[] = [
    null,
    CookSessions.of('s1', 'g1', 'r1', soup, 'ann', 'Ann', T0, T0 + H6, 'OPEN'),
    CookSessions.of('s2', 'g1', 'r1', soup, 'ann', 'Ann', T0, T0 + H6, 'ENDED'),
    CookSessions.of('s3', 'g1', 'r1', soup, 'ann', 'Ann', T0, T0 + 48 * 3600000, 'OPEN'),
    CookSessions.of('s4', 'g1', 'r1', soup, 'ann', 'Ann', T0, T0 + 1000, 'OPEN'),
  ];
  expect(variants.map((s) => (s === null ? null : CookSessions.toString(s)))).toEqual(rows('cardVariants'));
  const bad: string[] = [];
  for (const row of rows('cards')) {
    const r = row as [number, boolean, number, string];
    const got = CookTogetherCards.toString(CookTogetherCards.of(r[1], variants[r[0]]!, r[2]));
    if (got !== r[3]) bad.push(`${JSON.stringify(r)} -> ${got}`);
  }
  expect(bad).toEqual([]);
});

test('lists: listedSessions and newestOpen', () => {
  const bad: string[] = [];
  for (const row of rows('lists')) {
    const r = row as Record<string, unknown>;
    const sessions = (r['sessions'] as [string, number, number, CookSessionStatus][]).map((s) =>
      CookSessions.of(s[0], 'g1', 'r1', soup, 'ann', 'Ann', s[1], s[2], s[3]),
    );
    const now = r['now'] as number;
    const listed = listedSessions(sessions, now).map((s) => s.id);
    const newest = newestOpen(sessions, now)?.id ?? null;
    if (JSON.stringify(listed) !== JSON.stringify(r['listed']) || newest !== r['newest']) bad.push(`${JSON.stringify(r)} -> ${listed} ${newest}`);
  }
  expect(bad).toEqual([]);
});

test('stuck: Stuck.isStuck', () => {
  const bad: string[] = [];
  let deviations = 0;
  for (const row of rows('stuck')) {
    const r = row as [boolean, number, number, number | null, boolean];
    const p = CookProgresses.of('u', 'Bob', 1, 5, r[0], r[1]);
    const got = r[3] === null ? Stuck.isStuck(p, r[2]) : Stuck.isStuck(p, r[2], r[3]);
    if (got !== r[4] && huge(r)) deviations++;
    else if (got !== r[4]) bad.push(`${JSON.stringify(r)} -> ${got}`);
  }
  if (deviations > 0) console.info(`stuck: ${deviations} Long-overflow rows differ (accepted)`);
  expect(bad).toEqual([]);
});

test('writer: ProgressWriter traces under virtual time', async () => {
  const bad: string[] = [];
  let scripts = 0;
  for (const row of rows('writer')) {
    const r = row as Record<string, unknown>;
    const latency = r['latency'] as number;
    const log: string[] = [];
    const time = new VirtualTime();
    let fail = false;
    const show = ProgressUpdates.toString;
    const w = new ProgressWriter(
      r['name'] as string,
      async (u) => {
        const f = fail;
        log.push(`${time.currentTime}:try:${show(u)}`);
        if (latency > 0) await time.delay(latency);
        if (f) throw new Error('offline');
        log.push(`${time.currentTime}:ok:${show(u)}`);
      },
      r['debounce'] as number,
      time,
    );
    for (const op of r['ops'] as unknown[][]) {
      switch (op[0]) {
        case 'step': w.step(op[1] as number, op[2] as number); break;
        case 'start': w.start(op[1] as number, op[2] as number); break;
        case 'done': w.done(op[1] as number); break;
        case 'flush': w.flush(); break;
        case 'adv': await time.advanceTimeBy(op[1] as number); break;
        case 'cur': await time.runCurrent(); break;
        case 'fail': fail = op[1] === 1; break;
        default: throw new Error(`unknown op ${JSON.stringify(op)}`);
      }
    }
    await time.advanceTimeBy(60000);
    await time.runCurrent();
    scripts++;
    if (JSON.stringify(log) !== JSON.stringify(r['log'])) {
      bad.push(`${JSON.stringify(r['ops'])} (debounce ${r['debounce']}, latency ${latency})\n  got  ${JSON.stringify(log)}\n  want ${JSON.stringify(r['log'])}`);
    }
  }
  expect(bad.slice(0, 5), `${bad.length} scripts differ`).toEqual([]);
  expect(scripts).toBe(300);
});

test('fake: FakeCookTogetherRemote traces', async () => {
  const bad: string[] = [];
  for (const row of rows('fake')) {
    const r = row as Record<string, unknown>;
    let me: string | null = 'ann';
    let now = T0;
    const remote = new FakeCookTogetherRemote({
      now: () => now,
      currentUid: () => me,
      isGroupOwner: (g, uid) => (g === 'g1' && uid === 'ann') || (g === 'g2' && uid === 'bob'),
      isGroupMember: (_g, uid) => uid !== 'dan',
    });
    const log: string[] = [];
    const handles: Closeable[] = [];
    const res = async (call: () => Promise<string>): Promise<void> => {
      try {
        log.push(`ok:${await call()}`);
      } catch (e) {
        log.push(e instanceof CookTogetherException ? `err:${e.message}` : `THROW:${String(e)}`);
      }
    };
    const onError = (k: number) => (e: Error): void => {
      log.push(`L${k}:err:${e.message}`);
    };
    for (const op of r['ops'] as unknown[][]) {
      const s = (i: number): string => op[i] as string;
      const n = (i: number): number => op[i] as number;
      switch (op[0]) {
        case 'me': me = (op[1] as string | null) ?? null; break;
        case 'now': now += n(1); break;
        case 'start': await res(() => remote.startSession(s(1), s(2), soup, s(3), s(4), now + n(5))); break;
        case 'end': await res(async () => { await remote.endSession(s(1), s(2)); return 'ended'; }); break;
        case 'write':
          await res(async () => {
            await remote.writeProgress(s(1), s(2), s(3), ProgressUpdates.of(s(4), n(5), n(6), op[7] as boolean));
            return 'written';
          });
          break;
        case 'listenOpen': {
          const k = handles.length;
          handles.push(remote.listenOpenSessions(s(1), (it) => log.push(`L${k}:open:${list(it.map((x) => `${x.id}/${x.status}/${x.endsAt - T0}`))}`), onError(k)));
          break;
        }
        case 'listenOne': {
          const k = handles.length;
          handles.push(remote.listenSession(s(1), s(2), (x) => log.push(`L${k}:one:${x === null ? 'null' : `${x.id}/${x.status}`}`), onError(k)));
          break;
        }
        case 'listenProgress': {
          const k = handles.length;
          handles.push(remote.listenProgress(s(1), s(2), (it) => log.push(`L${k}:prog:${list(it.map(CookProgresses.toString))}`), onError(k)));
          break;
        }
        case 'close': {
          const k = n(1);
          if (k < handles.length) {
            handles[k]!.close();
            log.push(`closed L${k}`);
          }
          break;
        }
        case 'seedProgress':
          remote.seedProgress(s(1), s(2), CookProgresses.of(s(3), s(4), n(5), n(6), op[7] as boolean, n(8)));
          break;
        default:
          throw new Error(`unknown op ${JSON.stringify(op)}`);
      }
    }
    log.push(`sessions:${list(remote.allSessions().map((x) => `${x.groupId}/${x.id}/${x.status}/${x.startedAt - T0}/${x.endsAt - T0}`))}`);
    log.push(`writes:${list(remote.progressWrites.map(([uid, u]) => `${uid}=${ProgressUpdates.toString(u)}`))}`);
    if (JSON.stringify(log) !== JSON.stringify(r['log'])) bad.push(`${JSON.stringify(r['ops'])}\n  got  ${JSON.stringify(log)}\n  want ${JSON.stringify(r['log'])}`);
  }
  expect(bad.slice(0, 5), `${bad.length} scripts differ`).toEqual([]);
});
