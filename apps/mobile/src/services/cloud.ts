// Cloud sync for the app (the sync part of coquina_flutter services/cloud_services.dart): the "Cloud sync needs a
// pack" gate, the Firestore sync service over the phone's database, and its in-process drain scheduler. Started once
// the data is open; follows the app to the front and back (start / stop).
import {
  CloudSyncGate,
  familyFromQuota,
  FirestoreSyncService,
  InProcessSyncScheduler,
  LocalPhotoMemory,
  type AuthService,
  type DataContainer,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { doc, getDoc, getFirestore } from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';
import { firestoreRemote } from './firestoreRemote';

/** Cloud Functions region (FirebaseConfig.functionsRegion in the Flutter app). */
const FUNCTIONS_REGION = 'us-central1';

export interface Cloud {
  readonly sync: FirestoreSyncService;
  readonly gate: CloudSyncGate;
  readonly scheduler: InProcessSyncScheduler;
}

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
  cloud = { sync, gate, scheduler };
  return cloud;
}
