// Twin of coquina_flutter test/features/tidy batch_progress_label_test.dart, tidy_one_tap_test.dart and
// tidy_background_test.dart: the labels, "one tap runs every new recipe" with the done marks, and a run saved after
// every answer that comes back as a review after the app was killed.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FunctionsAiGateway } from '../../src/ai/functionsAiGateway';
import { TidyAi } from '../../src/ai/tidyAi';
import { authUser } from '../../src/cloud/cloudContracts';
import { ActionCosts, AiResults, aiQuota, type AiGateway, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { copyRecipe, recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import {
  AiTidyController,
  batchProgressLabel,
  CleanUpController,
  fnv1a64,
  MANY_BATCHES_MESSAGE,
  OrganizeController,
  runSizeLabel,
  TidyCostWords,
  TidyDoneStore,
  TidyRunFile,
  timeLeftLabel,
  type AiTidyState,
} from '../../src/tidy/aiTidyRun';
import { cleanedText, type CleanedText } from '../../src/tidy/cleanUp';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !done(); i++) await tick();
  expect(done()).toBe(true);
}

test('labels: recipe ranges, the run size and time left', () => {
  expect(batchProgressLabel(0, 47, 20, 940)).toBe('Recipes 1–20 of 940');
  expect(batchProgressLabel(1, 47, 20, 940)).toBe('Recipes 21–40 of 940');
  expect(batchProgressLabel(46, 47, 20, 940)).toBe('Recipes 921–940 of 940');
  expect(batchProgressLabel(46, 47, 20, 930)).toBe('Recipes 921–930 of 930');
  expect(batchProgressLabel(47, 47, 20, 930)).toBe('Recipes 921–930 of 930');
  expect(batchProgressLabel(0, 4, 20, 79)).toBe('Recipes 1–20 of 79');
  expect(batchProgressLabel(3, 4, 20, 79)).toBe('Recipes 61–79 of 79');
  expect(batchProgressLabel(0, 12, 1, 12)).toBe('Recipe 1 of 12');
  expect(batchProgressLabel(11, 12, 1, 15)).toBe('Recipe 12 of 12');
  // Tidy everything's batched Clean up, 951 recipes in 159 calls of 6 (2026-12-01: it said "Recipe 2 of 159")
  expect(batchProgressLabel(1, 159, 6, 951)).toBe('Recipes 7–12 of 951');
  expect(batchProgressLabel(158, 159, 6, 951)).toBe('Recipes 949–951 of 951');
  expect(batchProgressLabel(0, 1, 20, 12)).toBeNull();
  expect(batchProgressLabel(0, 0, 20, 0)).toBeNull();
  // Todd 2026-12-02: in actions; a family account's own uses stay uses.
  expect(runSizeLabel(940, 141)).toBe('940 recipes, about 141 actions');
  expect(runSizeLabel(1, 1)).toBe('1 recipe, about 1 action');
  expect(runSizeLabel(940, 47, true)).toBe('940 recipes, about 47 uses');
  expect(runSizeLabel(1, 1, true)).toBe('1 recipe, about 1 use');
  expect(timeLeftLabel(0, 1, 0)).toBeNull();
  expect(timeLeftLabel(0, 47, 0)).toBe('About 16 minutes left');
  expect(timeLeftLabel(10, 47, 80_000)).toBe('About 5 minutes left');
  expect(timeLeftLabel(45, 47, 360_000)).toBe('Less than a minute left');
  expect(timeLeftLabel(47, 47, 400_000)).toBe('Almost done');
  expect(timeLeftLabel(1, 4, 20_000)).toBe('About 1 minute left');
  expect(MANY_BATCHES_MESSAGE).toContain('several minutes');
});

test('the fingerprint is byte for byte the Flutter one, follows content, and only Organize reads tags', () => {
  // Recorded with the Flutter app's own TidyDoneStore.fingerprintOf (Dart 3.13.5), including Dart's signed hex.
  const a = recipe('a', 'Soup');
  const b = recipe('b', 'Crème brûlée ½', {
    ingredients: [IngredientParser.parse('2 cups milk'), IngredientParser.parse('1 egg')],
    steps: [step('Heat.'), step('Whisk — gently 🍳')],
    tags: ['Sweet', 'French'],
    courses: ['DINNER', 'SNACKS'],
  });
  expect([TidyDoneStore.fingerprintOf(a), TidyDoneStore.fingerprintOf(a, false)]).toEqual(['6230110edaf1e61e', '70237d3673205c68']);
  expect([TidyDoneStore.fingerprintOf(b), TidyDoneStore.fingerprintOf(b, false)]).toEqual(['-731f6e5933ac7a4e', '-7f571d20afcd583b']);
  const r = recipe('r', 'Pie', { steps: [step('Bake.')] });
  const tagged = copyRecipe(r, { tags: ['Dessert'] });
  expect(TidyDoneStore.fingerprintOf(r, false)).toBe(TidyDoneStore.fingerprintOf(tagged, false));
  expect(TidyDoneStore.fingerprintOf(r)).not.toBe(TidyDoneStore.fingerprintOf(tagged));
  expect(TidyDoneStore.fingerprintOf(r)).not.toBe(TidyDoneStore.fingerprintOf(copyRecipe(r, { title: 'Pies' })));
});

test('the fast hash gives what a BigInt per byte over TextEncoder gave, for any text', () => {
  // The fingerprint as it was first written: the files on people's phones hold these values.
  const slow = (text: string): bigint => {
    let h = 0xcbf29ce484222325n;
    for (const unit of new TextEncoder().encode(text)) h = ((h ^ BigInt(unit)) * 0x100000001b3n) & ((1n << 64n) - 1n);
    return h;
  };
  const fixed = ['', 'a', 'Soup\u0001\u0001', 'Crème brûlée ½', 'Whisk — gently 🍳', '\ud83c', '\udf73x', 'a\ud83c', '\ud83c🍳', '￿ࠀ߿\u0080\u007f'];
  for (const text of fixed) expect(fnv1a64(text), JSON.stringify(text)).toBe(slow(text));
  // Every kind of UTF-16 unit, lone surrogates included, in short and long texts.
  let seed = 7;
  const next = (n: number): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const ranges: readonly (readonly [number, number])[] = [[0, 0x80], [0x80, 0x800], [0x800, 0xd800], [0xd800, 0xdc00], [0xdc00, 0xe000], [0xe000, 0x10000]];
  for (let i = 0; i < 3000; i++) {
    const units = Array.from({ length: next(i % 100 === 0 ? 3000 : 40) }, () => {
      const [from, to] = ranges[next(ranges.length)]!;
      return from + next(to - from);
    });
    const text = String.fromCharCode(...units);
    expect(fnv1a64(text)).toBe(slow(text));
  }
});

test('a fingerprint is worked out once for a recipe object, and again for an edited copy', () => {
  const r = recipe('r', 'Pie', { steps: [step('Bake.')], tags: ['Dessert'] });
  const first = [TidyDoneStore.fingerprintOf(r), TidyDoneStore.fingerprintOf(r, false)];
  expect([TidyDoneStore.fingerprintOf(r), TidyDoneStore.fingerprintOf(r, false)]).toEqual(first);
  expect(first[0]).not.toBe(first[1]);
  const same = recipe('r', 'Pie', { steps: [step('Bake.')], tags: ['Dessert'] });
  expect([TidyDoneStore.fingerprintOf(same), TidyDoneStore.fingerprintOf(same, false)]).toEqual(first);
  expect(TidyDoneStore.fingerprintOf(copyRecipe(r, { title: 'Pies' }))).not.toBe(first[0]);
});

// ------------------------------------------------------------------------------------------------ one tap

/** Fixes the typo in whatever title it is sent; counts the asks. */
class Fixer implements AiGateway {
  asked = 0;
  offlineAfter: number | null = null;
  private get offline(): boolean {
    return this.offlineAfter !== null && this.asked >= this.offlineAfter;
  }
  async ask(_k: unknown, payload: string): Promise<AiResult> {
    if (this.offline) {
      this.asked++;
      return AiResults.error(FunctionsAiGateway.offlineMessage);
    }
    this.asked++;
    const title = /"title":"([^"]*)"/.exec(payload)?.[1] ?? '';
    const fixed = title.replace(/aple/g, 'apple').replace(/sop/g, 'soup');
    return AiResults.ok(`{"title":"${fixed}","ingredients":["1 egg"],"steps":["Cook."],"changes":[]}`, 5);
  }
  async remaining(): Promise<AiQuota | null> {
    return this.offline && this.asked > this.offlineAfter! ? null : aiQuota(0, 30, null, false);
  }
}

let data: DataContainer;
let auth: FakeAuthService;
beforeEach(() => {
  auth = new FakeAuthService();
  auth.setUser(authUser('u1', null, 'Cook', null));
  let now = 1000;
  data = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => now++, auth });
});

function seed(titles: string[]): void {
  for (const t of titles) data.recipes.save(recipe('', t, { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Cook.')] }));
}

async function started(gateway: AiGateway, o: { done?: TidyDoneStore; runFile?: TidyRunFile } = {}): Promise<CleanUpController> {
  const vm = new CleanUpController({ data, auth, tidyAi: new TidyAi(gateway, () => auth.signedInUser.value !== null), ...o });
  await until(() => vm.state.value.loaded && vm.state.value.readiness?.kind === 'Ready');
  return vm;
}

/** Answers Organize for every recipe sent, with [quota] (getQuota, `costs` included) for the price. */
class Organizer implements AiGateway {
  asked = 0;
  constructor(private readonly quota: AiQuota) {}
  async ask(_k: unknown, payload: string): Promise<AiResult> {
    this.asked++;
    const n = (JSON.parse(payload) as { recipes: unknown[] }).recipes.length;
    return AiResults.ok(`{"recipes":[${Array.from({ length: n }, (_, i) => `{"id":"${i + 1}","courses":["Dinner"],"tags":["Quick"],"cuisine":""}`).join(',')}]}`, 5);
  }
  async remaining(): Promise<AiQuota | null> {
    return this.quota;
  }
}

// Todd 2026-12-02: the instant Organize screen said "1 use per 20" while the server takes 3 actions per 20 recipes.
test('Organize prices a run at the server price: getQuota costs, else 3 actions per 20; a family 1 use per 20', async () => {
  for (let i = 0; i < 55; i++) data.recipes.save(recipe('', `soup ${i}`, { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Cook.')] }));
  const make = async (q: AiQuota): Promise<OrganizeController> => {
    const vm = new OrganizeController({ data, auth, tidyAi: new TidyAi(new Organizer(q), () => true) });
    await until(() => vm.state.value.loaded && vm.state.value.readiness?.kind === 'Ready');
    vm.selectOnly(vm.state.value.recipes);
    return vm;
  };
  const packs = await make(aiQuota(0, 500, null, false, { balance: 500 }));
  const all = packs.picked();
  expect(all.length).toBe(55);
  expect(packs.needed(packs.state.value)).toBe(9); // 3 groups of up to 20, 3 actions each
  expect(packs.confirmText(all)).toBe('Tidy 55 recipes? This uses about 9 actions.');
  expect(packs.backgroundActions(all)).toBe(9);
  const priced = await make(aiQuota(0, 500, null, false, { balance: 500, costs: { organize: 4 } }));
  expect(priced.needed(priced.state.value)).toBe(12);
  expect(priced.backgroundActions(all)).toBe(12);
  const family = await make(aiQuota(0, 300, null, true, { plusSource: 'FAMILY', costs: { organize: 3 } }));
  expect(family.needed(family.state.value)).toBe(3);
  expect(family.confirmText(all)).toBe('Tidy 55 recipes?');
  // What a finished run says it used is the same price.
  await priced.run(true);
  await until(() => priced.state.value.stage === 'REVIEW');
  expect(priced.state.value.used).toBe(12);
  for (const vm of [packs, priced, family]) vm.close();
});

test('the price words: actions, or a family account\'s own uses', () => {
  const ready = (q: AiQuota) => ({ kind: 'Ready' as const, quota: q });
  const packs = ready(aiQuota(0, 30, null, false, { balance: 30 }));
  const few = ready(aiQuota(26, 30, null, false, { balance: 4 }));
  const family = ready(aiQuota(0, 300, null, true, { plusSource: 'FAMILY' }));
  expect(TidyCostWords.price(packs, 9)).toBe('Uses 9 actions.');
  expect(TidyCostWords.price(few, 9)).toBe('Uses up to 4 actions.');
  expect(TidyCostWords.price(family, 3)).toBe('Uses 3 advanced feature uses.');
  expect(TidyCostWords.price(null, 1)).toBe('Uses 1 action.');
  expect(TidyCostWords.tooMany(9, 4)).toBe('All of these would take 9 actions. You have 4 actions left, so it will stop after that many.');
  expect(TidyCostWords.used(3)).toBe('Used 3 actions.');
  expect(TidyCostWords.used(1, true)).toBe('Used 1 advanced feature use.');
  expect(TidyCostWords.organizeIntro(3)).toBe('Suggests courses, tags and cuisine (saved as a tag). 3 actions per 20 recipes.');
  expect(TidyCostWords.organizeIntro(1, true)).toBe('Suggests courses, tags and cuisine (saved as a tag). 1 advanced feature use per 20 recipes.');
  expect(TidyCostWords.cleanUpIntro()).toBe('Or pick recipes to clean up. 1 action per recipe.');
  expect(TidyCostWords.noneLeft()).toBe('You have no actions left for now.');
  expect([TidyCostWords.family(family), TidyCostWords.family(packs), TidyCostWords.family(null)]).toEqual([true, false, false]);
  // ActionCosts.perGroup: the server's price, the default when it sent none, 1 on a family account.
  expect(ActionCosts.perGroup(packs.quota)).toBe(3);
  expect(ActionCosts.perGroup(aiQuota(0, 30, null, false, { costs: { organize: 5, filecollections: 2 } }))).toBe(5);
  expect(ActionCosts.perGroup(aiQuota(0, 30, null, false, { costs: { organize: 5, filecollections: 2 } }), 'filecollections')).toBe(2);
  expect(ActionCosts.perGroup(null)).toBe(3);
  expect(ActionCosts.perGroup(family.quota)).toBe(1);
});

test('one tap runs every recipe; the next tap skips the done ones, edited or not', async () => {
  seed(['aple pie', 'bean sop', 'carrot cake']);
  const gateway = new Fixer();
  const done = new TidyDoneStore(null, null, false);
  const first = await started(gateway, { done });
  expect(first.doneCounts.value).toEqual([3, 0]);
  first.runAllNew();
  await until(() => first.state.value.stage === 'REVIEW');
  expect(gateway.asked).toBe(3);
  const s = first.state.value;
  expect(new Set(s.rows.map((r) => r.value.title))).toEqual(new Set(['apple pie', 'bean soup']));
  first.setAccepted(s.rows.find((r) => r.value.title === 'apple pie')!.recipe.id, true);
  first.setAccepted(s.rows.find((r) => r.value.title === 'bean soup')!.recipe.id, false);
  first.applyAccepted();
  expect(first.state.value.stage).toBe('DONE');
  expect(first.doneCounts.value).toEqual([0, 3]);

  const second = await started(gateway, { done });
  expect(second.doneCounts.value).toEqual([0, 3]);
  second.runAllNew();
  expect(second.state.value.stage).toBe('PICK');
  expect(gateway.asked).toBe(3);

  // Todd (2026-12-01): "don't have editing a recipe count as new again".
  const carrot = data.recipes.all().find((r) => r.title === 'carrot cake')!;
  data.recipes.save(copyRecipe(carrot, { steps: [step('Cook.'), step('Cool.')] }));
  const third = await started(gateway, { done });
  expect(third.doneCounts.value).toEqual([0, 3]);
  expect(third.runAllNew()).toBe(false);
  expect(gateway.asked).toBe(3);
  // Only "Redo recipes already tidied" (off by default) or picking one by hand sends a done recipe again.
  expect(third.state.value.redo).toBe(false);
  third.selectOnly(third.state.value.recipes);
  expect(third.state.value.selected.size).toBe(0);
  third.setRedo(true);
  third.selectOnly(third.state.value.recipes);
  expect(third.state.value.selected.size).toBe(3);
  third.setRedo(false);
  expect(third.state.value.selected.size).toBe(0); // what Redo's bulk pick took goes again
  third.toggle(carrot.id);
  third.setRedo(true);
  third.setRedo(false);
  expect([...third.state.value.selected]).toEqual([carrot.id]); // one ticked by hand stays
  await third.run();
  expect(gateway.asked).toBe(4);
});

test('a run that stops early still remembers every recipe it got an answer for', async () => {
  seed(['aple pie', 'bean sop', 'carrot cake']);
  const gateway = new Fixer();
  gateway.offlineAfter = 2;
  const done = new TidyDoneStore(null, null, false);
  const first = await started(gateway, { done });
  first.runAllNew();
  await until(() => first.state.value.stage === 'REVIEW');
  expect(first.state.value.stopped).not.toBeNull();
  expect(first.doneCounts.value).toEqual([1, 2]);
  gateway.offlineAfter = null;
  const second = await started(gateway, { done });
  expect(second.doneCounts.value).toEqual([1, 2]);
  second.runAllNew();
  await until(() => second.state.value.stage === 'REVIEW');
  expect(gateway.asked).toBe(2 + 1 + 1);
});

// ------------------------------------------------------------------------------------------------ killed mid-run

/** Answers the first answers asks; every ask after that never comes back (the app is "killed" mid-run). */
class Hang implements AiGateway {
  asked = 0;
  constructor(readonly answers: AiResult[]) {}
  ask(): Promise<AiResult> {
    this.asked++;
    return this.answers.length === 0 ? new Promise(() => {}) : Promise.resolve(this.answers.shift()!);
  }
  async remaining(): Promise<AiQuota | null> {
    return aiQuota(0, 30, null, false);
  }
}
const ok = (title: string): AiResult => AiResults.ok(`{"title":"${title}","ingredients":["1 egg"],"steps":["Cook."],"changes":[]}`, 5);

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-tidy-run-')).replace(/\\/g, '/');
  file = TidyRunFile.fileIn(dir, 'cleanup');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const saved = (): string => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

test('killed mid-run: the answers already given come back as a review, and Apply forgets the saved run', async () => {
  seed(['aple pie', 'bean sop', 'carot cake']);
  const gateway = new Hang([ok('Apple pie'), ok('Bean soup')]);
  const first = await started(gateway, { runFile: new TidyRunFile(nodeFiles, file) });
  first.selectOnly(first.state.value.recipes);
  void first.run();
  await until(() => gateway.asked >= 3);
  expect(saved()).toContain('Bean soup');
  expect(first.state.value.stage).toBe('RUNNING');
  first.close(); // the phone kills Coquina here

  const second = await started(gateway, { runFile: new TidyRunFile(nodeFiles, file) });
  const s: AiTidyState<CleanedText> = second.state.value;
  expect(s.stage).toBe('REVIEW');
  expect(s.rows.map((r) => r.value.title)).toEqual(['Apple pie', 'Bean soup']);
  expect(s.stopped).toBe(AiTidyController.interrupted);
  expect(s.used).toBe(2);
  for (const r of s.rows) second.setAccepted(r.recipe.id, true);
  second.applyAccepted();
  expect(second.state.value.stage).toBe('DONE');
  expect(second.state.value.result!.changed).toBe(2);
  expect(saved()).toBe('');
  expect(new Set(data.recipes.all().map((r: Recipe) => r.title))).toEqual(new Set(['Apple pie', 'Bean soup', 'carot cake']));
  const third = await started(gateway, { runFile: new TidyRunFile(nodeFiles, file) });
  expect(third.state.value.stage).toBe('PICK');
});

test('a finished run waits for review across a restart until it is thrown away; undo after apply', async () => {
  seed(['aple pie', 'bean sop', 'carot cake']);
  const gateway = new Hang([ok('Apple pie'), ok('Bean soup'), ok('Carrot cake')]);
  const first = await started(gateway, { runFile: new TidyRunFile(nodeFiles, file) });
  first.selectOnly(first.state.value.recipes);
  await first.run();
  expect(first.state.value.stage).toBe('REVIEW');
  expect(saved()).toContain('"finished":true');
  const again = await started(gateway, { runFile: new TidyRunFile(nodeFiles, file) });
  expect(again.state.value.stage).toBe('REVIEW');
  expect(again.state.value.rows.length).toBe(3);
  expect(again.state.value.stopped).toBeNull();
  // Apply one and undo it.
  again.setAccepted(again.state.value.rows[0]!.recipe.id, true);
  again.applyAccepted();
  again.undo();
  expect(again.state.value.undone).toEqual({ restored: 1, leftAlone: 0 });
  expect(data.recipes.all().some((r) => r.title === 'Apple pie')).toBe(false);
  // Start over throws a review away for good.
  const last = await started(gateway, { runFile: new TidyRunFile(nodeFiles, file) });
  last.reset();
  expect([last.state.value.stage, last.state.value.loaded, saved()]).toEqual(['PICK', true, '']);
});

test('the saved file round-trips a cleaned recipe exactly; nothing can run without uses', async () => {
  const vm = await started(new Fixer());
  const t = cleanedText('Soup', ['1 egg'], ['Cook.'], ['Fixed a typo']);
  expect(vm.valueFromJson(vm.valueToJson(t))).toEqual(t);
  expect(vm.valueFromJson({ title: 'x' })).toBeNull();
  // Nothing picked: run does nothing.
  await vm.run();
  expect(vm.state.value.stage).toBe('PICK');
  vm.close();
});

// Todd (2026-12-01): "organize is funky... it doesn't show a list" (family box: made empty, filled a moment later).
test('a box that fills after the run was made: reloadRecipes fills the pick list; a review is left alone', async () => {
  const vm = await started(new Fixer());
  expect(vm.state.value.recipes).toEqual([]);
  seed(['aple pie', 'bean sop']);
  vm.recount();
  expect(vm.doneCounts.value).toEqual([2, 0]);
  expect(vm.state.value.recipes).toEqual([]); // the count alone was refreshed before
  vm.reloadRecipes();
  expect(vm.state.value.recipes.map((r) => r.title)).toEqual(['aple pie', 'bean sop']);
  vm.runAllNew();
  await until(() => vm.state.value.stage === 'REVIEW');
  seed(['carrot cake']);
  vm.reloadRecipes();
  expect(vm.state.value.stage).toBe('REVIEW');
  expect(vm.state.value.recipes).toHaveLength(2);
});
