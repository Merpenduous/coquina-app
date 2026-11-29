// Twin of coquina_flutter test/services/sync/cloud_sync_gate_test.dart (Todd's change 1.0.27, "Cloud sync needs a
// pack"): sync runs only for an account that ever bought a pack or is on the family allowlist; everyone else stays
// signed in with their data on the phone, and nothing is ever deleted.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { SettingsStore } from '../../src/settings/settingsStore';
import { CLOUD_SYNC_NEEDS_PACK, CLOUD_SYNC_NEEDS_PACK_DETAIL, CloudSyncGate, familyFromQuota } from '../../src/sync/cloudSyncGate';

const ann = authUser('ann', 'ann@example.com', 'Ann', null);
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe('CloudSyncGate.ask', () => {
  const ask = (o: { family?: boolean | null; ledger?: Record<string, unknown> | null; ledgerFails?: boolean; noLedger?: boolean }) =>
    CloudSyncGate.ask({
      family: async () => o.family ?? null,
      ledger: o.noLedger
        ? null
        : async () => {
            if (o.ledgerFails) throw new Error('offline');
            return o.ledger ?? null;
          },
    });

  test('family, or any pack ever bought (any size, balance spent or not), may sync', async () => {
    expect(await ask({ family: true })).toBe(true);
    expect(await ask({ family: false, ledger: { bought: 75, balance: 0 } })).toBe(true);
    expect(await ask({ family: false, ledger: { balance: 0, used: 3 } })).toBe(true);
    expect(await ask({ family: null, ledger: { balance: 12 } })).toBe(true);
  });

  test('no pack and not family: no; unsure: null (keep what we had)', async () => {
    expect(await ask({ family: false, ledger: null })).toBe(false);
    expect(await ask({ family: false, ledger: { bought: 0, balance: 0 } })).toBe(false);
    expect(await ask({ family: null, ledger: null })).toBeNull(); // the family answer is missing
    expect(await ask({ family: false, ledgerFails: true })).toBeNull();
    expect(await ask({ family: false, noLedger: true })).toBeNull();
  });

  test('getQuota says family only for Plus with source "family"', () => {
    expect(familyFromQuota({ used: 1, limit: 20, plus: true, source: 'FAMILY' })).toBe(true);
    expect(familyFromQuota({ used: 1, limit: 20, plus: true, source: 'play' })).toBe(false);
    expect(familyFromQuota({ used: 1, limit: 20, plus: false })).toBe(false);
    expect(familyFromQuota(null)).toBeNull();
  });
});

describe('CloudSyncGate', () => {
  let auth: FakeAuthService;
  let settings: SettingsStore;
  let answer: boolean | null;
  let gate: CloudSyncGate;

  beforeEach(() => {
    auth = new FakeAuthService();
    settings = SettingsStore.inMemory();
    answer = null;
    gate = new CloudSyncGate(auth, settings, async () => answer);
    gate.start();
  });
  afterEach(() => gate.dispose());

  test('signed out: no sync, no note', async () => {
    await settle();
    expect(gate.effectiveUid.value).toBeNull();
    expect(gate.needsPack.value).toBe(false);
  });

  test('an account with a pack syncs and is remembered for offline starts', async () => {
    answer = true;
    auth.setUser(ann);
    await settle();
    expect(gate.effectiveUid.value).toBe('ann');
    expect(gate.needsPack.value).toBe(false);
    expect(settings.cloudSyncEntitledUid()).toBe('ann');
  });

  test('an account without a pack stays local and sees the note; buying a pack turns sync on', async () => {
    answer = false;
    auth.setUser(ann);
    await settle();
    expect(gate.effectiveUid.value).toBeNull(); // sync sees "signed out": nothing pulled, pushed or deleted
    expect(gate.needsPack.value).toBe(true);
    answer = true;
    await gate.recheck();
    expect(gate.effectiveUid.value).toBe('ann');
    expect(gate.needsPack.value).toBe(false);
  });

  test('offline: a confirmed account keeps syncing; an unknown one waits without the note', async () => {
    settings.setCloudSyncEntitledUid('ann');
    answer = null;
    auth.setUser(ann);
    await settle();
    expect(gate.effectiveUid.value).toBe('ann');
    settings.setCloudSyncEntitledUid(null);
    auth.setUser(authUser('bob', 'bob@example.com', 'Bob', null));
    await settle();
    expect(gate.effectiveUid.value).toBeNull();
    expect(gate.needsPack.value).toBe(false); // unsure is not "no"
  });

  test('a server "no" for a cached account pauses it and forgets the cache (data stays put)', async () => {
    settings.setCloudSyncEntitledUid('ann');
    answer = false;
    auth.setUser(ann);
    await settle();
    expect(gate.effectiveUid.value).toBeNull();
    expect(gate.needsPack.value).toBe(true);
    expect(settings.cloudSyncEntitledUid()).toBeNull();
  });

  test('signing out clears the note', async () => {
    answer = false;
    auth.setUser(ann);
    await settle();
    auth.setUser(null);
    await settle();
    expect(gate.needsPack.value).toBe(false);
    expect(gate.effectiveUid.value).toBeNull();
  });
});

test('the note says backup comes with any pack and that export stays free', () => {
  expect(CLOUD_SYNC_NEEDS_PACK).toBe('Cloud backup comes with any Advanced features pack');
  expect(CLOUD_SYNC_NEEDS_PACK_DETAIL).toContain('nothing is deleted');
  expect(CLOUD_SYNC_NEEDS_PACK_DETAIL).toContain('Export my recipes is always free');
});
