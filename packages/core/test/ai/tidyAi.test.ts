// Twin of the AI-run cases in coquina_flutter test/services/tidy/tidy_core_test.dart and of tidy_batch_test.dart
// (Kotlin TidyCoreTest): what a run asks, what it counts, when it waits, skips and stops, and batch Clean up.
import { expect, test } from 'vitest';
import { AiCallException, AiResponses, FunctionsAiGateway } from '../../src/ai/functionsAiGateway';
import { AiBackedRecipeAi } from '../../src/ai/aiBackedRecipeAi';
import { TidyAi, usesLeft } from '../../src/ai/tidyAi';
import { AiResults, aiQuota, type AiGateway, type AiKind, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { CleanUpLogic } from '../../src/tidy/cleanUp';

class Script implements AiGateway {
  asked = 0;
  constructor(
    private readonly quota: AiQuota | null,
    private readonly answers: AiResult[],
  ) {}
  async ask(): Promise<AiResult> {
    this.asked++;
    return this.answers.shift()!;
  }
  async remaining(): Promise<AiQuota | null> {
    return this.quota;
  }
}

/** Offline (no answer, no quota) for the first offlineFor asks, then answers with a quota. */
class Offline implements AiGateway {
  asked = 0;
  constructor(
    private readonly offlineFor: number,
    private readonly answer: AiResult,
    private readonly onAsk: () => void = () => {},
  ) {}
  private get down(): boolean {
    return this.asked <= this.offlineFor;
  }
  async ask(): Promise<AiResult> {
    this.asked++;
    this.onAsk();
    return this.down ? AiResults.error(FunctionsAiGateway.offlineMessage) : this.answer;
  }
  async remaining(): Promise<AiQuota | null> {
    return this.down ? null : aiQuota(0, 30, null, false);
  }
}

class Lost implements AiGateway {
  count = 4;
  async ask(): Promise<AiResult> {
    this.count++;
    return AiResults.error(FunctionsAiGateway.timeoutMessage);
  }
  async remaining(): Promise<AiQuota | null> {
    return aiQuota(this.count, 30, null, false);
  }
}

const quota = aiQuota(0, 30, null, false);
const organizeOk = (n: number): AiResult =>
  AiResults.ok(`{"recipes":[${Array.from({ length: n }, (_, i) => `{"id":"${i + 1}","courses":["Dinner"],"tags":["Quick"],"cuisine":""}`).join(',')}]}`, 5);
const tidyOk = (title: string): AiResult => AiResults.ok(`{"title":"${title}","ingredients":["1 egg"],"steps":["Cook."],"changes":[]}`, 5);
const box = (n: number): Recipe[] =>
  Array.from({ length: n }, (_, i) => recipe(`r${i + 1}`, 'R', { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Cook.')] }));

// 1.0.36 (Todd's iPhone, 2026-11-28 05:18Z): the connection went after 28 recipes and the run stopped.
test('clean up offline waits for the connection and carries on with the same recipe', async () => {
  const g = new Offline(3, tidyOk('R'));
  const run = await new TidyAi(g, () => true, { offlineWaits: [0, 0, 0, 0] }).cleanUp(box(3));
  expect(run.stopped).toBeNull();
  expect(run.results.length).toBe(3);
  expect(g.asked).toBe(3 + 3);
});

test('offline longer than the waits stops as before; stopped while waiting stops there', async () => {
  const g = new Offline(99, tidyOk('R'));
  const run = await new TidyAi(g, () => true, { offlineWaits: [0, 0] }).cleanUp(box(2));
  expect(run.stopped).toBe(`${FunctionsAiGateway.offlineMessage} ${TidyAi.mayCount}`);
  expect(g.asked).toBe(3);
  let going = true;
  const h = new Offline(99, tidyOk('R'), () => (going = false));
  expect((await new TidyAi(h, () => true, { offlineWaits: [0] }).cleanUp(box(2), { keepGoing: () => going })).stopped).toBe(TidyAi.stopped);
});

test('an answer the server gave back is not counted as used', async () => {
  const g = new Script(quota, [AiResults.ok('{"title":"R","ingredients":["1 egg"],"steps":["Cook."],"changes":[],"unchanged":true}', 5, { counted: false }), tidyOk('R')]);
  const run = await new TidyAi(g, () => true).cleanUp(box(2));
  expect(run.results.length).toBe(2);
  expect(run.used).toBe(1);
});

test('organize stops cleanly at the limit, keeping what came', async () => {
  const g = new Script(quota, [organizeOk(20), AiResults.limitReached('No more this month.', null)]);
  const run = await new TidyAi(g, () => true).organize(box(45));
  // Todd 2026-12-02: an Organize request of up to 20 recipes costs 3 actions (the server's price), not 1 use.
  expect([g.asked, run.results.length, run.used, run.stopped]).toEqual([2, 20, 3, 'No more this month.']);
});

test('organize counts each request at the server price: getQuota costs, else 3; a family account 1 use', async () => {
  const priced = aiQuota(0, 30, null, false, { balance: 40, costs: { organize: 4 } });
  const g = new Script(priced, [organizeOk(20), organizeOk(5)]);
  expect((await new TidyAi(g, () => true).organize(box(25))).used).toBe(8);
  const family = aiQuota(0, 30, null, true, { plusSource: 'FAMILY', costs: { organize: 3 } });
  expect((await new TidyAi(new Script(family, [organizeOk(20), organizeOk(5)]), () => true).organize(box(25))).used).toBe(2);
  expect((await new TidyAi(new Script(quota, [organizeOk(3)]), () => true).organize(box(3))).used).toBe(3);
  // Clean up stays 1 a recipe.
  expect((await new TidyAi(new Script(priced, [tidyOk('R'), tidyOk('R')]), () => true).cleanUp(box(2))).used).toBe(2);
});

test('runs never ask when signed out, and tell the stand-in and an old server apart', async () => {
  const g = new Script(quota, []);
  expect((await new TidyAi(g, () => false).organize(box(1))).stopped).toBe(FunctionsAiGateway.signInMessage);
  expect(g.asked).toBe(0);
  expect(await new TidyAi(g, () => false).readiness()).toEqual({ kind: 'SignedOut' });
  const stub = await new TidyAi(new Script(quota, [AiResults.ok('{"stub":true,"recipes":[]}', 5)]), () => true).organize(box(1));
  expect([stub.results.length, stub.stopped, stub.used]).toEqual([0, FunctionsAiGateway.notOnYetMessage, 3]);
  const old = new FunctionsAiGateway(async (name) => {
    if (name === FunctionsAiGateway.getQuota) return { used: 0, limit: 30 };
    throw new AiCallException('INVALID_ARGUMENT');
  }, () => true);
  expect((await new TidyAi(old, () => true).organize(box(1))).stopped).toBe(FunctionsAiGateway.notOnYetMessage);
  expect((await new TidyAi(old, () => true).cleanUp(box(1))).stopped).toBe(FunctionsAiGateway.notOnYetMessage);
  expect(await old.ask('ASK', '{}')).toEqual(AiResults.error(FunctionsAiGateway.genericMessage));
});

test('clean up skips a refused recipe, stops offline, and never retries', async () => {
  const offline = AiResults.error(FunctionsAiGateway.offlineMessage);
  const g = new Script(quota, [offline, tidyOk('R'), tidyOk('Vegan R'), tidyOk('R')]);
  const run = await new TidyAi(g, () => true).cleanUp(box(4));
  expect(g.asked).toBe(4);
  expect(run.results.length).toBe(2);
  expect(run.skipped.map((it) => it[1])).toEqual([TidyAi.notAnswered, TidyAi.notSafe]);
  expect([run.used, run.stopped]).toEqual([3, null]);
  const down = new Script(null, [offline]);
  expect((await new TidyAi(down, () => true).cleanUp(box(3))).stopped).toBe(`${FunctionsAiGateway.offlineMessage} ${TidyAi.mayCount}`);
  expect(await new TidyAi(down, () => true).readiness()).toEqual({ kind: 'Offline' });
  const bad = new Script(quota, [tidyOk('Vegan'), tidyOk('Vegan'), tidyOk('R')]);
  expect((await new TidyAi(bad, () => true).cleanUp(box(3))).stopped).toBe(TidyAi.keepsFailing);
  expect(bad.asked).toBe(2);
  const timeout = new Script(quota, [AiResults.error(FunctionsAiGateway.timeoutMessage)]);
  expect((await new TidyAi(timeout, () => true).cleanUp(box(2))).stopped).toBe(`${FunctionsAiGateway.timeoutMessage} ${TidyAi.mayCount}`);
});

test('the server saying refused skips without a quota read; model down is not blamed on the connection', async () => {
  const refused = AiResults.error(FunctionsAiGateway.refusedMessage);
  const g = new Script(null, [tidyOk('R'), refused, tidyOk('R'), tidyOk('R')]);
  const run = await new TidyAi(g, () => true).cleanUp(box(4));
  expect([g.asked, run.stopped]).toEqual([4, null]);
  expect(run.skipped.map((it) => it[1])).toEqual([TidyAi.notAnswered]);
  expect((await new TidyAi(new Script(null, [refused, refused, tidyOk('R')]), () => true).cleanUp(box(3))).stopped).toBe(TidyAi.keepsFailing);
  const stopped = (await new TidyAi(new Script(null, [AiResults.error(FunctionsAiGateway.modelDownMessage)]), () => true).cleanUp(box(2))).stopped;
  expect(stopped).toBe(FunctionsAiGateway.modelDownMessage);
  expect(stopped).not.toContain('connection.');
});

test('a lost answer is reported as used (the server count)', async () => {
  expect((await new TidyAi(new Lost(), () => true).organize(box(2))).used).toBe(1);
});

test('clean up leaves out huge and empty recipes before spending, and stops on request', async () => {
  const g = new Script(quota, [tidyOk('R')]);
  const huge = { ...box(1)[0]!, id: 'h', steps: [step('x'.repeat(13000))] };
  const run = await new TidyAi(g, () => true).cleanUp([huge, recipe('e', 'Empty'), ...box(1)]);
  expect(g.asked).toBe(1);
  expect(run.skipped.map((it) => it[1])).toEqual([TidyAi.tooLong, TidyAi.nothingToTidy]);
  const g2 = new Script(quota, [tidyOk('R'), tidyOk('R')]);
  expect((await new TidyAi(g2, () => true).cleanUp(box(2), { keepGoing: () => g2.asked < 1 })).stopped).toBe(TidyAi.stopped);
  expect(g2.asked).toBe(1);
});

test('uses left is the smaller of month and day; counted false reaches the result', () => {
  expect(usesLeft(aiQuota(0, 30, null, false, { usedToday: 13, dailyLimit: 15 }))).toBe(2);
  const r = AiResponses.toResult({ ok: true, text: '{}', counted: false });
  expect(r.kind === 'Ok' && r.counted).toBe(false);
  const o = AiResponses.toResult({ ok: true, text: '{}' });
  expect(o.kind === 'Ok' && o.counted).toBe(true);
});

test('each answer is saved as it comes (onStep), and a throwing onStep never stops the run', async () => {
  const seen: number[] = [];
  const run = await new TidyAi(new Script(quota, [tidyOk('R'), tidyOk('R')]), () => true).cleanUp(box(2), {
    onStep: (s) => {
      seen.push(s.results.length);
      throw new Error('disk full');
    },
  });
  expect(seen).toEqual([1, 2]);
  expect(run.results.length).toBe(2);
});

// ------------------------------------------------------------------------------------------------ batch Clean up

class Server implements AiGateway {
  asks: [AiKind, Record<string, unknown>][] = [];
  constructor(private readonly answer: (kind: AiKind, p: Record<string, unknown>) => AiResult) {}
  async ask(kind: AiKind, payload: string): Promise<AiResult> {
    const p = JSON.parse(payload) as Record<string, unknown>;
    this.asks.push([kind, p]);
    return this.answer(kind, p);
  }
  async remaining(): Promise<AiQuota | null> {
    return aiQuota(0, 100, null, false);
  }
}

const r = (i: number, o: { ingredient?: string; step?: string } = {}): Recipe =>
  recipe(`id${i}`, `Recipe ${i}`, { ingredients: [IngredientParser.parse(o.ingredient ?? '2 eggs')], steps: [step(o.step ?? 'Cook untill done.')] });

function batchAnswer(p: Record<string, unknown>, o: { edit?: (id: string, line: string) => string; refused?: Set<string>; givenBack?: number } = {}): AiResult {
  const refused = o.refused ?? new Set<string>();
  const out = (p['recipes'] as Record<string, unknown>[]).map((e) => {
    const id = e['id'] as string;
    const st = e['steps'] as string[];
    const changed = o.edit === undefined ? st : [o.edit(id, st[0]!), ...st.slice(1)];
    return {
      id,
      title: e['title'],
      ingredients: e['ingredients'],
      steps: refused.has(id) ? st : changed,
      changes: [],
      ...(refused.has(id) ? { refused: true } : {}),
      ...(refused.has(id) || o.edit === undefined ? { unchanged: true } : {}),
    };
  });
  return AiResults.ok(JSON.stringify({ kind: 'tidybatch', recipes: out }), 90, { givenBack: o.givenBack ?? 0 });
}

test('batches hold at most 6 recipes, stay in order, and split before the payload gets too long', () => {
  const all = Array.from({ length: 14 }, (_, i) => r(i));
  const b = TidyAi.cleanUpBatches(all);
  expect(b.map((x) => x.length)).toEqual([6, 6, 2]);
  expect(b.flat().map((x) => x.id)).toEqual(all.map((x) => x.id));
  const big = TidyAi.cleanUpBatches(Array.from({ length: 4 }, (_, i) => r(i, { step: 'x'.repeat(7000) })));
  expect(big.every((x) => CleanUpLogic.batchPayload(x).length <= 20000)).toBe(true);
  expect(big.length).toBe(2);
  const p = JSON.parse(CleanUpLogic.batchPayload([r(1), r(2)])) as { recipes: { id: string }[] };
  expect(p.recipes.map((e) => e.id)).toEqual(['r0', 'r1']);
  expect(JSON.stringify(p).includes('id1')).toBe(false);
});

test('one call per batch; every recipe is checked on its own; uses = recipes changed', async () => {
  const s = new Server((_k, p) => batchAnswer(p, { edit: (id, line) => (id === 'r1' ? 'Cook until done.' : line), givenBack: 5 }));
  const run = await new TidyAi(s, () => true, { batchCleanUp: true }).cleanUp(Array.from({ length: 8 }, (_, i) => r(i)));
  expect(new Set(s.asks.map((a) => a[0]))).toEqual(new Set(['TIDY_BATCH']));
  expect(s.asks.length).toBe(2);
  expect(run.stopped).toBeNull();
  expect(run.results.length).toBe(8);
  expect(run.results[1]![1].steps).toEqual(['Cook until done.']);
  expect(run.used).toBe(2);
});

test('a refused recipe is left and listed; one failing the phone check is skipped; the rest lands', async () => {
  const s = new Server((_k, p) => batchAnswer(p, { edit: () => 'Cook until done.', refused: new Set(['r0']), givenBack: 1 }));
  const run = await new TidyAi(s, () => true, { batchCleanUp: true }).cleanUp([r(0), r(1)]);
  expect(run.results.map((x) => x[0].id)).toEqual(['id1']);
  expect(run.skipped).toEqual([['Recipe 0', TidyAi.notAnswered]]);
  expect(run.used).toBe(1);
  const t = new Server((_k, p) => {
    const ok = batchAnswer(p);
    const body = JSON.parse(ok.kind === 'Ok' ? ok.text : '{}') as { recipes: Record<string, unknown>[] };
    body.recipes[0]!['ingredients'] = [];
    return AiResults.ok(JSON.stringify(body), 90);
  });
  const run2 = await new TidyAi(t, () => true, { batchCleanUp: true }).cleanUp([r(0), r(1)]);
  expect(run2.results.map((x) => x[0].id)).toEqual(['id1']);
  expect(run2.skipped).toEqual([['Recipe 0', TidyAi.notSafe]]);
});

test('a server from before 1.0.38 falls back to one recipe at a time, and remembers', async () => {
  const s = new Server((k, p) =>
    k === 'TIDY_BATCH'
      ? AiResults.error(FunctionsAiGateway.notOnYetMessage)
      : AiResults.ok(JSON.stringify({ kind: 'tidy', title: p['title'], ingredients: p['ingredients'], steps: p['steps'], changes: [] }), 90),
  );
  const ai = new TidyAi(s, () => true, { batchCleanUp: true });
  const run = await ai.cleanUp([r(0), r(1)]);
  expect([run.stopped, run.results.length]).toEqual([null, 2]);
  expect(s.asks.map((a) => a[0])).toEqual(['TIDY_BATCH', 'TIDY', 'TIDY']);
  await ai.cleanUp([r(2)]);
  expect(s.asks.map((a) => a[0]).slice(-1)).toEqual(['TIDY']);
  expect(s.asks.length).toBe(4);
  expect(ai.cleanUpPerCall).toBe(1);
});

test('the stand-in answer counts every recipe in the batch and stops', async () => {
  const s = new Server(() => AiResults.ok('{"stub":true,"kind":"tidybatch","recipes":[]}', 90));
  const run = await new TidyAi(s, () => true, { batchCleanUp: true }).cleanUp([r(0), r(1), r(2)]);
  expect([run.stopped, run.used]).toEqual([FunctionsAiGateway.notOnYetMessage, 3]);
  const g = AiResponses.toResult({ ok: true, text: '{}', givenBack: 4 });
  expect(g.kind === 'Ok' && g.givenBack).toBe(4);
});

test('simplify: a first pass needs a sensible step count; a further pass that says nothing new is no result', async () => {
  const rec = recipe('s', 'Soup', { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Crack the egg.'), step('Stir.')] });
  expect(TidyAi.checkSimplify(rec, '{"steps":["Crack and stir the egg."]}', 1).kind).toBe('ok');
  expect(TidyAi.checkSimplify(rec, '{"steps":[]}', 1).kind).toBe('refused');
  expect(TidyAi.checkSimplify(rec, '{"stub":true}', 1).kind).toBe('stub');
  const same = TidyAi.checkSimplify(rec, '{"steps":["Crack the egg!","Stir"]}', 2);
  expect(same.kind === 'ok' && same.value.length).toBe(0);
  expect(TidyAi.simplifyPayload(rec, 5).endsWith(',"pass":3}')).toBe(true);
  const run = await new TidyAi(new Script(quota, [AiResults.ok('{"steps":["Crack and stir the egg."]}', 3)]), () => true).simplify([rec]);
  expect(run.results[0]![1].map((it) => it.text)).toEqual(['Crack and stir the egg.']);
});

// Todd 2026-12-01: the server's stepRange. 1 to 3 long steps may become up to 5; otherwise never more than the
// original, and at least 2 when it has 4 or more.
test('Simplify step range: paragraph recipes may split up to 5, others never grow', () => {
  const ok = AiBackedRecipeAi.acceptableStepCount;
  expect(ok(3, 5)).toBe(true);
  expect(ok(3, 6)).toBe(false);
  expect(ok(1, 4)).toBe(true);
  expect(ok(6, 6)).toBe(true);
  expect(ok(6, 7)).toBe(false);
  expect(ok(6, 1)).toBe(false);
  expect(ok(0, 3)).toBe(true);
});
// Todd 2026-12-01 (item 2): section headings go to Simplify with the steps and come back on each step.
test('Simplify sends section headings only when there are some, and reads them back', () => {
  const plain = recipe('p', 'Soup', { steps: [step('Crack the egg.'), step('Stir.')] });
  expect(AiBackedRecipeAi.simplifyPayload(plain)).not.toContain('sections');
  const pie = recipe('q', 'Pie', { steps: [step('Mix the dough.', { section: 'For the crust' }), step('Cook the apples.', { section: 'For the filling' }), step('Bake.')] });
  const payload = AiBackedRecipeAi.simplifyPayload(pie);
  expect(JSON.parse(payload).sections).toEqual(['For the crust', 'For the filling', '']);
  expect(JSON.parse(TidyAi.simplifyPayload(pie, 2)).pass).toBe(2);
  const steps = AiBackedRecipeAi.parseSteps('{"steps":[{"text":"Mix.","detail":"","section":"For the crust"},{"text":"Bake.","detail":"","section":""},{"text":"Serve."}]}');
  expect(steps!.map((s) => s.section)).toEqual(['For the crust', null, null]);
});
