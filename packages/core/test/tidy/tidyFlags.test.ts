// Todd (2026-12-01): "oh my word - tidy up needs to have a flag on every recipe for what's been done. We don't want
// people accidentally re-running 10000 recipes over and over again", and "don't have editing a recipe count as new
// again". The flag is the recipe's own (synced) record: two devices, an edit, shared boxes across a restart and across
// members, the first-run upload of the old done files, and the guard rails.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { TidyAi } from '../../src/ai/tidyAi';
import { AiResults, aiQuota, authUser, type AiGateway, type AiQuota, type AiResult } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { LocalSyncStore } from '../../src/data/localSyncStore';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { copyRecipe, recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { SettingsStore } from '../../src/settings/settingsStore';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { CleanUpController, TidyDoneStore } from '../../src/tidy/aiTidyRun';
import { BoxTidy, type BoxTidySource } from '../../src/tidy/boxTidy';
import { TidyRecords, tidyConfirmText, type TidyRecord } from '../../src/tidy/tidyMarks';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from '../sync/fakeSyncRemote';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 3000 && !done(); i++) await tick();
  expect(done()).toBe(true);
}

/** Clean up that fixes "aple"; anything else comes back as it was (no change). */
class Server implements AiGateway {
  asked = 0;
  async ask(_k: unknown, payload: string): Promise<AiResult> {
    this.asked++;
    const p = JSON.parse(payload) as { title: string; ingredients: string[]; steps: string[] };
    return AiResults.ok(JSON.stringify({ title: p.title.replace('aple', 'apple'), ingredients: p.ingredients, steps: p.steps, changes: [] }), 5);
  }
  async remaining(): Promise<AiQuota | null> {
    return aiQuota(0, 1000, null, false);
  }
}

const user = authUser('u1', null, 'Cook', null);
const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((x) => x.close()));

function device(remote: FakeSyncRemote, clock: () => number) {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  const auth = new FakeAuthService();
  auth.setUser(user);
  const data = DataContainer.inMemory(sql, scratch, { clock, auth });
  const sync = new FirestoreSyncService(data.db, data.settings, auth, { clock, remote: () => remote, observeAuth: false });
  open.push({ close: () => sync.dispose() });
  return { data, auth, sync };
}

const cleanUpOn = (data: DataContainer, auth: FakeAuthService, server: AiGateway) =>
  new CleanUpController({ data, auth, tidyAi: new TidyAi(server, () => true), done: new TidyDoneStore(null, null, false, { marks: data.tidyMarks, tool: 'cleanup', clock: data.clock }) });

const mk = (title: string): Recipe => recipe('', title, { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Cook.')] });

test('two devices: a recipe tidied on one is done on the other, and an edit (on either) keeps it done', async () => {
  let now = 1000;
  const remote = new FakeSyncRemote();
  const a = device(remote, () => now++);
  const b = device(remote, () => now++);
  await a.sync.onUserChanged('u1');
  await b.sync.onUserChanged('u1');
  const pie = a.data.recipes.save(mk('aple pie'));
  const soup = a.data.recipes.save(mk('soup'));
  await a.sync.drainOnce();
  await b.sync.pullAll();
  expect(b.data.recipes.all()).toHaveLength(2);

  const server = new Server();
  const vmA = cleanUpOn(a.data, a.auth, server);
  await until(() => vmA.state.value.readiness?.kind === 'Ready');
  expect(vmA.runAllNew()).toBe(true);
  await until(() => vmA.state.value.stage === 'REVIEW');
  // The one with nothing to change is done too (it was looked at).
  expect(vmA.state.value.rows.map((r) => r.recipe.id)).toEqual([pie.id]);
  vmA.acceptAllAndApply();
  expect(TidyRecords.has(a.data.tidyMarks.get(soup.id), 'cleanup')).toBe(true);
  expect(TidyRecords.has(a.data.tidyMarks.get(pie.id), 'cleanup')).toBe(true);
  // The flag is the recipe's own `tidy` field on the server.
  await a.sync.drainOnce();
  const onServer = remote.doc('users/u1/recipes', soup.id)!;
  expect(SyncMappers.tidyOf(onServer.fields)).toMatchObject({ cleanup: expect.any(Number) });

  // Device B reads it: nothing new for Clean up there.
  await b.sync.pullAll();
  const vmB = cleanUpOn(b.data, b.auth, server);
  await until(() => vmB.state.value.readiness?.kind === 'Ready');
  expect(vmB.doneCounts.value).toEqual([0, 2]);
  expect(vmB.runAllNew()).toBe(false);

  // An edit on B syncs back; the recipe stays done on both (Todd: "don't have editing a recipe count as new again").
  b.data.recipes.save(copyRecipe(b.data.recipes.get(soup.id)!, { title: 'Soup with ham' }));
  await b.sync.drainOnce();
  await a.sync.pullAll();
  expect(a.data.recipes.get(soup.id)!.title).toBe('Soup with ham');
  vmA.reset();
  vmA.recount();
  expect(vmA.doneCounts.value).toEqual([0, 2]);
  expect(TidyRecords.has(a.data.tidyMarks.get(soup.id), 'cleanup')).toBe(true);
  expect(server.asked).toBe(2);
  vmA.close();
  vmB.close();
});

test("recipe.db stays readable by older builds: the flags are a table of their own, never in Room's recipes", async () => {
  let now = 1000;
  const remote = new FakeSyncRemote();
  const a = device(remote, () => now++);
  await a.sync.onUserChanged('u1');
  const r = a.data.recipes.save(mk('soup'));
  a.data.tidyMarks.mark([r.id], ['organize'], 5000);
  const cols = a.data.db.sql.all("SELECT name FROM pragma_table_info('recipes')").map((x) => String(x['name']));
  expect(cols).not.toContain('tidy');
  expect(String(a.data.db.sql.all('SELECT json FROM recipes WHERE id = ?', [r.id])[0]!['json'])).not.toContain('tidy');
  expect(a.data.db.recipeTidy.get(r.id)).toBe('{"organize":5000}');
  // And it travels with the recipe: the whole-row upload carries it, and only `tidy` is queued for a flag.
  const rows = a.data.db.syncOutbox.next(10);
  expect([...LocalSyncStore.parseFields(rows[rows.length - 1]!.fieldsJson).keys()]).toEqual(['tidy']);
  expect(new LocalSyncStore(a.data.db).row('RECIPES', r.id)!.fields.has('tidy')).toBe(true);
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tidy-flags-')).replace(/\\/g, '/');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('first run: the phone\'s old done list becomes synced flags for the recipes it still matches', async () => {
  const auth = new FakeAuthService();
  auth.setUser(user);
  let now = 1000;
  const data = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => now++, auth });
  const same = data.recipes.save(mk('soup'));
  const edited = data.recipes.save(mk('stew'));
  const unlisted = data.recipes.save(mk('pie'));
  const file = TidyDoneStore.fileIn(dir, 'cleanup');
  writeFileSync(file, JSON.stringify({ [same.id]: TidyDoneStore.fingerprintOf(same, false), [edited.id]: 'stale-fingerprint' }));
  const before = data.db.syncOutbox.count();
  const store = new TidyDoneStore(nodeFiles, file, false, { marks: data.tidyMarks, tool: 'cleanup', clock: data.clock });
  expect(store.notDone(data.recipes.all()).map((r) => r.title).sort()).toEqual(['pie', 'stew']);
  expect(TidyRecords.has(data.tidyMarks.get(same.id), 'cleanup')).toBe(true);
  expect(data.tidyMarks.get(edited.id)).toBeNull();
  expect(data.tidyMarks.get(unlisted.id)).toBeNull();
  // Queued for the server, so the other devices and the website know.
  expect(data.db.syncOutbox.count()).toBe(before + 1);
  // A second look does nothing more.
  store.notDone(data.recipes.all());
  expect(data.db.syncOutbox.count()).toBe(before + 1);
});

/** A shared box "on the server": its recipes and its flags, as markFamilyBoxTidy / the group copy keep them. */
function sharedBox(rs: Recipe[]) {
  const flags = new Map<string, TidyRecord>();
  const source: BoxTidySource = {
    name: 'the family box',
    note: '',
    load: async () => rs,
    save: async () => 'updated',
    tidyOf: (id) => flags.get(id) ?? null,
    saveTidy: async (marks) => {
      for (const [id, t] of marks) flags.set(id, TidyRecords.merge(flags.get(id) ?? null, t)!);
    },
  };
  const open = async () => {
    let now = 1000;
    const data = BoxTidy.container(nodeSql(), nodeSql(), SettingsStore.inMemory(), () => now++);
    const box = new BoxTidy(data, source, { quietMs: 1 });
    await box.start();
    return { data, box };
  };
  return { flags, open };
}

test('shared box: flags are saved to the box, so a restart and another member both see them', async () => {
  const pie = recipe('aaaaaaaaaaaaaaaaaaaaaaaa', 'aple pie', { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Bake.')] });
  const soup = recipe('bbbbbbbbbbbbbbbbbbbbbbbb', 'soup', { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Cook.')] });
  const shared = sharedBox([pie, soup]);
  const server = new Server();
  const auth = new FakeAuthService();
  auth.setUser(user);

  // Member 1 tidies the box, then closes it (the app is closed).
  const first = await shared.open();
  const vm = cleanUpOn(first.data, auth, server);
  await until(() => vm.state.value.readiness?.kind === 'Ready');
  vm.reloadRecipes();
  expect(vm.runAllNew()).toBe(true);
  await until(() => vm.state.value.stage === 'REVIEW');
  vm.acceptAllAndApply();
  await first.box.close();
  vm.close();
  expect([...shared.flags.keys()].sort()).toEqual([pie.id, soup.id]);

  // Opened again (a restart, or another member): both are done, nothing is sent.
  const again = await shared.open();
  const vm2 = cleanUpOn(again.data, auth, server);
  await until(() => vm2.state.value.readiness?.kind === 'Ready');
  vm2.recount();
  expect(vm2.doneCounts.value).toEqual([0, 2]);
  expect(vm2.runAllNew()).toBe(false);
  expect(server.asked).toBe(2);
  expect(again.box.state.value.flagsFailed).toBe(false);
  await again.box.close();
  vm2.close();
});

test('shared box: a box that cannot keep flags says so, and the run still works', async () => {
  const soup = recipe('bbbbbbbbbbbbbbbbbbbbbbbb', 'soup', { ingredients: [IngredientParser.parse('1 egg')], steps: [step('Cook.')] });
  let now = 1000;
  const data = BoxTidy.container(nodeSql(), nodeSql(), SettingsStore.inMemory(), () => now++);
  const box = new BoxTidy(data, { name: 'x', note: '', load: async () => [soup], save: async () => 'updated', saveTidy: async () => Promise.reject(new Error('not deployed')) }, { quietMs: 1 });
  await box.start();
  data.tidyMarks.mark([soup.id], ['cleanup'], 2000);
  await box.flush();
  expect(box.state.value.flagsFailed).toBe(true);
  await box.close();
});

test('guard rails: over 50 recipes a run waits for a yes; Redo is off by default; the question reads right', async () => {
  const auth = new FakeAuthService();
  auth.setUser(user);
  let now = 1000;
  const data = DataContainer.inMemory(nodeSql(), nodeSql(), { clock: () => now++, auth });
  for (let i = 0; i < 60; i++) data.recipes.save(mk(`soup ${i}`));
  const server = new Server();
  const vm = cleanUpOn(data, auth, server);
  await until(() => vm.state.value.readiness?.kind === 'Ready' && vm.state.value.loaded);
  expect(vm.state.value.redo).toBe(false);
  expect(vm.confirmText(vm.allNew())).toBe('Tidy 60 recipes? This uses about 60 actions.');
  expect(vm.runAllNew()).toBe(false);
  vm.selectOnly(vm.state.value.recipes);
  await vm.run();
  expect(vm.state.value.stage).toBe('PICK');
  expect(server.asked).toBe(0);
  expect(vm.runAllNew(true)).toBe(true);
  await until(() => vm.state.value.stage === 'REVIEW');
  expect(server.asked).toBe(60);
  vm.reset();
  // Everything is done now: a bulk pick takes none of them, and Redo is off again.
  expect(vm.state.value.redo).toBe(false);
  vm.selectOnly(vm.state.value.recipes);
  expect(vm.state.value.selected.size).toBe(0);
  expect(vm.allNew()).toHaveLength(0);
  vm.setRedo(true);
  expect(vm.allNew()).toHaveLength(60);
  vm.close();
  // Small runs go straight on; a family account sees the count only.
  expect(tidyConfirmText(50, 50, false)).toBeNull();
  expect(tidyConfirmText(1240, 62, false)).toBe('Tidy 1,240 recipes? This uses about 62 actions.');
  expect(tidyConfirmText(1240, 62, true)).toBe('Tidy 1,240 recipes?');
});
