// Twin of coquina_flutter test/features/tidy/tidy_everything_test.dart (Todd's change 1.0.39): Clean up + Organize +
// Simplify at a level, estimate first, one review, nothing changes until applied, undo, done recipes skipped next time.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AiGate, AccountAgreements } from '../../src/ai/aiGate';
import { TidyAi } from '../../src/ai/tidyAi';
import { AiResults, aiQuota, authUser, type AiGateway, type AiKind, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { COURSE_LABELS, COURSES, copyRecipe, recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { TidyRunFile } from '../../src/tidy/aiTidyRun';
import { EverythingPlans, EverythingStates, TidyEverythingController } from '../../src/tidy/tidyEverything';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

/** Clean up fixes "aple" and "untill"; Organize adds the first course and a "quick" tag; Simplify drops the last step
 * while there are more than 2. */
class Server implements AiGateway {
  readonly asks = new Map<AiKind, number>();
  readonly simplifyPayloads: Record<string, unknown>[] = [];
  /** Simplify answers "limit reached" after this many. */
  simplifyLimit: number | null = null;
  async ask(kind: AiKind, payload: string): Promise<AiResult> {
    this.asks.set(kind, (this.asks.get(kind) ?? 0) + 1);
    const p = JSON.parse(payload) as Record<string, unknown>;
    const fix = (s: string): string => s.replaceAll('aple', 'apple').replaceAll('untill', 'until');
    switch (kind) {
      case 'TIDY':
        return AiResults.ok(JSON.stringify({ title: fix(p['title'] as string), ingredients: p['ingredients'], steps: (p['steps'] as string[]).map(fix), changes: [] }), 50);
      case 'ORGANIZE':
        return AiResults.ok(JSON.stringify({ recipes: (p['recipes'] as { id: string }[]).map((r) => ({ id: r.id, courses: [COURSE_LABELS[COURSES[0]!]], tags: ['quick'], cuisine: '' })) }), 50);
      case 'SIMPLIFY': {
        this.simplifyPayloads.push(p);
        if (this.simplifyLimit !== null && this.simplifyPayloads.length > this.simplifyLimit) return AiResults.limitReached('You have used all your advanced feature uses.', null);
        const steps = p['steps'] as string[];
        const out = steps.length > 2 ? steps.slice(0, -1) : steps;
        return AiResults.ok(JSON.stringify({ steps: out }), 50, { counted: out.length !== steps.length });
      }
      default:
        return AiResults.error('not in this test');
    }
  }
  async remaining(): Promise<AiQuota | null> {
    return aiQuota(0, 100, null, false);
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 4000 && !done(); i++) await tick();
  expect(done()).toBe(true);
}
const steps = (xs: string[]) => xs.map((s) => step(s));

let data: DataContainer;
let server: Server;
let tidyAi: TidyAi;
let dir: string;
const made: TidyEverythingController[] = [];

beforeEach(() => {
  const auth = new FakeAuthService();
  auth.setUser(authUser('u1', null, 'Cook', null));
  server = new Server();
  let now = 1000;
  data = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => now++, auth });
  // AI consent given: the gate passes straight to the fake server.
  const agreements = new AccountAgreements();
  const gate = new AiGate(server, agreements, () => 'u1');
  gate.askConsent = async () => true;
  tidyAi = new TidyAi(gate, () => true, { offlineWaits: [] });
  dir = mkdtempSync(join(tmpdir(), 'tidy-everything'));
  data.recipes.save(recipe('', 'aple pie', { ingredients: [IngredientParser.parse('2 apples')], steps: steps(['Peel.', 'Slice.', 'Bake untill golden.', 'Cool.']) }));
  data.recipes.save(recipe('', 'bean soup', { ingredients: [IngredientParser.parse('1 can beans')], steps: steps(['Soak.', 'Boil.', 'Season.', 'Serve.']) }));
  data.recipes.save(recipe('', 'toast', { ingredients: [IngredientParser.parse('1 slice bread')], steps: steps(['Toast it.']) }));
});
afterEach(() => {
  made.splice(0).forEach((c) => c.close());
  rmSync(dir, { recursive: true, force: true });
});

const started = async (runFile = new TidyRunFile(nodeFiles, TidyRunFile.fileIn(dir, 'everything'))): Promise<TidyEverythingController> => {
  const vm = new TidyEverythingController({ data, tidyAi, runFile });
  made.push(vm);
  await until(() => vm.state.value.loaded && vm.state.value.readiness?.kind === 'Ready');
  return vm;
};
const byTitle = (start: string): Recipe => data.recipes.all().find((r) => r.title.startsWith(start))!;

test('the estimate: every recipe for Clean up and Organize, Simplify skips a one-step recipe', async () => {
  const vm = await started();
  const light = vm.state.value.plan;
  expect(light.cleanUp.length).toBe(3);
  // Todd 2026-12-02: Organize is 3 actions per 20 recipes (the server's price), not 1 use.
  expect(EverythingPlans.organizeUses(light)).toBe(3);
  expect(vm.organizePerGroup).toBe(3); // the fake server sends no costs: the default
  expect(EverythingPlans.organizeUses(light, 1)).toBe(1); // a family account: 1 use per 20
  expect(light.simplifyNew.length).toBe(2);
  expect(EverythingPlans.uses(light)).toBe(3 + 3 + 2);
  expect(EverythingPlans.uses(light, 5)).toBe(3 + 5 + 2); // getQuota costs.organize, when it says 5
  expect(server.asks.size).toBe(0); // nothing is sent for an estimate
  // Todd (2026-11-30): every strength is one answer per recipe, so one use each.
  for (const level of ['aggressive', 'ruthless'] as const) {
    vm.setLevel(level);
    expect(EverythingPlans.uses(vm.state.value.plan)).toBe(3 + 3 + 2);
  }
  vm.setLevel('off');
  expect(EverythingPlans.uses(vm.state.value.plan)).toBe(3 + 3);
});

test('Ruthless: one review of all three, nothing changed until Apply, Undo takes it all back', async () => {
  const vm = await started();
  vm.setLevel('ruthless');
  await vm.run();
  const s = vm.state.value;
  expect(s.stage).toBe('REVIEW');
  expect(s.stopped).toBeNull();
  expect(server.asks.get('TIDY')).toBe(3);
  expect(server.asks.get('ORGANIZE')).toBe(1);
  // One answer per recipe, sent straight as the ruthless pass (Todd, 2026-11-30): 4 steps -> 3.
  expect(server.asks.get('SIMPLIFY')).toBe(2);
  expect(server.simplifyPayloads.every((p) => p['pass'] === 3)).toBe(true);
  // Simplify read the cleaned-up steps.
  expect(JSON.stringify(server.simplifyPayloads[0]).includes('untill')).toBe(false);
  expect(s.cleanRows.map((r) => r.recipe.title)).toEqual(['aple pie']);
  expect(s.organizeRows.length).toBe(3);
  expect(s.simplifyRows.length).toBe(2);
  expect(s.simplifyRows.every((r) => r.value.length === 3)).toBe(true);
  expect(EverythingStates.accepted(s)).toBe(6); // everything starts ticked
  expect(byTitle('aple').tags).toEqual([]); // nothing written before Apply

  vm.applyAccepted();
  expect(vm.state.value.stage).toBe('DONE');
  const a = vm.state.value.applied!;
  expect([a.cleaned, a.organized, a.simplified]).toEqual([1, 3, 2]);
  expect(a.stale).toEqual([]);
  const pie = byTitle('apple');
  expect(pie.tags).toContain('quick');
  expect(pie.steps.map((it) => it.text)).toEqual(['Peel.', 'Slice.', 'Bake until golden.', 'Cool.']); // Simplify never replaces the steps
  expect(pie.simplifiedSteps!.map((it) => it.text)).toEqual(['Peel.', 'Slice.', 'Bake until golden.']);

  vm.undo();
  expect(vm.state.value.undone!.leftAlone).toBe(0);
  const back = byTitle('aple');
  expect(back.tags).toEqual([]);
  expect(back.simplifiedSteps).toBeNull();
  expect(back.steps[2]!.text).toBe('Bake untill golden.');
});

// Todd (2026-12-01): "don't have editing a recipe count as new again".
test('applied recipes are done, and stay done after an edit; only Redo (off by default) includes them', async () => {
  const vm = await started();
  await vm.run();
  vm.applyAccepted();
  expect(vm.state.value.stage).toBe('DONE');
  vm.reset();
  expect(vm.state.value.stage).toBe('PICK');
  vm.replan();
  expect(EverythingPlans.recipes(vm.state.value.plan)).toBe(0);
  data.recipes.save(copyRecipe(byTitle('bean'), { title: 'bean soup with ham' }));
  vm.replan();
  expect(EverythingPlans.recipes(vm.state.value.plan)).toBe(0);
  // The flags are the recipes' own (synced) record.
  expect(data.tidyMarks.get(byTitle('bean').id)).toMatchObject({ cleanup: expect.any(Number), organize: expect.any(Number), simplify: expect.any(Number) });
  expect(vm.state.value.redo).toBe(false);
  expect(vm.state.value.redoExtra).toBe(3);
  vm.setRedo(true);
  expect(EverythingPlans.recipes(vm.state.value.plan)).toBe(3);
  // Not remembered: back to off after a reset (and in a new controller).
  vm.reset();
  expect(vm.state.value.redo).toBe(false);
  expect((await started()).state.value.redo).toBe(false);
});

test('a no-change answer is flagged too, and the flag holds for a new controller over the same box', async () => {
  const vm = await started();
  vm.setLevel('off');
  await vm.run();
  vm.reset(); // thrown away, never applied
  const toast = byTitle('toast');
  // Clean up and Organize both looked at it: done for both, though nothing was applied.
  expect(data.tidyMarks.get(toast.id)).toMatchObject({ cleanup: expect.any(Number), organize: expect.any(Number) });
  const again = await started();
  again.setLevel('off');
  expect(EverythingPlans.recipes(again.state.value.plan)).toBe(0);
});

test('a run over 50 recipes waits for a yes; the question gives the count and the actions', async () => {
  for (let i = 0; i < 60; i++) data.recipes.save(recipe('', `soup ${i}`, { ingredients: [IngredientParser.parse('1 egg')], steps: steps(['Boil.']) }));
  const vm = await started();
  vm.setLevel('off');
  const n = EverythingPlans.recipes(vm.state.value.plan);
  expect(n).toBe(63);
  expect(vm.confirmText()).toBe(`Tidy 63 recipes? This uses about ${EverythingPlans.uses(vm.state.value.plan)} actions.`);
  expect(EverythingPlans.uses(vm.state.value.plan)).toBe(63 + 3 * 4); // Clean up 1 a recipe, Organize 3 a group of 20
  await vm.run();
  expect(vm.state.value.stage).toBe('PICK');
  expect(server.asks.size).toBe(0);
  await vm.run(true);
  expect(vm.state.value.stage).toBe('REVIEW');
});

test('Simplify still lands when its Clean up is unticked (it was read from the cleaned steps)', async () => {
  const vm = await started();
  await vm.run();
  vm.setAll('cleanUp', false);
  vm.setAll('organize', false);
  vm.applyAccepted();
  expect(vm.state.value.stage).toBe('DONE');
  expect(vm.state.value.applied!.simplified).toBe(2);
  const pie = byTitle('aple');
  expect(pie.simplifiedSteps).not.toBeNull();
  expect(pie.tags).toEqual([]);
});

test('a run that hits the limit stops there and still offers what came before', async () => {
  server.simplifyLimit = 1;
  const vm = await started();
  await vm.run();
  const s = vm.state.value;
  expect(s.stopped).toContain('used all');
  expect(s.cleanRows.length).toBe(1);
  expect(s.organizeRows.length).toBe(3);
  expect(s.simplifyRows.length).toBe(1);
});

test('a run cut short (app closed) comes back as its review from the saved file', async () => {
  const first = await started();
  await first.run();
  const second = new TidyEverythingController({ data, tidyAi, runFile: new TidyRunFile(nodeFiles, TidyRunFile.fileIn(dir, 'everything')) });
  made.push(second);
  expect(second.state.value.stage).toBe('REVIEW');
  expect(second.state.value.simplifyRows.length).toBe(2);
  expect(second.state.value.cleanRows.length).toBe(1);
  expect(second.state.value.cleanRows[0]!.value.title).toBe('apple pie');
});

test('pass payloads: pass 1 has no "pass", later passes say which', () => {
  const r = recipe('x', 'T', { steps: steps(['a', 'b']) });
  expect('pass' in (JSON.parse(TidyAi.simplifyPayload(r, 1)) as object)).toBe(false);
  expect((JSON.parse(TidyAi.simplifyPayload(r, 2)) as Record<string, unknown>)['pass']).toBe(2);
});

test('a check made before sign-in was restored is redone when the person is signed in (Todd, 2026-11-30)', async () => {
  const auth = new FakeAuthService();
  const signedOutAi = new TidyAi(new AiGate(server, new AccountAgreements(), () => auth.signedInUser.value?.uid ?? null), () => auth.signedInUser.value !== null, { offlineWaits: [] });
  const vm = new TidyEverythingController({ data, tidyAi: signedOutAi, auth, runFile: new TidyRunFile(nodeFiles, TidyRunFile.fileIn(dir, 'late')) });
  made.push(vm);
  await until(() => vm.state.value.readiness?.kind === 'SignedOut');
  auth.setUser(authUser('u1', null, 'Cook', null));
  await until(() => vm.state.value.readiness?.kind === 'Ready');
  auth.setUser(null);
  await until(() => vm.state.value.readiness?.kind === 'SignedOut');
});
