// Todd (2026-12-01): "is there a reason stores aren't setup-able in web?" While signed in, the phone's stores follow the
// account (users/{uid}/settings/stores; rules in packages/core/src/grocery/storeSync.ts), so stores set up on the
// website or another phone show here and the other way round. files/grocery-stores.json stays this phone's copy.
//
// Every snapshot of the doc, and every change to the book on this phone, runs one round: this phone's changes since
// the last round are stamped, merged with the account's, the book takes the result, and the stores that differ from
// the account's are written (merge: true, store by store). The first round for an account uploads this phone's
// stores; stores already in the account from elsewhere are kept. No pack needed: settings are not one of the
// collections the rules keep for packs (recipes, plan, pantry, grocery), as with settings/advanced.
import { StoreSync, type AuthService, type Closeable, type StoreBookFile, type StoreEntries } from '@coquina/core';
import { doc, getFirestore, onSnapshot, serverTimestamp, setDoc } from '@react-native-firebase/firestore';

export function startStoreBookSync(auth: AuthService, file: StoreBookFile, now: () => number = Date.now): Closeable {
  const db = getFirestore();
  let uid: string | null = null;
  /** The account's stores as last read or written (undefined = not read yet for this account). */
  let cloud: StoreEntries | undefined;
  let stop: (() => void) | null = null;
  let applying = false;

  const round = (): void => {
    if (uid === null || cloud === undefined || applying) return;
    const id = uid;
    const local = StoreSync.stamp(file.syncBase(id), file.book.value, now(), file.takeInferred());
    const merged = StoreSync.merge(local, cloud);
    applying = true;
    try {
      file.applySynced(id, merged);
    } finally {
      applying = false;
    }
    const keys = StoreSync.changed(cloud, merged);
    cloud = merged;
    if (keys.length === 0) return;
    const stores = Object.fromEntries(keys.map((k) => [k, StoreSync.entryDoc(merged.get(k)!)]));
    void setDoc(doc(db, StoreSync.docPath(id)), { v: 1, stores, updatedAt: serverTimestamp() }, { merge: true }).catch(() => {
      // refused or failed: the next snapshot (or change) sends what still differs
      if (uid === id) cloud = undefined;
    });
  };

  const watch = (id: string): void => {
    stop = onSnapshot(
      doc(db, StoreSync.docPath(id)),
      (snap) => {
        if (uid !== id) return;
        cloud = StoreSync.fromDoc(snap.exists() ? snap.data() : null);
        round();
      },
      () => {},
    );
  };

  file.load();
  const book = file.book.subscribe(() => round());
  const sub = auth.signedInUser.subscribe((user) => {
    const id = user?.uid ?? null;
    if (id === uid) return;
    stop?.();
    stop = null;
    cloud = undefined;
    uid = id;
    if (id !== null) watch(id);
  });
  return {
    close: () => {
      sub.close();
      book.close();
      stop?.();
      stop = null;
      uid = null;
    },
  };
}
