// Settings > "Delete account" / "Delete data on this phone" (Flutter features/account/delete_account.dart and
// CloudServices.wipeLocalData). The runner is the app's, not a screen's: a delete keeps going when Account is left.
// After a wipe the app is a fresh install on disk; whatever is still in memory goes with a reload of the app (or, where
// a reload is not possible, the Welcome flow is shown over the emptied data).
import { getApp } from '@react-native-firebase/app';
import { clearPersistence, getFirestore, terminate } from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';
import {
  AccountDeleter,
  AccountDeletionRunner,
  AiCallErrors,
  AiCallException,
  DeleteOutcomes,
  FunctionsAccountDeletion,
  LocalDataWipe,
  type AiCallable,
  type AuthService,
  type DataContainer,
  type DeleteOutcome,
} from '@coquina/core';
import { getNetworkStateAsync } from 'expo-network';
import { expoFiles } from '../data/expoFiles';
import { appleRevoker } from './auth';
import { phonePaths } from '../data/phonePaths';
import { setCloudPhotos } from '../ui/components';
import type { Cloud } from './cloud';
import { fileImportsFor } from './fileImports';
import { timers } from './notifications';

export const deletionRunner = new AccountDeletionRunner();

const callable: AiCallable = async (name, data, timeoutSeconds) => {
  try {
    return (await httpsCallable(getFunctions(getApp(), 'us-central1'), name, { timeout: timeoutSeconds * 1000 })(data)).data;
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown };
    if (typeof err.code === 'string') throw new AiCallException(AiCallErrors.withDetails(AiCallErrors.mapCode(err.code), err.details));
    throw new AiCallException('UNAVAILABLE');
  }
};

const isOnline = async (): Promise<boolean> => {
  try {
    const n = await getNetworkStateAsync();
    return n.isConnected === true && n.isInternetReachable !== false;
  } catch {
    return true; // cannot tell: let the server answer
  }
};

/** Everything on the phone, then the answers kept beside it (the account keeps its own copies). */
async function wipeLocalData(data: DataContainer, auth: AuthService, cloud: Cloud | null): Promise<void> {
  timers.cancelAll();
  await LocalDataWipe.wipe({
    db: data.db,
    settings: data.settings,
    tidyStore: data.tidyStore,
    auth,
    files: expoFiles,
    paths: phonePaths(),
    hooks: {
      // No sync and no photo upload while the tables and files go.
      whileSyncStopped: cloud === null ? undefined : (wipe) => cloud.photos.whilePaused(() => cloud.sync.haltForWipe(wipe)),
      stopFileImports: () => fileImportsFor(data).wipe(),
      clearFirestoreCache:
        cloud === null
          ? undefined
          : async () => {
              const db = getFirestore();
              await terminate(db);
              await clearPersistence(db);
            },
      clearCloudPhotos: () => setCloudPhotos(null),
    },
  });
  if (cloud !== null) {
    cloud.agreements.clear();
    await cloud.adaptConsent.clear();
    cloud.ai.forget();
  }
  data.familyRoute.route(null, null); // back to "my own tables" in memory too (an empty state file, nothing personal)
}

/** The whole delete for whoever is (or is not) signed in. */
export function startDelete(data: DataContainer, auth: AuthService, cloud: Cloud | null, signedIn: boolean): boolean {
  const deleter = new AccountDeleter(
    auth,
    new FunctionsAccountDeletion(callable, isOnline, () => auth.signedInUser.value !== null),
    () => wipeLocalData(data, auth, cloud),
    { apple: appleRevoker(), stopSync: () => cloud?.sync.stop(), startSync: () => cloud?.sync.start() },
  );
  return deletionRunner.start(async (): Promise<DeleteOutcome> => {
    if (!signedIn) return deleter.deletePhoneData();
    if (cloud === null) return DeleteOutcomes.problem("Account deletion isn't available in this build yet.");
    // No photo may upload after the server has cleared the account.
    return cloud.photos.whilePaused(async () => {
      const o = await deleter.deleteAccount();
      if (o.kind === 'Problem') cloud.photos.hold();
      return o;
    });
  });
}
