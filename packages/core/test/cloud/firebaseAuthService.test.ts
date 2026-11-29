// The sign-in logic over fake seams (the cases of coquina_flutter test/services/auth/firebase_auth_service_test.dart
// that do not depend on Credential Manager's own request steps): availability, the Google sheet's outcomes, Firebase
// failures in plain English, the problem line, Reviewer sign-in, Apple, sign-out.
import { expect, test } from 'vitest';
import { AuthResults, authUser, EmailSignInMessages, type AuthUser } from '../../src/cloud/cloudContracts';
import {
  AuthMessages,
  authFailureKindOf,
  FirebaseAuthService,
  forEmailCode,
  memoryAuthPrefs,
  toAuthUser,
  type AuthBackend,
  type GoogleSheet,
  type GoogleSheetResult,
} from '../../src/cloud/firebaseAuthService';

const ada = authUser('u1', 'ada@example.com', 'Ada', null);
const fail = (code: string): Error => Object.assign(new Error('x'), { code });

function backend(o: { current?: AuthUser | null; google?: () => Promise<AuthUser | null>; email?: () => Promise<AuthUser | null>; apple?: () => Promise<AuthUser | null> } = {}) {
  let listener: ((u: AuthUser | null) => void) | null = null;
  const b: AuthBackend & { emit(u: AuthUser | null): void; signedOut: number } = {
    signedOut: 0,
    currentUser: () => o.current ?? null,
    onUserChanged(cb) {
      listener = cb;
      return () => (listener = null);
    },
    signInWithGoogleIdToken: o.google ?? (async () => ada),
    signInWithEmailAndPassword: o.email ?? (async () => ada),
    ...(o.apple ? { signInWithApple: o.apple } : {}),
    async signOut() {
      b.signedOut++;
    },
    emit: (u) => listener?.(u),
  };
  return b;
}

const sheet = (r: GoogleSheetResult): GoogleSheet & { cleared: number; asked: boolean[] } => {
  const s = {
    cleared: 0,
    asked: [] as boolean[],
    async signIn(o: { signedInBefore: boolean }) {
      s.asked.push(o.signedInBefore);
      return r;
    },
    async clear() {
      s.cleared++;
    },
  };
  return s;
};

test('without Firebase or Google, sign-in is not configured and nothing throws', async () => {
  const s = new FirebaseAuthService(null, null);
  expect(s.googleSignInAvailable).toBe(false);
  expect(await s.signInWithGoogle(null)).toEqual(AuthResults.notConfigured());
  expect(await s.signInWithEmailAndPassword('a@b', 'p')).toEqual(AuthResults.notConfigured(EmailSignInMessages.NOT_SET_UP));
  expect((await s.signInWithApple(null)).kind).toBe('NotConfigured');
  await s.signOut();
});

test('the persisted session is read at start and later changes follow', () => {
  const b = backend({ current: ada });
  const s = new FirebaseAuthService(b, null);
  expect(s.signedInUser.value).toEqual(ada);
  b.emit(null);
  expect(s.signedInUser.value).toBeNull();
});

test('a Google sign-in remembers "signed in before" and clears the problem line', async () => {
  const prefs = memoryAuthPrefs();
  prefs.write({ signedInBefore: false, lastSignInProblem: 'Google: old' });
  const g = sheet({ kind: 'ok', idToken: 'tok' });
  const s = new FirebaseAuthService(backend(), g, { prefs });
  expect(s.lastSignInProblem.value).toBe('Google: old');
  expect(await s.signInWithGoogle(null)).toEqual(AuthResults.success(ada));
  expect(s.signedInUser.value).toEqual(ada);
  expect(s.lastSignInProblem.value).toBeNull();
  expect(prefs.read()).toEqual({ signedInBefore: true, lastSignInProblem: null });
  await s.signInWithGoogle(null);
  expect(g.asked).toEqual([false, true]);
});

test('the sheet: a cancel says nothing; a failure is plain English with a short code kept', async () => {
  expect(await new FirebaseAuthService(backend(), sheet({ kind: 'cancelled' })).signInWithGoogle(null)).toEqual(AuthResults.cancelled);
  const s = new FirebaseAuthService(backend(), sheet({ kind: 'failed', failure: 'noCredential', code: 'NoCredentialException (16: no account)' }));
  expect(await s.signInWithGoogle(null)).toEqual(AuthResults.error(AuthMessages.NO_ACCOUNT));
  expect(s.lastSignInProblem.value).toBe('Google: NoCredentialException 16: no account');
  expect(await new FirebaseAuthService(backend(), sheet({ kind: 'failed', failure: 'unsupported', code: 'x' })).signInWithGoogle(null)).toEqual(AuthResults.error(AuthMessages.UNSUPPORTED));
});

test('offline, and Firebase refusing the token', async () => {
  const off = new FirebaseAuthService(backend(), sheet({ kind: 'ok', idToken: 't' }), { isOnline: async () => false });
  expect(await off.signInWithGoogle(null)).toEqual(AuthResults.error(AuthMessages.OFFLINE));
  const cases: [string, string][] = [
    ['auth/network-request-failed', AuthMessages.OFFLINE],
    ['auth/too-many-requests', AuthMessages.TOO_MANY],
    ['auth/user-disabled', AuthMessages.DISABLED],
    ['auth/account-exists-with-different-credential', AuthMessages.COLLISION],
    ['auth/invalid-credential', AuthMessages.REJECTED],
    ['auth/internal-error', AuthMessages.GENERIC],
  ];
  for (const [code, message] of cases) {
    const s = new FirebaseAuthService(backend({ google: async () => Promise.reject(fail(code)) }), sheet({ kind: 'ok', idToken: 't' }));
    expect(await s.signInWithGoogle(null), code).toEqual(AuthResults.error(message));
    expect(s.lastSignInProblem.value).toBe(`Firebase: ${code}`);
    expect(s.signedInUser.value).toBeNull();
  }
  expect(authFailureKindOf('network-request-failed')).toBe('network'); // FlutterFire's bare codes too
});

test('Reviewer sign-in checks the form first, then maps every Firebase code to its fixed message', async () => {
  const s = new FirebaseAuthService(backend(), null);
  expect(await s.signInWithEmailAndPassword('nope', 'p')).toEqual(AuthResults.error(EmailSignInMessages.BAD_EMAIL));
  expect(await s.signInWithEmailAndPassword('a@b.c', '')).toEqual(AuthResults.error(EmailSignInMessages.NO_MATCH));
  expect(await s.signInWithEmailAndPassword('  a@b.c ', 'p')).toEqual(AuthResults.success(ada));
  const bad = new FirebaseAuthService(backend({ email: async () => Promise.reject(fail('auth/invalid-credential')) }), null);
  expect(await bad.signInWithEmailAndPassword('a@b.c', 'p')).toEqual(AuthResults.error(EmailSignInMessages.NO_MATCH));
  expect(bad.lastSignInProblem.value).toBeNull(); // never about the reviewer form
  expect(forEmailCode('auth/user-disabled')).toEqual(AuthResults.error(EmailSignInMessages.DISABLED));
  expect(forEmailCode(null)).toEqual(AuthResults.error(EmailSignInMessages.GENERIC));
});

test('Apple: only where offered; a closed sheet says nothing; a provider not enabled is "being set up"', async () => {
  expect(new FirebaseAuthService(backend({ apple: async () => ada }), null).appleSignInAvailable).toBe(false);
  const ok = new FirebaseAuthService(backend({ apple: async () => ada }), null, { apple: true });
  expect(await ok.signInWithApple(null)).toEqual(AuthResults.success(ada));
  const closed = new FirebaseAuthService(backend({ apple: async () => Promise.reject(fail('auth/canceled')) }), null, { apple: true });
  expect(await closed.signInWithApple(null)).toEqual(AuthResults.cancelled);
  expect(closed.lastSignInProblem.value).toBeNull();
  const off = new FirebaseAuthService(backend({ apple: async () => Promise.reject(fail('operation-not-allowed')) }), null, { apple: true });
  expect((await off.signInWithApple(null)).kind).toBe('NotConfigured');
  expect(off.lastSignInProblem.value).toBe('Apple: operation-not-allowed');
});

test('sign-out signs out of Firebase and forgets the remembered Google account', async () => {
  const b = backend({ current: ada });
  const g = sheet({ kind: 'cancelled' });
  const s = new FirebaseAuthService(b, g);
  await s.signOut();
  expect(s.signedInUser.value).toBeNull();
  expect(b.signedOut).toBe(1);
  expect(g.cleared).toBe(1);
});

test('toAuthUser fills an empty profile from the Google (else Apple) provider', () => {
  expect(toAuthUser(null)).toBeNull();
  expect(
    toAuthUser({ uid: 'u', email: null, displayName: ' ', photoURL: null, providerData: [{ providerId: 'apple.com', email: 'x@privaterelay.appleid.com', displayName: 'Apple Name' }, { providerId: 'google.com', email: 'g@x', displayName: 'G', photoURL: 'p' }] }),
  ).toEqual(authUser('u', 'g@x', 'G', 'p'));
  expect(toAuthUser({ uid: 'u', email: null, displayName: null, photoURL: null, providerData: [{ providerId: 'apple.com', displayName: 'Apple Name' }] })).toEqual(authUser('u', null, 'Apple Name', null));
});
