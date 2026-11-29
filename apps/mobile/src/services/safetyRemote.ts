// Reports and blocks on Firestore (Flutter services/safety/safety.dart FirestoreSafetyRemote): reports/{id} create-only,
// users/{uid}/blocked/{other} {name, at} in the person's own tree.
import { ContentReports, SafetyProblem, SafetyText, kotlinTake, type SafetyRemote } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { addDoc, collection, deleteDoc, doc, getFirestore, onSnapshot, serverTimestamp, setDoc } from '@react-native-firebase/firestore';

export function firestoreSafetyRemote(): SafetyRemote {
  const db = () => getFirestore(getApp());
  return {
    async report(uid, r) {
      try {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), 15_000);
        });
        try {
          await Promise.race([addDoc(collection(db(), 'reports'), { ...ContentReports.fields(r, uid), createdAt: serverTimestamp() }), timeout]);
        } finally {
          if (timer !== null) clearTimeout(timer);
        }
      } catch {
        throw new SafetyProblem(SafetyText.reportFailed);
      }
    },
    watchBlocked(uid, onValue) {
      const unsub = onSnapshot(
        collection(db(), `users/${uid}/blocked`),
        (s) => {
          const m = new Map<string, string>();
          for (const d of s.docs) {
            const name = d.data()?.name;
            m.set(d.id, typeof name === 'string' ? name : '');
          }
          onValue(m);
        },
        () => {},
      );
      return { close: unsub };
    },
    async block(uid, other, name) {
      try {
        await setDoc(doc(db(), `users/${uid}/blocked/${other}`), { name: kotlinTake(name, 60), at: serverTimestamp() });
      } catch {
        throw new SafetyProblem(SafetyText.blockFailed);
      }
    },
    async unblock(uid, other) {
      try {
        await deleteDoc(doc(db(), `users/${uid}/blocked/${other}`));
      } catch {
        throw new SafetyProblem(SafetyText.unblockFailed);
      }
    },
  };
}
