// Groups on Firestore plus the joinGroup / inviteToGroup callables (Flutter services/groups/firestore_groups_remote.dart,
// Kotlin FirestoreGroupsRemote.kt; the server is Claude/firebase/functions/groups.js).
//
// Writes are Firestore batches. Firestore's offline cache applies them locally at once (listeners see them) and sends
// them when the phone is back online, so a write is only waited on for WRITE_WAIT_MS: a refusal from the rules comes
// back in that window, an offline phone just keeps the write queued.
import {
  FakeGroupsRemote,
  GroupDocs,
  groupInviteFromDoc,
  GroupRemovalWrites,
  GroupResults,
  GroupsException,
  InviteCodes,
  inviteRotation,
  joinResponse,
  type Closeable,
  type FieldValues,
  type Group,
  type GroupInvite,
  type GroupMember,
  type GroupRecipe,
  type GroupsRemote,
  type InviteRotation,
  type JoinResponse,
  type JsonElement,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { getAuth } from '@react-native-firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocFromCache,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from './callables';

const WRITE_WAIT_MS = 4000;
const CACHE_READ_MS = 1000;
const JOIN_TIMEOUT_S = 15;
const FUNCTIONS_REGION = 'us-central1';
const GENERIC = 'Something went wrong with the group. Try again in a minute.';
const REFUSED = "The server didn't allow that change.";
/** The Functions codes that mean "try again later" (Kotlin's UNAVAILABLE, DEADLINE_EXCEEDED, CANCELLED, INTERNAL). */
const TRANSIENT_FUNCTIONS = new Set(['unavailable', 'deadline-exceeded', 'cancelled', 'internal']);

const ts = (ms: number): unknown => Timestamp.fromMillis(ms);
const fieldValues: FieldValues = {
  delete: () => deleteField(),
  arrayRemove: (...xs) => arrayRemove(...xs),
  arrayUnion: (...xs) => arrayUnion(...xs),
};
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown })?.code;
  return typeof c === 'string' ? c.replace(/^(firestore|functions)\//, '') : '';
};
const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

function within<T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => res(LATE), ms);
    p.then(
      (v) => (clearTimeout(t), res(v)),
      (e) => (clearTimeout(t), rej(e)),
    );
  });
}
const LATE = Symbol('late');

/** Waits briefly for the server; offline = stays queued (fine); a rules refusal becomes a GroupsException. */
async function settle(task: Promise<unknown>): Promise<void> {
  try {
    const r = await within(task, WRITE_WAIT_MS);
    if (r === LATE) task.catch(() => {});
  } catch (e) {
    const code = codeOf(e);
    if (code === 'permission-denied') throw new GroupsException(REFUSED);
    if (code === 'not-found') throw new GroupsException('That group no longer exists.');
    throw new GroupsException(GENERIC, true);
  }
}

/** Fixed client wording per joinGroup error code (server text is never shown). */
export function joinMessage(code: string): string {
  switch (code) {
    case 'not-found':
      return FakeGroupsRemote.NOT_FOUND;
    case 'failed-precondition':
      return FakeGroupsRemote.EXPIRED;
    case 'invalid-argument':
      return GroupResults.BAD_CODE_MESSAGE;
    case 'unauthenticated':
      return GroupResults.SIGN_IN_MESSAGE;
    case 'resource-exhausted':
      return 'That group is full.';
    // joinGroup refuses someone on the group's removedUids list with permission-denied.
    case 'permission-denied':
      return FakeGroupsRemote.REMOVED;
    default:
      return TRANSIENT_FUNCTIONS.has(code) ? GroupResults.OFFLINE_JOIN_MESSAGE : GENERIC;
  }
}

async function callable(name: string, data: Record<string, unknown>): Promise<unknown> {
  const call = httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), name, { timeout: JOIN_TIMEOUT_S * 1000 });
  const r = await within(call(data), (JOIN_TIMEOUT_S + 5) * 1000);
  if (r === LATE) throw Object.assign(new Error('timeout'), { code: 'deadline-exceeded' });
  return (r as { data: unknown }).data;
}

export function firestoreGroupsRemote(): GroupsRemote {
  const db = getFirestore();
  const groupRef = (id: string) => doc(db, GroupDocs.groups, id);
  const inviteRef = (code: string) => doc(db, GroupDocs.invites, code);

  return {
    listenGroups(uid, onGroups, onError): Closeable {
      const unsub = onSnapshot(
        query(collection(db, GroupDocs.groups), where('memberUids', 'array-contains', uid)),
        (snap) => onGroups(snap.docs.map((d) => GroupDocs.parseGroup(d.id, d.data() ?? {})).filter((g): g is Group => g !== null)),
        (e) => onError(asError(e)),
      );
      return { close: () => unsub() };
    },

    listenRecipes(groupId, onRecipes, onError): Closeable {
      const docs = new Map<string, Map<string, JsonElement>>();
      const votes = new Map<string, Record<string, number>>();
      const ratingSubs = new Map<string, () => void>();
      // db review CP-3: the server's copy of every vote in the group (groups/{g}/recipeVotes), read with ONE listener.
      // undefined = not heard yet; null = no built copy (an older server, or no vote since it deployed): then one
      // listener per shared recipe, as before.
      let copy: Map<string, Record<string, number>> | null | undefined;
      // Who said Sounds good (Todd, 2026-12-02), from the same copy docs (groupSoundsGood writes it).
      let soundsGood = new Map<string, Record<string, number>>();
      let closed = false;
      const emit = (): void => {
        const out: GroupRecipe[] = [];
        for (const [id, fields] of docs) {
          const r = GroupDocs.parseRecipe(groupId, id, fields, (copy ? copy.get(id) : votes.get(id)) ?? {}, soundsGood.get(id) ?? {});
          if (r !== null) out.push(r);
        }
        onRecipes(out);
      };
      const closeRatings = (ids: readonly string[]): void => {
        for (const id of ids) {
          ratingSubs.get(id)?.();
          ratingSubs.delete(id);
          votes.delete(id);
        }
      };
      // Per-recipe listeners only while there is no built copy.
      const syncRatings = (): void => {
        if (copy !== null) {
          closeRatings([...ratingSubs.keys()]);
          return;
        }
        closeRatings([...ratingSubs.keys()].filter((k) => !docs.has(k)));
        for (const id of [...docs.keys()].filter((k) => !ratingSubs.has(k))) {
          ratingSubs.set(
            id,
            onSnapshot(
              collection(db, GroupDocs.ratingsPath(groupId, id)),
              (rs) => {
                if (closed) return;
                const v: Record<string, number> = {};
                for (const d of rs.docs) {
                  const n = GroupDocs.parseVote(d.data() ?? {});
                  if (n !== null) v[d.id] = n;
                }
                votes.set(id, v);
                emit();
              },
              () => {},
            ),
          );
        }
      };
      const unsubCopy = onSnapshot(
        collection(db, GroupDocs.votesCopyPath(groupId)),
        (snap) => {
          if (closed) return;
          const copyDocs = snap.docs.map((d) => ({ id: d.id, data: d.data() ?? {} }));
          copy = GroupDocs.parseVotesCopy(copyDocs);
          soundsGood = GroupDocs.parseSoundsGoodCopy(copyDocs);
          syncRatings();
          emit();
        },
        // Refused (rules from before the copy) or failed: per-recipe listeners.
        () => {
          if (closed) return;
          copy = null;
          syncRatings();
          emit();
        },
      );
      const unsub = onSnapshot(
        collection(db, GroupDocs.recipesPath(groupId)),
        (snap) => {
          if (closed) return;
          docs.clear();
          for (const d of snap.docs) docs.set(d.id, GroupDocs.jsonFields(d.data() ?? {}));
          if (copy !== undefined) syncRatings();
          emit();
        },
        (e) => onError(asError(e)),
      );
      return {
        close: () => {
          closed = true;
          unsub();
          unsubCopy();
          for (const s of ratingSubs.values()) s();
          ratingSubs.clear();
        },
      };
    },

    async createGroup(g: Group, creator: GroupMember): Promise<void> {
      const batch = writeBatch(db);
      batch.set(groupRef(g.id), GroupDocs.groupData(g, creator, serverTimestamp(), ts));
      if (g.inviteCode !== null) batch.set(inviteRef(g.inviteCode), GroupDocs.inviteData(g.id, creator.uid, g.inviteExpiresAt ?? 0, serverTimestamp(), ts));
      await settle(batch.commit());
    },

    rename: (groupId, name) => settle(updateDoc(groupRef(groupId), { name })),

    /** Leaving (uid = me): just my entry goes. Removing someone else (the owner): their entry goes, they join
     * removedUids (joinGroup refuses them from then on) and the invite is rotated, in one batch. */
    async removeMember(groupId: string, uid: string, rotation?: InviteRotation | null): Promise<InviteRotation | null> {
      let me: string | null = null;
      try {
        me = getAuth(getApp()).currentUser?.uid ?? null;
      } catch {
        me = null;
      }
      if (me === null || me === uid) {
        await settle(updateDoc(groupRef(groupId), GroupRemovalWrites.leaveUpdate(uid, fieldValues)));
        return null;
      }
      let oldCode = rotation?.oldCode ?? null;
      if (oldCode === null) {
        try {
          const cached = await within(getDocFromCache(groupRef(groupId)), CACHE_READ_MS);
          const c = cached === LATE ? undefined : cached.data()?.['inviteCode'];
          oldCode = typeof c === 'string' ? c : null;
        } catch {
          oldCode = null;
        }
      }
      const newCode = rotation?.newCode ?? InviteCodes.generate();
      const expiresAt = rotation?.expiresAt ?? Date.now() + InviteCodes.EXPIRY_MILLIS;
      const batch = writeBatch(db);
      batch.update(groupRef(groupId), GroupRemovalWrites.removalUpdate(uid, newCode, expiresAt, fieldValues, ts));
      if (oldCode !== null && oldCode !== newCode) batch.delete(inviteRef(oldCode));
      batch.set(inviteRef(newCode), GroupDocs.inviteData(groupId, me, expiresAt, serverTimestamp(), ts));
      await settle(batch.commit());
      return inviteRotation(oldCode, newCode, expiresAt);
    },

    async deleteGroup(groupId: string, inviteCode: string | null): Promise<void> {
      const batch = writeBatch(db);
      batch.delete(groupRef(groupId));
      if (inviteCode !== null) batch.delete(inviteRef(inviteCode));
      await settle(batch.commit());
    },

    async replaceInvite(groupId, oldCode, newCode, createdBy, expiresAt): Promise<void> {
      const batch = writeBatch(db);
      batch.update(groupRef(groupId), { inviteCode: newCode, inviteExpiresAt: ts(expiresAt) });
      if (oldCode !== null) batch.delete(inviteRef(oldCode));
      batch.set(inviteRef(newCode), GroupDocs.inviteData(groupId, createdBy, expiresAt, serverTimestamp(), ts));
      await settle(batch.commit());
    },

    /** Todd's change (1.0.3): a server read first, so an offline phone fails here (the vote keeps showing) instead of
     * queueing a delete that would land some time later. */
    async clearVote(groupId: string, recipeId: string, uid: string): Promise<void> {
      const ref = doc(db, GroupDocs.ratingsPath(groupId, recipeId), uid);
      const r = await within(getDocFromServer(ref), WRITE_WAIT_MS);
      if (r === LATE) throw new GroupsException(GENERIC, true);
      await settle(deleteDoc(ref));
    },

    listenInvites(uid, onInvites, onError): Closeable {
      const unsub = onSnapshot(
        query(collection(db, 'groupInvites'), where('toUid', '==', uid)),
        (snap) => onInvites(snap.docs.map((d) => groupInviteFromDoc(d.id, d.data() ?? {})).filter((i): i is GroupInvite => i !== null)),
        (e) => onError(asError(e)),
      );
      return { close: () => unsub() };
    },

    async invite(groupId: string, toUid: string): Promise<void> {
      try {
        await callable('inviteToGroup', { groupId, toUid });
      } catch (e) {
        const code = codeOf(e);
        const m = (e as { message?: unknown })?.message;
        const message = typeof m === 'string' ? m.replace(/^\[[^\]]*\]\s*/, '') : null;
        if (code === '') throw new GroupsException(GroupResults.OFFLINE_JOIN_MESSAGE, true);
        // The server's own words (fixed wording in functions/groups.js); 'not-found' also = an older server without it.
        throw new GroupsException(
          code === 'not-found' && (message === null || !message.includes('group')) ? "In-app invites aren't ready yet. Use Share invite to send the link." : (message ?? GENERIC),
          TRANSIENT_FUNCTIONS.has(code),
        );
      }
    },

    /** Todd (2026-12-02): your own Sounds good on a shared recipe (functions groupVotes.js groupSoundsGood). */
    async soundsGood(groupId: string, recipeId: string, on: boolean): Promise<void> {
      try {
        await callable('groupSoundsGood', { groupId, recipeId, on });
      } catch (e) {
        const code = codeOf(e);
        const m = (e as { message?: unknown })?.message;
        const message = typeof m === 'string' ? m.replace(/^\[[^\]]*\]\s*/, '') : null;
        if (code === '') throw new GroupsException(GroupResults.OFFLINE_JOIN_MESSAGE, true);
        // 'not-found' without "recipe" in it: a server from before the callable.
        throw new GroupsException(code === 'not-found' && (message === null || !message.includes('recipe')) ? "Sounds good in groups isn't ready yet." : (message ?? GENERIC), TRANSIENT_FUNCTIONS.has(code));
      }
    },

    /** 2026-12-01: the server answers the same whether or not that email has an account; only caller errors come back. */
    async inviteByEmail(groupId: string, email: string): Promise<void> {
      try {
        await callable('inviteByEmail', { groupId, email });
      } catch (e) {
        const code = codeOf(e);
        const m = (e as { message?: unknown })?.message;
        const message = typeof m === 'string' ? m.replace(/^\[[^\]]*\]\s*/, '') : null;
        if (code === '') throw new GroupsException(GroupResults.OFFLINE_JOIN_MESSAGE, true);
        throw new GroupsException(
          code === 'not-found' && (message === null || !message.includes('group')) ? "Invites by email aren't ready yet. Use Share invite to send the link." : (message ?? GENERIC),
          TRANSIENT_FUNCTIONS.has(code),
        );
      }
    },

    dismissInvite: (inviteId) => settle(deleteDoc(doc(db, 'groupInvites', inviteId))),

    async join(code: string): Promise<JoinResponse> {
      let data: unknown;
      try {
        data = await callable('joinGroup', { code });
      } catch (e) {
        const c = codeOf(e);
        if (c === '') throw new GroupsException(GroupResults.OFFLINE_JOIN_MESSAGE, true);
        throw new GroupsException(joinMessage(c), TRANSIENT_FUNCTIONS.has(c));
      }
      return parseJoin(data);
    },
  };
}

/** The callable's answer: {groupId, name, alreadyMember}. */
export function parseJoin(data: unknown): JoinResponse {
  if (data === null || typeof data !== 'object') throw new GroupsException(GENERIC);
  const d = data as Record<string, unknown>;
  if (typeof d['groupId'] !== 'string') throw new GroupsException(GENERIC);
  return joinResponse(d['groupId'], typeof d['name'] === 'string' ? d['name'] : 'the group', d['alreadyMember'] === true);
}
