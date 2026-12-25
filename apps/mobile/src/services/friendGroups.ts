// Friend Groups (Todd, 2026-12-01: "functionally a family group, but no one can limit or use each other's advanced
// features", then "Friend Group doesn't share meal plan or grocery list (only recipe box)"). On the server a friend
// group is a families/{fid} doc with kind 'friends', listed in familyMembers/{uid}.friendGroupIds and never the
// current family (Merpenduous/coquina firebase/functions/families.js). Here: each group the person is in, live, with
// its own FamilyBox (the same box as the family's, named by the group's id), plus create / invite / leave / rename.
// No plan, grocery list or meal wishes, no advanced-feature switches and no approval queue.
import { EmailInviteText, FamilyException, FamilyOwners, FriendGroups, MutableStateFlow, type Family, type FamilyBox, type StateFlow } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { doc, getFirestore, onSnapshot, updateDoc } from '@react-native-firebase/firestore';
import { getFunctions, httpsCallable } from './callables';
import { parseFamily } from './familyRemote';

export interface FriendGroup {
  readonly id: string;
  readonly family: Family;
  /** Who started it (or, after they left, who joined first): the only one who removes someone. */
  readonly ownerUid: string | null;
  readonly box: FamilyBox;
}

/** The family box or a friend group's box that Recipes is showing (family photos and Rate follow it). */
export const showingBox = new MutableStateFlow<FamilyBox | null>(null);
/** The friend groups the signed-in person is in, live (Copy to lists them). */
export const friendGroupsNow = new MutableStateFlow<readonly FriendGroup[]>([]);

const FUNCTIONS_REGION = 'us-central1';
const DIDNT_WORK = "That didn't work. Try again.";

async function call(name: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const d = (await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), name, { timeout: 20_000 })(data)).data;
    return d !== null && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? '').replace(/^functions\//, '');
    const raw = (e as { message?: unknown })?.message;
    const m = typeof raw === 'string' ? raw.replace(/^\[[^\]]*\]\s*/, '') : '';
    const told = ['invalid-argument', 'not-found', 'failed-precondition', 'permission-denied', 'resource-exhausted'].includes(code);
    throw new FamilyException(told && m !== '' && m.length < 140 ? m : code === 'unavailable' || code === '' ? "Can't reach Coquina right now. Check the connection and try again." : DIDNT_WORK, code || null);
  }
}

interface Watched {
  readonly flow: MutableStateFlow<Family | null>;
  readonly box: FamilyBox;
  readonly unsub: () => void;
  raw: Record<string, unknown> | null;
}

export class FriendGroupsService {
  private readonly groupsFlow = new MutableStateFlow<readonly FriendGroup[]>([]);
  private readonly watched = new Map<string, Watched>();
  private memberUnsub: (() => void) | null = null;
  private uid: string | null = null;

  constructor(
    private readonly signedInUid: StateFlow<string | null>,
    /** A FamilyBox over one group's doc (the same deps as the family's box). */
    private readonly makeBox: (family: StateFlow<Family | null>) => FamilyBox,
  ) {}

  get groups(): StateFlow<readonly FriendGroup[]> {
    return this.groupsFlow;
  }

  start(): void {
    this.signedInUid.subscribe((u) => this.follow(u));
  }

  private follow(uid: string | null): void {
    if (uid === this.uid) return;
    this.uid = uid;
    this.memberUnsub?.();
    this.memberUnsub = null;
    this.keep([]);
    if (uid === null) return;
    this.memberUnsub = onSnapshot(
      doc(getFirestore(), 'familyMembers', uid),
      (snap) => {
        const v = snap.data()?.['friendGroupIds'];
        const ids = (Array.isArray(v) ? (v as unknown[]) : []).filter((x): x is string => typeof x === 'string' && x !== '');
        this.keep([...new Set(ids)]);
      },
      () => this.keep([]),
    );
  }

  /** One live watch (and one box) per group in [ids]; the rest close. */
  private keep(ids: readonly string[]): void {
    for (const [id, w] of this.watched) {
      if (ids.includes(id)) continue;
      w.unsub();
      w.box.close();
      this.watched.delete(id);
    }
    for (const id of ids) {
      if (this.watched.has(id)) continue;
      const flow = new MutableStateFlow<Family | null>(null);
      const box = this.makeBox(flow);
      const unsub = onSnapshot(
        doc(getFirestore(), 'families', id),
        (snap) => {
          const d = snap.exists() ? (snap.data() ?? {}) : null;
          const w = this.watched.get(id);
          if (w === undefined) return;
          const mine = d !== null && FriendGroups.isFriends(d) && Array.isArray(d['memberUids']) && (d['memberUids'] as unknown[]).includes(this.uid);
          w.raw = mine ? d : null;
          flow.value = mine ? parseFamily(id, d) : null;
          this.publish();
        },
        () => {
          const w = this.watched.get(id);
          if (w !== undefined) w.raw = null;
          flow.value = null;
          this.publish();
        },
      );
      this.watched.set(id, { flow, box, unsub, raw: null });
      box.start();
    }
    this.publish();
  }

  private publish(): void {
    const out: FriendGroup[] = [];
    for (const [id, w] of this.watched) {
      const f = w.flow.value;
      if (f !== null) out.push({ id, family: f, ownerUid: FamilyOwners.ownerOf(w.raw), box: w.box });
    }
    this.groupsFlow.value = out.sort((a, b) => a.family.name.localeCompare(b.family.name));
    friendGroupsNow.value = this.groupsFlow.value;
  }

  /** Starts one (needs a pack, like a family); returns its id. */
  async create(name: string): Promise<string> {
    const d = await call('createFamily', { name, kind: FriendGroups.KIND });
    if (typeof d['familyId'] !== 'string') throw new FamilyException(DIDNT_WORK);
    return d['familyId'];
  }

  /** A fresh 14-day code for the group. */
  async invite(id: string): Promise<{ code: string; expiresAt: number }> {
    const d = await call('familyInvite', { familyId: id });
    if (typeof d['code'] !== 'string') throw new FamilyException(DIDNT_WORK);
    return { code: d['code'], expiresAt: typeof d['expiresAt'] === 'number' ? d['expiresAt'] : 0 };
  }

  /** An invite inside the invitee's app, by their email (only the group's owner; the server never says whether that
   * email has an account). The same callable as a family's, naming this group. */
  async inviteByEmail(id: string, email: string): Promise<void> {
    if (!EmailInviteText.looksLikeEmail(email)) throw new FamilyException(EmailInviteText.BAD_EMAIL, 'invalid-argument');
    await call('inviteByEmail', { family: true, familyId: id, email: email.trim() });
  }

  /** Leave yourself (no uid), or the person who started it removes [uid]. */
  async leave(id: string, uid: string | null = null): Promise<void> {
    await call('leaveFamily', uid === null ? { familyId: id } : { familyId: id, uid });
  }

  async rename(id: string, name: string): Promise<void> {
    await updateDoc(doc(getFirestore(), 'families', id), { name });
  }
}
