// The data container over a real file layout: recipe.db and the settings file opened in place, first-run seeding (the
// "seeding" cases of coquina_flutter test/data/data_misc_test.dart), and the samples.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { SAMPLE_TIMESTAMP, SamplePhotos, SampleRecipes } from '../../src/data/sampleRecipes';
import { nodeFiles } from './nodeFiles';
import { nodeSql } from './nodeSql';

const open: { close(): void }[] = [];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-container-'));
});
afterEach(() => {
  open.splice(0).forEach((d) => d.close());
  rmSync(dir, { recursive: true, force: true });
});

function openAt(o: { auth?: FakeAuthService; pulled?: (uid: string) => Promise<boolean> } = {}): DataContainer {
  const sql = nodeSql(join(dir, 'recipe.db'));
  const scratch = nodeSql();
  open.push(sql, scratch);
  return DataContainer.open(sql, scratch, nodeFiles, { filesDir: join(dir, 'files') }, { auth: o.auth, accountPulledForSeeding: o.pulled, clock: () => 5000 }).container;
}

test('a fresh install creates recipe.db; seeding puts the three starters in once, ever', async () => {
  const c = openAt();
  await c.seedIfNeeded(); // first run not done: nothing
  expect(c.recipes.count()).toBe(0);
  const seeded = await c.seedFirstRunSamples();
  expect(seeded.map((r) => r.id)).toEqual(['sample-tomato-soup', 'sample-shakshuka', 'sample-banana-bread']);
  expect(seeded.every((r) => r.updatedAt === SAMPLE_TIMESTAMP)).toBe(true);
  // Added when seeded (the Time machine said "Added Dec 1969" for the write-time placeholder, bug hunt 2026-12-02).
  expect(seeded.every((r) => r.createdAt === 5000)).toBe(true);
  for (const r of seeded) c.recipes.delete(r.id);
  c.settings.setFirstRunDone(true);
  await c.seedIfNeeded();
  expect(c.recipes.count()).toBe(0); // never re-seeds after the samples were deleted
});

test('the seeded flag and settings survive a reopen of the same files', async () => {
  const c = openAt();
  await Promise.all([c.seedFirstRunSamples(), c.seedFirstRunSamples()]);
  expect(c.recipes.count()).toBe(3);
  c.settings.setUnitSystem('METRIC');
  open.splice(0).forEach((d) => d.close());
  const again = openAt();
  expect(again.settings.isSeeded()).toBe(true);
  expect(again.settings.unitSystem.value).toBe('METRIC');
  expect(again.recipes.count()).toBe(3);
});

test('signed in, nothing is seeded until the account was pulled', async () => {
  const auth = new FakeAuthService({ initialUser: authUser('u1', null, null, null) });
  let pulled = false;
  const c = openAt({ auth, pulled: async () => pulled });
  expect(await c.seedFirstRunSamples()).toEqual([]);
  expect(c.settings.isSeeded()).toBe(false);
  pulled = true;
  expect(await c.seedFirstRunSamples()).toHaveLength(3);
  // Seeded signed in: the samples are queued with their own very old stamp.
  expect(c.db.syncOutbox.next(10).map((e) => e.createdAt)).toEqual([1, 1, 1]);
});

test('samples: linked steps and bundled photo credits', () => {
  const [soup] = SampleRecipes.all();
  expect(soup!.ingredients[0]!.name).toBe('ripe tomatoes');
  expect(soup!.steps[0]!.ingredientRefs.length).toBeGreaterThan(0);
  expect(SamplePhotos.nameOf(soup!.photo)).toBe('sample_tomato_soup');
  expect(SamplePhotos.creditLine(SamplePhotos.creditFor(soup!.photo)!)).toBe('Photo: Sacha Moreau on Pexels');
  expect(SamplePhotos.isSample('android.resource://digital.bluegrass.coquina.dev/drawable/sample_shakshuka')).toBe(true);
  expect(SamplePhotos.isSample('https://x/y.jpg')).toBe(false);
  expect(SampleRecipes.all()[3]!.photo).toBeNull();
});
