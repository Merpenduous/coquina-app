// SY-1 end to end: phones whose clocks are a day off, concurrent edits, and old (wall-clock) writers mixed with new
// ones, through the real repositories, outbox and sync service against FakeSyncRemote (whose `_m` is the server's
// time). Stamps stay plain integer millis in the same `_ts`, compared the same way, so old and new writers interoperate.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { kx, type KxLiteral } from '../../src/kotlin/jsonElement';
import { groceryItem, recipe as mkRecipe } from '../../src/model/models';
import { SettingsStore } from '../../src/settings/settingsStore';
import { FieldMerge, StampedDocs, type StampedDoc } from '../../src/sync/fieldMerge';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { SyncClock, SyncClockLimits } from '../../src/sync/syncClock';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from './fakeSyncRemote';

const DAY = 86_400_000;
const SERVER = 1_800_000_000_000; // the server's time at the start of each test (FakeSyncRemote `_m`, ms)
const user = authUser('u1', 'cook@example.com', 'Cook', null);
const grocery = 'users/u1/grocery';
const recipes = 'users/u1/recipes';
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).reverse().forEach((c) => c()));

interface Phone {
  wall: number;
  readonly clock: SyncClock;
  readonly c: DataContainer;
  readonly sync: FirestoreSyncService;
}

function newFake(): FakeSyncRemote {
  const f = new FakeSyncRemote();
  f.serverMicros = SERVER * 1000;
  return f;
}

/** A phone with the new sync clock over its own (possibly wrong) wall clock. path = a recipe.db file to reopen. */
async function phone(fake: FakeSyncRemote, wall: number, path?: string): Promise<Phone> {
  const sql = nodeSql(path);
  const scratch = nodeSql();
  closers.push(() => sql.close(), () => scratch.close());
  prepareRoomDatabase(sql, scratch, { wal: false });
  const auth = new FakeAuthService();
  const p = { wall } as { wall: number };
  const clock = new SyncClock({ wall: () => p.wall });
  const c = new DataContainer(new RecipeDatabase(sql), SettingsStore.inMemory(), { auth, syncClock: clock });
  const sync = new FirestoreSyncService(c.db, c.settings, auth, { remote: () => fake, observeAuth: false, syncClock: clock, clock: () => p.wall });
  closers.push(() => sync.dispose());
  auth.setUser(user);
  await sync.onUserChanged(user.uid);
  return Object.assign(p, { clock, c, sync });
}

/** Rule 5: n separate readings of this phone's own writes coming back (a write, a push, a pull; 1 ms apart). */
async function ownWriteReadings(p: Phone, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    p.wall += 1;
    p.c.grocery.addItems([groceryItem(`r${i}`, `item${i}`, `Item ${i}`)]);
    expect(await p.sync.drainOnce()).toBe(true);
    expect(await p.sync.pullAll()).toBe(true);
  }
}

const eggs = groceryItem('g1', 'egg', 'Eggs');
/** A whole grocery document as a phone writes it, every field stamped at. */
const eggDoc = (checked: boolean, at: number): StampedDoc => StampedDocs.stamped(SyncMappers.groceryFields({ ...eggs, checked }, 0), at);
const checked = (d: StampedDoc | null): boolean => kx.booleanOrNull(d!.fields.get('checked')) === true;
const tsOf = (d: StampedDoc | null, f: string): number => StampedDocs.tsOf(d!, f);
const text = (d: StampedDoc | null, f: string): string => (d!.fields.get(f) as KxLiteral).content;

test('a phone a day BEHIND: its uncheck of an item someone just checked is not lost', async () => {
  const fake = newFake();
  // A good phone checks the eggs at the server's time.
  fake.remoteWrite(grocery, 'g1', eggDoc(true, SERVER));
  const slow = await phone(fake, SERVER - DAY + 30_000);
  expect(await slow.sync.pullAll()).toBe(true);
  expect(slow.c.grocery.all().find((g) => g.id === 'g1')!.checked).toBe(true);

  slow.c.grocery.setChecked('g1', false); // half a minute later in real time, a day earlier by this phone's clock
  expect(await slow.sync.drainOnce()).toBe(true);
  expect(checked(fake.doc(grocery, 'g1'))).toBe(false);
  expect(tsOf(fake.doc(grocery, 'g1'), 'checked')).toBe(SERVER + 1); // just after what it saw

  // The old rule (the stamp = this phone's wall clock) lost the edit without a word.
  const oldRule = FieldMerge.merge(eggDoc(true, SERVER), StampedDocs.stamped({ checked: kx.bool(false) }, slow.wall));
  expect(checked(oldRule)).toBe(true);
});

test('a phone a day BEHIND learns the server time from its own write, then stamps new things at server time', async () => {
  const fake = newFake();
  const slow = await phone(fake, SERVER - DAY);
  slow.c.grocery.addItems([eggs]); // nothing known yet: stamped with its own (wrong) clock
  expect(slow.c.db.syncOutbox.next(1)[0]!.createdAt).toBe(SERVER - DAY);
  expect(await slow.sync.drainOnce()).toBe(true);
  expect(await slow.sync.pullAll()).toBe(true); // its write comes back with the server's `_m`
  // Rule 5: a day off is implausible, so one reading moves nothing and nothing is reported...
  expect(slow.clock.offsetMs()).toBe(0);
  expect(slow.clock.skewToReport()).toBeNull();
  // ...until five readings agree.
  await ownWriteReadings(slow, SyncClockLimits.IMPLAUSIBLE_CONFIRM_SAMPLES - 1);
  expect(Math.abs(slow.clock.offsetMs() - DAY)).toBeLessThanOrEqual(10);
  expect(slow.clock.skewToReport()).not.toBeNull();

  slow.c.recipes.save(mkRecipe('', 'Soup'));
  const stamp = slow.c.db.syncOutbox.next(10).at(-1)!.createdAt;
  expect(Math.abs(stamp - SERVER)).toBeLessThanOrEqual(20);
});

test('a phone a day AHEAD is pulled back, so it stops pinning fields for a day', async () => {
  const fake = newFake();
  const fast = await phone(fake, SERVER + DAY);
  fast.c.grocery.addItems([eggs]);
  expect(await fast.sync.drainOnce()).toBe(true);
  expect(await fast.sync.pullAll()).toBe(true);
  expect(fast.clock.offsetMs()).toBe(0); // rule 5: one echo never moves the clock back
  await ownWriteReadings(fast, SyncClockLimits.IMPLAUSIBLE_CONFIRM_SAMPLES - 1);
  expect(Math.abs(fast.clock.offsetMs() + DAY)).toBeLessThanOrEqual(10);

  const saved = fast.c.recipes.save(mkRecipe('', 'Soup'));
  expect(await fast.sync.drainOnce()).toBe(true);
  const titleAt = tsOf(fake.doc(recipes, saved.id), 'title');
  expect(Math.abs(titleAt - SERVER)).toBeLessThanOrEqual(20);

  // A good phone renames it a minute later and wins (before, it lost until the fast phone's day had passed).
  const good = await phone(fake, SERVER + 60_000);
  expect(await good.sync.pullAll()).toBe(true);
  good.c.recipes.update(saved.id, (r) => ({ ...r, title: 'Better soup' }));
  expect(await good.sync.drainOnce()).toBe(true);
  expect(text(fake.doc(recipes, saved.id), 'title')).toBe('Better soup');
});

test('concurrent edits: two phones offline edit one item, the later edit wins on both; other fields both survive', async () => {
  const fake = newFake();
  fake.remoteWrite(grocery, 'g1', eggDoc(false, SERVER));
  const a = await phone(fake, SERVER + 1000);
  const b = await phone(fake, SERVER + 1000);
  await a.sync.pullAll();
  await b.sync.pullAll();
  a.c.grocery.setDetails('g1', '', 'white'); // A first: the note, and which store
  a.c.grocery.setStore(['g1'], 'Aldi');
  b.wall = SERVER + 5000;
  b.c.grocery.setDetails('g1', '', 'brown'); // B four seconds later: the note too, and checks it off
  b.c.grocery.setChecked('g1', true);
  // B reaches the server first; A's older note then must not win, and each phone's other field survives.
  expect(await b.sync.drainOnce()).toBe(true);
  expect(await a.sync.drainOnce()).toBe(true);
  const doc = fake.doc(grocery, 'g1');
  expect(text(doc, 'note')).toBe('brown');
  expect(checked(doc)).toBe(true);
  expect(text(doc, 'store')).toBe('Aldi');
  await a.sync.pullAll();
  await b.sync.pullAll();
  for (const p of [a, b]) {
    const g = p.c.grocery.all().find((x) => x.id === 'g1')!;
    expect([g.note, g.checked, g.store]).toEqual(['brown', true, 'Aldi']);
  }
});

test('two edits of one field in the same millisecond keep their order (no tie-break by value)', async () => {
  const fake = newFake();
  const p = await phone(fake, SERVER);
  const r = p.c.recipes.save(mkRecipe('', 'Soup'));
  p.c.recipes.update(r.id, (x) => ({ ...x, title: 'Zucchini soup' }));
  p.c.recipes.update(r.id, (x) => ({ ...x, title: 'Apple soup' })); // the last word, though "Z" sorts after "A"
  const stamps = p.c.db.syncOutbox.next(10).map((e) => e.createdAt);
  expect(new Set(stamps).size).toBe(stamps.length);
  expect(await p.sync.drainOnce()).toBe(true);
  expect(text(fake.doc(recipes, r.id), 'title')).toBe('Apple soup');
});

test('mixed clients: an OLD app a day ahead writes with its wall clock; the new phone still wins the edit after it', async () => {
  const fake = newFake();
  const p = await phone(fake, SERVER);
  p.c.grocery.addItems([eggs]);
  await p.sync.drainOnce();
  // The old app (build 1012 and earlier) stamps Date.now() of a phone a day fast, and older ones skip `_m` too.
  fake.remoteWrite(grocery, 'g1', StampedDocs.stamped({ checked: kx.bool(true) }, SERVER + DAY), false);
  await p.sync.pullAll();
  expect(p.c.grocery.all().find((g) => g.id === 'g1')!.checked).toBe(true);
  expect(p.clock.plausible(SERVER + DAY + 10)).toBe(false);

  p.wall = SERVER + 10_000;
  p.c.grocery.setChecked('g1', false);
  await p.sync.drainOnce();
  expect(checked(fake.doc(grocery, 'g1'))).toBe(false);
  expect(tsOf(fake.doc(grocery, 'g1'), 'checked')).toBe(SERVER + DAY + 1);

  // Only that document went ahead: the clock itself was not dragged a day forward.
  const r = p.c.recipes.save(mkRecipe('', 'Soup'));
  await p.sync.drainOnce();
  expect(tsOf(fake.doc(recipes, r.id), 'title')).toBeLessThan(SERVER + SyncClockLimits.ADOPT_AHEAD_MS);
});

test('mixed clients: an OLD app with a good clock edits after the new phone and wins, as always', async () => {
  const fake = newFake();
  const p = await phone(fake, SERVER);
  p.c.grocery.addItems([eggs]);
  p.c.grocery.setChecked('g1', true);
  await p.sync.drainOnce();
  const newAt = tsOf(fake.doc(grocery, 'g1'), 'checked');
  expect(Number.isInteger(newAt)).toBe(true); // a plain integer stamp, as the old apps read and write them
  fake.remoteWrite(grocery, 'g1', StampedDocs.stamped({ checked: kx.bool(false) }, newAt + 5000), false);
  await p.sync.pullAll();
  expect(p.c.grocery.all().find((g) => g.id === 'g1')!.checked).toBe(false);
});

test('the per-document floor survives a restart (sync_seen) and is emptied by a local wipe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-seen-'));
  const file = join(dir, 'recipe.db');
  const fake = newFake();
  fake.remoteWrite(grocery, 'g1', eggDoc(true, SERVER + DAY)); // pinned by an old fast phone
  const first = await phone(fake, SERVER, file);
  await first.sync.pullAll();
  expect(first.c.syncSeen.floor(grocery, 'g1')).toBe(SERVER + DAY);
  closers.splice(0).reverse().forEach((c) => c()); // the app is closed
  closers.push(() => rmSync(dir, { recursive: true, force: true }));

  const again = await phone(fake, SERVER + 1000, file); // a new process: the clock knows nothing yet
  again.c.grocery.setChecked('g1', false);
  await again.sync.drainOnce();
  expect(checked(fake.doc(grocery, 'g1'))).toBe(false);

  again.c.db.clearAllTables(['recipes', 'pantry', 'plan', 'grocery', 'sync_outbox', 'sync_owned']);
  expect(again.c.syncSeen.floor(grocery, 'g1')).toBeNull();
});
