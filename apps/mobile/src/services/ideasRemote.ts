// The ideas board on Firestore (Flutter services/ideas/ideas.dart FirestoreIdeasRemote): ideas/{id},
// ideas/{id}/votes/{uid} {value: 1 | -1, at}, ideaPosts/{uid} (one idea a minute; the rules check it). The counts move
// only with the vote doc, in the same batch, as the rules require.
import { IdeaProblem, Ideas, IdeaVote, type Idea, type IdeasRemote } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { collection, doc, getDoc, getFirestore, increment, limit, onSnapshot, query, serverTimestamp, updateDoc, where, writeBatch } from '@react-native-firebase/firestore';

const db = () => getFirestore(getApp());

function ideaOf(d: { id: string; data(): unknown }): Idea {
  const m = (d.data() ?? {}) as Record<string, unknown>;
  const at = m['createdAt'] as { toMillis?: () => number } | null | undefined;
  return Ideas.fromFields(d.id, m, at !== null && at !== undefined && typeof at.toMillis === 'function' ? at.toMillis() : null);
}

export function firestoreIdeasRemote(): IdeasRemote {
  return {
    watch(all, onValue, onError) {
      const base = collection(db(), 'ideas');
      // Sorted on the phone: no composite index to deploy, and the board is small.
      const q = all ? query(base, limit(300)) : query(base, where('hidden', '==', false), limit(300));
      return onSnapshot(
        q,
        (s) => onValue(s.docs.map(ideaOf)),
        () => onError(),
      );
    },
    async myVotes(uid, ids) {
      const got = await Promise.all(
        ids.map(async (id) => {
          try {
            const d = await getDoc(doc(db(), `ideas/${id}/votes/${uid}`));
            return d.exists() ? IdeaVote.of((d.data() as Record<string, unknown> | undefined)?.['value']) : 0;
          } catch {
            return 0;
          }
        }),
      );
      const out = new Map<string, number>();
      ids.forEach((id, i) => {
        if (got[i] !== 0) out.set(id, got[i]!);
      });
      return out;
    },
    async post(uid, firstName, title, detail) {
      const b = writeBatch(db());
      b.set(doc(collection(db(), 'ideas')), {
        title: title.trim(),
        detail: detail.trim(),
        uid,
        firstName,
        createdAt: serverTimestamp(),
        votes: 0,
        up: 0,
        down: 0,
        score: 0,
        status: 'new',
        hidden: false,
      });
      b.set(doc(db(), `ideaPosts/${uid}`), { last: serverTimestamp() });
      try {
        await b.commit();
      } catch (e) {
        const code = (e as { code?: string }).code ?? '';
        throw new IdeaProblem(code.endsWith('permission-denied') ? 'One idea a minute, please. Try again shortly.' : "Couldn't post that just now. Check your connection.");
      }
    },
    async vote(uid, idea, from, to) {
      if (from === to) return;
      const b = writeBatch(db());
      const ref = doc(db(), `ideas/${idea.id}`);
      if (idea.oldShape) {
        // An old-shape idea: its counts written out in full (the rules check them against up = votes, down = 0).
        const n = Ideas.withVote(idea, from, to);
        b.update(ref, { up: n.up, down: n.down, score: Ideas.score(n), votes: Ideas.score(n) });
      } else {
        const [du, dd] = IdeaVote.delta(from, to);
        b.update(ref, { up: increment(du), down: increment(dd), score: increment(du - dd), votes: increment(du - dd) });
      }
      const v = doc(db(), `ideas/${idea.id}/votes/${uid}`);
      if (to === 0) b.delete(v);
      else b.set(v, { value: to, at: serverTimestamp() });
      try {
        await b.commit();
      } catch {
        throw new IdeaProblem("Couldn't count that vote just now.");
      }
    },
    async setStatus(ideaId, status) {
      await updateDoc(doc(db(), `ideas/${ideaId}`), { status });
    },
    async setHidden(ideaId, hidden) {
      await updateDoc(doc(db(), `ideas/${ideaId}`), { hidden });
    },
    watchMine(uid, onValue) {
      return onSnapshot(
        query(collection(db(), 'ideas'), where('uid', '==', uid), limit(50)),
        (s) => onValue(s.docs.map(ideaOf)),
        () => {}, // old rules: refused, so nothing of mine is waiting
      );
    },
    async moderate(ideaId, approve) {
      await updateDoc(doc(db(), `ideas/${ideaId}`), {
        moderation: approve ? 'approved' : 'rejected',
        moderationReason: approve ? 'ok' : 'todd',
        moderatedAt: serverTimestamp(),
        hidden: !approve,
      });
    },
  };
}
