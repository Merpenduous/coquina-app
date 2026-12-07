// Your own marks on family and group recipes (core family/sharedMarks.ts) at users/{uid}/sharedMarks/{key}: the
// person's own folder, which the existing users/{uid} rule lets only them read and write.
import { SharedMarkKeys, type Closeable, type PersonalMarks, type SharedMarksRemote } from '@coquina/core';
import { collection, deleteDoc, doc, getFirestore, onSnapshot, setDoc } from '@react-native-firebase/firestore';

export function firestoreSharedMarksRemote(): SharedMarksRemote {
  const db = getFirestore();
  return {
    listen(uid, onMarks): Closeable {
      const unsub = onSnapshot(
        collection(db, `users/${uid}/sharedMarks`),
        (snap) => onMarks(new Map(snap.docs.map((d) => [d.id, SharedMarkKeys.from(d.data())] as [string, PersonalMarks]))),
        () => onMarks(new Map()),
      );
      return { close: () => unsub() };
    },
    async put(uid, key, marks, withTime = false) {
      const ref = doc(db, `users/${uid}/sharedMarks`, key);
      if (marks === null) await deleteDoc(ref);
      // Merged (2026-12-02): the cook history a move brought (server-written) stays; the rules take these five keys,
      // and since 2026-12-06 your time to make it, written only when it changed (0 and 0 clear it).
      else {
        const time = withTime ? { makeSecondsTotal: Math.max(0, Math.trunc(marks.makeSecondsTotal ?? 0)), makeTimedCount: Math.max(0, Math.trunc(marks.makeTimedCount ?? 0)) } : {};
        await setDoc(ref, { rating: marks.rating, easeRating: marks.easeRating, favorite: marks.favorite, notes: marks.notes, ...time, at: Date.now() }, { merge: true });
      }
    },
  };
}
