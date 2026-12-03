// Bug hunt p4 (2026-12-03): right after sign-in, a phone whose clock was exact said "This device's clock is about 29
// hours ahead", i.e. the sync clock's offset was about -29 h, so for up to 30 minutes every local edit was stamped 29 h
// in the past and could lose to other devices without a word.
//
// Root cause: an own-write echo was recognised by its stamps alone ("a copy holding this phone's stamps or newer").
// After sign-in the phone re-uploads rows changed while signed out, whole, at each row's own (old) updatedAt; when the
// server already has those stamps (an equal-stamp tie-break, a tombstone clear stamped at the delete), the copy from
// BEFORE the write (a listener's first snapshot or a pull crossing the push) holds them too, so it was taken for the
// echo: its `_m` from 29 h ago, read against the send time now, said "offset <= -29 h".
//
// Now: the echo must have an `_m` past the one the write replaced (the write's token), cached copies are no evidence,
// and the clock moves back only on several agreeing readings (rule 5 in syncClock.ts).
import { afterEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncMappers, SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import { kx } from '../../src/kotlin/jsonElement';
import { groceryItem } from '../../src/model/models';
import { SettingsStore } from '../../src/settings/settingsStore';
import { StampedDocs } from '../../src/sync/fieldMerge';
import { FirestoreSyncService } from '../../src/sync/firestoreSyncService';
import { clockSkewText, SyncClock, SyncClockLimits } from '../../src/sync/syncClock';
import type { RemoteDoc } from '../../src/sync/syncSupport';
import { nodeSql } from '../data/nodeSql';
import { FakeSyncRemote } from './fakeSyncRemote';

const H = 3_600_000;
const SERVER = 1_800_000_000_000; // the server's time now (ms)
const OLD = SERVER - 29 * H; // when the documents were last written (29 h ago)
const grocery = 'users/u1/grocery';
const user = authUser('u1', 'cook@example.com', 'Cook', null);
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).reverse().forEach((c) => c()));

interface Phone {
  wall: number;
  readonly clock: SyncClock;
  readonly c: DataContainer;
  readonly sync: FirestoreSyncService;
}

/** A phone that has just signed in, its listeners attached (the app in the foreground). */
async function signedInPhone(fake: FakeSyncRemote, wall: number): Promise<Phone> {
  const sql = nodeSql();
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
  sync.start();
  return Object.assign(p, { clock, c, sync });
}

const fieldsOf = (id: string, note: string): Map<string, ReturnType<typeof kx.str>> =>
  new Map([...SyncMappers.groceryFields({ ...groceryItem(id, `k${id}`, `Item ${id}`), note }, 0)].concat([['isDeleted', kx.bool(false)]])) as never;

/** The server has documents last written 29 h ago (by this account on another device or the website). */
function serverWithOldDocs(ids: readonly string[]): FakeSyncRemote {
  const fake = new FakeSyncRemote();
  fake.serverMicros = OLD * 1000;
  for (const id of ids) fake.remoteWrite(grocery, id, StampedDocs.stamped(fieldsOf(id, 'a'), OLD));
  fake.serverMicros = SERVER * 1000;
  return fake;
}

/** What enqueueUnsynced does after sign-in: the row changed while signed out goes up whole at its own updatedAt (OLD).
 * Its note sorts after the server's at the same stamp, so the push writes (the server already has every stamp). */
function reuploadAtOldStamp(p: Phone, id: string): void {
  new SyncOutboxWriter(p.c.db, () => 'u1', () => p.wall).enqueue(grocery, id, fieldsOf(id, 'b'), OLD);
}

/** Every stamp the push sent is in the stale copy: the old echo test (stamps alone) took it for the echo. */
function holdsEveryStamp(copy: RemoteDoc, id: string): boolean {
  return [...StampedDocs.stamped(fieldsOf(id, 'b'), OLD).ts].every(([f, t]) => StampedDocs.tsOf(copy.doc, f) >= t);
}

interface Case {
  readonly name: string;
  /** This phone's wall clock minus the server's time. */
  readonly deviceAheadMs: number;
  readonly run: (p: Phone, fake: FakeSyncRemote) => Promise<void>;
  readonly offset: (o: number) => boolean;
  readonly skew: 'none' | 'ahead' | 'behind';
}

/** One reading: an edit of item id goes up, and its copy comes back through the listener (fresh = the echo). */
async function ownWrite(p: Phone, fake: FakeSyncRemote, id: string, deliver: (fresh: RemoteDoc) => RemoteDoc = (d) => d): Promise<void> {
  p.wall += 1000;
  p.c.grocery.addItems([groceryItem(id, `k${id}`, `Item ${id}`)]);
  expect(await p.sync.drainOnce()).toBe(true);
  fake.deliver(grocery, [deliver(fake.copyOf(grocery, id))]);
}

const cases: Case[] = [
  {
    name: 'the bug: exact clock; the copy from before a re-upload (29 h old) crosses the push',
    deviceAheadMs: 0,
    run: async (p, fake) => {
      const stale = fake.copyOf(grocery, 'g1');
      reuploadAtOldStamp(p, 'g1');
      expect(await p.sync.drainOnce()).toBe(true);
      expect(fake.modifiedOf(grocery, 'g1')).toBeGreaterThan(stale.modifiedMicros!); // it did write
      expect(holdsEveryStamp(stale, 'g1')).toBe(true);
      fake.deliver(grocery, [stale]);
    },
    offset: (o) => o === 0,
    skew: 'none',
  },
  {
    name: 'exact clock; stale copies of five re-uploads over five readings (enough to confirm, but none is an echo)',
    deviceAheadMs: 0,
    run: async (p, fake) => {
      for (const id of ['g1', 'g2', 'g3', 'g4', 'g5']) {
        p.wall += 1000;
        const stale = fake.copyOf(grocery, id);
        reuploadAtOldStamp(p, id);
        expect(await p.sync.drainOnce()).toBe(true);
        fake.deliver(grocery, [stale]);
      }
    },
    offset: (o) => o === 0,
    skew: 'none',
  },
  {
    name: 'exact clock; the stale copy first, then the real echo: the echo still counts and says the clock is fine',
    deviceAheadMs: 0,
    run: async (p, fake) => {
      const stale = fake.copyOf(grocery, 'g1');
      reuploadAtOldStamp(p, 'g1');
      expect(await p.sync.drainOnce()).toBe(true);
      fake.deliver(grocery, [stale]);
      fake.deliver(grocery, [fake.copyOf(grocery, 'g1')]);
    },
    offset: (o) => Math.abs(o) <= 5, // the echo: within the fake's millisecond steps of 0
    skew: 'none',
  },
  {
    name: 'echoes served from the cache are no evidence (a phone 10 min ahead stays uncorrected by them)',
    deviceAheadMs: 10 * 60_000,
    run: async (p, fake) => {
      for (const id of ['n1', 'n2', 'n3']) await ownWrite(p, fake, id, (d) => ({ ...d, fromCache: true }));
    },
    offset: (o) => o === 0,
    skew: 'none',
  },
  {
    name: 'a phone 5 min ahead: one echo moves nothing',
    deviceAheadMs: 5 * 60_000,
    run: async (p, fake) => ownWrite(p, fake, 'n1'),
    offset: (o) => o === 0,
    skew: 'none',
  },
  {
    name: 'a phone 5 min ahead: three echoes that agree pull it back and it is reported',
    deviceAheadMs: 5 * 60_000,
    run: async (p, fake) => {
      for (const id of ['n1', 'n2', 'n3']) await ownWrite(p, fake, id);
    },
    offset: (o) => Math.abs(o + 5 * 60_000) <= 4000,
    skew: 'ahead',
  },
  {
    name: 'a phone 5 min behind: three readings that agree move it forward and it is reported',
    deviceAheadMs: -5 * 60_000,
    run: async (p, fake) => {
      for (const id of ['n1', 'n2', 'n3']) await ownWrite(p, fake, id);
    },
    offset: (o) => Math.abs(o - 5 * 60_000) <= 4000,
    skew: 'behind',
  },
  {
    name: 'a phone 5 min behind: one reading moves it two minutes at most, not reported',
    deviceAheadMs: -5 * 60_000,
    run: async (p, fake) => ownWrite(p, fake, 'n1'),
    offset: (o) => o === SyncClockLimits.SKEW_WARN_MS,
    skew: 'none',
  },
  {
    name: 'a phone 1 min ahead: three echoes correct it quietly (under the two-minute warning)',
    deviceAheadMs: 60_000,
    run: async (p, fake) => {
      for (const id of ['n1', 'n2', 'n3']) await ownWrite(p, fake, id);
    },
    offset: (o) => o <= -55_000 && o >= -62_000,
    skew: 'none',
  },
];

test.each(cases.map((c) => [c.name, c] as const))('sync clock after sign-in: %s', async (_name, c) => {
  const fake = serverWithOldDocs(['g1', 'g2', 'g3', 'g4', 'g5']);
  // The fake's server time moves 1 ms per write; the phone's wall clock is the server's time plus deviceAheadMs.
  const p = await signedInPhone(fake, SERVER + c.deviceAheadMs);
  await c.run(p, fake);
  const o = p.clock.offsetMs();
  expect(c.offset(o), `offset ${o}`).toBe(true);
  const skew = p.clock.skewToReport();
  if (c.skew === 'none') expect(skew).toBeNull();
  else expect(clockSkewText(skew)).toContain(c.skew);
  if (c.deviceAheadMs === 0) {
    // A local edit made now is stamped now, not hours in the past.
    p.c.grocery.setChecked('g1', true);
    const stamp = p.c.db.syncOutbox.next(50).at(-1)!.createdAt;
    expect(Math.abs(stamp - p.wall)).toBeLessThanOrEqual(5);
  }
});
