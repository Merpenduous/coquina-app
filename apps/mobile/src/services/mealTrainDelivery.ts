// Meal train "When and where" (Flutter services/mealtrain/meal_train_delivery.dart, Todd's change 1.0.33): the person
// the meals are for (a group member the organizer picks: recipientUid on the train) edits the private drop-off details
// and a delivery note on any day. Volunteers see them.
//
// Read and written straight on Firestore (groups/{g}/mealTrains/{t}, .../private/details, .../slots/{id}), not through
// the meal train tables: the tables are fixed columns (Room schema parity) and sync merges per field, so it never wipes
// fields it does not know. Every write stamps its fields in `_ts`, like the sync layer. Rules: isRecipient().
import { getApp } from '@react-native-firebase/app';
import { collection, doc, getFirestore, onSnapshot, setDoc } from '@react-native-firebase/firestore';

export interface DeliveryInfo {
  /** Who the meals are for (a member), or null until the organizer picks them. */
  readonly recipientUid: string | null;
  /** The private details; null when not set or not readable by this person. */
  readonly address: string | null;
  readonly window: string | null;
  readonly notes: string | null;
  /** Slot id -> that day's delivery note. */
  readonly dayNotes: Readonly<Record<string, string>>;
}

export const NO_DELIVERY: DeliveryInfo = { recipientUid: null, address: null, window: null, notes: null, dayNotes: {} };

export interface MealTrainDeliveryRemote {
  listen(groupId: string, trainId: string, onInfo: (i: DeliveryInfo) => void): () => void;
  /** Organizer: who the meals are for (null = nobody yet). */
  setRecipient(groupId: string, trainId: string, uid: string | null): Promise<void>;
  /** Recipient or organizer: the private when-and-where (blank = cleared). */
  saveDetails(groupId: string, trainId: string, d: { address: string; window: string; notes: string }): Promise<void>;
  /** Recipient (or organizer): one day's note (blank = cleared). */
  setDayNote(groupId: string, trainId: string, slotId: string, note: string): Promise<void>;
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? '').trim();
  return t === '' ? null : t.length > 500 ? t.substring(0, 500) : t;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export function firestoreMealTrainDelivery(now: () => number = () => Date.now()): MealTrainDeliveryRemote {
  const db = () => getFirestore(getApp());
  const trainPath = (g: string, t: string): string => `groups/${g}/mealTrains/${t}`;
  const set = (path: string, fields: Record<string, string | null>): Promise<void> => {
    const at = now();
    const ts: Record<string, number> = { updatedAt: at };
    for (const k of Object.keys(fields)) ts[k] = at;
    return setDoc(doc(db(), path), { ...fields, updatedAt: at, _ts: ts }, { merge: true });
  };
  return {
    listen(groupId, trainId, onInfo) {
      let info = NO_DELIVERY;
      const emit = (next: DeliveryInfo): void => {
        info = next;
        onInfo(info);
      };
      const base = trainPath(groupId, trainId);
      const quiet = (): void => {};
      const unsubs = [
        onSnapshot(doc(db(), base), (d) => emit({ ...info, recipientUid: str(d.data()?.recipientUid) }), quiet),
        onSnapshot(
          collection(db(), `${base}/slots`),
          (q) => {
            const dayNotes: Record<string, string> = {};
            for (const d of q.docs) {
              const n = str(d.data().deliveryNote);
              if (n !== null) dayNotes[d.id] = n;
            }
            emit({ ...info, dayNotes });
          },
          quiet,
        ),
        // Readable only by the organizer, the recipient and volunteers with a day (the rules refuse the rest).
        onSnapshot(
          doc(db(), `${base}/private/details`),
          (d) => emit({ ...info, address: str(d.data()?.address), window: str(d.data()?.dropoffWindow), notes: str(d.data()?.dropoffNotes) }),
          quiet,
        ),
      ];
      return () => unsubs.forEach((u) => u());
    },
    setRecipient: (g, t, uid) => set(trainPath(g, t), { recipientUid: uid }),
    saveDetails: (g, t, d) => set(`${trainPath(g, t)}/private/details`, { address: clean(d.address), dropoffWindow: clean(d.window), dropoffNotes: clean(d.notes) }),
    setDayNote: (g, t, slotId, note) => set(`${trainPath(g, t)}/slots/${slotId}`, { deliveryNote: clean(note) }),
  };
}
