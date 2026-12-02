// Tidy in the background (Todd, 2026-12-02; src/tidy/tidyBatch.ts): 50 or more recipes go to the server as one job
// (the `tidyBatch` callable, faked here in memory), fewer run the instant way; the waiting, the ready review, edits made
// while waiting, cancel, expiry, another tool's job, a server without the callable, and a reinstall.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AiGate, AccountAgreements } from '../../src/ai/aiGate';
import { AiCallException } from '../../src/ai/functionsAiGateway';
import { TidyAi } from '../../src/ai/tidyAi';
import { AiResults, aiQuota, authUser, type AiGateway, type AiKind, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { copyRecipe, recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { CleanUpController, OrganizeController, TidyRunFile } from '../../src/tidy/aiTidyRun';
import { TidyEverythingController } from '../../src/tidy/tidyEverything';
import {
  TIDY_BATCH_MIN_RECIPES,
  TidyBackground,
  TidyBatchClient,
  TidyBatchResults,
  TidyBatchWords,
  TidyJobRequests,
  tidyWayFor,
  type TidyJobItem,
} from '../../src/tidy/tidyBatch';

// ------------------------------------------------------------------------------------------------ fake server

const fix = (s: string): string => s.replaceAll('aple', 'apple').replaceAll('untill', 'until');

/** The answer the real server would return for one request (after its own checks). */
function answerFor(kind: string, payload: string): string {
  const p = JSON.parse(payload) as Record<string, unknown>;
  if (kind === 'tidybatch') {
    const recipes = (p['recipes'] as { id: string; title: string; ingredients: string[]; steps: string[] }[]).map((r) => ({
      id: r.id, title: fix(r.title), ingredients: r.ingredients, steps: r.steps.map(fix), changes: ['Fixed spelling.'],
    }));
    return JSON.stringify({ kind, recipes });
  }
  if (kind === 'organize') {
    return JSON.stringify({ kind, recipes: (p['recipes'] as { id: string }[]).map((r) => ({ id: r.id, courses: ['Dinner'], tags: ['quick'], cuisine: '' })) });
  }
  const steps = p['steps'] as string[];
  return JSON.stringify({ kind, steps: steps.slice(0, -1).map((text) => ({ text, section: '' })) });
}

interface Job {
  jobId: string;
  tool: string;
  meta: Record<string, unknown>;
  state: string;
  items: { id: string; kind: string; payload: string; recipes: { id: string; fp: string }[] }[];
  canceled: boolean;
}

class FakeBatchServer {
  jobs = new Map<string, Job>();
  calls: string[] = [];
  missing = false;
  offline = false;
  balance = 1000;
  /** Items whose answer fails (by item id). */
  failing = new Set<string>();
  private n = 0;

  readonly callable = async (name: string, data: Record<string, unknown> | null): Promise<unknown> => {
    expect(name).toBe('tidyBatch');
    const d = data ?? {};
    const step = String(d['step']);
    this.calls.push(step);
    if (this.missing) throw new AiCallException('NOT_DEPLOYED');
    if (this.offline) throw new AiCallException('UNAVAILABLE');
    const box = String(d['box']);
    const job = this.jobs.get(box);
    const summary = (j: Job): Record<string, unknown> => {
      const ok = j.items.filter((it) => !this.failing.has(it.id)).length;
      return {
        state: j.state, jobId: j.jobId, tool: j.tool, meta: j.meta, recipes: new Set(j.items.flatMap((it) => it.recipes.map((r) => r.id))).size,
        requests: j.items.length, done: j.state === 'ready' ? j.items.length : 0, tidied: j.state === 'ready' ? ok : 0,
        charged: this.charged(j), givenBack: j.state === 'ready' ? this.held(j) - this.charged(j) : 0, unit: 'actions',
        startedAt: '2026-12-02T12:00:00.000Z', canceled: j.canceled,
      };
    };
    switch (step) {
      case 'begin': {
        if (job && ['submitted', 'ready', 'canceling'].includes(job.state)) return { ok: false, reason: 'busy', message: 'busy', ...summary(job) };
        const j: Job = { jobId: `job${++this.n}`, tool: String(d['tool']), meta: (d['meta'] as Record<string, unknown>) ?? {}, state: 'building', items: [], canceled: false };
        this.jobs.set(box, j);
        return { ok: true, jobId: j.jobId, maxPerAdd: 40 };
      }
      case 'add': {
        if (!job || job.jobId !== d['jobId']) return { ok: false, reason: 'gone' };
        for (const it of d['items'] as { kind: string; payload: string; recipes: { id: string; fp: string }[] }[]) {
          job.items.push({ id: `${it.kind[0]}${job.items.length}`, ...it });
        }
        return { ok: true, requests: job.items.length };
      }
      case 'start': {
        if (!job) return { ok: false, reason: 'gone' };
        const recipes = new Set(job.items.flatMap((it) => it.recipes.map((r) => r.id))).size;
        if (recipes < 50) {
          this.jobs.delete(box);
          return { ok: false, reason: 'tooFew', message: 'few' };
        }
        if (this.balance < this.held(job)) {
          this.jobs.delete(box);
          return { ok: false, reason: 'balance', message: `This needs ${this.held(job)} actions and you have ${this.balance}. Get a pack in Settings > Advanced features.` };
        }
        job.state = 'submitted';
        return { ok: true, ...summary(job) };
      }
      case 'status':
        return job ? { ok: true, ...summary(job) } : { ok: true, state: 'none' };
      case 'results': {
        if (!job || job.state !== 'ready') return { ok: false, reason: 'notReady' };
        const after = typeof d['after'] === 'string' ? d['after'] : null;
        const start = after === null ? 0 : job.items.findIndex((it) => it.id === after) + 1;
        const page = job.items.slice(start, start + 25);
        return {
          ok: true,
          items: page.map((it) => ({
            id: it.id, kind: it.kind, recipes: it.recipes,
            status: this.failing.has(it.id) || job.canceled ? 'failed' : 'ok',
            answer: this.failing.has(it.id) || job.canceled ? null : answerFor(it.kind, it.payload),
          })),
          next: start + 25 < job.items.length ? page[page.length - 1]!.id : null,
        };
      }
      case 'cancel':
        if (!job) return { ok: true, state: 'none' };
        job.canceled = true;
        job.state = 'ready';
        return { ok: true, ...summary(job) };
      case 'done':
        this.jobs.delete(box);
        return { ok: true };
      default:
        throw new Error(step);
    }
  };

  /** Finish every job. */
  finish(): void {
    for (const j of this.jobs.values()) if (j.state === 'submitted') j.state = 'ready';
  }

  private held(j: Job): number {
    return j.items.reduce((a, it) => a + (it.kind === 'organize' ? 3 : it.recipes.length), 0);
  }
  private charged(j: Job): number {
    if (j.canceled) return 0;
    return j.items.filter((it) => !this.failing.has(it.id)).reduce((a, it) => a + (it.kind === 'organize' ? 3 : it.recipes.length), 0);
  }
}

/** The instant path's server (aiRequest): counts what it is asked. */
class InstantServer implements AiGateway {
  asks = 0;
  async ask(kind: AiKind, payload: string): Promise<AiResult> {
    this.asks++;
    const k = kind === 'TIDY_BATCH' ? 'tidybatch' : kind === 'ORGANIZE' ? 'organize' : kind === 'SIMPLIFY' ? 'simplify' : 'tidy';
    if (k === 'tidy') {
      const p = JSON.parse(payload) as { title: string; ingredients: string[]; steps: string[] };
      return AiResults.ok(JSON.stringify({ title: fix(p.title), ingredients: p.ingredients, steps: p.steps.map(fix), changes: [] }), 500);
    }
    return AiResults.ok(answerFor(k, payload), 500);
  }
  async remaining(): Promise<AiQuota | null> {
    return aiQuota(0, 1000, null, false, { balance: 1000 });
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 4000 && !done(); i++) await tick();
  expect(done()).toBe(true);
}

let data: DataContainer;
let server: FakeBatchServer;
let instant: InstantServer;
let tidyAi: TidyAi;
let auth: FakeAuthService;
const made: { close(): void }[] = [];

function addRecipes(n: number): Recipe[] {
  const out: Recipe[] = [];
  for (let i = 0; i < n; i++) {
    out.push(data.recipes.save(recipe('', `aple pie ${String(i).padStart(3, '0')}`, {
      ingredients: [IngredientParser.parse('2 apples')],
      steps: [step('Peel.'), step('Slice.'), step('Bake untill golden.'), step('Cool.')],
    })));
  }
  return out;
}

function background(box = 'mine', file: TidyRunFile = new TidyRunFile()): TidyBackground {
  return new TidyBackground({ client: new TidyBatchClient(server.callable, () => true, box), file, pollMs: 0 });
}

function cleanUp(bg = background()): CleanUpController {
  const c = new CleanUpController({ data, auth, tidyAi, background: bg });
  made.push(c);
  return c;
}

beforeEach(() => {
  auth = new FakeAuthService();
  auth.setUser(authUser('u1', null, 'Cook', null));
  let now = 1000;
  data = DataContainer.inMemory(nodeSqlLazy(), nodeSqlLazy(), { clock: () => now++, auth });
  server = new FakeBatchServer();
  instant = new InstantServer();
  const gate = new AiGate(instant, new AccountAgreements(), () => 'u1');
  gate.askConsent = async () => true;
  tidyAi = new TidyAi(gate, () => true, { offlineWaits: [], batchCleanUp: true });
});

afterEach(() => {
  for (const m of made.splice(0)) m.close();
});

// nodeSql is imported lazily so this file reads top to bottom.
import { nodeSql } from '../data/nodeSql';
function nodeSqlLazy() {
  return nodeSql();
}

// ------------------------------------------------------------------------------------------------ pure

test('the threshold: 49 run right away, 50 go to the background', () => {
  expect(TIDY_BATCH_MIN_RECIPES).toBe(50);
  expect(tidyWayFor(49)).toBe('instant');
  expect(tidyWayFor(50)).toBe('background');
});

test('requests: Clean up 6 at a time, Organize 20, Simplify one each, with fingerprints', () => {
  const rs = addRecipes(55);
  const c = TidyJobRequests.cleanUp(rs);
  expect(c.length).toBe(10);
  expect(c[0]!.recipes.length).toBe(6);
  expect(JSON.parse(c[0]!.payload).recipes[0].id).toBe('r0');
  expect(TidyJobRequests.organize(rs).map((q) => q.recipes.length)).toEqual([20, 20, 15]);
  const s = TidyJobRequests.simplify(rs, 2);
  expect(s.length).toBe(55);
  expect(JSON.parse(s[0]!.payload).pass).toBe(2);
  expect(TidyJobRequests.recipes([...c, ...s])).toBe(55);
  // An edit changes the fingerprint; the same text doesn't.
  const r = rs[0]!;
  expect(TidyJobRequests.fingerprint(copyRecipe(r, {}))).toBe(TidyJobRequests.fingerprint(r));
  expect(TidyJobRequests.fingerprint(copyRecipe(r, { title: 'Apple pie' }))).not.toBe(TidyJobRequests.fingerprint(r));
});

test('collect: an edited or deleted recipe is left out with a note; the rest of its batch is kept', () => {
  const rs = addRecipes(6);
  const [q] = TidyJobRequests.cleanUp(rs);
  data.recipes.save(copyRecipe(rs[1]!, { title: 'My own title' }));
  data.recipes.delete(rs[2]!.id);
  const item: TidyJobItem = { id: 'c0', kind: 'tidybatch', recipes: q!.recipes, status: 'ok', answer: answerFor('tidybatch', q!.payload) };
  const got = TidyBatchResults.collect([item], (id) => data.recipes.get(id), null);
  expect(got.cleaned.map(([r]) => r.id)).toEqual([rs[0]!.id, rs[3]!.id, rs[4]!.id, rs[5]!.id]);
  expect(got.cleaned[0]![1].title).toBe('apple pie 000');
  expect(got.skipped).toContainEqual(['My own title', TidyBatchWords.editedWhileWaiting]);
  expect(got.skipped).toContainEqual(['A recipe', TidyBatchWords.deletedWhileWaiting]);
});

test('collect: Organize keeps a group whole to read it, then drops the edited recipe; failures are named', () => {
  const rs = addRecipes(20);
  const [q] = TidyJobRequests.organize(rs);
  data.recipes.save(copyRecipe(rs[5]!, { steps: [step('Changed.'), step('Steps.')] }));
  const ok = TidyBatchResults.collect([{ id: 'o0', kind: 'organize', recipes: q!.recipes, status: 'ok', answer: answerFor('organize', q!.payload) }], (id) => data.recipes.get(id), null);
  expect(ok.organized.length).toBe(19);
  expect(ok.organized.some(([r]) => r.id === rs[5]!.id)).toBe(false);
  const failed = TidyBatchResults.collect([{ id: 'o0', kind: 'organize', recipes: q!.recipes, status: 'failed', answer: null }], (id) => data.recipes.get(id), null);
  expect(failed.organized).toEqual([]);
  expect(failed.skipped.filter(([, why]) => why === TidyBatchWords.notFinished).length).toBe(19);
});

test('collect: the server\'s stand-in answer (AI not switched on) is reported, not reviewed', () => {
  const rs = addRecipes(1);
  const [q] = TidyJobRequests.simplify(rs, 1);
  const got = TidyBatchResults.collect([{ id: 's0', kind: 'simplify', recipes: q!.recipes, status: 'ok', answer: JSON.stringify({ stub: true, kind: 'simplify', steps: [] }) }], (id) => data.recipes.get(id), 'simplify');
  expect(got.stub).toBe(true);
  expect(got.simplified).toEqual([]);
});

// ------------------------------------------------------------------------------------------------ Clean up

test('fewer than 50: the instant way, no job', async () => {
  addRecipes(49);
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  expect(c.wayFor(c.picked())).toBe('instant');
  expect(c.confirmText(c.picked())).toBeNull();
  await c.run(true);
  expect(c.state.value.stage).toBe('REVIEW');
  expect(server.calls.filter((x) => x !== 'status')).toEqual([]);
  expect(instant.asks).toBeGreaterThan(0);
});

test('50 or more: one background job; waiting, then the same review, then done clears it', async () => {
  addRecipes(55);
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  expect(c.wayFor(c.picked())).toBe('background');
  expect(c.confirmText(c.picked())).toBe(TidyBatchWords.confirm(55, 55, false));
  await c.run(true);
  expect(c.state.value.stage).toBe('WAITING');
  expect(c.state.value.background?.phase).toBe('waiting');
  expect(c.state.value.background?.recipes).toBe(55);
  expect(instant.asks).toBe(0);
  expect(server.calls).toContain('start');
  // Not ready yet: still waiting, and it says so.
  await c.checkBackground();
  expect(c.state.value.stage).toBe('WAITING');
  expect(c.state.value.background?.notYet).toBe(true);
  server.finish();
  await c.checkBackground();
  expect(c.state.value.stage).toBe('REVIEW');
  expect(c.state.value.rows.length).toBe(55);
  expect(c.state.value.ready).toEqual({ jobId: 'job1', givenBack: 0, unit: 'actions', canceled: false });
  expect(c.state.value.used).toBe(55);
  c.acceptAllAndApply();
  expect(c.state.value.stage).toBe('DONE');
  expect(c.state.value.result?.changed).toBe(55);
  await until(() => server.jobs.size === 0);
  expect(data.recipes.all().every((r) => r.title.startsWith('apple pie'))).toBe(true);
});

test('a recipe edited while waiting is skipped with a note and never overwritten', async () => {
  const rs = addRecipes(55);
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  await c.run(true);
  data.recipes.save(copyRecipe(rs[0]!, { title: 'Grandma\'s aple pie' }));
  server.finish();
  await c.checkBackground();
  expect(c.state.value.rows.length).toBe(54);
  expect(c.state.value.skipped).toContainEqual(["Grandma's aple pie", TidyBatchWords.editedWhileWaiting]);
  c.acceptAllAndApply();
  expect(data.recipes.get(rs[0]!.id)!.title).toBe("Grandma's aple pie");
});

test('a server without tidyBatch: the instant way, by itself', async () => {
  addRecipes(55);
  server.missing = true;
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  await c.run(true);
  await until(() => c.state.value.stage === 'REVIEW');
  expect(instant.asks).toBe(10);
  expect(c.state.value.rows.length).toBe(55);
});

test('not enough actions: today\'s balance message on the pick screen, nothing sent', async () => {
  addRecipes(55);
  server.balance = 30;
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  await c.run(true);
  expect(c.state.value.stage).toBe('PICK');
  expect(c.state.value.notice?.text).toBe('This needs 55 actions and you have 30. Get a pack in Settings > Advanced features.');
  expect(instant.asks).toBe(0);
});

test('cancel: stops it; nothing finished = nothing to review; offline: still waiting, says so', async () => {
  addRecipes(55);
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  await c.run(true);
  server.offline = true;
  await c.checkBackground();
  expect(c.state.value.stage).toBe('WAITING');
  expect(c.state.value.background?.offline).toBe(true);
  server.offline = false;
  await c.cancelBackground();
  expect(c.state.value.stage).toBe('REVIEW');
  expect(c.state.value.ready?.canceled).toBe(true);
  expect(c.state.value.rows).toEqual([]);
  await until(() => server.jobs.size === 0);
});

test('reinstall or another device: opening the tool finds the job, waiting or ready', async () => {
  addRecipes(55);
  const first = cleanUp();
  await until(() => first.state.value.readiness !== null);
  first.selectOnly(first.state.value.recipes);
  await first.run(true);
  first.close();
  const again = cleanUp(background('mine'));
  await until(() => again.state.value.stage === 'WAITING' && again.state.value.background?.checking === false);
  server.finish();
  const later = cleanUp(background('mine'));
  await until(() => later.state.value.stage === 'REVIEW');
  expect(later.state.value.rows.length).toBe(55);
});

test('a job cleared after 7 days: the pick screen says so', async () => {
  addRecipes(55);
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  await c.run(true);
  server.jobs.get('mine')!.state = 'expired';
  await c.checkBackground();
  expect(c.state.value.stage).toBe('PICK');
  expect(c.state.value.notice).toEqual({ title: TidyBatchWords.expiredTitle, text: TidyBatchWords.expiredOpened });
});

test('another tool\'s job in this box: Organize says so and does not start its own', async () => {
  addRecipes(55);
  const c = cleanUp();
  await until(() => c.state.value.readiness !== null);
  c.selectOnly(c.state.value.recipes);
  await c.run(true);
  const o = new OrganizeController({ data, auth, tidyAi, background: background() });
  made.push(o);
  await until(() => o.state.value.otherTool === 'cleanup');
  expect(o.state.value.stage).toBe('PICK');
  o.selectOnly(o.state.value.recipes);
  await o.run(true);
  expect(o.state.value.stage).toBe('PICK');
  expect(o.state.value.notice?.text).toBe(TidyBatchWords.otherTool('cleanup'));
});

// ------------------------------------------------------------------------------------------------ Tidy everything

test('Tidy everything: Clean up, Organize and Simplify as one job; Simplify from the original steps; one review', async () => {
  addRecipes(52);
  const v = new TidyEverythingController({ data, tidyAi, auth, background: background() });
  made.push(v);
  await until(() => v.state.value.readiness !== null);
  expect(v.wayFor()).toBe('background');
  expect(v.confirmText()).toBe(TidyBatchWords.confirm(52, 52 + 9 + 52, false));
  await v.run(true);
  expect(v.state.value.stage).toBe('WAITING');
  const job = server.jobs.get('mine')!;
  expect(job.tool).toBe('everything');
  expect(job.meta).toEqual({ level: 'simplify' });
  expect(job.items.filter((it) => it.kind === 'simplify').length).toBe(52);
  // The original steps (with "untill"), not cleaned-up ones.
  expect(JSON.parse(job.items.find((it) => it.kind === 'simplify')!.payload).steps).toContain('Bake untill golden.');
  server.failing.add(job.items.find((it) => it.kind === 'simplify')!.id);
  server.finish();
  await v.checkBackground();
  const s = v.state.value;
  expect(s.stage).toBe('REVIEW');
  expect(s.cleanRows.length).toBe(52);
  expect(s.organizeRows.length).toBe(52);
  expect(s.simplifyRows.length).toBe(51);
  expect(s.skipped.some(([, why]) => why === TidyBatchWords.notFinished)).toBe(true);
  expect(s.ready?.givenBack).toBe(1);
  v.acceptAllAndApply();
  expect(v.state.value.stage).toBe('DONE');
  expect(v.state.value.applied?.simplified).toBe(51);
  await until(() => server.jobs.size === 0);
  // Done recipes are done: the next plan is empty.
  v.reset();
  expect(v.state.value.plan.cleanUp.length).toBe(0);
});

test('Tidy everything under 50 recipes runs the instant way', async () => {
  addRecipes(10);
  const v = new TidyEverythingController({ data, tidyAi, auth, background: background() });
  made.push(v);
  await until(() => v.state.value.readiness !== null);
  expect(v.wayFor()).toBe('instant');
  await v.run(true);
  expect(v.state.value.stage).toBe('REVIEW');
  expect(server.calls.filter((x) => x !== 'status')).toEqual([]);
});
