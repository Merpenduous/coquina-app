// Cook Together on Firestore (Flutter services/cooktogether/firestore_cook_together_remote.dart): listeners and plain
// writes only, no Cloud Functions. Writes are awaited for writeWaitMs only: a rules refusal comes back in that window,
// an offline phone keeps the write queued. A session start must reach the server within startWaitMs or it is
// withdrawn (CookTogetherServer.awaitServer). Pending server times read as now (the parsers' fallback).
import {
  CookTogetherDocs,
  CookTogetherException,
  CookTogetherServer,
  CookSessionStatuses,
  listedSessions,
  type CookProgress,
  type CookSession,
  type CookTogetherRemote,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from '@react-native-firebase/firestore';

const codeOf = (e: unknown): string | null => (e !== null && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null);

async function mapErrors<T>(refusedMessage: string, block: () => Promise<T>): Promise<T> {
  try {
    return await block();
  } catch (e) {
    if (e instanceof CookTogetherException) throw e;
    const code = codeOf(e);
    if (code === 'permission-denied' || code === 'firestore/permission-denied') throw new CookTogetherException(refusedMessage);
    throw new CookTogetherException(CookTogetherServer.generic);
  }
}

/** Waits up to writeWaitMs; after that the write stays queued and the call returns. */
const settle = (task: Promise<void>): Promise<void> =>
  mapErrors(CookTogetherServer.refused, async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CookTogetherServer.writeWaitMs);
    });
    try {
      await Promise.race([task, wait]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    task.catch(() => {});
  });

export function firestoreCookTogetherRemote(now: () => number = () => Date.now()): CookTogetherRemote {
  const db = () => getFirestore(getApp());
  const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));
  return {
    listenOpenSessions(groupId, onSessions, onError) {
      // endsAt only (not status too): one range field needs no composite index. Status is filtered by listedSessions.
      const q = query(collection(db(), CookTogetherDocs.sessionsPath(groupId)), where('endsAt', '>', Timestamp.fromMillis(now())));
      const unsub = onSnapshot(
        q,
        (snap) => {
          const parsed: CookSession[] = [];
          for (const d of snap.docs) {
            const s = CookTogetherDocs.parseSession(groupId, d.id, d.data() ?? {}, now());
            if (s !== null) parsed.push(s);
          }
          onSessions(listedSessions(parsed, now()));
        },
        (e) => onError(asError(e)),
      );
      return { close: unsub };
    },
    listenSession(groupId, sessionId, onSession, onError) {
      const unsub = onSnapshot(
        doc(db(), CookTogetherDocs.sessionsPath(groupId), sessionId),
        (snap) => onSession(snap.exists() ? CookTogetherDocs.parseSession(groupId, snap.id, snap.data() ?? {}, now()) : null),
        (e) => onError(asError(e)),
      );
      return { close: unsub };
    },
    listenProgress(groupId, sessionId, onProgress, onError) {
      const unsub = onSnapshot(
        collection(db(), CookTogetherDocs.progressPath(groupId, sessionId)),
        (snap) => {
          const out: CookProgress[] = [];
          for (const d of snap.docs) {
            const p = CookTogetherDocs.parseProgress(d.id, d.data() ?? {}, now());
            if (p !== null) out.push(p);
          }
          onProgress(out);
        },
        (e) => onError(asError(e)),
      );
      return { close: unsub };
    },
    async startSession(groupId, recipeId, r, hostUid, hostName, endsAt) {
      const ref = doc(collection(db(), CookTogetherDocs.sessionsPath(groupId)));
      const write = setDoc(ref, CookTogetherDocs.sessionData(recipeId, r, hostUid, hostName, endsAt, serverTimestamp(), (ms) => Timestamp.fromMillis(ms)));
      // A start must reach the server: a queued one shows the host a session no cook can see. Not confirmed in time:
      // withdraw it and say so.
      await CookTogetherServer.awaitServer(
        CookTogetherServer.startWaitMs,
        () => mapErrors(CookTogetherServer.startRefused, () => write),
        () => void deleteDoc(ref).catch(() => {}),
      );
      return ref.id;
    },
    endSession: (groupId, sessionId) =>
      settle(updateDoc(doc(db(), CookTogetherDocs.sessionsPath(groupId), sessionId), { status: CookSessionStatuses.wire('ENDED') })),
    writeProgress: (groupId, sessionId, uid, update) =>
      settle(setDoc(doc(db(), CookTogetherDocs.progressPath(groupId, sessionId), uid), CookTogetherDocs.progressData(update, serverTimestamp()))),
  };
}
