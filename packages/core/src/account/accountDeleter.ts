// Ports of coquina_flutter lib/features/account/delete_account.dart (the widget-free half: AccountDeleter and
// AccountDeletionRunner), lib/services/account/functions_account_deletion.dart and lib/data/local_data_wipe.dart
// (Kotlin DeleteAccount.kt / LocalDataWipe.kt). Settings > "Delete account" (signed in; Google Play's and the App
// Store's in-app deletion requirement) or "Delete data on this phone" (signed out).
//
// Signed in -> the `deleteAccount` callable -> sign out -> wipe the phone. Signed out -> wipe the phone only. Nothing
// local is touched unless the cloud half succeeded.
import { AiCallException, type AiCallable } from '../ai/functionsAiGateway';
import type { AuthService } from '../cloud/cloudContracts';
import type { AppPaths } from '../data/appPaths';
import type { FilePort } from '../data/filePort';
import type { RecipeDatabase } from '../data/recipeDatabase';
import { entityTablesIn } from '../data/roomSchema';
import type { TidyStore } from '../data/tidyStore';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { ACCOUNT_DELETION_CALLABLE, AccountDeletionMessages, AccountDeletionResults, type AccountDeletion, type AccountDeletionResult } from '../misc/accountDeletion';
import type { SettingsStore } from '../settings/settingsStore';

/** Kotlin `AccountDeleter.Outcome`. Done = everything is gone: go to the first-run welcome. */
export type DeleteOutcome = { readonly kind: 'Done' } | { readonly kind: 'Problem'; readonly message: string; readonly offline: boolean };

export const DeleteOutcomes = {
  done: { kind: 'Done' } as DeleteOutcome,
  problem: (message: string, offline = false): DeleteOutcome => ({ kind: 'Problem', message, offline }),
};

/** Apple TN3194: an Apple account confirms with Apple once more and its tokens are revoked first. */
export type AppleRevokeOutcome = 'NOT_APPLE' | 'REVOKED' | 'FAILED' | 'CANCELLED';
export interface AppleRevoker {
  revokeIfApple(): Promise<AppleRevokeOutcome>;
}
export const NoAppleRevoker: AppleRevoker = { revokeIfApple: async () => 'NOT_APPLE' };

export const DeleteWords = {
  appleConfirmNeeded: 'To delete an account that signs in with Apple, confirm with Apple first. Nothing was deleted.',
  accountTitle: 'Delete your Coquina account?',
  /** signIn: the platform's word for the account ("Google sign-in"). */
  accountBody: (signIn: string): string =>
    'This permanently removes:\n' +
    `• Your Coquina account and its ${signIn}\n` +
    '• Everything synced to the cloud: recipes, meal plan, pantry, grocery list, cook notes and backed-up photos\n' +
    '• Recipes you shared to groups, and your place in those groups (a group left with no one in it is deleted)\n' +
    '• Meal trains you organized, and the days you signed up for (they open up again for others)\n' +
    '• Ideas you posted and your votes, feedback you sent, reports you made and people you blocked\n' +
    '• Your advanced feature actions, including any you bought and have not used\n' +
    '• Every recipe, photo and setting on this phone\n\n' +
    "This can't be undone.",
  localTitle: 'Delete everything on this phone?',
  localBody:
    'This removes every recipe, meal plan, pantry item, grocery list, cook note and photo on this phone, and resets ' +
    "your settings. You'll start again at the welcome screen. Anything you backed up or synced while signed in " +
    'stays in your account: to delete that too, sign in and choose Delete account.\n\n' +
    "This can't be undone.",
  stillWorkingAfterMs: 15000,
  stillWorking: "Still working. A big account can take a few minutes. Keep Coquina open until it's done.",
};

const quietly = (f: (() => void) | undefined): void => {
  try {
    f?.();
  } catch {
    // a sync that cannot stop or start must not block the delete or its message
  }
};

export class AccountDeleter {
  constructor(
    private readonly auth: AuthService,
    private readonly deletion: AccountDeletion,
    private readonly wipeLocal: () => Promise<void>,
    private readonly f: {
      apple?: AppleRevoker;
      /** 1.0.16: sync is stopped while the server deletes, so nothing queued is pushed back up into an account being
       * deleted; started again only when the delete failed. On success the wipe halts it for good. */
      stopSync?: () => void;
      startSync?: () => void;
    } = {},
  ) {}

  async deleteAccount(): Promise<DeleteOutcome> {
    if ((await (this.f.apple ?? NoAppleRevoker).revokeIfApple()) === 'CANCELLED') return DeleteOutcomes.problem(DeleteWords.appleConfirmNeeded);
    quietly(this.f.stopSync);
    let r: AccountDeletionResult;
    try {
      r = await this.deletion.deleteCloudAccount();
    } catch (e) {
      quietly(this.f.startSync);
      throw e;
    }
    if (r.kind !== 'Deleted') quietly(this.f.startSync);
    switch (r.kind) {
      case 'Deleted':
        // The Auth user is already gone server-side; a failing sign-out must not stop the local wipe.
        try {
          await this.auth.signOut();
        } catch {
          // Kotlin runCatching.
        }
        await this.wipeLocal();
        return DeleteOutcomes.done;
      case 'Offline':
        return DeleteOutcomes.problem(AccountDeletionMessages.OFFLINE, true);
      case 'SignInAgain':
        return DeleteOutcomes.problem(AccountDeletionMessages.SIGN_IN_AGAIN);
      case 'Failed':
        return DeleteOutcomes.problem(r.message);
    }
  }

  /** "Delete data on this phone": local only. Never calls the server. */
  async deletePhoneData(): Promise<DeleteOutcome> {
    await this.wipeLocal();
    return DeleteOutcomes.done;
  }
}

/** Kotlin `AccountDeletionRunner.State`. */
export type DeletionState = { readonly kind: 'Idle' } | { readonly kind: 'Working' } | { readonly kind: 'Finished'; readonly outcome: DeleteOutcome };

/**
 * Runs a delete outside any screen's lifetime (one per app). A screen's own promise chain would be dropped when the
 * screen leaves, which could stop the flow after the cloud account is gone but before the phone is wiped. The screen
 * only watches state and acknowledges a finished outcome with consume.
 */
export class AccountDeletionRunner {
  private readonly _state = new MutableStateFlow<DeletionState>({ kind: 'Idle' });

  get state(): StateFlow<DeletionState> {
    return this._state;
  }

  /** Starts block unless a delete is already running. Returns false when one is. */
  start(block: () => Promise<DeleteOutcome>): boolean {
    if (this._state.value.kind === 'Working') return false;
    this._state.value = { kind: 'Working' };
    void (async () => {
      let outcome: DeleteOutcome;
      try {
        outcome = await block();
      } catch {
        outcome = DeleteOutcomes.problem(AccountDeletionMessages.FAILED);
      }
      this._state.value = { kind: 'Finished', outcome };
    })();
    return true;
  }

  /** The screen has shown / acted on the finished outcome. */
  consume(): void {
    if (this._state.value.kind === 'Finished') this._state.value = { kind: 'Idle' };
  }
}

/** The server half over the `deleteAccount` callable. */
export class FunctionsAccountDeletion implements AccountDeletion {
  /** Must be >= the function's own timeoutSeconds (300 s, functions/index.js): a big account can take a while. */
  static readonly timeoutSeconds = 310;

  constructor(
    private readonly callable: AiCallable,
    private readonly isOnline: () => Promise<boolean>,
    private readonly isSignedIn: () => boolean,
  ) {}

  async deleteCloudAccount(): Promise<AccountDeletionResult> {
    if (!this.isSignedIn()) return AccountDeletionResults.signInAgain;
    if (!(await this.isOnline())) return AccountDeletionResults.offline;
    try {
      await this.callable(ACCOUNT_DELETION_CALLABLE, null, FunctionsAccountDeletion.timeoutSeconds);
      return AccountDeletionResults.deleted;
    } catch (e) {
      if (!(e instanceof AiCallException)) return AccountDeletionResults.failed(AccountDeletionMessages.FAILED);
      switch (e.error) {
        // 1.0.16: signed in here, so the server refusing is App Check / verification, not "sign in again".
        case 'UNAUTHENTICATED':
        case 'PERMISSION_DENIED':
          return AccountDeletionResults.failed(AccountDeletionMessages.NOT_VERIFIED);
        // UNAVAILABLE also covers the server's own "internal": only call it offline when the phone is.
        case 'UNAVAILABLE':
        case 'TIMEOUT':
          return !(await this.isOnline()) ? AccountDeletionResults.offline : AccountDeletionResults.failed(AccountDeletionMessages.FAILED);
        // Functions not deployed yet: say so plainly (nothing was removed).
        case 'NOT_DEPLOYED':
          return AccountDeletionResults.failed(AccountDeletionMessages.NOT_READY);
        default:
          return AccountDeletionResults.failed(AccountDeletionMessages.FAILED);
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------ the phone's half

/** The app's part of the wipe (sync, imports, Firestore's cache, cloud photos, the entitlement cache). */
export interface LocalWipeHooks {
  /** Kotlin `photoBackup.whilePaused { sync.haltForWipe { ... } }`: runs the wipe with sync and uploads stopped. */
  whileSyncStopped?: (wipe: () => Promise<void>) => Promise<void>;
  /** Stop a running file import before its files go. */
  stopFileImports?: () => void | Promise<void>;
  /** Firestore terminate + clearPersistence. */
  clearFirestoreCache?: () => Promise<void>;
  /** CloudPhotos.clear (its folder and its in-memory waits). */
  clearCloudPhotos?: () => void | Promise<void>;
  /** The Advanced features balance kept on the phone. */
  clearPlusCache?: () => void | Promise<void>;
}

/**
 * "Delete data on this phone" (and the last step of "Delete account"). Afterwards the app is a fresh install: first
 * run, nothing seeded, signed out. Same order as Kotlin and Flutter. A step that fails is skipped and the wipe goes on.
 */
export const LocalDataWipe = {
  /** Files under filesDir that hold the person's data and are not in the database. Flutter's 1.0.16 list, plus the
   * ones the later Flutter features and this app write (family route, adapt consent, Tidy up runs and done marks). The
   * takeover markers stay, as in Flutter: the phone was taken over once and must not be again. */
  appFiles: [
    'grocery-stores.json',
    'learned-formats.json',
    'not-interested.json',
    'rate-later.json',
    'agreements.json',
    'adapt-consent.json',
    'family_state.json',
    'tidy-run-cleanup.json',
    'tidy-run-organize.json',
    'tidy-run-everything.json',
    'tidy-run-cleanup.json.tmp',
    'tidy-run-organize.json.tmp',
    'tidy-run-everything.json.tmp',
    'tidy_done_cleanup.json',
    'tidy_done_organize.json',
    'tidy_done_simplify.json',
    'tidy_done_simplify_further.json',
  ] as readonly string[],

  /** Folders under filesDir with the person's data (photos, the groups cache, Snap's photos). */
  appDirs: ['cook-photos', 'recipe-photos', 'groups', 'snap-photos'] as readonly string[],

  async wipe(f: {
    db: RecipeDatabase;
    settings: SettingsStore;
    tidyStore: TidyStore;
    auth: AuthService;
    files: FilePort | null;
    paths: AppPaths | null;
    hooks?: LocalWipeHooks;
  }): Promise<void> {
    const hooks = f.hooks ?? {};
    const body = (): Promise<void> => wipeLocked(f, hooks);
    if (hooks.whileSyncStopped !== undefined) await hooks.whileSyncStopped(body);
    else await body();
  },
};

async function wipeLocked(
  f: { db: RecipeDatabase; settings: SettingsStore; tidyStore: TidyStore; auth: AuthService; files: FilePort | null; paths: AppPaths | null },
  hooks: LocalWipeHooks,
): Promise<void> {
  const { files, paths } = f;
  const del = (path: string): void => {
    if (files !== null && files.exists(path)) files.delete(path);
  };
  const quiet = async (block: () => void | Promise<void>): Promise<void> => {
    try {
      await block();
    } catch {
      // Kotlin logs "<what> not cleared" and carries on.
    }
  };

  await quiet(async () => {
    await hooks.stopFileImports?.();
    if (paths !== null) {
      del(paths.fileImportsJournal);
      del(`${paths.cacheDir}/file-import`);
    }
  });
  await quiet(() => f.auth.signOut().then(() => {}));
  f.db.clearAllTables(entityTablesIn(f.db.sql));
  if (paths !== null) {
    for (const d of LocalDataWipe.appDirs) await quiet(() => del(`${paths.filesDir}/${d}`));
    // The untouched copies of the older apps' databases hold the same family data, so they go too.
    for (const d of ['kotlin-backup', 'kotlin-backup.deleting', 'flutter-backup']) await quiet(() => del(`${paths.databasesDir}/${d}`));
    await quiet(() => del(`${paths.cacheDir}/cloud-photos`));
  }
  if (hooks.clearCloudPhotos !== undefined) await quiet(hooks.clearCloudPhotos);
  f.tidyStore.clear();
  if (paths !== null) await quiet(() => del(`${paths.noBackupDir}/last_crash.json`));
  if (hooks.clearFirestoreCache !== undefined) await quiet(hooks.clearFirestoreCache);
  if (hooks.clearPlusCache !== undefined) await quiet(hooks.clearPlusCache);
  else if (paths !== null) await quiet(() => del(paths.entitlementFile));
  if (paths !== null) {
    await quiet(() => del(`${paths.dataDir}/shared_prefs/coquina_auth.xml`));
    for (const name of LocalDataWipe.appFiles) await quiet(() => del(`${paths.filesDir}/${name}`));
    // Everything in the cache folder (shared exports, cookbooks, image and import caches).
    await quiet(() => {
      if (files === null) return;
      for (const name of files.list(paths.cacheDir)) {
        try {
          files.delete(`${paths.cacheDir}/${name}`);
        } catch {
          // one entry that will not go does not keep the rest
        }
      }
    });
  }
  f.settings.clearAll();
}
