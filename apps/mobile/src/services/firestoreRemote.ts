// The SyncRemote over React Native Firebase Firestore (the app half of coquina_flutter
// services/sync/firestore_field_sync.dart): per-field last-write-wins documents, the same layout the Kotlin and Flutter
// apps read and write. A push is ONE transaction per document: get, FieldMerge.merge (a result that ends deleted has
// its content cleared: Tombstones.forPush), then
// `set(changes + their _ts, { merge: true })` only when something changed (merge:true deep-merges `_ts` and nested
// maps, as the Android SDK's SetOptions.merge() does). Pushes to the sync collections also stamp `_m`.
import {
  firestoreCodeOf,
  fromFirestore,
  MODIFIED_FIELD,
  modifiedMicrosOf,
  NON_TRANSIENT_CODES,
  StampedDocs,
  stampsModified,
  toFirestore,
  Tombstones,
  TRANSIENT_CODES,
  type PushHooks,
  type RemoteDoc,
  type StampedDoc,
  type SyncRemote,
} from '@coquina/core';
import {
  collection,
  doc,
  getDocs,
  getDocsFromServer,
  getFirestore,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
} from '@react-native-firebase/firestore';

const remoteDoc = (d: QueryDocumentSnapshot<DocumentData>): RemoteDoc => {
  const data = d.data() ?? {};
  return { id: d.id, doc: fromFirestore(data), modifiedMicros: modifiedMicrosOf(data[MODIFIED_FIELD]) };
};

export function firestoreRemote(): SyncRemote {
  const db = getFirestore();
  return {
    push(collectionPath: string, docId: string, local: StampedDoc, hooks?: PushHooks): Promise<StampedDoc> {
      const ref = doc(db, collectionPath, docId);
      return runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const remote = snap.exists() ? fromFirestore(snap.data() ?? {}) : StampedDocs.empty;
        // A document that ends deleted keeps no content (privacy, 2026-12-02): Tombstones.forPush clears it here.
        const { merged, write } = Tombstones.forPush(collectionPath, remote, local);
        if (!StampedDocs.isEmpty(write)) {
          const data = toFirestore(write);
          // `_m` is always the server's own time (never this phone's): the sync clock learns the server's time from it.
          if (stampsModified(collectionPath)) data[MODIFIED_FIELD] = serverTimestamp();
          hooks?.onWrite?.();
          tx.set(ref, data, { merge: true });
        }
        return merged;
      });
    },

    async fetch(collectionPath) {
      return (await getDocs(collection(db, collectionPath))).docs.map(remoteDoc);
    },

    async fetchFromServer(collectionPath) {
      return (await getDocsFromServer(collection(db, collectionPath))).docs.map(remoteDoc);
    },

    listen(collectionPath, o) {
      const col = collection(db, collectionPath);
      const since = o.sinceMicros ?? null;
      const q =
        since === null ? col : query(col, where(MODIFIED_FIELD, '>', new Timestamp(Math.floor(since / 1_000_000), (since % 1_000_000) * 1000)));
      let closed = false;
      const unsubscribe = onSnapshot(
        q,
        { includeMetadataChanges: false },
        (snap) => {
          if (closed) return;
          // A snapshot served from the cache alone (offline) says nothing about the server: not "ready".
          if (!snap.metadata.fromCache) o.onReady?.();
          const docs = snap
            .docChanges()
            .filter((c) => c.type !== 'removed' && !c.doc.metadata.hasPendingWrites)
            .map((c) => remoteDoc(c.doc));
          if (docs.length > 0) o.onDocs(docs);
          if (!snap.metadata.fromCache && o.onServerSnapshot !== undefined) {
            let max: number | null = null;
            for (const d of snap.docs) {
              const m = modifiedMicrosOf(d.data()?.[MODIFIED_FIELD]);
              if (m !== null && (max === null || m > max)) max = m;
            }
            o.onServerSnapshot(max);
          }
        },
        (e) => {
          if (!closed) o.onError(e);
        },
      );
      return {
        close: () => {
          closed = true;
          unsubscribe();
        },
      };
    },

    isPermissionDenied: (e) => firestoreCodeOf(e) === 'permission-denied',
    isNonTransient: (e) => NON_TRANSIENT_CODES.has(firestoreCodeOf(e) ?? ''),
    isTransient: (e) => TRANSIENT_CODES.has(firestoreCodeOf(e) ?? ''),
  };
}
