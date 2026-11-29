// Port of coquina_flutter lib/services/auth/firebase_auth_service.dart, auth_messages.dart and the code tables of
// firebase_auth_backend.dart (Kotlin FirebaseAuthService.kt, AuthMessages.kt): Google sign-in = the Google account
// sheet (an id token) -> Firebase Auth; Sign in with Apple on iPhones; Reviewer sign-in (email + password). The logic is
// here; the native pieces sit behind small seams the app fills (React Native Firebase, Google Sign-In), so this runs
// in tests on the PC.
//
// Optional by design: with no Firebase or no Google client the service stays signed out, googleSignInAvailable is
// false and sign-in answers NotConfigured. Nothing here throws to the UI, and no token, email or password is ever kept
// in a problem line.
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import {
  APPLE_NOT_CONFIGURED_MESSAGE,
  AuthResults,
  authUser,
  authUserEquals,
  EmailSignInMessages,
  type AuthResult,
  type AuthService,
  type AuthUser,
  type UiHost,
} from './cloudContracts';

export const AuthMessages = {
  OFFLINE: "You're offline. Connect to the internet to sign in. Everything else keeps working.",
  NO_ACCOUNT:
    "Google couldn't offer an account for Coquina. If this phone has a Google account, this version of the app may " +
    'not be fully set up with Google yet. Try again in a few minutes, or update the app.',
  INTERRUPTED: 'Sign-in was interrupted. Please try again.',
  UNSUPPORTED: "This phone can't show Google sign-in. Updating Google Play services usually fixes it.",
  GENERIC: "Sign-in didn't work this time. Please try again in a moment.",
  REJECTED: "Google didn't accept that sign-in. Please try again.",
  DISABLED: "That account can't sign in to Coquina right now.",
  COLLISION: 'That email is already linked to a different sign-in method.',
  TOO_MANY: 'Too many tries. Wait a minute, then try again.',
  WRONG_TYPE: 'Please pick a Google account.',
  NO_ACTIVITY: 'Sign-in needs the app on screen. Please try again.',
  APPLE_SHEET_FAILED: "Apple couldn't finish signing you in. Please try again in a moment.",
  APPLE_REJECTED: "Apple didn't accept that sign-in. Please try again.",
} as const;

/** A Firebase Auth failure, by the Android SDK's exception class for each code. */
export type AuthFailureKind = 'network' | 'tooManyRequests' | 'invalidUser' | 'collision' | 'invalidCredentials' | 'other';

/** `auth/network-request-failed` (React Native Firebase) or `network-request-failed` (FlutterFire): the bare code. */
const bare = (code: string): string => code.replace(/^auth\//, '');

export function authFailureKindOf(code: string): AuthFailureKind {
  switch (bare(code)) {
    case 'network-request-failed':
      return 'network';
    case 'too-many-requests':
      return 'tooManyRequests';
    case 'user-disabled':
    case 'user-not-found':
    case 'user-token-expired':
    case 'invalid-user-token':
      return 'invalidUser';
    case 'account-exists-with-different-credential':
    case 'credential-already-in-use':
    case 'email-already-in-use':
      return 'collision';
    case 'invalid-credential':
    case 'invalid-email':
    case 'wrong-password':
    case 'invalid-verification-code':
    case 'invalid-verification-id':
    case 'invalid-custom-token':
    case 'custom-token-mismatch':
      return 'invalidCredentials';
    default:
      return 'other';
  }
}

/** Firebase Auth (exchanging the Google id token). */
export function forFirebaseCode(code: string | null): AuthResult {
  const kind = code === null ? 'other' : authFailureKindOf(code);
  const message = { network: AuthMessages.OFFLINE, tooManyRequests: AuthMessages.TOO_MANY, invalidUser: AuthMessages.DISABLED, collision: AuthMessages.COLLISION, invalidCredentials: AuthMessages.REJECTED, other: AuthMessages.GENERIC }[kind];
  return AuthResults.error(message);
}

/** Todd's change (1.0.23): Reviewer sign-in's codes. With email enumeration protection a wrong password and an unknown
 * email both come back as invalid-credential. */
export function forEmailCode(code: string | null): AuthResult {
  switch (code === null ? '' : bare(code)) {
    case 'wrong-password':
    case 'user-not-found':
    case 'invalid-credential':
    case 'INVALID_LOGIN_CREDENTIALS':
      return AuthResults.error(EmailSignInMessages.NO_MATCH);
    case 'invalid-email':
      return AuthResults.error(EmailSignInMessages.BAD_EMAIL);
    case 'too-many-requests':
      return AuthResults.error(EmailSignInMessages.TOO_MANY_TRIES);
    case 'network-request-failed':
      return AuthResults.error(EmailSignInMessages.OFFLINE);
    case 'user-disabled':
      return AuthResults.error(EmailSignInMessages.DISABLED);
    default:
      return AuthResults.error(EmailSignInMessages.GENERIC);
  }
}

/** The short code a failure leaves in lastSignInProblem: letters, digits and a few separators, at most 60 chars. */
export function shortCode(code: string | null | undefined): string {
  const s = (code ?? 'unknown').replace(/[^A-Za-z0-9_./:-]+/g, ' ').trim();
  return (s === '' ? 'unknown' : s).substring(0, 60);
}

/** A Firebase user as the native SDK hands it over (React Native Firebase's User). */
export interface FirebaseUserLike {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly photoURL: string | null;
  readonly providerData: readonly { readonly providerId: string; readonly email?: string | null; readonly displayName?: string | null; readonly photoURL?: string | null }[];
}

/** Kotlin `FirebaseUser.toAuthUser()`: the google.com (else apple.com) provider fills gaps in an empty profile. */
export function toAuthUser(u: FirebaseUserLike | null): AuthUser | null {
  if (u === null) return null;
  const p = u.providerData.find((x) => x.providerId === 'google.com') ?? u.providerData.find((x) => x.providerId === 'apple.com') ?? null;
  const nonBlank = (s: string | null | undefined): string | null => (s === null || s === undefined || s.trim() === '' ? null : s);
  return authUser(u.uid, u.email ?? p?.email ?? null, nonBlank(u.displayName) ?? nonBlank(p?.displayName), u.photoURL ?? p?.photoURL ?? null);
}

/** Firebase Auth, as the service needs it. A failure throws something with a `code` (React Native Firebase's). */
export interface AuthBackend {
  currentUser(): AuthUser | null;
  /** Every later change (Kotlin AuthStateListener). Returns the unsubscribe. */
  onUserChanged(cb: (u: AuthUser | null) => void): () => void;
  signInWithGoogleIdToken(idToken: string): Promise<AuthUser | null>;
  signInWithEmailAndPassword(email: string, password: string): Promise<AuthUser | null>;
  /** iPhone only: the native Apple flow straight into Firebase. */
  signInWithApple?(): Promise<AuthUser | null>;
  signOut(): Promise<void>;
}

/** The Google account sheet's answer. */
export type GoogleSheetResult =
  | { readonly kind: 'ok'; readonly idToken: string }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly failure: 'noCredential' | 'interrupted' | 'unsupported' | 'unknown'; readonly code: string };

export interface GoogleSheet {
  signIn(o: { signedInBefore: boolean }): Promise<GoogleSheetResult>;
  /** Forget the remembered account, so the next sign-in shows the chooser again. */
  clear(): Promise<void>;
}

/** `coquina_auth` preferences (Kotlin's shared_prefs/coquina_auth.xml): signed in before, and the last problem. */
export interface AuthPrefs {
  read(): { signedInBefore: boolean; lastSignInProblem: string | null };
  write(p: { signedInBefore: boolean; lastSignInProblem: string | null }): void;
}

export const memoryAuthPrefs = (): AuthPrefs => {
  let v = { signedInBefore: false, lastSignInProblem: null as string | null };
  return { read: () => v, write: (p) => void (v = { ...p }) };
};

const APPLE_CANCEL = new Set(['canceled', 'web-context-canceled', 'auth/canceled', 'auth/web-context-canceled']);
const APPLE_NOT_ENABLED = new Set(['operation-not-allowed', 'auth/operation-not-allowed']);
const APPLE_SHEET = new Set(['failed', 'invalid-response', 'not-handled', 'unknown', 'auth/failed', 'auth/invalid-response', 'auth/not-handled', 'auth/unknown']);

const codeOf = (e: unknown): string | null =>
  typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null;

export class FirebaseAuthService implements AuthService {
  private readonly user = new MutableStateFlow<AuthUser | null>(null, authUserEquals);
  private readonly problem = new MutableStateFlow<string | null>(null);
  readonly signedInUser: StateFlow<AuthUser | null> = this.user.asStateFlow();
  readonly lastSignInProblem: StateFlow<string | null> = this.problem.asStateFlow();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly backend: AuthBackend | null,
    private readonly google: GoogleSheet | null,
    private readonly o: { prefs?: AuthPrefs; isOnline?: () => Promise<boolean>; apple?: boolean } = {},
  ) {
    const prefs = o.prefs ?? memoryAuthPrefs();
    this.prefs = prefs;
    try {
      this.problem.value = prefs.read().lastSignInProblem;
    } catch {
      // Kotlin runCatching.
    }
    if (backend !== null) {
      try {
        this.user.value = backend.currentUser();
        this.unsubscribe = backend.onUserChanged((u) => (this.user.value = u));
      } catch {
        // "Auth state unavailable".
      }
    }
  }

  private readonly prefs: AuthPrefs;

  get googleSignInAvailable(): boolean {
    return this.backend !== null && this.google !== null;
  }

  get appleSignInAvailable(): boolean {
    return this.backend !== null && (this.o.apple ?? false) && this.backend.signInWithApple !== undefined;
  }

  dispose(): void {
    this.unsubscribe?.();
  }

  private online(): Promise<boolean> {
    return this.o.isOnline?.() ?? Promise.resolve(true);
  }

  /** Keeps the last failure (memory + prefs, so it survives a restart) for the muted line under the button. */
  private recordProblem(text: string | null): void {
    this.problem.value = text;
    try {
      this.prefs.write({ signedInBefore: this.prefs.read().signedInBefore, lastSignInProblem: text });
    } catch {
      // Kotlin runCatching.
    }
  }

  async signInWithGoogle(_host: UiHost): Promise<AuthResult> {
    if (!this.googleSignInAvailable) return AuthResults.notConfigured();
    if (!(await this.online())) return AuthResults.error(AuthMessages.OFFLINE);
    let sheet: GoogleSheetResult;
    try {
      sheet = await this.google!.signIn({ signedInBefore: this.prefs.read().signedInBefore });
    } catch (e) {
      sheet = { kind: 'failed', failure: 'unknown', code: codeOf(e) ?? 'unknown' };
    }
    if (sheet.kind === 'cancelled') return AuthResults.cancelled;
    if (sheet.kind === 'failed') {
      this.recordProblem(`Google: ${shortCode(sheet.code)}`);
      return AuthResults.error(
        { noCredential: AuthMessages.NO_ACCOUNT, interrupted: AuthMessages.INTERRUPTED, unsupported: AuthMessages.UNSUPPORTED, unknown: AuthMessages.GENERIC }[sheet.failure],
      );
    }
    return this.firebaseSignIn(sheet.idToken);
  }

  signInWithGoogleIdToken(idToken: string): Promise<AuthResult> {
    return this.firebaseSignIn(idToken);
  }

  private async firebaseSignIn(idToken: string): Promise<AuthResult> {
    const fb = this.backend;
    if (fb === null) return AuthResults.notConfigured();
    try {
      const signedIn = await fb.signInWithGoogleIdToken(idToken);
      if (signedIn === null) return AuthResults.error(AuthMessages.GENERIC);
      try {
        this.prefs.write({ signedInBefore: true, lastSignInProblem: this.prefs.read().lastSignInProblem });
      } catch {
        // never throws to the caller
      }
      this.user.value = signedIn;
      this.recordProblem(null);
      return AuthResults.success(signedIn);
    } catch (e) {
      this.recordProblem(`Firebase: ${shortCode(codeOf(e))}`);
      return forFirebaseCode(codeOf(e));
    }
  }

  /** Phase 7 (iPhone): a closed sheet says nothing; a provider not enabled yet says "being set up". */
  async signInWithApple(_host: UiHost): Promise<AuthResult> {
    const fb = this.backend;
    if (!this.appleSignInAvailable || fb === null) return AuthResults.notConfigured(APPLE_NOT_CONFIGURED_MESSAGE);
    if (!(await this.online())) return AuthResults.error(AuthMessages.OFFLINE);
    try {
      const signedIn = await fb.signInWithApple!();
      if (signedIn === null) return AuthResults.error(AuthMessages.GENERIC);
      this.user.value = signedIn;
      this.recordProblem(null);
      return AuthResults.success(signedIn);
    } catch (e) {
      const code = codeOf(e) ?? 'unknown';
      let result: AuthResult;
      if (APPLE_CANCEL.has(code)) result = AuthResults.cancelled;
      else if (APPLE_NOT_ENABLED.has(code)) result = AuthResults.notConfigured(APPLE_NOT_CONFIGURED_MESSAGE);
      else if (APPLE_SHEET.has(code)) result = AuthResults.error(AuthMessages.APPLE_SHEET_FAILED);
      else if (authFailureKindOf(code) === 'invalidCredentials') result = AuthResults.error(AuthMessages.APPLE_REJECTED);
      else result = forFirebaseCode(code);
      if (result.kind !== 'Cancelled') this.recordProblem(`Apple: ${shortCode(code)}`);
      return result;
    }
  }

  /** Todd's change (1.0.23): Reviewer sign-in. Never kept in lastSignInProblem, and nothing logs the email or password. */
  async signInWithEmailAndPassword(email: string, password: string): Promise<AuthResult> {
    const fb = this.backend;
    if (fb === null) return AuthResults.notConfigured(EmailSignInMessages.NOT_SET_UP);
    const address = email.trim();
    if (address === '' || !address.includes('@')) return AuthResults.error(EmailSignInMessages.BAD_EMAIL);
    if (password === '') return AuthResults.error(EmailSignInMessages.NO_MATCH);
    try {
      if (!(await this.online())) return AuthResults.error(EmailSignInMessages.OFFLINE);
      const signedIn = await fb.signInWithEmailAndPassword(address, password);
      if (signedIn === null) return AuthResults.error(EmailSignInMessages.GENERIC);
      this.user.value = signedIn;
      return AuthResults.success(signedIn);
    } catch (e) {
      return forEmailCode(codeOf(e));
    }
  }

  async signOut(): Promise<void> {
    try {
      await this.backend?.signOut();
    } catch {
      // Kotlin runCatching.
    }
    this.user.value = null;
    // Forget the remembered account so the next sign-in shows the chooser again. Bounded to 3 s.
    try {
      await Promise.race([this.google?.clear() ?? Promise.resolve(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    } catch {
      // logged in Kotlin only
    }
  }
}
