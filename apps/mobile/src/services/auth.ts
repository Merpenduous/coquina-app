// The sign-in seams over the native SDKs: React Native Firebase Auth (the same native Firebase SDK the Flutter and
// Kotlin apps used, so a person signed in there is still signed in here) and Google Sign-In (Credential Manager on
// Android) for the id token. The logic is the core's FirebaseAuthService.
import {
  FirebaseAuthService,
  toAuthUser,
  type AppleRevokeOutcome,
  type AppleRevoker,
  type AuthBackend,
  type GoogleSheet,
  type GoogleSheetResult,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import {
  AppleAuthProvider,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  revokeToken,
  signInWithCredential,
  signInWithEmailAndPassword,
  signOut,
} from '@react-native-firebase/auth';
import { GoogleSignin, isErrorWithCode, statusCodes } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import Constants from 'expo-constants';
import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes } from 'expo-crypto';
import { Platform } from 'react-native';

const webClientId = (): string => {
  const v = (Constants.expoConfig?.extra as { webClientId?: unknown } | undefined)?.webClientId;
  return typeof v === 'string' ? v : '';
};

function firebaseBackend(): AuthBackend | null {
  let auth: ReturnType<typeof getAuth>;
  try {
    auth = getAuth(getApp());
  } catch {
    return null; // no Firebase in this build
  }
  return {
    currentUser: () => toAuthUser(auth.currentUser),
    onUserChanged: (cb) => onAuthStateChanged(auth, (u) => cb(toAuthUser(u))),
    signInWithGoogleIdToken: async (idToken) => toAuthUser((await signInWithCredential(auth, GoogleAuthProvider.credential(idToken))).user),
    signInWithEmailAndPassword: async (email, password) => toAuthUser((await signInWithEmailAndPassword(auth, email, password)).user),
    // Phase 7 (iPhone): Sign in with Apple straight into Firebase (Flutter signInWithProvider(AppleAuthProvider)). The
    // nonce Apple signs is the SHA-256 of one only this phone knows, which Firebase checks.
    ...(Platform.OS === 'ios' ? { signInWithApple: () => appleSignIn(auth) } : {}),
    signOut: () => signOut(auth),
  };
}

async function appleSignIn(auth: ReturnType<typeof getAuth>) {
  const raw = Array.from(getRandomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
  const nonce = await digestStringAsync(CryptoDigestAlgorithm.SHA256, raw);
  let token: string | null;
  try {
    const c = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      nonce,
    });
    token = c.identityToken;
  } catch (e) {
    // The core's codes: a closed sheet is "canceled", anything else from the sheet "failed".
    const code = (e as { code?: unknown }).code;
    throw Object.assign(new Error('apple'), { code: code === 'ERR_REQUEST_CANCELED' ? 'canceled' : 'failed' });
  }
  if (token === null) throw Object.assign(new Error('apple'), { code: 'invalid-response' });
  return toAuthUser((await signInWithCredential(auth, AppleAuthProvider.credential(token, raw))).user);
}

/** The last revoke failure's code, for Sign-in details (never shown raw). */
export let lastAppleRevokeProblem: string | null = null;

/**
 * Apple TN3194 / App Store 5.1.1(v) (Flutter services/auth/apple_revoke.dart): before an Apple account is deleted the
 * person confirms with Apple once more, which hands back a fresh authorization code, and Firebase Auth revokes
 * Coquina's Apple tokens with it. Firebase can only do that once the Apple provider in the Firebase console has the
 * Services ID, Team ID, Key ID and private key (Todd's setup step); until then the revoke fails and the deletion still
 * goes ahead. Deviation: Flutter re-authenticates through Firebase's own Apple sheet; here the sheet is
 * expo-apple-authentication's and its credential re-authenticates the Firebase user, which is the same check.
 */
export function appleRevoker(): AppleRevoker {
  return {
    async revokeIfApple(): Promise<AppleRevokeOutcome> {
      if (Platform.OS !== 'ios') return 'NOT_APPLE';
      let auth: ReturnType<typeof getAuth>;
      try {
        auth = getAuth(getApp());
      } catch {
        return 'NOT_APPLE';
      }
      const user = auth.currentUser;
      if (user === null || !user.providerData.some((p) => p.providerId === 'apple.com')) return 'NOT_APPLE';
      const raw = Array.from(getRandomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
      let code: string | null;
      let token: string | null;
      try {
        const c = await AppleAuthentication.signInAsync({ requestedScopes: [], nonce: await digestStringAsync(CryptoDigestAlgorithm.SHA256, raw) });
        code = c.authorizationCode;
        token = c.identityToken;
      } catch (e) {
        if ((e as { code?: unknown }).code === 'ERR_REQUEST_CANCELED') return 'CANCELLED';
        lastAppleRevokeProblem = 'apple-sheet-failed';
        return 'FAILED';
      }
      if (code === null || code === '' || token === null) {
        lastAppleRevokeProblem = 'no-authorization-code';
        return 'FAILED';
      }
      try {
        await reauthenticateWithCredential(user, AppleAuthProvider.credential(token, raw));
        await revokeToken(auth, code);
        return 'REVOKED';
      } catch (e) {
        const c = (e as { code?: unknown }).code;
        lastAppleRevokeProblem = typeof c === 'string' ? c : 'unknown';
        return 'FAILED';
      }
    },
  };
}

function googleSheet(clientId: string): GoogleSheet {
  GoogleSignin.configure({ webClientId: clientId });
  return {
    async signIn(): Promise<GoogleSheetResult> {
      try {
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
        const r = await GoogleSignin.signIn();
        if (r.type === 'cancelled') return { kind: 'cancelled' };
        const token = r.data.idToken;
        return token === null ? { kind: 'failed', failure: 'unknown', code: 'no id token' } : { kind: 'ok', idToken: token };
      } catch (e) {
        if (isErrorWithCode(e)) {
          if (e.code === statusCodes.SIGN_IN_CANCELLED) return { kind: 'cancelled' };
          if (e.code === statusCodes.IN_PROGRESS) return { kind: 'failed', failure: 'interrupted', code: String(e.code) };
          if (e.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) return { kind: 'failed', failure: 'unsupported', code: String(e.code) };
          return { kind: 'failed', failure: 'unknown', code: String(e.code) };
        }
        return { kind: 'failed', failure: 'unknown', code: 'unknown' };
      }
    },
    async clear() {
      await GoogleSignin.signOut();
    },
  };
}

let service: FirebaseAuthService | null = null;

/** The app's one auth service. Signed out and "being set up" when the build has no Firebase or no web client. */
export function authService(): FirebaseAuthService {
  if (service !== null) return service;
  const backend = firebaseBackend();
  const clientId = webClientId();
  service = new FirebaseAuthService(backend, backend !== null && clientId !== '' ? googleSheet(clientId) : null, { apple: Platform.OS === 'ios' });
  return service;
}
