// Port of coquina_flutter lib/domain/account_deletion.dart (Kotlin AccountDeletion.kt) and its fake.
//
// The server half of "Settings > Delete account" (Google Play requires in-app account deletion). The real one calls
// the `deleteAccount` Cloud Functions callable, which removes everything the person put in the cloud and then their
// Firebase Auth user. Signing out and wiping the phone are done by the caller after Deleted.

export type AccountDeletionResult =
  | { readonly kind: 'Deleted' }
  /** No connection: nothing was removed. */
  | { readonly kind: 'Offline' }
  /** The server did not accept the sign-in: sign in again, then retry. Nothing was removed. */
  | { readonly kind: 'SignInAgain' }
  /** Anything else. message is safe to show (never server text, never a token). */
  | { readonly kind: 'Failed'; readonly message: string };

export const AccountDeletionResults = {
  deleted: { kind: 'Deleted' } as AccountDeletionResult,
  offline: { kind: 'Offline' } as AccountDeletionResult,
  signInAgain: { kind: 'SignInAgain' } as AccountDeletionResult,
  failed: (message: string): AccountDeletionResult => ({ kind: 'Failed', message }),
  toString: (r: AccountDeletionResult): string => (r.kind === 'Failed' ? `Failed(message=${r.message})` : r.kind),
};

export interface AccountDeletion {
  deleteCloudAccount(): Promise<AccountDeletionResult>;
}

export const ACCOUNT_DELETION_CALLABLE = 'deleteAccount';

/** 1.0.16 (Todd: "I deleted my account and all data but it came back when I signed in"): every failure starts by saying
 * plainly that the account was NOT deleted. */
export const AccountDeletionMessages = {
  OFFLINE: 'Your account was NOT deleted: no internet connection. Connect, then try again.',
  SIGN_IN_AGAIN: 'Your account was NOT deleted: you are not signed in. Sign in, then try again.',
  FAILED: 'Your account was NOT deleted (or not all of it). Nothing on this phone was removed. Try again in a minute.',
  /** The server turned the request away before deleting anything: it could not confirm this copy of Coquina (App Check)
   * or the sign-in. Happens on phones without Google Play services. */
  NOT_VERIFIED:
    'Your account was NOT deleted: the server could not confirm this copy of Coquina (this happens on phones without ' +
    'Google Play services). Nothing was removed, here or in the cloud. Please try again later, or email ' +
    'app.support@coquina.cooking to have your account deleted.',
  UNAVAILABLE: "Account deletion isn't available in this build yet.",
  NOT_READY:
    'Account deletion is still being switched on. Nothing was removed. Please try again later, or email app.support@coquina.cooking to have your account deleted.',
} as const;

/** Test double: answers result and counts calls. */
export class FakeAccountDeletion implements AccountDeletion {
  private n = 0;
  constructor(public result: AccountDeletionResult = AccountDeletionResults.deleted) {}
  get calls(): number {
    return this.n;
  }
  async deleteCloudAccount(): Promise<AccountDeletionResult> {
    this.n++;
    return this.result;
  }
}
