// The app's cloud (coquina_flutter services/cloud_services.dart): the "Cloud sync needs a pack" gate, the Firestore
// sync service over the phone's database and its in-process drain scheduler, and the advanced features gateway
// (aiRequest / getQuota behind the consent gate). Started once the data is open; sync follows the app to the front
// and back (start / stop).
import {
  AccountAgreements,
  AiCallErrors,
  AiCallException,
  AiGate,
  CloudSyncGate,
  FunctionsAiGateway,
  type AgreementsRemote,
  type AiCallable,
  familyFromQuota,
  FirestoreSyncService,
  InProcessSyncScheduler,
  LocalPhotoMemory,
  type AuthService,
  type DataContainer,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { doc, getDoc, getFirestore, serverTimestamp, setDoc } from '@react-native-firebase/firestore';
import { Platform } from 'react-native';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';
import { expoFiles } from '../data/expoFiles';
import { askAiConsent } from '../ui/aiConsent';
import { phonePaths } from '../data/phonePaths';
import { firestoreRemote } from './firestoreRemote';

/** Cloud Functions region (FirebaseConfig.functionsRegion in the Flutter app). */
const FUNCTIONS_REGION = 'us-central1';

export interface Cloud {
  readonly sync: FirestoreSyncService;
  readonly gate: CloudSyncGate;
  readonly scheduler: InProcessSyncScheduler;
  /** Every advanced feature asks through this (consent, the actions balance, then the server). */
  readonly ai: AiGate;
  readonly agreements: AccountAgreements;
}

/** FirebaseAiCallable: a callable by name, its failures as AiCallException (never a raw Firebase error). */
const callable: AiCallable = async (name, data, timeoutSeconds) => {
  try {
    const call = httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), name, { timeout: timeoutSeconds * 1000 });
    return (await call(data)).data;
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown };
    if (typeof err.code === 'string') throw new AiCallException(AiCallErrors.withDetails(AiCallErrors.mapCode(err.code), err.details));
    throw new AiCallException('UNAVAILABLE');
  }
};

/** The person's own users/{uid} doc, which the rules already let them write. */
const agreementsRemote: AgreementsRemote = {
  read: async (uid) => ((await getDoc(doc(getFirestore(), `users/${uid}`))).data() as Record<string, unknown> | undefined) ?? null,
  write: (uid, a) => setDoc(doc(getFirestore(), `users/${uid}`), { [a.versionField]: a.version, [a.atField]: serverTimestamp() }, { merge: true }),
};

let cloud: Cloud | null = null;

export function cloudFor(data: DataContainer, auth: AuthService): Cloud | null {
  if (cloud !== null) return cloud;
  try {
    getApp();
  } catch {
    return null; // no Firebase in this build: everything stays on the phone
  }
  const gate = new CloudSyncGate(auth, data.settings, (uid) =>
    CloudSyncGate.ask({
      family: async () => familyFromQuota((await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), 'getQuota')(null)).data),
      ledger: async () => ((await getDoc(doc(getFirestore(), `users/${uid}/entitlements/actions`))).data() as Record<string, unknown> | undefined) ?? null,
    }),
  );
  let sync: FirestoreSyncService | null = null;
  const scheduler = new InProcessSyncScheduler(async () => (sync === null ? true : sync.drainOnce()));
  const paths = phonePaths();
  sync = new FirestoreSyncService(data.db, data.settings, auth, {
    remote: firestoreRemote,
    scheduler,
    photoMemory: new LocalPhotoMemory(expoFiles, paths.photoMemoryFile),
    syncUser: gate.effectiveUid,
  });
  gate.start();
  const uid = (): string | null => auth.signedInUser.value?.uid ?? null;
  const agreements = new AccountAgreements(expoFiles, AccountAgreements.fileIn(paths.filesDir), agreementsRemote);
  const functions = new FunctionsAiGateway(callable, () => uid() !== null, {
    retryDelays: FunctionsAiGateway.appRetryDelays,
    store: Platform.OS === 'ios' ? 'the App Store' : 'Google Play',
  });
  const ai = new AiGate(functions, agreements, uid);
  ai.askConsent = askAiConsent;
  cloud = { sync, gate, scheduler, ai, agreements };
  return cloud;
}
