// The packs model and controller (Flutter services/billing/packs.dart, features/plus/plus_controller.dart; the
// controller cases follow test/features/plus/packs_screen_test.dart).
import { expect, test } from 'vitest';
import { ACTION_PACKS, actionPackOfProduct, FakePackStore, PacksController, PacksUi, PackWords, UnavailablePackStore } from '../../src/billing/packs';
import { aiQuota, authUser, type AiQuota } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';

const ada = authUser('ada', 'ada@example.com', 'Ada', null);
const quota = (balance: number | null): AiQuota => aiQuota(0, 0, null, false, { balance });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test('thePacks_areTheServersProducts', () => {
  expect(ACTION_PACKS.map((p) => [p.productId, p.actions, p.bestValue])).toEqual([
    ['coquina_pack_75', 75, false],
    ['coquina_pack_175', 175, false],
    ['coquina_pack_400', 400, true],
  ]);
  expect(actionPackOfProduct('coquina_pack_175')?.label).toBe('Medium pack');
  expect(actionPackOfProduct('nope')).toBeNull();
});

test('signedOut_pricesShow_buyNeedsSignIn', async () => {
  const messages: string[] = [];
  const store = new FakePackStore();
  const c = new PacksController(new FakeAuthService(), async () => quota(0), store, { onMessage: (m) => messages.push(m) });
  await settle();
  expect(c.state.value.offers?.map((o) => o.priceText)).toEqual(['$4.99', '$9.99', '$19.99']);
  expect(PacksUi.canBuy(c.state.value)).toBe(false);
  expect(PacksUi.whyNot(c.state.value)).toBe(PackWords.signIn);
  await c.buy(ACTION_PACKS[0]!);
  expect(messages).toEqual([PackWords.signIn]);
  expect(store.bought).toEqual([]);
  c.dispose();
});

test('signedIn_buying_waitsForTheLedgerToMove_thenSaysAdded_andAsksTheGateAgain', async () => {
  const messages: string[] = [];
  let balance = 5;
  let reads = 0;
  let gate = 0;
  const store = new FakePackStore();
  const c = new PacksController(
    new FakeAuthService({ initialUser: ada }),
    async () => {
      // The webhook credits it on the third read after the purchase.
      if (store.bought.length > 0 && ++reads >= 3) balance = 80;
      return quota(balance);
    },
    store,
    { onMessage: (m) => messages.push(m), recheckGate: () => void gate++, sleep: async () => {} },
  );
  await settle();
  expect(PacksUi.canBuy(c.state.value)).toBe(true);
  expect(PacksUi.whyNot(c.state.value)).toBeNull();
  await c.buy(ACTION_PACKS[0]!);
  expect(store.uid).toBe('ada');
  expect(store.bought).toEqual([ACTION_PACKS[0]]);
  expect(c.state.value.quota?.balance).toBe(80);
  expect(c.state.value.busy).toBeNull();
  expect(messages).toEqual([PackWords.added(75)]);
  expect(gate).toBe(1);
  c.dispose();
});

test('aLedgerThatNeverMoves_saysThanks; pending, cancelled and failed say their own', async () => {
  const messages: string[] = [];
  const store = new FakePackStore();
  const c = new PacksController(new FakeAuthService({ initialUser: ada }), async () => quota(5), store, { onMessage: (m) => messages.push(m), sleep: async () => {} });
  await settle();
  await c.buy(ACTION_PACKS[2]!);
  store.result = { kind: 'Pending' };
  await c.buy(ACTION_PACKS[0]!);
  store.result = { kind: 'Cancelled' };
  await c.buy(ACTION_PACKS[0]!);
  store.result = { kind: 'Failed', message: PackWords.failed };
  await c.buy(ACTION_PACKS[0]!);
  expect(messages).toEqual([PackWords.thanks, PackWords.pending, PackWords.failed]);
  expect(c.state.value.busy).toBeNull();
  c.dispose();
});

test('nothingIsSold_withoutAStore_anOlderServer_orOffline', async () => {
  const none = new PacksController(new FakeAuthService({ initialUser: ada }), async () => quota(0), UnavailablePackStore, { onMessage: () => {} });
  await settle();
  expect(PacksUi.whyNot(none.state.value)).toBe(PackWords.notAvailable);
  const old = new PacksController(new FakeAuthService({ initialUser: ada }), async () => quota(null), new FakePackStore(), { onMessage: () => {} });
  await settle();
  expect(PacksUi.canBuy(old.state.value)).toBe(false);
  expect(PacksUi.whyNot(old.state.value)).toBe(PackWords.notAvailable);
  const offline = new PacksController(new FakeAuthService({ initialUser: ada }), async () => Promise.reject(new Error('offline')), new FakePackStore(), { onMessage: () => {} });
  await settle();
  expect(PacksUi.whyNot(offline.state.value)).toBe(PackWords.offline);
  [none, old, offline].forEach((c) => c.dispose());
});

test('signingIn_refreshesTheState', async () => {
  const auth = new FakeAuthService({ signInAllowed: true });
  const c = new PacksController(auth, async () => quota(12), new FakePackStore(), { onMessage: () => {} });
  await settle();
  expect(c.state.value.signedIn).toBe(false);
  await auth.signInWithGoogleIdToken('t');
  await settle();
  expect(c.state.value.signedIn).toBe(true);
  expect(c.state.value.quota?.balance).toBe(12);
  c.dispose();
});

// 2026-12-03: a family (allowlisted) account that buys a pack, e.g. App Review's sandbox purchase on the reviewer
// account, sees its bought actions kept; with none it stays "Covered by your family"; everyone else sees the count.
test('balanceLine_family_showsBoughtActionsSavedForLater', () => {
  const family = (balance: number | null, starterBalance: number | null = null): AiQuota =>
    aiQuota(3, 900, null, true, { plusSource: 'FAMILY', balance, starterBalance });
  const state = (q: AiQuota | null, signedIn = true) =>
    ({ signedIn, quota: q, quotaChecked: true, offers: null, offersChecked: true, busy: null }) as const;
  // Covered, nothing bought.
  expect(PacksUi.balanceLine(state(family(0)))).toBe('Covered by your family');
  expect(PacksUi.balanceLine(state(family(null)))).toBe('Covered by your family');
  // Covered, a pack bought.
  expect(PacksUi.balanceLine(state(family(75)))).toBe('Covered by your family · 75 bought actions saved for later');
  expect(PacksUi.balanceLine(state(family(1)))).toBe('Covered by your family · 1 bought action saved for later');
  expect(PacksUi.balanceLine(state(family(1240)))).toBe('Covered by your family · 1,240 bought actions saved for later');
  // One-time starter actions the server says are in the balance are not "bought".
  expect(PacksUi.balanceLine(state(family(10, 10)))).toBe('Covered by your family');
  expect(PacksUi.balanceLine(state(family(85, 10)))).toBe('Covered by your family · 75 bought actions saved for later');
  // Not covered: the plain count, as before.
  expect(PacksUi.balanceLine(state(quota(75)))).toBe('75 actions left');
  expect(PacksUi.balanceLine(state(quota(1)))).toBe('1 action left');
  expect(PacksUi.balanceLine(state(quota(0)))).toBe('0 actions left');
  expect(PacksUi.balanceLine(state(quota(null)))).toBe('Not on sale yet');
  expect(PacksUi.balanceLine(state(null))).toBe("Couldn't check just now");
  expect(PacksUi.balanceLine({ ...state(null), quotaChecked: false })).toBe('Checking…');
  expect(PacksUi.balanceLine(state(family(75), false))).toBe('Sign in to use advanced features');
  // A Play/none Plus source is not the family allowlist.
  expect(PacksUi.balanceLine(state(aiQuota(0, 0, null, true, { plusSource: 'NONE', balance: 75 })))).toBe('75 actions left');
});

test('buying_onAFamilyAccount_saysAdded_andTheLineShowsTheBoughtActions', async () => {
  const messages: string[] = [];
  let balance = 0;
  const store = new FakePackStore();
  const c = new PacksController(
    new FakeAuthService({ initialUser: ada }),
    async () => {
      if (store.bought.length > 0) balance = 75;
      return aiQuota(0, 900, null, true, { plusSource: 'FAMILY', balance });
    },
    store,
    { onMessage: (m) => messages.push(m), sleep: async () => {} },
  );
  await settle();
  expect(PacksUi.balanceLine(c.state.value)).toBe('Covered by your family');
  await c.buy(ACTION_PACKS[0]!);
  expect(messages).toEqual(['Added 75 actions. Thank you!']);
  expect(PacksUi.balanceLine(c.state.value)).toBe('Covered by your family · 75 bought actions saved for later');
  c.dispose();
});
