// Food "Court" verdicts (core foodcourt/foodCourt.ts) at users/{uid}/foodCourt/{yyyy-mm-dd}: the person's own folder,
// which the existing users/{uid} rule lets only them read and write. One doc per day the person voted, holding
// { votes: { <card key>: 'up' | 'down' }, at }; merged writes, so two phones of one person add up in the same doc.
import { CourtDays, type Closeable, type CourtDay, type FoodCourtRemote } from '@coquina/core';
import { collection, deleteField, doc, documentId, getFirestore, onSnapshot, query, setDoc, where } from '@react-native-firebase/firestore';

export function firestoreFoodCourtRemote(): FoodCourtRemote {
  const db = getFirestore();
  return {
    listen(uid, sinceId, onDays): Closeable {
      const unsub = onSnapshot(
        query(collection(db, `users/${uid}/foodCourt`), where(documentId(), '>=', sinceId)),
        (snap) => onDays(snap.docs.map((d) => CourtDays.from(d.id, d.data())).filter((d): d is CourtDay => d !== null)),
        () => onDays([]),
      );
      return { close: () => unsub() };
    },
    async put(uid, dayId, key, verdict) {
      await setDoc(doc(db, `users/${uid}/foodCourt`, dayId), { votes: { [key]: verdict === null ? deleteField() : verdict }, at: Date.now() }, { merge: true });
    },
  };
}
