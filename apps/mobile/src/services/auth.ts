// The sign-in seams over the native SDKs: React Native Firebase Auth (the same native Firebase SDK the Flutter and
// Kotlin apps used, so a person signed in there is still signed in here) and Google Sign-In (Credential Manager on
// Android) for the id token. The logic is the core's FirebaseAuthService.
import { FirebaseAuthService, toAuthUser, type AuthBackend, type GoogleSheet, type GoogleSheetResult } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithEmailAndPassword,
  signOut,
} from '@react-native-firebase/auth';
import { GoogleSignin, isErrorWithCode, statusCodes } from '@react-native-google-signin/google-signin';
import Constants from 'expo-constants';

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
    signOut: () => signOut(auth),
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
  service = new FirebaseAuthService(backend, backend !== null && clientId !== '' ? googleSheet(clientId) : null);
  return service;
}
