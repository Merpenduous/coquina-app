// Port of coquina_flutter lib/services/groups/group_docs.dart and groups_cache.dart (Kotlin GroupDocs.kt,
// GroupsCache.kt): group documents <-> domain objects, and the offline copy of groups.
//
// GroupDocs is pure: the caller passes the Firestore values it needs (a Timestamp maker, the server-time marker), so
// this is tested without Firestore. A Timestamp is read from any SDK's shape (toMillis(), or seconds + nanoseconds).
//
// The cache is `filesDir/groups/<uid>.json`, the SAME file the Kotlin and Flutter apps wrote (kotlinx JSON with
// encodeDefaults = false), so a cache from before the update is read after it. A damaged file reads as empty.
import { SyncMappers } from '../data/syncOutboxWriter';
import { FileText, type FilePort } from '../data/filePort';
import { obj, opt, req, str, int32, long, type Json } from '../kotlin/kxDecode';
import { kotlinDoubleToLong } from '../kotlin/numbers';
import { kotlinJsonEncode } from '../kotlin/json';
import { kx, KxLiteral, type JsonElement } from '../kotlin/jsonElement';
import { KotlinChar, kotlinIsBlank } from '../kotlin/strings';
import { copyRecipe, MY_BOX, type Recipe } from '../model/models';
import { fromFirestore } from '../sync/firestoreValues';
import {
  copyGroupRecipe,
  group,
  groupFromJson,
  groupMember,
  groupRecipe,
  groupRecipeEquals,
  groupRecipeFromJson,
  groupRecipeToJson,
  groupToJson,
  groupEquals,
  type Group,
  type GroupMember,
  type GroupRecipe,
} from './groups';

/** Epoch millis -> the SDK's Timestamp (firestore.Timestamp.fromMillis in the app). */
export type TimestampOf = (ms: number) => unknown;

const DELETED = 'isDeleted';

export const GroupDocs = {
  groups: 'groups',
  invites: 'invites',
  ownerUid: 'ownerUid',
  ownerName: 'ownerName',
  sharedAt: 'sharedAt',
  stars: 'stars',
  at: 'at',

  recipesPath: (groupId: string): string => `groups/${groupId}/recipes`,
  ratingsPath: (groupId: string, recipeId: string): string => `groups/${groupId}/recipes/${recipeId}/ratings`,
  /** The server's copy of every vote in a group (db review CP-3, functions/groupVotes.js): read with one listener. */
  votesCopyPath: (groupId: string): string => `groups/${groupId}/recipeVotes`,

  /** Kotlin `millis(v)`: Timestamp / Date -> epoch millis, a number -> toLong (a double truncates), anything else 0. */
  millis(v: unknown): number {
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number') return Number.isInteger(v) ? v : Number(kotlinDoubleToLong(v));
    if (v !== null && typeof v === 'object') {
      const t = v as { toMillis?: () => number; seconds?: unknown; nanoseconds?: unknown };
      if (typeof t.toMillis === 'function') return t.toMillis();
      if (typeof t.seconds === 'number' && typeof t.nanoseconds === 'number') return t.seconds * 1000 + Math.floor(t.nanoseconds / 1_000_000);
    }
    return 0;
  },

  parseGroup(id: string, data: Readonly<Record<string, unknown>>): Group | null {
    const name = data['name'];
    if (typeof name !== 'string') return null;
    const owner = data[GroupDocs.ownerUid];
    if (typeof owner !== 'string') return null;
    const raw = data['members'];
    const members: GroupMember[] = [];
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [uid, v] of Object.entries(raw as Record<string, unknown>)) {
        const m = v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
        const n = m?.['name'];
        const photo = m?.['photoUrl'];
        members.push(
          groupMember(uid, typeof n === 'string' && !kotlinIsBlank(n) ? n : 'Member', {
            photoUrl: typeof photo === 'string' ? photo : null,
            role: uid === owner || m?.['role'] === 'owner' ? 'OWNER' : 'MEMBER',
            joinedAt: GroupDocs.millis(m?.['joinedAt']),
          }),
        );
      }
    }
    const code = data['inviteCode'];
    const expires = data['inviteExpiresAt'];
    const expiresMs = expires === null || expires === undefined ? null : GroupDocs.millis(expires);
    return group(id, name, owner, {
      members,
      inviteCode: typeof code === 'string' ? code : null,
      inviteExpiresAt: expiresMs !== null && expiresMs > 0 ? expiresMs : null,
      createdAt: GroupDocs.millis(data['createdAt']),
    });
  },

  /** The new group document (Firestore values). */
  groupData(g: Group, creator: GroupMember, createdAt: unknown, ts: TimestampOf): Record<string, unknown> {
    return {
      name: g.name,
      [GroupDocs.ownerUid]: g.ownerUid,
      members: { [creator.uid]: GroupDocs.memberData({ ...creator, role: 'OWNER' }, ts) },
      memberUids: [creator.uid],
      inviteCode: g.inviteCode,
      inviteExpiresAt: g.inviteExpiresAt === null ? null : ts(g.inviteExpiresAt),
      createdAt,
    };
  },

  memberData: (m: GroupMember, ts: TimestampOf): Record<string, unknown> => ({
    name: m.name,
    photoUrl: m.photoUrl,
    role: m.role === 'OWNER' ? 'owner' : 'member',
    joinedAt: ts(m.joinedAt),
  }),

  inviteData: (groupId: string, createdBy: string, expiresAt: number, createdAt: unknown, ts: TimestampOf): Record<string, unknown> => ({
    groupId,
    createdBy,
    expiresAt: ts(expiresAt),
    createdAt,
  }),

  /** The copy that goes to the group: nothing personal (favourite, own rating, notes, cook count, local photo). */
  forGroup(r: Recipe): Recipe {
    const photo = r.photo;
    return copyRecipe(r, {
      favorite: false,
      rating: null,
      notes: '',
      cookedCount: 0,
      boxId: MY_BOX,
      photoRef: null, // a backed-up photo is in the owner's private folder: members could not read it
      photo: photo !== null && (photo.startsWith('https://') || photo.startsWith('http://')) ? photo : null,
    });
  },

  /** Fields queued in the sync outbox for groups/{g}/recipes/{id} (per-field last-write-wins like every synced doc). */
  shareFields(gr: GroupRecipe): Map<string, JsonElement> {
    const out = new Map(SyncMappers.recipeFields(GroupDocs.forGroup(gr.recipe)));
    out.delete(SyncMappers.PHOTO_REF);
    out.set(GroupDocs.ownerUid, kx.str(gr.ownerUid));
    out.set(GroupDocs.ownerName, kx.str(gr.ownerName ?? ''));
    out.set(GroupDocs.sharedAt, kx.long(gr.sharedAt));
    out.set(DELETED, kx.bool(false));
    return out;
  },

  voteFields: (stars: number, at: number): Map<string, JsonElement> =>
    new Map<string, JsonElement>([
      [GroupDocs.stars, kx.long(stars)],
      [GroupDocs.at, kx.long(at)],
    ]),

  unshareFields: (): Map<string, JsonElement> => new Map<string, JsonElement>([[DELETED, kx.bool(true)]]),

  /** A shared recipe doc (already JSON fields). Null when deleted or unreadable. */
  parseRecipe(
    groupId: string,
    id: string,
    fields: ReadonlyMap<string, JsonElement>,
    votes: Readonly<Record<string, number>>,
    soundsGood: Readonly<Record<string, number>> = {},
  ): GroupRecipe | null {
    if (kx.booleanOrNull(fields.get(DELETED)) === true) return null;
    const owner = content(fields.get(GroupDocs.ownerUid));
    if (owner === null) return null;
    const rest = new Map([...fields].filter(([k]) => k !== GroupDocs.ownerUid && k !== GroupDocs.ownerName && k !== GroupDocs.sharedAt));
    const recipe = SyncMappers.decodeRecipe(id, rest);
    if (recipe === null) return null;
    const name = content(fields.get(GroupDocs.ownerName));
    return groupRecipe(groupId, copyRecipe(recipe, { boxId: groupId, photoRef: null }), owner, {
      ownerName: name !== null && !kotlinIsBlank(name) ? name : null,
      sharedAt: SyncMappers.longOrNull(fields.get(GroupDocs.sharedAt)) ?? 0,
      votes,
      tidy: SyncMappers.tidyOf(fields),
      soundsGood,
    });
  },

  /** Firestore doc data -> JSON fields (drops `_ts`). */
  jsonFields: (data: Readonly<Record<string, unknown>>): Map<string, JsonElement> => new Map(fromFirestore(data).fields),

  /** Kotlin `(data[STARS] as? Number)?.toInt()?.takeIf { it in 1..5 }`. */
  /**
   * The vote copy's docs (recipeVotes/meta {built: true, v: 1} and recipeVotes/b0..bf {votes: {recipeId: {uid: stars}}})
   * as recipeId -> {uid: stars}; null until the server has built the copy for this group (then the per-recipe ratings
   * are read instead). Unusable stars are left out, as parseVote does.
   */
  parseVotesCopy(docs: readonly { readonly id: string; readonly data: Readonly<Record<string, unknown>> }[]): Map<string, Record<string, number>> | null {
    const meta = docs.find((d) => d.id === 'meta');
    if (meta === undefined || meta.data['built'] !== true || meta.data['v'] !== 1) return null;
    const out = new Map<string, Record<string, number>>();
    for (const d of docs) {
      if (d.id === 'meta') continue;
      const votes = d.data['votes'];
      if (votes === null || typeof votes !== 'object') continue;
      for (const [rid, byUid] of Object.entries(votes as Record<string, unknown>)) {
        if (byUid === null || typeof byUid !== 'object') continue;
        const v: Record<string, number> = { ...(out.get(rid) ?? {}) };
        for (const [uid, stars] of Object.entries(byUid as Record<string, unknown>)) {
          const n = GroupDocs.parseVote({ [GroupDocs.stars]: stars });
          if (n !== null) v[uid] = n;
        }
        out.set(rid, v);
      }
    }
    return out;
  },

  /**
   * Who said Sounds good (Todd, 2026-12-02), from the same vote copy docs (recipeVotes/b0..bf {soundsGood: {recipeId:
   * {uid: atMs}}}, written only by the groupSoundsGood callable): recipeId -> {uid: atMs}. Read whether or not the copy
   * is built (the callable builds it first anyway); anything that is not a number is left out.
   */
  parseSoundsGoodCopy(docs: readonly { readonly id: string; readonly data: Readonly<Record<string, unknown>> }[]): Map<string, Record<string, number>> {
    const out = new Map<string, Record<string, number>>();
    for (const d of docs) {
      if (d.id === 'meta') continue;
      const sg = d.data['soundsGood'];
      if (sg === null || typeof sg !== 'object') continue;
      for (const [rid, byUid] of Object.entries(sg as Record<string, unknown>)) {
        if (byUid === null || typeof byUid !== 'object') continue;
        const v: Record<string, number> = { ...(out.get(rid) ?? {}) };
        for (const [uid, at] of Object.entries(byUid as Record<string, unknown>)) if (typeof at === 'number' && Number.isFinite(at)) v[uid] = at;
        if (Object.keys(v).length > 0) out.set(rid, v);
      }
    }
    return out;
  },

  parseVote(data: Readonly<Record<string, unknown>>): number | null {
    const s = data[GroupDocs.stars];
    const n = typeof s === 'number' ? (Number.isInteger(s) ? s | 0 : Math.trunc(s)) : null;
    return n !== null && n >= 1 && n <= 5 ? n : null;
  },
};

/** Kotlin `(e as? JsonPrimitive)?.contentOrNull`. */
const content = (e: JsonElement | undefined): string | null => (e instanceof KxLiteral ? e.content : null);

/** Firestore writes for leaving vs being removed (Kotlin GroupRemovalWrites), with the SDK's FieldValues passed in. */
export interface FieldValues {
  readonly delete: () => unknown;
  readonly arrayRemove: (...xs: unknown[]) => unknown;
  readonly arrayUnion: (...xs: unknown[]) => unknown;
}
export const GroupRemovalWrites = {
  /** A member leaving touches only their own entry (the rules allow exactly that). */
  leaveUpdate: (uid: string, fv: FieldValues): Record<string, unknown> => ({ [`members.${uid}`]: fv.delete(), memberUids: fv.arrayRemove(uid) }),
  /** The owner removing someone bars them and rotates the invite. */
  removalUpdate: (uid: string, newCode: string, expiresAt: number, fv: FieldValues, ts: TimestampOf): Record<string, unknown> => ({
    [`members.${uid}`]: fv.delete(),
    memberUids: fv.arrayRemove(uid),
    removedUids: fv.arrayUnion(uid),
    inviteCode: newCode,
    inviteExpiresAt: ts(expiresAt),
  }),
};

// ------------------------------------------------------------------------------------------------ the cache

/** My vote, saved here until the server shows it (the write itself waits in the sync outbox). */
export interface PendingVote {
  readonly groupId: string;
  readonly recipeId: string;
  readonly stars: number;
  readonly at: number;
}

/** Everything the Groups screens show, for one signed-in person. pendingShares / pendingVotes are our own writes still
 * waiting in the outbox. */
export interface GroupsSnapshot {
  readonly groups: readonly Group[];
  readonly recipes: Readonly<Record<string, readonly GroupRecipe[]>>;
  readonly pendingShares: readonly GroupRecipe[];
  readonly pendingVotes: readonly PendingVote[];
}

export const EMPTY_GROUPS: GroupsSnapshot = { groups: [], recipes: {}, pendingShares: [], pendingVotes: [] };

const listOf = <T>(decode: (v: unknown, p: string) => T) => (v: unknown, p: string): T[] => {
  if (!Array.isArray(v)) throw new Error(`${p}: expected a list`);
  return v.map((x, i) => decode(x, `${p}[${i}]`));
};
const pendingVoteFromJson = (v: unknown, p: string): PendingVote => {
  const j = obj(v, p);
  return { groupId: req(j, 'groupId', str), recipeId: req(j, 'recipeId', str), stars: req(j, 'stars', int32), at: req(j, 'at', long) };
};

export const GroupsSnapshots = {
  fromJson(v: unknown): GroupsSnapshot {
    const j = obj(v, '$');
    return {
      groups: opt(j, 'groups', listOf((x, p) => groupFromJson(x, p)), () => []),
      recipes: opt(
        j,
        'recipes',
        (x, p) => Object.fromEntries(Object.entries(obj(x, p)).map(([k, list]) => [k, listOf((y, q) => groupRecipeFromJson(y, q))(list, `${p}.${k}`)])),
        () => ({}),
      ),
      pendingShares: opt(j, 'pendingShares', listOf((x, p) => groupRecipeFromJson(x, p)), () => []),
      pendingVotes: opt(j, 'pendingVotes', listOf(pendingVoteFromJson), () => []),
    };
  },
  /** RecipeJson (encodeDefaults = false). */
  toJson(s: GroupsSnapshot): Json {
    const out: Json = {};
    if (s.groups.length > 0) out['groups'] = s.groups.map((g) => groupToJson(g));
    if (Object.keys(s.recipes).length > 0) out['recipes'] = Object.fromEntries(Object.entries(s.recipes).map(([k, l]) => [k, l.map((r) => groupRecipeToJson(r))]));
    if (s.pendingShares.length > 0) out['pendingShares'] = s.pendingShares.map((r) => groupRecipeToJson(r));
    if (s.pendingVotes.length > 0) out['pendingVotes'] = s.pendingVotes.map((v) => ({ groupId: v.groupId, recipeId: v.recipeId, stars: v.stars, at: v.at }));
    return out;
  },
  equals(a: GroupsSnapshot, b: GroupsSnapshot): boolean {
    const ka = Object.keys(a.recipes);
    return (
      a.groups.length === b.groups.length &&
      a.groups.every((g, i) => groupEquals(g, b.groups[i]!)) &&
      ka.length === Object.keys(b.recipes).length &&
      ka.every((k) => {
        const x = a.recipes[k]!;
        const y = b.recipes[k];
        return y !== undefined && x.length === y.length && x.every((r, i) => groupRecipeEquals(r, y[i]!));
      }) &&
      a.pendingShares.length === b.pendingShares.length &&
      a.pendingShares.every((r, i) => groupRecipeEquals(r, b.pendingShares[i]!)) &&
      a.pendingVotes.length === b.pendingVotes.length &&
      a.pendingVotes.every((v, i) => {
        const w = b.pendingVotes[i]!;
        return v.groupId === w.groupId && v.recipeId === w.recipeId && v.stars === w.stars && v.at === w.at;
      })
    );
  },
};

export interface GroupsCache {
  load(uid: string): GroupsSnapshot | null;
  save(uid: string, snapshot: GroupsSnapshot): void;
  clear(uid: string): void;
}

export class InMemoryGroupsCache implements GroupsCache {
  private readonly map = new Map<string, GroupsSnapshot>();
  load(uid: string): GroupsSnapshot | null {
    return this.map.get(uid) ?? null;
  }
  save(uid: string, s: GroupsSnapshot): void {
    this.map.set(uid, s);
  }
  clear(uid: string): void {
    this.map.delete(uid);
  }
}

/** filesDir/groups/<uid>.json, written atomically. A damaged file reads as empty (the listeners refill it). */
export class FileGroupsCache implements GroupsCache {
  constructor(
    private readonly files: FilePort,
    private readonly filesDir: string,
  ) {}

  /** Letters, digits, _ and - of the uid ("user" when none are left), as Kotlin named the file. */
  fileFor(uid: string): string {
    let safe = '';
    for (let i = 0; i < uid.length; i++) {
      const c = uid.charCodeAt(i);
      if (KotlinChar.isLetterOrDigit(c) || c === 0x5f || c === 0x2d) safe += uid[i];
    }
    return `${this.filesDir}/groups/${safe === '' ? 'user' : safe}.json`;
  }

  load(uid: string): GroupsSnapshot | null {
    try {
      const text = FileText.read(this.files, this.fileFor(uid));
      return text === null ? null : GroupsSnapshots.fromJson(JSON.parse(text));
    } catch {
      return null;
    }
  }

  save(uid: string, s: GroupsSnapshot): void {
    try {
      FileText.writeAtomic(this.files, this.fileFor(uid), kotlinJsonEncode(GroupsSnapshots.toJson(s)));
    } catch {
      // the old file stays
    }
  }

  clear(uid: string): void {
    const f = this.fileFor(uid);
    if (this.files.exists(f)) this.files.delete(f);
  }
}

export { copyGroupRecipe };
