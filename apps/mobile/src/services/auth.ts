// The sign-in seams over the native SDKs: React Native Firebase Auth (the same native Firebase SDK the Flutter and
// Kotlin apps used, so a person signed in there is still signed in here) and Google Sign-In (Credential Manager on
// Android) for the id token. The logic is the core's FirebaseAuthService.
import { FirebaseAuthService, toAuthUser, type AuthBackend, type GoogleSheet, type GoogleSheetResult } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import {
  AppleAuthProvider,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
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
