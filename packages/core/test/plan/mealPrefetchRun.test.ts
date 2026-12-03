// Get today's meals ready (Todd, 2026-12-03), end to end over a fake server that counts its calls: the real FamilyBox,
// FamilyRecipeCache and FamilyPhotos, a family box and a Friend Group box, the person's own recipes, and MealPrefetcher.
import { expect, test } from 'vitest';
import type { Closeable } from '../../src/cooktogether/cookTogether';
import { memoryFiles } from '../../src/data/filePort';
import { family, familyMember, type Family } from '../../src/family/family';
import { FamilyBox, FamilyBoxLists, type BoxEntry, type FamilyBoxRemote, type FamilyPhoto, type FetchedFamilyRecipe } from '../../src/family/familyBox';
import { FamilyPhotos } from '../../src/family/familyPhotos';
import { FamilyRecipeCache } from '../../src/family/familyRecipeCache';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe, type Recipe } from '../../src/model/models';
import type { PhotoSize } from '../../src/photo/photoSizes';
import { MealPrefetch, MealPrefetcher, PREFETCH_MAX, type PrefetchCloudPhotos, type PrefetchNetwork } from '../../src/plan/mealPrefetch';
import type { MealtimeEntry } from '../../src/plan/mealtime';

const DAY_MS = 86_400_000;
const TODAY = 20_425;
const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);
const hex = (n: number): string => n.toString(16).padStart(24, '0');
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);

/** The server: familyBoxRecipe and familyBoxPhotos, each call counted, over two boxes' recipes. */
class FakeServer implements Partial<FamilyBoxRemote> {
  recipeCalls: string[] = [];
  photoCalls: { fid: string; ids: string[]; size: PhotoSize | undefined }[] = [];
  failing = new Set<string>();
  /** Holds every recipe call until released (to cancel mid-run). */
  gate: Promise<void> | null = null;
  constructor(readonly boxes: Record<string, BoxEntry[]>) {}
  listenIndex(fid: string, cb: (e: BoxEntry[]) => void): Closeable {
    cb(this.boxes[fid] ?? []);
    return { close: () => {} };
  }
  async fetchRecipe(fid: string, id: string): Promise<FetchedFamilyRecipe> {
    this.recipeCalls.push(`${fid}/${id}`);
    if (this.gate !== null) await this.gate;
    if (this.failing.has(id)) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
    const e = this.boxes[fid]!.find((x) => x.i === id)!;
    return { fields: FamilyBoxLists.fieldsOf(recipe(id, e.t)), photoJpeg: null, addedBy: 'ann', tidy: null };
  }
  async fetchPhotos(fid: string, ids: readonly string[], size?: PhotoSize): Promise<Record<string, FamilyPhoto>> {
    this.photoCalls.push({ fid, ids: [...ids], size });
    return Object.fromEntries(ids.map((i) => [i, { jpeg: WEBP, hash: 'h', size: 'medium' as const }]));
  }
  async deleteOldList(): Promise<void> {}
  async listPending() {
    return { owner: false, pending: [] };
  }
}

const entry = (i: string, t: string, ph = true): BoxEntry => ({ i, t, tg: [], m: 30, s: 4, ph, by: 'ann' });
const meal = (day: number, recipeId: string | null, course = 'DINNER', kind = 'RECIPE'): MealtimeEntry => ({ epochDay: day, recipeId, course, kind });

function world(o: { boxes?: Record<string, BoxEntry[]>; own?: Record<string, Recipe> } = {}) {
  const A = hex(0xa), B = hex(0xb), D = hex(0xd);
  const boxes = o.boxes ?? { fam1: [entry(A, 'Chili'), entry(D, 'Tacos')], group1: [entry(B, 'Pho')] };
  const server = new FakeServer(boxes);
  const files = memoryFiles();
  let now = TODAY * DAY_MS + 8 * 3_600_000; // 8 am
  const clock = (): number => now;
  const cache = new FamilyRecipeCache(files, '/cache/family-recipes', { clock });
  const uid = new MutableStateFlow<string | null>('ann');
  const boxOver = (fid: string): FamilyBox => {
    const b = new FamilyBox({
      remote: server as unknown as FamilyBoxRemote,
      family: new MutableStateFlow<Family | null>(family(fid, fid, [familyMember('ann', 'Ann')])),
      uid,
      recipes: { get: () => null, all: () => [], save: (r) => r, addNew: () => {}, delete: () => {} },
      recipeCache: cache,
      now: clock,
    });
    b.start();
    return b;
  };
  const famBox = boxOver('fam1');
  const groupBox = boxOver('group1');
  // The family box is the one showing: a group's photos are asked for by naming the group.
  const photos = new FamilyPhotos(files, '/cache/family-photos', () => server as unknown as FamilyBoxRemote, () => 'fam1', { clock, gatherMs: 1 });
  const cloudCalls: string[] = [];
  const cloudKept = new Set<string>();
  const cloud: PrefetchCloudPhotos = {
    cached: (ref) => (cloudKept.has(ref) ? `/cache/cloud/${ref}` : null),
    fetch: async (ref, ticket) => {
      cloudCalls.push(ref);
      if (ticket.cancelled) return null;
      cloudKept.add(ref);
      return `/cache/cloud/${ref}`;
    },
  };
  const own = o.own ?? {
    [hex(0xc)]: recipe(hex(0xc), 'Soup', { photoRef: 'cloudref:soup' }),
    [hex(0xe)]: recipe(hex(0xe), 'Salad'),
  };
  let plans: MealtimeEntry[][] = [
    [meal(TODAY, A, 'DINNER'), meal(TODAY, B, 'LUNCH'), meal(TODAY, hex(0xc)), meal(TODAY, null, 'LUNCH', 'NOTE'), meal(TODAY + 1, D), meal(TODAY + 1, A)],
  ];
  let network: PrefetchNetwork = 'unmetered';
  const p = new MealPrefetcher({
    plans: (from, to) => plans.map((pl) => pl.filter((e) => e.epochDay >= from && e.epochDay <= to)),
    ownRecipe: (id) => own[id] ?? null,
    boxes: () => [famBox, groupBox].map((box) => ({ box, items: box.items.value })),
    signedIn: () => uid.value !== null,
    network: async () => network,
    familyPhotos: photos,
    cloudPhotos: cloud,
    now: clock,
    dayOf,
  });
  return {
    A, B, D, server, cache, famBox, groupBox, photos, cloudCalls, p, uid,
    tick: (ms: number) => void (now += ms),
    setPlans: (x: MealtimeEntry[][]) => void (plans = x),
    setNetwork: (n: PrefetchNetwork) => void (network = n),
  };
}

test('one run gets every recipe planned for today and tomorrow ready: one call per box recipe, photos batched per box', async () => {
  const w = world();
  const run = await w.p.run();
  // Before: nothing on the phone until each page is opened. After: Pho (group, lunch), Chili (family, dinner), Tacos
  // (family, tomorrow): 3 recipe calls; Chili planned twice is fetched once; Salad and the meal by name need nothing.
  expect(w.server.recipeCalls).toEqual([`group1/${w.B}`, `fam1/${w.A}`, `fam1/${w.D}`]);
  // One familyBoxPhotos call per box, for the page's size, and the own recipe's backed-up photo downloaded once.
  expect(w.server.photoCalls).toEqual([
    { fid: 'group1', ids: [w.B], size: 'medium' },
    { fid: 'fam1', ids: [w.A, w.D], size: 'medium' },
  ]);
  expect(w.cloudCalls).toEqual(['cloudref:soup']);
  expect(run).toMatchObject({ recipes: 3, photos: 4, failed: 0, cancelled: false, skipped: null });
  expect([...w.p.ready.value].sort()).toEqual([w.A, w.B, w.D].sort());

  // The pages open from the warmed cache, photo included, with no call (within 15 minutes of the fetch).
  const item = w.famBox.items.value.find((x) => x.key === w.A)!;
  expect(w.famBox.cachedRecipe(item)?.recipe.title).toBe('Chili');
  expect(MealPrefetch.freshForOpen(w.famBox.keptAt(item), w.famBox.keptAt(item)! + 60_000)).toBe(true);
  expect(w.photos.cached(w.A, 'medium')).not.toBeNull();
  expect(w.photos.cached(w.B, 'medium', 'group1')).not.toBeNull();

  // Back to the front later the same day: everything is fresh, so not one call.
  w.tick(4 * 3_600_000);
  expect(await w.p.run()).toMatchObject({ recipes: 0, skipped: 'nothing' });
  expect(w.server.recipeCalls).toHaveLength(3);
  expect(w.server.photoCalls).toHaveLength(2);
  expect(w.cloudCalls).toHaveLength(1);

  // The next morning: what is planned now (yesterday's "tomorrow": Tacos and Chili) once more, since someone may have
  // changed them; Pho was yesterday's. The photos are kept.
  w.tick(20 * 3_600_000);
  await w.p.run();
  expect(w.server.recipeCalls.slice(3)).toEqual([`fam1/${w.D}`, `fam1/${w.A}`]);
  expect(w.server.photoCalls).toHaveLength(2);
});

test('a recipe the person opened today counts as fresh: the run does not fetch it again', async () => {
  const w = world();
  await w.famBox.openWithTidy(w.famBox.items.value.find((x) => x.key === w.A)!);
  await w.p.run();
  expect(w.server.recipeCalls.filter((c) => c === `fam1/${w.A}`)).toHaveLength(1);
});

test('at most 10 recipes a run; the rest come on the next run', async () => {
  const many = Array.from({ length: 14 }, (_, i) => entry(hex(0x100 + i), `R${i}`, false));
  const w = world({ boxes: { fam1: many, group1: [] }, own: {} });
  w.setPlans([many.map((e) => meal(TODAY, e.i))]);
  await w.p.run();
  expect(w.server.recipeCalls).toHaveLength(PREFETCH_MAX);
  await w.p.run();
  expect(w.server.recipeCalls).toHaveLength(14);
  await w.p.run();
  expect(w.server.recipeCalls).toHaveLength(14);
});

test('a call that failed is not tried again that day', async () => {
  const w = world();
  w.server.failing.add(w.A);
  expect(await w.p.run()).toMatchObject({ recipes: 2, failed: 1 });
  await w.p.run();
  expect(w.server.recipeCalls.filter((c) => c === `fam1/${w.A}`)).toHaveLength(1);
  expect(w.p.ready.value.has(w.A)).toBe(false);
});

test('going to the background stops the run before its next call', async () => {
  const w = world();
  let release!: () => void;
  w.server.gate = new Promise((r) => (release = r));
  const running = w.p.run();
  await new Promise((r) => setTimeout(r, 5));
  expect(w.server.recipeCalls).toHaveLength(1);
  w.p.cancel();
  release();
  const run = await running;
  expect(run.cancelled).toBe(true);
  expect(w.server.recipeCalls).toHaveLength(1);
  expect(w.server.photoCalls).toHaveLength(0);
  expect(w.cloudCalls).toHaveLength(0);
  // Back in front: the rest.
  w.server.gate = null;
  await w.p.run();
  expect(w.server.recipeCalls).toHaveLength(3);
});

test('signed out, on mobile data or offline: no call at all; on a network the phone cannot name, the recipes without photos', async () => {
  const w = world();
  w.uid.value = null;
  expect(await w.p.run()).toMatchObject({ skipped: 'signedOut' });
  w.uid.value = 'ann';
  for (const n of ['metered', 'offline'] as const) {
    w.setNetwork(n);
    expect(await w.p.run()).toMatchObject({ skipped: 'network' });
  }
  expect(w.server.recipeCalls).toHaveLength(0);
  expect(w.server.photoCalls).toHaveLength(0);
  expect(w.cloudCalls).toHaveLength(0);
  w.setNetwork('unknown');
  await w.p.run();
  expect(w.server.recipeCalls).toHaveLength(3);
  expect(w.server.photoCalls).toHaveLength(0);
  expect(w.cloudCalls).toHaveLength(0);
});

test('two runs at once: the second does nothing', async () => {
  const w = world();
  const [a, b] = await Promise.all([w.p.run(), w.p.run()]);
  expect(b.skipped).toBe('running');
  expect(a.recipes).toBe(3);
  expect(w.server.recipeCalls).toHaveLength(3);
});
