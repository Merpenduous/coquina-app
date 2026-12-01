// Family recipe box on Firestore (core family/familyBox.ts): each member's list at families/{fid}/boxes/{uid}_{part},
// and one recipe through the familyRecipe callable (Merpenduous/coquina firebase/functions/familyBox.js), which checks
// that both people are current members before it reads anything of the owner's.
import { base64Bytes, FamilyBoxLists, type BoxList, type Closeable, type FamilyBoxRemote } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { collection, deleteDoc, doc, getFirestore, onSnapshot, setDoc } from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';

const FUNCTIONS_REGION = 'us-central1';
const CALL_TIMEOUT_MS = 30_000;

/** The server's own sentence when it gave one; otherwise a fixed line. */
function messageOf(e: unknown): string {
  const code = String((e as { code?: unknown })?.code ?? '').replace(/^functions\//, '');
  const raw = (e as { message?: unknown })?.message;
  const m = typeof raw === 'string' ? raw.replace(/^\[[^\]]*\]\s*/, '') : '';
  if ((code === 'not-found' || code === 'permission-denied' || code === 'invalid-argument') && m !== '' && m.length < 120) return m;
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'internal' || code === '') return "Can't reach Coquina right now. Check the connection and try again.";
  if (code === 'unauthenticated') return 'Sign in first.';
  return "That didn't work. Try again.";
}

export function firestoreFamilyBoxRemote(): FamilyBoxRemote {
  const db = getFirestore();
  return {
    listenLists(familyId, onLists): Closeable {
      const unsub = onSnapshot(
        collection(db, `families/${familyId}/boxes`),
        (snap) => {
          const out: BoxList[] = [];
          for (const d of snap.docs) {
            const l = FamilyBoxLists.fromDoc(d.id, d.data() ?? {});
            if (l !== null) out.push(l);
          }
          onLists(out);
        },
        // Left the family meanwhile: the rules stop the read. Nothing to show.
        () => onLists([]),
      );
      return { close: () => unsub() };
    },

    // Not waited on past Firestore's own queue: offline, the write goes when the phone is back.
    putList: (familyId, l) => setDoc(doc(db, `families/${familyId}/boxes`, FamilyBoxLists.docId(l.owner, l.part)), FamilyBoxLists.toDoc(l)),

    deleteList: (familyId, owner, part) => deleteDoc(doc(db, `families/${familyId}/boxes`, FamilyBoxLists.docId(owner, part))),

    async fetchRecipe(familyId, ownerUid, recipeId, photo) {
      let data: unknown;
      try {
        const fn = httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), 'familyRecipe', { timeout: CALL_TIMEOUT_MS });
        data = (await fn({ familyId, ownerUid, recipeId, photo })).data;
      } catch (e) {
        throw new Error(messageOf(e));
      }
      const o = data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {};
      const r = o['recipe'];
      if (r === null || typeof r !== 'object') throw new Error("That recipe couldn't be read.");
      let jpeg: Uint8Array | null = null;
      if (typeof o['photo'] === 'string') {
        try {
          jpeg = base64Bytes(o['photo']);
        } catch {
          jpeg = null;
        }
      }
      return { fields: r as Record<string, unknown>, photoJpeg: jpeg };
    },
  };
}

/** Todd's change (2026-12-01): the family's owner makes the family box only their own recipes (or everyone's again).
 * Server setFamilyBox, owner only; throws the server's plain-English message. */
export async function setFamilyBoxOnlyMine(familyId: string, onlyMine: boolean): Promise<void> {
  try {
    await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), 'setFamilyBox', { timeout: CALL_TIMEOUT_MS })({ familyId, onlyMine });
  } catch (e) {
    throw new Error(messageOf(e));
  }
}
