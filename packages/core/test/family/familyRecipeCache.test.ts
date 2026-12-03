// Faster family recipe pages (Todd, 2026-12-02: "it's taking a long time to load stuff", opening a recipe in the family
// box): every open waited for the server's familyBoxRecipe call. The copy each open fetched is now kept on the phone and
// shown at once next time, with the same one call per open bringing it up to date (no new reads).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { memoryFiles, type FilePort } from '../../src/data/filePort';
import { family, familyMember, type Family } from '../../src/family/family';
import { FamilyBox, FamilyBoxLists, familyRecipeGone, type BoxEntry, type FamilyBoxItem, type FamilyBoxRemote, type FetchedFamilyRecipe } from '../../src/family/familyBox';
import { FamilyRecipeCache } from '../../src/family/familyRecipeCache';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { nodeFiles } from '../data/nodeFiles';

const ID = 'a1b2c3d4e5f6a7b8c9d0e1f2';
const FID = 'fam1';
const LATENCY_MS = 300;
const soup = recipe(ID, 'Weeknight Chili', { servings: 6, ingredients: [IngredientParser.parse('1 lb ground beef')], steps: [step('Brown the beef.')] });
const item: FamilyBoxItem = { key: ID, addedByName: 'ANN', entry: { i: ID, t: 'Weeknight Chili', tg: [], m: 45, s: 6, ph: true, by: 'ann' } };

/** The server, as slow as a phone's round trip: counts its familyBoxRecipe calls. */
class SlowRemote implements Partial<FamilyBoxRemote> {
  calls = 0;
  fields: Record<string, unknown> = FamilyBoxLists.fieldsOf(soup);
  updates = 0;
  listenIndex(_f: string, cb: (e: BoxEntry[]) => void): Closeable {
    cb([item.entry]);
    return { close: () => {} };
  }
  async fetchRecipe(): Promise<FetchedFamilyRecipe> {
    this.calls++;
    await new Promise((r) => setTimeout(r, LATENCY_MS));
    return { fields: this.fields, photoJpeg: null, addedBy: 'ann', tidy: { simplify: 5 } };
  }
  async update(): Promise<'updated' | 'pending'> {
    this.updates++;
    return 'updated';
  }
  async remove(): Promise<void> {}
  async deleteOldList(): Promise<void> {}
  async listPending() {
    return { owner: true, pending: [] };
  }
}

function boxOver(remote: SlowRemote, cache: FamilyRecipeCache): FamilyBox {
  const fb = new FamilyBox({
    remote: remote as unknown as FamilyBoxRemote,
    family: new MutableStateFlow<Family | null>(family(FID, 'Clarks', [familyMember('ann', 'Ann', null)])),
    uid: new MutableStateFlow<string | null>('ann'),
    recipes: { get: () => null, all: () => [], save: (r) => r, addNew: () => {}, delete: () => {} },
    recipeCache: cache,
  });
  fb.start();
  return fb;
}

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

test('the first open waits for the server; every later open (after a restart too) shows the kept copy at once', async () => {
  const files = memoryFiles();
  const remote = new SlowRemote();
  const fb = boxOver(remote, new FamilyRecipeCache(files, '/cache/family-recipes'));

  // First open: nothing on the phone yet, so the page has only the tile until the server answers.
  expect(fb.cachedRecipe(item)).toBeNull();
  const t0 = performance.now();
  const first = await fb.openWithTidy(item);
  const firstMs = performance.now() - t0;
  expect(first.recipe.title).toBe('Weeknight Chili');
  expect(firstMs).toBeGreaterThanOrEqual(LATENCY_MS - 5);
  expect(files.files.has(`/cache/family-recipes/${FID}/${ID}.json`)).toBe(true);

  // The app starts again: a new cache over the same folder. The recipe is there with no server call.
  const again = new SlowRemote();
  const fb2 = boxOver(again, new FamilyRecipeCache(files, '/cache/family-recipes'));
  const t1 = performance.now();
  const kept = fb2.cachedRecipe(item);
  const keptMs = performance.now() - t1;
  expect(again.calls).toBe(0);
  expect(keptMs).toBeLessThan(50);
  expect(kept?.recipe.title).toBe('Weeknight Chili');
  expect(kept?.recipe.ingredients.map((i) => i.raw)).toEqual(['1 lb ground beef']);
  expect(kept?.recipe.steps.map((s) => s.text)).toEqual(['Brown the beef.']);
  expect(kept?.tidy).toEqual({ simplify: 5 });
  // Measured (vitest, LATENCY_MS = 300): the first open about 300 ms, the kept copy well under a millisecond.
  console.log(`family recipe open: from the server ${firstMs.toFixed(0)} ms, kept copy ${keptMs.toFixed(2)} ms`);
});

test('the call made on every open brings the kept copy up to date', async () => {
  const files = memoryFiles();
  const remote = new SlowRemote();
  const fb = boxOver(remote, new FamilyRecipeCache(files, '/c'));
  await fb.openWithTidy(item);
  remote.fields = FamilyBoxLists.fieldsOf({ ...soup, title: 'Weeknight Chili (spicier)' });
  expect(fb.cachedRecipe(item)?.recipe.title).toBe('Weeknight Chili');
  expect((await fb.openWithTidy(item)).recipe.title).toBe('Weeknight Chili (spicier)');
  expect(fb.cachedRecipe(item)?.recipe.title).toBe('Weeknight Chili (spicier)');
  expect(remote.calls).toBe(2); // one call per open, as before: nothing extra
});

test('an edit or a removal from this phone drops the kept copy; so does forget (gone from the box)', async () => {
  const remote = new SlowRemote();
  const fb = boxOver(remote, new FamilyRecipeCache(memoryFiles(), '/c'));
  await fb.openWithTidy(item);
  await fb.update(item, soup);
  expect(fb.cachedRecipe(item)).toBeNull();
  await fb.openWithTidy(item);
  await fb.remove(item);
  expect(fb.cachedRecipe(item)).toBeNull();
  await fb.openWithTidy(item);
  fb.forget(item);
  expect(fb.cachedRecipe(item)).toBeNull();
});

test('familyRecipeGone: refused for this person, not offline', () => {
  expect(familyRecipeGone(Object.assign(new Error('x'), { code: 'not-found' }))).toBe(true);
  expect(familyRecipeGone(Object.assign(new Error('x'), { code: 'functions/permission-denied' }))).toBe(true);
  expect(familyRecipeGone(Object.assign(new Error('x'), { code: 'unavailable' }))).toBe(false);
  expect(familyRecipeGone(new Error("Can't reach Coquina right now."))).toBe(false);
  expect(familyRecipeGone(null)).toBe(false);
});

test('the cache: odd ids are never paths, unreadable files read as nothing, clear empties the folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'family-recipes-'));
  dirs.push(dir);
  const files: FilePort = nodeFiles;
  const c = new FamilyRecipeCache(files, join(dir, 'family-recipes'));
  c.put('../x', ID, { fields: { title: 'a' }, tidy: null });
  c.put(FID, '../../etc', { fields: { title: 'a' }, tidy: null });
  expect(files.exists(join(dir, 'family-recipes'))).toBe(false);
  c.put(FID, ID, { fields: { title: 'Soup' }, tidy: null });
  expect(new FamilyRecipeCache(files, join(dir, 'family-recipes')).get(FID, ID)?.fields).toEqual({ title: 'Soup' });
  files.write(join(dir, 'family-recipes', FID, 'b1b2c3d4e5f6a7b8c9d0e1f2.json'), new TextEncoder().encode('{not json'));
  expect(new FamilyRecipeCache(files, join(dir, 'family-recipes')).get(FID, 'b1b2c3d4e5f6a7b8c9d0e1f2')).toBeNull();
  c.clear();
  expect(files.exists(join(dir, 'family-recipes'))).toBe(false);
  expect(c.get(FID, ID)).toBeNull();
  // Without a folder it still keeps them for this run.
  const mem = new FamilyRecipeCache(null, null);
  mem.put(FID, ID, { fields: { title: 'Soup' }, tidy: null });
  expect(mem.get(FID, ID)?.fields).toEqual({ title: 'Soup' });
});

test("each kept copy remembers when it was fetched (get today's meals ready); a copy from before has no time", async () => {
  const files = memoryFiles();
  let now = 1_700_000_000_000;
  const remote = new SlowRemote();
  const fb = boxOver(remote, new FamilyRecipeCache(files, '/c', { clock: () => now }));
  expect(fb.keptAt(item)).toBeNull();
  const opening = fb.openWithTidy(item);
  await new Promise((r) => setTimeout(r, LATENCY_MS + 50));
  await opening;
  expect(fb.keptAt(item)).toBe(now);
  now += 1000;
  expect(new FamilyRecipeCache(files, '/c').fetchedAt(FID, ID)).toBe(now - 1000);
  files.write(`/c/${FID}/${ID}.json`, new TextEncoder().encode(JSON.stringify({ fields: { title: 'Old' }, tidy: null })));
  const old = new FamilyRecipeCache(files, '/c');
  expect(old.get(FID, ID)?.fields).toEqual({ title: 'Old' });
  expect(old.fetchedAt(FID, ID)).toBeNull();
});
