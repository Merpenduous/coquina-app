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
    async put(uid, key, marks) {
      const ref = doc(db, `users/${uid}/sharedMarks`, key);
      if (marks === null) await deleteDoc(ref);
      // Merged (2026-12-02): the cook history a move brought (server-written) stays; the rules take these five keys.
      else await setDoc(ref, { rating: marks.rating, easeRating: marks.easeRating, favorite: marks.favorite, notes: marks.notes, at: Date.now() }, { merge: true });
    },
  };
}
