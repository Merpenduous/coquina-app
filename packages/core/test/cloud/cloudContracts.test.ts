// Twin of the CloudContracts.kt group of coquina_flutter test/domain/contracts_test.dart (the Contracts.kt and
// AccountDeletion.kt groups are covered beside their modules), plus AdvancedFeature, StateFlow and the stores contract.
import { describe, expect, test } from 'vitest';
import { ADVANCED_FEATURES, AdvancedFeatures } from '../../src/cloud/advancedFeature';
import {
  AI_KINDS,
  aiKindFromWire,
  aiQuota,
  AiQuotas,
  AiResults,
  AUTH_NOT_CONFIGURED_MESSAGE,
  AuthResults,
  AuthServiceDefaults,
  authUser,
  checkOfferDefault,
  ENTITLEMENT_NONE,
  entitlement,
  entitlementActive,
  entitlementSourceFromWire,
  entitlementToString,
  GROCERY_STORE_LABELS,
  groceryStorePreferenceFromWire,
  OfferChecks,
  PLUS_PRODUCT_ID,
  plusOffer,
  PurchaseResults,
  signedInUserName,
  SyncStatuses,
  type AuthService,
} from '../../src/cloud/cloudContracts';
import { INT_MAX } from '../../src/kotlin/numbers';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { LocalDate } from '../../src/kotlin/time';
import { ACCOUNT_DELETION_CALLABLE, AccountDeletionMessages } from '../../src/misc/accountDeletion';

const auth = (user: ReturnType<typeof authUser> | null): AuthService => ({
  ...AuthServiceDefaults,
  signedInUser: new MutableStateFlow(user).asStateFlow(),
  googleSignInAvailable: false,
  signInWithGoogle: async () => AuthResults.cancelled,
  signInWithGoogleIdToken: async () => AuthResults.cancelled,
  signOut: async () => {},
});

describe('CloudContracts', () => {
  test('AuthService defaults: the user name snapshot and one shared null sign-in problem', async () => {
    expect(signedInUserName(auth(null))).toBeNull();
    expect(signedInUserName(auth(authUser('u', 'a@b.c', 'Ann', null)))).toBe('Ann');
    expect(signedInUserName(auth(authUser('u', 'a@b.c', null, null)))).toBe('a@b.c');
    expect(auth(null).lastSignInProblem.value).toBeNull();
    expect(auth(null).lastSignInProblem).toBe(auth(null).lastSignInProblem);
    expect(await auth(null).signInWithApple(null)).toEqual({ kind: 'NotConfigured', message: 'Sign in with Apple is being set up. Everything else works without an account.' });
    expect(await auth(null).signInWithEmailAndPassword('a', 'b')).toEqual({ kind: 'NotConfigured', message: "Reviewer sign-in isn't set up in this version of the app." });
  });

  test('AuthResult family', () => {
    expect(AuthResults.notConfigured()).toEqual({ kind: 'NotConfigured', message: AUTH_NOT_CONFIGURED_MESSAGE });
    expect(AUTH_NOT_CONFIGURED_MESSAGE).toBe('Google sign-in is being set up. Everything else works without an account.');
    expect(AuthResults.toString(AuthResults.success(authUser('u', null, null, null)))).toBe('Success(user=AuthUser(uid=u, email=null, displayName=null, photoUrl=null))');
    expect(AuthResults.toString(AuthResults.cancelled)).toBe('Cancelled');
    expect(AuthResults.error('x')).not.toEqual(AuthResults.notConfigured('x'));
  });

  test('SyncStatus family', () => {
    expect(SyncStatuses.equals(SyncStatuses.pending(3), SyncStatuses.pending(3))).toBe(true);
    expect(SyncStatuses.toString(SyncStatuses.pending(3))).toBe('Pending(count=3)');
    expect(SyncStatuses.toString(SyncStatuses.error('x'))).toBe('Error(message=x)');
    expect(SyncStatuses.equals(SyncStatuses.idle, SyncStatuses.syncing)).toBe(false);
  });

  test('AiQuota.remaining and remainingToday', () => {
    expect(AiQuotas.remaining(aiQuota(3, 10, null, false))).toBe(7);
    expect(AiQuotas.remaining(aiQuota(12, 10, null, false))).toBe(0);
    expect(AiQuotas.remainingToday(aiQuota(3, 10, null, false))).toBeNull();
    expect(AiQuotas.remainingToday(aiQuota(3, 10, null, false, { usedToday: 2 }))).toBeNull();
    expect(AiQuotas.remainingToday(aiQuota(3, 10, null, false, { usedToday: 2, dailyLimit: 5 }))).toBe(3);
    expect(AiQuotas.remainingToday(aiQuota(3, 10, null, false, { usedToday: 9, dailyLimit: 5 }))).toBe(0);
    // Kotlin Int arithmetic wraps: Int.MAX_VALUE - (-1) is Int.MIN_VALUE, coerced to 0.
    expect(AiQuotas.remaining(aiQuota(-1, INT_MAX, null, false))).toBe(0);
  });

  test('AiQuota and AiResult values', () => {
    const q = aiQuota(1, 20, LocalDate.of(2026, 12, 1), true, { plusSource: 'FAMILY' });
    expect(AiQuotas.equals(q, aiQuota(1, 20, LocalDate.of(2026, 12, 1), true, { plusSource: 'FAMILY' }))).toBe(true);
    expect(AiQuotas.toString(q)).toBe('AiQuota(used=1, limit=20, resetsOn=2026-12-01, plus=true, plusSource=FAMILY, usedToday=null, dailyLimit=null)');
    expect(AiQuotas.toString({ ...q, balance: 4 })).toContain(', balance=4)');
    expect(AiQuotas.family(q)).toBe(true);
    expect(AiQuotas.ledger(q)).toBe(false);
    expect(AiResults.toString(AiResults.ok('{}', null))).toBe('Ok(text={}, remaining=null)');
    expect(AiResults.ok('{}', null)).toMatchObject({ counted: true, givenBack: 0 });
    expect(AiResults.toString(AiResults.limitReached('wait', LocalDate.of(2026, 12, 1)))).toBe('LimitReached(message=wait, resetsOn=2026-12-01)');
    expect([...AI_KINDS]).toEqual([
      'CLEAN_UP', 'SIMPLIFY', 'SUGGEST_TAGS', 'SUBSTITUTE', 'FILL_WEEK', 'MEAL_TRAIN_IDEAS', 'ASK', 'ORGANIZE', 'TIDY',
      'SCAN', 'LEARN_FORMAT', 'ADAPT', 'ADAPT_SAVE', 'TIDY_BATCH', 'STANDARDIZE', 'FILE_COLLECTIONS', 'COMPARE', 'LABEL',
    ]);
    expect(aiKindFromWire('MEAL_TRAIN_IDEAS')).toBe('MEAL_TRAIN_IDEAS');
    expect(aiKindFromWire('meal')).toBeNull();
  });

  test('Entitlement', () => {
    expect(entitlementActive(ENTITLEMENT_NONE)).toBe(false);
    expect(ENTITLEMENT_NONE).toEqual(entitlement());
    expect(entitlementActive(entitlement('PLAY', 5))).toBe(true);
    expect(entitlementToString(ENTITLEMENT_NONE)).toBe('Entitlement(source=NONE, expiresAt=null)');
    expect(entitlementSourceFromWire('FAMILY')).toBe('FAMILY');
    expect(entitlementSourceFromWire('family')).toBeNull();
  });

  test('BillingGateway.checkOffer default: an offer is on sale, none is not on sale', async () => {
    const offer = plusOffer(PLUS_PRODUCT_ID, '$2.99', 'P1M');
    expect(await checkOfferDefault({ plusOffer: async () => offer })).toEqual({ kind: 'OnSale', offer });
    expect(await checkOfferDefault({ plusOffer: async () => null })).toEqual({ kind: 'NotOnSale' });
    expect(PLUS_PRODUCT_ID).toBe('coquina_plus');
    expect(OfferChecks.toString({ kind: 'OnSale', offer })).toBe('OnSale(offer=PlusOffer(productId=coquina_plus, priceText=$2.99, billingPeriod=P1M))');
    expect(PurchaseResults.toString({ kind: 'AlreadyOwned' })).toBe('AlreadyOwned');
  });

  test('GroceryStorePreference', () => {
    expect(Object.values(GROCERY_STORE_LABELS)).toEqual(['Kroger', 'Meijer', 'Instacart']);
    expect(groceryStorePreferenceFromWire('MEIJER')).toBe('MEIJER');
    expect(groceryStorePreferenceFromWire('meijer')).toBeNull();
  });

  test('AccountDeletion constants', () => {
    expect(ACCOUNT_DELETION_CALLABLE).toBe('deleteAccount');
    for (const m of [AccountDeletionMessages.OFFLINE, AccountDeletionMessages.SIGN_IN_AGAIN, AccountDeletionMessages.FAILED, AccountDeletionMessages.NOT_VERIFIED]) {
      expect(m.startsWith('Your account was NOT deleted')).toBe(true);
    }
    expect(AccountDeletionMessages.OFFLINE).toContain('no internet connection');
    expect(AccountDeletionMessages.NOT_READY).toContain('todd@bluegrass.digital');
  });
});

describe('AdvancedFeature', () => {
  test('parse, encode and the kind each feature gates', () => {
    expect(ADVANCED_FEATURES.map((f) => f.name)).toEqual(['cleanUp', 'organize', 'simplify', 'adapt', 'snap', 'voice', 'compare']);
    expect([...AdvancedFeatures.parse(' snap,cleanUp,fromTheFuture,')]).toEqual(['snap', 'cleanUp']);
    expect(AdvancedFeatures.encode(new Set(['snap', 'cleanUp']))).toBe('cleanUp,snap');
    expect(AdvancedFeatures.parse('')).toEqual(new Set());
    expect(AdvancedFeatures.of('TIDY_BATCH')).toBe('cleanUp');
    expect(AdvancedFeatures.of('SCAN')).toBe('snap');
    expect(AdvancedFeatures.of('ASK')).toBeNull();
  });
});

describe('StateFlow', () => {
  test('emits the current value at once, then only real changes; close stops it', () => {
    const f = new MutableStateFlow(1);
    const seen: number[] = [];
    const sub = f.subscribe((v) => seen.push(v));
    f.value = 1;
    f.value = 2;
    f.update((v) => v + 1);
    expect(f.compareAndSet(9, 0)).toBe(false);
    expect(f.compareAndSet(3, 4)).toBe(true);
    sub.close();
    f.value = 5;
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(f.asStateFlow().value).toBe(5);
  });

  test('a custom equality keeps equal values quiet', () => {
    const f = new MutableStateFlow({ n: 1 }, (a, b) => a.n === b.n);
    const seen: number[] = [];
    f.asStateFlow().subscribe((v) => seen.push(v.n));
    f.value = { n: 1 };
    f.value = { n: 2 };
    expect(seen).toEqual([1, 2]);
  });
});
