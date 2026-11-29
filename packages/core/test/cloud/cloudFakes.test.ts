// Twin of coquina_flutter test/domain/fakes/cloud_fakes_test.dart (Kotlin CloudFakesTest.kt's 5 tests plus the Dart
// knob groups). The account deletion, feedback and photo store fakes are twinned beside their modules.
import { describe, expect, test } from 'vitest';
import { AiQuotas, AuthResults, authUser, entitlement, ENTITLEMENT_NONE, PLUS_PRODUCT_ID, signedInUserName, SyncStatuses } from '../../src/cloud/cloudContracts';
import { DEMO_USER, FakeAiGateway, FakeAuthService, FakeBillingGateway, FakeEntitlementService, FakeKroger, FakeSyncService, FakeUiHost } from '../../src/cloud/cloudFakes';
import { LocalDate } from '../../src/kotlin/time';

describe('CloudFakesTest', () => {
  test('authDefaultsToSignedOutAndNotConfigured', async () => {
    const auth = new FakeAuthService();
    expect(auth.signedInUser.value).toBeNull();
    expect(signedInUserName(auth)).toBeNull();
    expect(auth.googleSignInAvailable).toBe(false);
    const r = await auth.signInWithGoogle(FakeUiHost);
    expect(r.kind).toBe('NotConfigured');
    expect(r.kind === 'NotConfigured' && r.message.startsWith('Google sign-in is being set up')).toBe(true);
    expect(auth.signedInUser.value).toBeNull();
  });

  test('authSignsInAndOutWhenAllowed', async () => {
    const auth = new FakeAuthService({ signInAllowed: true });
    const r = await auth.signInWithGoogleIdToken('fake');
    expect(r.kind).toBe('Success');
    expect(signedInUserName(auth)).toBe('Demo Cook');
    await auth.signOut();
    expect(auth.signedInUser.value).toBeNull();
  });

  test('syncStartsSignedOut', async () => {
    const sync = new FakeSyncService();
    expect(sync.status.value).toEqual(SyncStatuses.signedOut);
    expect(await sync.syncNow()).toBe(true);
    sync.setStatus(SyncStatuses.offline);
    expect(await sync.syncNow()).toBe(false);
    sync.start();
    expect(sync.started).toBe(true);
    sync.stop();
    expect(sync.started).toBe(false);
  });

  test('aiCountsDownThenHitsTheLimit', async () => {
    const ai = new FakeAiGateway({ limit: 2, today: () => LocalDate.of(2026, 11, 22) });
    const remaining = (r: Awaited<ReturnType<FakeAiGateway['ask']>>): number | null => (r.kind === 'Ok' ? r.remaining : -1);
    expect(remaining(await ai.ask('SIMPLIFY', '{}'))).toBe(1);
    expect(remaining(await ai.ask('SIMPLIFY', '{}'))).toBe(0);
    const limited = await ai.ask('ASK', '{}');
    expect(limited.kind).toBe('LimitReached');
    expect(limited.kind === 'LimitReached' && limited.resetsOn!.equals(LocalDate.of(2026, 12, 1))).toBe(true);
    expect(AiQuotas.remaining(await ai.remaining())).toBe(0);
  });

  test('entitlementAndBilling', async () => {
    const ent = new FakeEntitlementService();
    expect(ent.plus.value.source).toBe('NONE');
    ent.grant('FAMILY');
    expect(ent.plus.value.source).toBe('FAMILY');
    ent.setEntitlement(ENTITLEMENT_NONE);
    expect(ent.plus.value.source).toBe('NONE');

    const billing = new FakeBillingGateway();
    expect(await billing.plusOffer()).toBeNull();
    expect((await billing.launchPurchase(FakeUiHost)).kind).toBe('Unavailable');
    billing.available = true;
    expect((await billing.plusOffer())?.productId).toBe(PLUS_PRODUCT_ID);
    expect((await billing.launchPurchase(FakeUiHost)).kind).toBe('Purchased');
    expect(await billing.launchPurchase(FakeUiHost)).toEqual({ kind: 'AlreadyOwned' });
  });
});

describe('Dart: FakeAuthService knobs', () => {
  test('scripted results, problems, counters and setUser', async () => {
    const auth = new FakeAuthService({ signInAllowed: true });
    expect(auth.googleSignInAvailable).toBe(true);
    expect(auth.demoUser).toEqual(authUser('demo-uid', 'cook@example.com', 'Demo Cook', null));

    auth.scriptedResult = AuthResults.error('NoCredentialException (long text)');
    auth.scriptedProblem = 'NoCredentialException';
    expect(await auth.signInWithGoogle(FakeUiHost)).toEqual(AuthResults.error('NoCredentialException (long text)'));
    expect(auth.lastSignInProblem.value).toBe('NoCredentialException');
    expect(auth.signedInUser.value).toBeNull();

    auth.scriptedProblem = null;
    expect(await auth.signInWithGoogleIdToken('t')).toEqual(AuthResults.error('NoCredentialException (long text)'));
    expect(auth.lastSignInProblem.value).toBe('NoCredentialException (long text)');

    auth.scriptedResult = AuthResults.cancelled;
    expect(await auth.signInWithGoogle(FakeUiHost)).toEqual(AuthResults.cancelled);
    expect(auth.lastSignInProblem.value).toBe('NoCredentialException (long text)'); // Cancelled leaves it alone

    const ada = authUser('u-ada', null, null, null);
    auth.scriptedResult = AuthResults.success(ada);
    expect(await auth.signInWithGoogle(FakeUiHost)).toEqual(AuthResults.success(ada));
    expect(auth.lastSignInProblem.value).toBeNull();
    expect(auth.signedInUser.value).toEqual(ada);
    expect(signedInUserName(auth)).toBeNull(); // no display name, no email

    auth.scriptedResult = null;
    auth.setLastSignInProblem('x');
    expect(await auth.signInWithGoogle(FakeUiHost)).toEqual(AuthResults.success(DEMO_USER));
    expect(auth.lastSignInProblem.value).toBeNull();
    expect(auth.signedInUser.value).toEqual(DEMO_USER);
    expect(auth.signInCalls).toBe(5);

    auth.setUser(ada);
    expect(auth.signedInUser.value).toEqual(ada);
    auth.signInAllowed = false;
    expect(await auth.signInWithGoogle(FakeUiHost)).toEqual(AuthResults.notConfigured());
    expect(auth.signedInUser.value).toEqual(ada); // NotConfigured never touches the user
    expect(auth.signInCalls).toBe(6);
  });

  test('initialUser and a custom demoUser', async () => {
    const ada = authUser('u1', 'ada@example.com', null, null);
    const auth = new FakeAuthService({ initialUser: ada, signInAllowed: true, demoUser: ada });
    expect(signedInUserName(auth)).toBe('ada@example.com');
    expect(await auth.signInWithGoogle(FakeUiHost)).toEqual(AuthResults.success(ada));
  });

  test('signInCalls counts synchronously at the call, like the non-suspending Kotlin body', async () => {
    const auth = new FakeAuthService();
    const pending = auth.signInWithGoogle(FakeUiHost);
    expect(auth.signInCalls).toBe(1);
    await pending;
  });

  // Extras: reviewer and Apple sign-in (covered in Dart by the screen tests).
  test('reviewer sign-in and Apple sign-in', async () => {
    const auth = new FakeAuthService();
    expect(await auth.signInWithEmailAndPassword('a', 'b')).toEqual(AuthResults.notConfigured("Reviewer sign-in isn't set up in this version of the app."));
    auth.reviewerCredential = { email: 'r@x.com', password: 'pw' };
    expect((await auth.signInWithEmailAndPassword('r@x.com', 'no')).kind).toBe('Error');
    expect(await auth.signInWithEmailAndPassword('  r@x.com ', 'pw')).toEqual(AuthResults.success(authUser('reviewer-uid', 'r@x.com', null, null)));
    expect(auth.emailSignInCalls).toEqual([['a', 'b'], ['r@x.com', 'no'], ['  r@x.com ', 'pw']]);
    expect(auth.appleSignInAvailable).toBe(false);
    expect((await auth.signInWithApple(FakeUiHost)).kind).toBe('NotConfigured');
    auth.appleSignInAllowed = true;
    auth.scriptedAppleResult = AuthResults.error('apple');
    expect(await auth.signInWithApple(FakeUiHost)).toEqual(AuthResults.error('apple'));
    expect(auth.lastSignInProblem.value).toBe('apple');
    auth.scriptedAppleResult = null;
    expect(await auth.signInWithApple(FakeUiHost)).toEqual(AuthResults.success(DEMO_USER));
    expect(auth.appleSignInCalls).toBe(3);
  });
});

describe('Dart: FakeSyncService, FakeAiGateway, FakeEntitlementService, FakeBillingGateway', () => {
  test('sync: Error also fails, other states succeed; calls are counted', async () => {
    const sync = new FakeSyncService({ initial: SyncStatuses.idle });
    expect(sync.status.value).toEqual(SyncStatuses.idle);
    expect(await sync.syncNow()).toBe(true);
    sync.setStatus(SyncStatuses.error('boom'));
    expect(await sync.syncNow()).toBe(false);
    sync.setStatus(SyncStatuses.pending(3));
    expect(await sync.syncNow()).toBe(true);
    expect(sync.syncCalls).toBe(3);
  });

  test('ai: canned text, asked log, Plus never runs out, December rolls into January', async () => {
    const ai = new FakeAiGateway({ limit: 1, today: () => LocalDate.of(2026, 12, 31) });
    expect(await ai.ask('CLEAN_UP', '{"a":1}')).toEqual({ kind: 'Ok', text: '(demo) clean_up ok', remaining: 0, counted: true, givenBack: 0 });
    const limited = await ai.ask('MEAL_TRAIN_IDEAS', '{}');
    expect(limited.kind === 'LimitReached' && limited.message).toBe("You've used this month's 1 AI helps. They come back on the 1st.");
    expect(limited.kind === 'LimitReached' && limited.resetsOn!.equals(LocalDate.of(2027, 1, 1))).toBe(true);
    ai.plus = true;
    expect(await ai.ask('MEAL_TRAIN_IDEAS', 'p')).toEqual({ kind: 'Ok', text: '(demo) meal_train_ideas ok', remaining: null, counted: true, givenBack: 0 });
    expect(ai.used).toBe(2);
    expect(ai.asked).toEqual([['CLEAN_UP', '{"a":1}'], ['MEAL_TRAIN_IDEAS', 'p']]);
    const q = await ai.remaining();
    expect(AiQuotas.toString(q)).toBe('AiQuota(used=2, limit=1, resetsOn=2027-01-01, plus=true, plusSource=null, usedToday=null, dailyLimit=null)');
    expect(AiQuotas.remaining(q)).toBe(0);
    const defaults = new FakeAiGateway();
    expect(defaults.limit).toBe(20);
    expect(defaults.plus).toBe(false);
    expect((await defaults.remaining()).resetsOn!.dayOfMonth).toBe(1);
  });

  test('entitlement: grant defaults to PLAY; billing offer and subscription', async () => {
    const ent = new FakeEntitlementService({ initial: entitlement('FAMILY') });
    expect(ent.plus.value.source).toBe('FAMILY');
    ent.grant();
    expect(ent.plus.value).toEqual(entitlement('PLAY'));
    await ent.refresh();

    const offer = { productId: 'coquina_plus', priceText: '$2.99', billingPeriod: 'P1M' };
    const sub = { productId: 'coquina_plus', purchaseToken: 'fake-token', autoRenewing: true, acknowledged: true };
    const billing = new FakeBillingGateway({ available: true });
    expect(await billing.plusOffer()).toEqual(offer);
    expect(await billing.checkOffer()).toEqual({ kind: 'OnSale', offer });
    expect(billing.activeSubscription.value).toBeNull();
    expect(await billing.launchPurchase(FakeUiHost)).toEqual({ kind: 'Purchased', subscription: sub });
    expect(billing.activeSubscription.value).toEqual(sub);
    expect(await new FakeBillingGateway().checkOffer()).toEqual({ kind: 'NotOnSale' });
    expect(await new FakeBillingGateway().launchPurchase(FakeUiHost)).toEqual({ kind: 'Unavailable', message: "Coquina Plus isn't on sale yet." });
    await billing.refresh();
    expect(String(FakeUiHost)).toBe('FakeUiHost');
  });
});

test('kroger: made-up prices', async () => {
  const k = new FakeKroger();
  expect(k.storeName).toBe('Kroger (demo)');
  expect(await k.estimateTotalCents([])).toBeNull();
  expect(await k.estimateTotalCents(['a', 'b', 'c'])).toBe(867);
  expect(await k.aisleFor('milk')).toBeNull();
  expect(await k.sendToCart(['milk'])).toBe(false);
});
