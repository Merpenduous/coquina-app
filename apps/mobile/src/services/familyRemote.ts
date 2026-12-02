// Family on Firestore plus the callables in Claude/firebase/functions/families.js (Flutter
// services/family/firestore_family_remote.dart). Membership is never written from here (the rules refuse it): create,
// invite, join, leave, switch and the entitlement check are callables. Recipe snapshots and wishes are plain writes that
// Firestore's offline cache queues; a write is only waited on briefly, like the groups.
import {
  FamilyException,
  FamilyLinks,
  FamilyDelta,
  FamilyDeltaCursors,
  FamilyRecipes,
  MealWishes,
  family as makeFamily,
  familyChoice,
  familyInvite,
  familyMember,
  familyInviteToFromDoc,
  type Closeable,
  type FamilyInviteTo,
  type Family,
  type FamilyChoice,
  type FamilyMember,
  type FamilyRecipe,
  type FamilyRemote,
  type MealWish,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocsFromCache,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,

} from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';

const WRITE_WAIT_MS = 4000;
const CALL_TIMEOUT_S = 20;
const FUNCTIONS_REGION = 'us-central1';
const OFFLINE = "Can't reach Coquina right now. Check the connection and try again.";
const DIDNT_WORK = "That didn't work. Try again.";

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown })?.code;
  return typeof c === 'string' ? c.replace(/^(firestore|functions)\//, '') : '';
};
const LATE = Symbol('late');
function within<T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => res(LATE), ms);
    p.then(
      (v) => (clearTimeout(t), res(v)),
      (e) => (clearTimeout(t), rej(e)),
    );
  });
}

/** families/{fid}: {name, members: {uid: {name, photoUrl}}, memberUids, entitled, syncUntil, advancedOff}. */
export function parseFamily(id: string, d: Readonly<Record<string, unknown>>): Family | null {
  const members = d['members'];
  if (members === null || typeof members !== 'object' || Array.isArray(members)) return null;
  const list: FamilyMember[] = [];
  for (const [uid, m] of Object.entries(members as Record<string, unknown>)) {
    if (m === null || typeof m !== 'object') continue;
    const n = (m as Record<string, unknown>)['name'];
    const p = (m as Record<string, unknown>)['photoUrl'];
    list.push(familyMember(uid, typeof n === 'string' && n !== '' ? n : 'Member', typeof p === 'string' ? p : null));
  }
  list.sort((a, b) => {
    const x = a.name.toLowerCase();
    const y = b.name.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const name = d['name'];
  // 2026-12-02: syncUntil (a Timestamp, written by the server) = when the family's 12-month sync window ends.
  const until = d['syncUntil'] as { toMillis?: () => number } | null | undefined;
  const syncUntil = until !== null && typeof until === 'object' && typeof until.toMillis === 'function' ? until.toMillis() : null;
  return makeFamily(id, typeof name === 'string' && name !== '' ? name : 'Our family', list, { entitled: d['entitled'] === true, advancedOff: d['advancedOff'] === true, syncUntil });
}

/** The server's own sentences for the cases it explains; a fixed line for the rest. */
function messageOf(e: unknown): string {
  const code = codeOf(e);
  switch (code) {
    case 'invalid-argument':
    case 'not-found':
    case 'failed-precondition':
    case 'permission-denied':
    case 'already-exists':
    case 'resource-exhausted': {
      const raw = (e as { message?: unknown })?.message;
      const m = typeof raw === 'string' ? raw.replace(/^\[[^\]]*\]\s*/, '') : '';
      return m !== '' && m.length < 120 ? m : DIDNT_WORK;
    }
    case 'unavailable':
    case 'deadline-exceeded':
    case '':
      return OFFLINE;
    case 'unauthenticated':
      return 'Sign in first.';
    default:
      return DIDNT_WORK;
  }
}

async function call(name: string, data: Record<string, unknown>): Promise<unknown> {
  try {
    const fn = httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), name, { timeout: CALL_TIMEOUT_S * 1000 });
    const r = await within(fn(data), (CALL_TIMEOUT_S + 5) * 1000);
    if (r === LATE) throw new FamilyException(OFFLINE, 'unavailable');
    return (r as { data: unknown }).data;
  } catch (e) {
    if (e instanceof FamilyException) throw e;
    throw new FamilyException(messageOf(e), codeOf(e) || 'unavailable');
  }
}

async function settle(task: Promise<unknown>): Promise<void> {
  try {
    const r = await within(task, WRITE_WAIT_MS);
    if (r === LATE) task.catch(() => {}); // offline: Firestore keeps it queued
  } catch (e) {
    const code = codeOf(e);
    throw new FamilyException(code === 'permission-denied' ? "You're not in that family any more." : OFFLINE, code);
  }
}

/**
 * db review CP-4: a family collection read by `_m` (core family/familyDelta.ts, the website's delta.js). [onDocs] gets
 * every document (id -> data) each time something changes. Whole the first time and every 30 days; otherwise
 * Firestore's own cache on the phone plus the documents stamped at or after the last mark. Without [cursors] (tests),
 * or for any other path, it is a plain whole-collection listener as before.
 */
function listenByStamp(
  db: ReturnType<typeof getFirestore>,
  path: string,
  cursors: FamilyDeltaCursors | null,
  now: () => number,
  onDocs: (docs: ReadonlyMap<string, Record<string, unknown>>) => void,
): () => void {
  const col = collection(db, path);
  let stopped = false;
  const unsubs: (() => void)[] = [];
  const stopAll = (): void => {
    for (const u of unsubs.splice(0)) u();
  };
  const full = (): void => {
    stopAll();
    let fullAt: number | null = null;
    unsubs.push(
      onSnapshot(
        col,
        { includeMetadataChanges: true },
        (snap) => {
          if (stopped) return;
          onDocs(new Map(snap.docs.map((d) => [d.id, (d.data() ?? {}) as Record<string, unknown>])));
          if (cursors === null || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
          // The first answer from the server holds every document: the whole read is done.
          fullAt ??= now();
          const mark = FamilyDelta.newestStamp(snap.docs.map((d) => d.data()));
          cursors.set(path, { s: mark?.s ?? 0, ns: mark?.ns ?? 0, n: snap.size, full: fullAt });
        },
        () => {},
      ),
    );
  };
  const plan = cursors !== null && FamilyDelta.isDeltaPath(path) ? FamilyDelta.planFor(cursors.get(path), now()) : { mode: 'full' as const };
  if (plan.mode === 'full' || cursors === null) {
    full();
  } else {
    const c = plan.cursor;
    getDocsFromCache(col)
      .then((cached) => {
        if (stopped) return;
        // Fewer documents here than the last read saw: the cache was cleared or trimmed. Read it whole.
        if (cached.size < c.n) {
          cursors.set(path, null);
          full();
          return;
        }
        const docs = new Map(cached.docs.map((d) => [d.id, (d.data() ?? {}) as Record<string, unknown>]));
        let mark: { s: number; ns: number } | null = { s: c.s, ns: c.ns };
        onDocs(new Map(docs));
        // At or after the mark: the newest document seen comes again (one read), and nothing stamped in the same
        // instant can be skipped.
        unsubs.push(
          onSnapshot(
            query(col, where('_m', '>=', new Timestamp(c.s, c.ns))),
            (snap) => {
              if (stopped) return;
              const changes = snap.docChanges().filter((x) => x.type !== 'removed');
              for (const x of changes) docs.set(x.doc.id, (x.doc.data() ?? {}) as Record<string, unknown>);
              if (changes.length > 0) onDocs(new Map(docs));
              if (snap.metadata.fromCache) return;
              mark = FamilyDelta.laterOf(mark, FamilyDelta.newestStamp(snap.docs.map((d) => d.data())));
              cursors.set(path, { s: mark?.s ?? 0, ns: mark?.ns ?? 0, n: docs.size, full: c.full });
            },
            () => {},
          ),
        );
      })
      .catch(() => {
        if (!stopped) full();
      });
  }
  return () => {
    stopped = true;
    stopAll();
  };
}

export function firestoreFamilyRemote(now: () => number = () => Date.now(), cursors: FamilyDeltaCursors | null = null): FamilyRemote {
  const db = getFirestore();
  return {
    listenFamily(uid, onFamily, onError): Closeable {
      let familyUnsub: (() => void) | null = null;
      let watching: string | null | undefined;
      const memberUnsub = onSnapshot(
        doc(db, 'familyMembers', uid),
        (snap) => {
          const fid = snap.data()?.['familyId'];
          const id = typeof fid === 'string' && fid !== '' ? fid : null;
          if (id === watching) return;
          watching = id;
          familyUnsub?.();
          familyUnsub = null;
          if (id === null) return onFamily(null);
          familyUnsub = onSnapshot(
            doc(db, 'families', id),
            (f) => onFamily(f.exists() ? parseFamily(f.id, f.data() ?? {}) : null),
            // Removed meanwhile: the rules stop the read before familyMembers says so. Treat it as no family.
            () => onFamily(null),
          );
        },
        (e) => onError(e instanceof Error ? e : new Error(String(e))),
      );
      return {
        close: () => {
          memberUnsub();
          familyUnsub?.();
        },
      };
    },

    listenRecipes(familyId, onRecipes): Closeable {
      const unsub = listenByStamp(db, `families/${familyId}/recipes`, cursors, now, (docs) => {
        const out = new Map<string, FamilyRecipe>();
        for (const [id, data] of docs) {
          const r = FamilyRecipes.fromDoc(id, data);
          if (r !== null) out.set(id, r);
        }
        onRecipes(out);
      });
      return { close: () => unsub() };
    },

    listenWishes(familyId, onWishes): Closeable {
      const unsub = listenByStamp(db, `families/${familyId}/mealWishes`, cursors, now, (docs) => {
        const wishes: MealWish[] = [];
        for (const [id, data] of docs) {
          const w = MealWishes.fromDoc(id, data);
          if (w !== null) wishes.push(w);
        }
        onWishes(wishes.sort((a, b) => b.wishedAt - a.wishedAt));
      });
      return { close: () => unsub() };
    },

    async create(name) {
      // 1.0.41: keep = add to the families the person is already in.
      const d = await call('createFamily', { name, keep: true });
      const id = d !== null && typeof d === 'object' ? (d as Record<string, unknown>)['familyId'] : null;
      if (typeof id !== 'string') throw new FamilyException(DIDNT_WORK);
      return id;
    },

    async invite() {
      const d = await call('familyInvite', {});
      if (d === null || typeof d !== 'object' || typeof (d as Record<string, unknown>)['code'] !== 'string') throw new FamilyException(DIDNT_WORK);
      const o = d as Record<string, unknown>;
      const code = o['code'] as string;
      const at = o['expiresAt'];
      const link = o['link'];
      return familyInvite(code, typeof at === 'number' ? Math.trunc(at) : 0, typeof link === 'string' ? link : FamilyLinks.LINK_BASE + code);
    },

    listenInvites(uid, onInvites): Closeable {
      const unsub = onSnapshot(
        query(collection(db, 'familyInvitesTo'), where('toUid', '==', uid)),
        (snap) => onInvites(snap.docs.map((d) => familyInviteToFromDoc(d.id, d.data() ?? {})).filter((i): i is FamilyInviteTo => i !== null)),
        () => onInvites([]),
      );
      return { close: () => unsub() };
    },

    async inviteTo(familyId, toUid) {
      await call('familyInviteTo', { familyId, toUid });
    },

    async inviteByEmail(familyId, email) {
      await call('inviteByEmail', { family: true, familyId, email });
    },

    async dismissInvite(inviteId) {
      await settle(deleteDoc(doc(db, 'familyInvitesTo', inviteId)));
    },

    async join(code) {
      const d = await call('joinFamily', { code, keep: true });
      const o = d !== null && typeof d === 'object' ? (d as Record<string, unknown>) : {};
      const name = o['name'];
      // 2026-12-01: a friend group's code joins that group (it sits beside the family; services/friendGroups.ts).
      if (o['kind'] === 'friends' && typeof o['familyId'] === 'string') {
        return { friends: true as const, familyId: o['familyId'], name: typeof name === 'string' ? name : 'the group' };
      }
      return typeof name === 'string' ? name : 'the family';
    },

    async leave(f = {}) {
      const data: Record<string, unknown> = {};
      if (f.uid != null) data['uid'] = f.uid;
      if (f.familyId != null) data['familyId'] = f.familyId;
      await call('leaveFamily', data);
    },

    async switchTo(familyId) {
      await call('switchFamily', { familyId });
    },

    listenChoices(uid, onChoices): Closeable {
      let gen = 0;
      const unsub = onSnapshot(
        doc(db, 'familyMembers', uid),
        (snap) => {
          const d = snap.data();
          const ids = (Array.isArray(d?.['familyIds']) ? (d!['familyIds'] as unknown[]) : []).filter((x): x is string => typeof x === 'string' && x !== '');
          const cur = d?.['familyId'];
          if (typeof cur === 'string' && cur !== '' && !ids.includes(cur)) ids.push(cur);
          const n = ++gen;
          void (async () => {
            const out: FamilyChoice[] = [];
            for (const id of ids) {
              try {
                const f = await getDoc(doc(db, 'families', id));
                const name = f.data()?.['name'];
                if (f.exists()) out.push(familyChoice(id, typeof name === 'string' && name !== '' ? name : 'Our family'));
              } catch {
                // removed meanwhile (the rules stop the read): left out
              }
            }
            if (n === gen) onChoices(out);
          })();
        },
        () => onChoices([]),
      );
      return { close: () => unsub() };
    },

    async refreshEntitlement() {
      const d = await call('familyStatus', {});
      return d !== null && typeof d === 'object' && (d as Record<string, unknown>)['entitled'] === true;
    },

    rename: (familyId, name) => settle(updateDoc(doc(db, 'families', familyId), { name })),

    setAdvancedOff: (familyId, off) => settle(updateDoc(doc(db, 'families', familyId), { advancedOff: off })),

    // `_m`: readers ask for these by it (db review CP-4).
    putRecipe: (familyId, r) => settle(setDoc(doc(db, `families/${familyId}/recipes`, r.id), { ...FamilyRecipes.toDoc(r), _m: serverTimestamp() }, { merge: true })),

    putWish(familyId, w, deleted = false) {
      const at = now();
      // A removal keeps no content (privacy, 2026-12-02): every field but the id is cleared with the same stamp.
      const fields: Record<string, unknown> = deleted
        ? { ...Object.fromEntries(Object.keys(MealWishes.fields(w)).filter((k) => k !== 'id').map((k) => [k, null])), isDeleted: true }
        : { ...MealWishes.fields(w), isDeleted: false };
      // Per-field last write wins, like personal sync: each field carries its own stamp in _ts.
      const data = { ...fields, _ts: Object.fromEntries(Object.keys(fields).map((k) => [k, at])), _m: serverTimestamp() };
      return settle(setDoc(doc(db, `families/${familyId}/mealWishes`, w.id), data, { merge: true }));
    },
  };
}
