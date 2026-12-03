// Standalone family box on Firestore (core family/familyBox.ts): the titles at families/{fid}/familyBoxIndex, and the
// callables in Merpenduous/coquina firebase/functions/familyRecipes.js for everything else (add, remove, one recipe,
// copy all). The family's recipes themselves are never read straight from Firestore by a phone.
import { base64Bytes, FamilyBoxLists, type AddOutcome, type Closeable, type FamilyBoxRemote, type FamilyPhoto, type PendingFamilyRecipe, TidyRecords } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { collection, deleteDoc, doc, getDocsFromServer, getFirestore, onSnapshot, query, where } from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from './callables';

const FUNCTIONS_REGION = 'us-central1';
const CALL_TIMEOUT_MS = 60_000;

/** The server's own sentence when it gave one; otherwise a fixed line. */
function messageOf(e: unknown): string {
  const code = String((e as { code?: unknown })?.code ?? '').replace(/^functions\//, '');
  const raw = (e as { message?: unknown })?.message;
  const m = typeof raw === 'string' ? raw.replace(/^\[[^\]]*\]\s*/, '') : '';
  if ((code === 'not-found' || code === 'permission-denied' || code === 'invalid-argument') && m !== '' && m.length < 140) return m;
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'internal' || code === '') return "Can't reach Coquina right now. Check the connection and try again.";
  if (code === 'unauthenticated') return 'Sign in first.';
  return "That didn't work. Try again.";
}

async function call(name: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const d = (await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), name, { timeout: CALL_TIMEOUT_MS })(data)).data;
    return d !== null && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  } catch (e) {
    // The server's code goes along (core familyRecipeGone): a recipe gone from the box is not the same as offline.
    throw Object.assign(new Error(messageOf(e)), { code: String((e as { code?: unknown })?.code ?? '').replace(/^functions\//, '') });
  }
}

export function firestoreFamilyBoxRemote(): FamilyBoxRemote {
  const db = getFirestore();
  return {
    listenIndex(familyId, onEntries): Closeable {
      const unsub = onSnapshot(
        collection(db, `families/${familyId}/familyBoxIndex`),
        // Firestore sends only the index docs that changed (one bucket per edit since index v 4); the rest come from
        // the listener's cache.
        (snap) => onEntries(FamilyBoxLists.entriesOfDocs(snap.docs.map((d) => d.data()))),
        // Left the family meanwhile: the rules stop the read.
        () => onEntries([]),
      );
      return { close: () => unsub() };
    },

    async add(familyId, recipes) {
      const d = await call('addToFamilyBox', { familyId, recipes });
      const rs = Array.isArray(d['results']) ? (d['results'] as unknown[]) : [];
      return recipes.map((_, k) => {
        const r = rs[k] as { outcome?: unknown; id?: unknown } | undefined;
        const o = r?.outcome;
        const outcome: AddOutcome = o === 'added' || o === 'updated' || o === 'pending' || o === 'duplicate' ? o : 'invalid';
        return { outcome, id: typeof r?.id === 'string' ? r.id : null };
      });
    },

    async listPending(familyId) {
      const d = await call('familyBoxPending', { familyId });
      const pending: PendingFamilyRecipe[] = (Array.isArray(d['pending']) ? (d['pending'] as unknown[]) : []).flatMap((x) => {
        const o = (x ?? {}) as Record<string, unknown>;
        return typeof o['id'] === 'string' && typeof o['title'] === 'string'
          ? [{ id: o['id'], title: o['title'], submittedBy: String(o['submittedBy'] ?? ''), submittedByName: String(o['submittedByName'] ?? 'Member'), move: o['move'] === true, ph: o['ph'] === true, edit: o['edit'] === true, m: typeof o['m'] === 'number' ? o['m'] : null, s: typeof o['s'] === 'number' ? o['s'] : null }]
          : [];
      });
      return { owner: d['owner'] === true, pending };
    },

    async decide(familyId, o) {
      const d = await call('decideFamilyBoxPending', o.all === true ? { familyId, all: true, approve: o.approve } : { familyId, ids: [...(o.ids ?? [])], approve: o.approve });
      const num = (k: string): number => (typeof d[k] === 'number' ? (d[k] as number) : 0);
      return { approved: num('approved'), declined: num('declined'), left: num('left'), duplicates: Array.isArray(d['duplicates']) ? (d['duplicates'] as unknown[]).map(String) : [] };
    },

    async remove(familyId, ids) {
      await call('removeFromFamilyBox', { familyId, ids: [...ids] });
    },

    async update(familyId, id, fields) {
      const d = await call('updateFamilyBoxRecipe', { familyId, id, fields });
      return d['outcome'] === 'pending' ? 'pending' : 'updated';
    },

    async fetchRecipe(familyId, id, photo) {
      const d = await call('familyBoxRecipe', { familyId, id, photo });
      const r = d['recipe'];
      if (r === null || typeof r !== 'object') throw new Error("That recipe couldn't be read.");
      let jpeg: Uint8Array | null = null;
      if (typeof d['photo'] === 'string') {
        try {
          jpeg = base64Bytes(d['photo']);
        } catch {
          jpeg = null;
        }
      }
      // Its Tidy up flags (2026-12-02), so a copy carries them; an older server sends none.
      return { fields: r as Record<string, unknown>, photoJpeg: jpeg, addedBy: typeof d['addedBy'] === 'string' ? d['addedBy'] : null, tidy: TidyRecords.parse(d['tidy']) };
    },

    // Todd (2026-12-02): a waiting recipe opens whole from its tile. A server from before then answers without
    // `pending` (the box copy) or not found: null, and the page offers Accept / Reject on the title alone.
    async fetchPending(familyId, id, photo) {
      let d: Record<string, unknown>;
      try {
        const got = (await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), 'familyBoxRecipe', { timeout: CALL_TIMEOUT_MS })({ familyId, id, photo, pending: true })).data;
        d = got !== null && typeof got === 'object' ? (got as Record<string, unknown>) : {};
      } catch (e) {
        if (String((e as { code?: unknown })?.code ?? '').replace(/^functions\//, '') === 'not-found') return null;
        throw new Error(messageOf(e));
      }
      const r = d['recipe'];
      if (d['pending'] !== true || r === null || typeof r !== 'object') return null;
      return { fields: r as Record<string, unknown>, edit: d['edit'] === true, submittedByName: typeof d['submittedByName'] === 'string' ? d['submittedByName'] : 'Member', photoBase64: typeof d['photo'] === 'string' ? d['photo'] : null };
    },

    async exportPage(familyId, after) {
      const d = await call('familyBoxExport', after === null ? { familyId } : { familyId, after });
      const recipes = (Array.isArray(d['recipes']) ? (d['recipes'] as unknown[]) : []).flatMap((x) => {
        const o = x as { id?: unknown; fields?: unknown; tidy?: unknown };
        return typeof o?.id === 'string' && o.fields !== null && typeof o.fields === 'object' ? [{ id: o.id, fields: o.fields as Record<string, unknown>, tidy: TidyRecords.parse(o.tidy) }] : [];
      });
      return { recipes, next: typeof d['next'] === 'string' ? d['next'] : null };
    },

    // Tidy up's flags (Todd, 2026-12-01: "a flag on every recipe for what's been done"): server only, like the box.
    async markTidy(familyId, marks) {
      await call('markFamilyBoxTidy', { familyId, marks: marks.map((m) => ({ id: m.id, tidy: TidyRecords.toJson(m.tidy) })) });
    },

    // Family box photos to show (familyBoxPhotos, up to 12 a call): {h, b} a stored JPEG, {u} a website photo.
    // size (2026-12-02): a grid asks 'small', the recipe page 'medium'; a server that has that WebP thumbnail answers
    // {h, b, z: size}, one from before (or a thumbnail not made yet) the original JPEG as always.
    async fetchPhotos(familyId, ids, size) {
      const d = await call('familyBoxPhotos', size === undefined ? { familyId, ids: [...ids] } : { familyId, ids: [...ids], size });
      const raw = d['photos'] !== null && typeof d['photos'] === 'object' ? (d['photos'] as Record<string, unknown>) : {};
      const out: Record<string, FamilyPhoto> = {};
      for (const id of ids) {
        const p = raw[id] as { h?: unknown; b?: unknown; u?: unknown; z?: unknown } | undefined;
        if (typeof p?.u === 'string') out[id] = { url: p.u };
        else if (typeof p?.b === 'string') {
          try {
            const hash = typeof p.h === 'string' ? p.h : '';
            out[id] = p.z === 'small' || p.z === 'medium' ? { jpeg: base64Bytes(p.b), hash, size: p.z } : { jpeg: base64Bytes(p.b), hash };
          } catch {
            // not a photo
          }
        }
      }
      return out;
    },

    // The first version's list (families/{fid}/boxes/{uid}_{part}). Only parts found by findOldList are deleted: the
    // rules refuse a delete of a part that isn't there (logged as PERMISSION_DENIED).
    deleteOldList: (familyId, uid, part) => deleteDoc(doc(db, `families/${familyId}/boxes`, `${uid}_${part}`)),

    // One read (members may read the family's boxes): the person's own parts still there. From the server only, so an
    // empty cache offline isn't taken for "already gone".
    async findOldList(familyId, uid) {
      const snap = await getDocsFromServer(query(collection(db, `families/${familyId}/boxes`), where('owner', '==', uid)));
      const parts: number[] = [];
      for (const d of snap.docs) {
        const m = /_(\d{1,2})$/.exec(d.id);
        if (m !== null && d.id === `${uid}_${m[1]}`) parts.push(Number(m[1]));
      }
      return parts;
    },
  };
}
