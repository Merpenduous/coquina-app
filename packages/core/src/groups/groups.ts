// Port of coquina_flutter lib/domain/groups/groups.dart (Kotlin Groups.kt). Firestore layout, shared with
// Claude/firebase/firestore.rules and functions/groups.js:
//
//   groups/{groupId}                     {name, ownerUid, members: {uid: {name, photoUrl, role, joinedAt}},
//                                         memberUids: [uid], inviteCode, inviteExpiresAt, createdAt}
//   groups/{groupId}/recipes/{recipeId}  a shared COPY of a recipe: recipe fields + ownerUid, ownerName, sharedAt
//   groups/{groupId}/recipes/{id}/ratings/{uid}   {stars, at}: one vote per member
//   invites/{code}                       {groupId, createdBy, expiresAt, createdAt}; read only by joinGroup
//
// Joining is the callable `joinGroup({code})` (the only way to add yourself to `members`). Kotlin's nested result
// types are a `{kind}` union here: GroupResult.Ok is `{kind: 'Ok', group, message}`.
import type { Closeable } from '../cooktogether/cookTogether';
import { enumOf, int32, list, long, mapOf, nul, obj, opt, req, str, type Json } from '../kotlin/kxDecode';
import { javaMathRound, kotlinDoubleToLong, kotlinDoubleToString } from '../kotlin/numbers';
import { KotlinRandom } from '../kotlin/random';
import { JavaRegex, kotlinMatches, kotlinTake, kotlinTrim, substringBefore, trimEndChars } from '../kotlin/strings';
import { startsWithIgnoreCase } from '../tidy/duplicates';
import { LEGACY_SITE_ORIGINS, SITE_ORIGIN } from '../misc/siteHosts';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';
import { box, copyRecipe, MY_BOX, recipeEquals, recipeFromJson, recipeToJson, recipeToString, type Box, type Recipe } from '../model/models';
import type { PersonalMarks } from '../family/sharedMarks';

export type GroupRole = 'OWNER' | 'MEMBER';
const isGroupRole = (s: string): boolean => s === 'OWNER' || s === 'MEMBER';

const ktS = (v: string | null): string => (v === null ? 'null' : v);
const ktN = (v: number | null): string => (v === null ? 'null' : String(v));

export interface GroupMember {
  readonly uid: string;
  readonly name: string;
  readonly photoUrl: string | null;
  readonly role: GroupRole;
  /** Epoch milliseconds (Kotlin Long). */
  readonly joinedAt: number;
}

export const groupMember = (
  uid: string,
  name: string,
  f: { photoUrl?: string | null; role?: GroupRole; joinedAt?: number } = {},
): GroupMember => ({ uid, name, photoUrl: f.photoUrl ?? null, role: f.role ?? 'MEMBER', joinedAt: f.joinedAt ?? 0 });

export const groupMemberEquals = (a: GroupMember, b: GroupMember): boolean =>
  a.uid === b.uid && a.name === b.name && a.photoUrl === b.photoUrl && a.role === b.role && a.joinedAt === b.joinedAt;

export const groupMemberToString = (m: GroupMember): string =>
  `GroupMember(uid=${m.uid}, name=${m.name}, photoUrl=${ktS(m.photoUrl)}, role=${m.role}, joinedAt=${m.joinedAt})`;

export function groupMemberFromJson(v: unknown, p = 'member'): GroupMember {
  const j = obj(v, p);
  return groupMember(req(j, 'uid', str), req(j, 'name', str), {
    photoUrl: nul(j, 'photoUrl', str),
    role: opt(j, 'role', enumOf<GroupRole>(isGroupRole), () => 'MEMBER' as const),
    joinedAt: opt(j, 'joinedAt', long, () => 0),
  });
}

export function groupMemberToJson(m: GroupMember, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { uid: m.uid, name: m.name };
  if (d || m.photoUrl !== null) out['photoUrl'] = m.photoUrl;
  if (d || m.role !== 'MEMBER') out['role'] = m.role;
  if (d || m.joinedAt !== 0) out['joinedAt'] = m.joinedAt;
  return out;
}

export interface Group {
  readonly id: string;
  readonly name: string;
  readonly ownerUid: string;
  readonly members: readonly GroupMember[];
  readonly inviteCode: string | null;
  /** Epoch milliseconds (Kotlin Long). */
  readonly inviteExpiresAt: number | null;
  readonly createdAt: number;
}

export const group = (
  id: string,
  name: string,
  ownerUid: string,
  f: { members?: readonly GroupMember[]; inviteCode?: string | null; inviteExpiresAt?: number | null; createdAt?: number } = {},
): Group => ({
  id,
  name,
  ownerUid,
  members: f.members ?? [],
  inviteCode: f.inviteCode ?? null,
  inviteExpiresAt: f.inviteExpiresAt ?? null,
  createdAt: f.createdAt ?? 0,
});

export const copyGroup = (g: Group, f: Partial<Group>): Group => ({ ...g, ...f });

export const groupEquals = (a: Group, b: Group): boolean =>
  a.id === b.id &&
  a.name === b.name &&
  a.ownerUid === b.ownerUid &&
  a.members.length === b.members.length &&
  a.members.every((m, i) => groupMemberEquals(m, b.members[i]!)) &&
  a.inviteCode === b.inviteCode &&
  a.inviteExpiresAt === b.inviteExpiresAt &&
  a.createdAt === b.createdAt;

export const groupToString = (g: Group): string =>
  `Group(id=${g.id}, name=${g.name}, ownerUid=${g.ownerUid}, members=[${g.members.map(groupMemberToString).join(', ')}], ` +
  `inviteCode=${ktS(g.inviteCode)}, inviteExpiresAt=${ktN(g.inviteExpiresAt)}, createdAt=${g.createdAt})`;

export function groupFromJson(v: unknown, p = 'group'): Group {
  const j = obj(v, p);
  return group(req(j, 'id', str), req(j, 'name', str), req(j, 'ownerUid', str), {
    members: opt(j, 'members', list(groupMemberFromJson), () => []),
    inviteCode: nul(j, 'inviteCode', str),
    inviteExpiresAt: nul(j, 'inviteExpiresAt', long),
    createdAt: opt(j, 'createdAt', long, () => 0),
  });
}

export function groupToJson(g: Group, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { id: g.id, name: g.name, ownerUid: g.ownerUid };
  if (d || g.members.length > 0) out['members'] = g.members.map((m) => groupMemberToJson(m, d));
  if (d || g.inviteCode !== null) out['inviteCode'] = g.inviteCode;
  if (d || g.inviteExpiresAt !== null) out['inviteExpiresAt'] = g.inviteExpiresAt;
  if (d || g.createdAt !== 0) out['createdAt'] = g.createdAt;
  return out;
}

export const Groups = {
  isOwner: (g: Group, uid: string | null | undefined): boolean => uid != null && uid === g.ownerUid,
  isMember: (g: Group, uid: string | null | undefined): boolean => uid != null && g.members.some((m) => m.uid === uid),
  member: (g: Group, uid: string | null | undefined): GroupMember | null => g.members.find((m) => m.uid === uid) ?? null,
  /** Todd (2026-12-02, "cooking class - add recipe is teacher only"): only the class's teacher, its owner (the one Make
   * owner / Designate owner passes on), adds recipes to its box. Everyone else still sees them, votes, copies them to
   * their own box and keeps their own notes; recipes members shared before stay, and they can still update or take out
   * their own (firestore.rules refuse a member's new one). */
  canAdd: (g: Group, uid: string | null | undefined): boolean => uid != null && uid === g.ownerUid,
  /** Said wherever a member would have added to a class. */
  TEACHER_ONLY: 'Only the teacher adds recipes to this class.',
  /** Owner first, then by name (Kotlin `lowercase()`, compared by UTF-16 code unit). Stable, like Kotlin's sortedWith. */
  sortedMembers(g: Group): GroupMember[] {
    return [...g.members].sort((a, b) => {
      const ao = a.role !== 'OWNER' ? 1 : 0;
      const bo = b.role !== 'OWNER' ? 1 : 0;
      if (ao !== bo) return ao - bo;
      const x = a.name.toLowerCase();
      const y = b.name.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
  },
  inviteValid: (g: Group, now: number): boolean => g.inviteCode !== null && (g.inviteExpiresAt === null || g.inviteExpiresAt > now),
  box: (g: Group): Box => box(g.id, g.name, true),
};

const inStars = (v: number): boolean => v >= 1 && v <= 5;

/** A recipe shared into a group box, with every member's vote (uid -> 1..5). */
export interface GroupRecipe {
  readonly groupId: string;
  readonly recipe: Recipe;
  readonly ownerUid: string;
  readonly ownerName: string | null;
  /** Epoch milliseconds (Kotlin Long). */
  readonly sharedAt: number;
  /** uid -> stars (1..5; anything else is ignored by average, voteCount and myVote). */
  readonly votes: Readonly<Record<string, number>>;
  /** Tidy up's flags on the shared copy (tidy/tidyMarks.ts, 2026-12-01), written by the sharer. */
  readonly tidy?: TidyRecord | null;
  /** Who said Sounds good on it (Todd, 2026-12-02): uid -> when (epoch ms), from the group's vote copy
   * (groupSoundsGood). Absent = nobody, or a server from before it. */
  readonly soundsGood?: Readonly<Record<string, number>>;
}

export const groupRecipe = (
  groupId: string,
  r: Recipe,
  ownerUid: string,
  f: { ownerName?: string | null; sharedAt?: number; votes?: Readonly<Record<string, number>>; tidy?: TidyRecord | null; soundsGood?: Readonly<Record<string, number>> } = {},
): GroupRecipe => ({
  groupId,
  recipe: r,
  ownerUid,
  ownerName: f.ownerName ?? null,
  sharedAt: f.sharedAt ?? 0,
  votes: f.votes ?? {},
  ...(f.tidy ? { tidy: f.tidy } : {}),
  ...(f.soundsGood !== undefined && Object.keys(f.soundsGood).length > 0 ? { soundsGood: f.soundsGood } : {}),
});

export const copyGroupRecipe = (g: GroupRecipe, f: Partial<GroupRecipe>): GroupRecipe => ({ ...g, ...f });

const votesEqual = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && a[k] === b[k]);
};

export const groupRecipeEquals = (a: GroupRecipe, b: GroupRecipe): boolean =>
  a.groupId === b.groupId &&
  recipeEquals(a.recipe, b.recipe) &&
  a.ownerUid === b.ownerUid &&
  a.ownerName === b.ownerName &&
  a.sharedAt === b.sharedAt &&
  votesEqual(a.votes, b.votes) &&
  votesEqual(a.soundsGood ?? {}, b.soundsGood ?? {}) &&
  TidyRecords.equals(a.tidy ?? null, b.tidy ?? null);

export const groupRecipeToString = (g: GroupRecipe): string =>
  `GroupRecipe(groupId=${g.groupId}, recipe=${recipeToString(g.recipe)}, ownerUid=${g.ownerUid}, ` +
  `ownerName=${ktS(g.ownerName)}, sharedAt=${g.sharedAt}, votes={${Object.entries(g.votes)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ')}})`;

export function groupRecipeFromJson(v: unknown, p = 'groupRecipe'): GroupRecipe {
  const j = obj(v, p);
  return groupRecipe(req(j, 'groupId', str), req(j, 'recipe', recipeFromJson), req(j, 'ownerUid', str), {
    ownerName: nul(j, 'ownerName', str),
    sharedAt: opt(j, 'sharedAt', long, () => 0),
    votes: opt(j, 'votes', mapOf(int32), () => ({})),
    tidy: TidyRecords.parse(j['tidy']),
    soundsGood: opt(j, 'soundsGood', mapOf(long), () => ({})),
  });
}

export function groupRecipeToJson(g: GroupRecipe, encodeDefaults = false): Json {
  const d = encodeDefaults;
  const out: Json = { groupId: g.groupId, recipe: recipeToJson(g.recipe, d), ownerUid: g.ownerUid };
  if (d || g.ownerName !== null) out['ownerName'] = g.ownerName;
  if (d || g.sharedAt !== 0) out['sharedAt'] = g.sharedAt;
  if (d || Object.keys(g.votes).length > 0) out['votes'] = { ...g.votes };
  if (g.tidy) out['tidy'] = TidyRecords.toJson(g.tidy);
  if (g.soundsGood !== undefined && Object.keys(g.soundsGood).length > 0) out['soundsGood'] = { ...g.soundsGood };
  return out;
}

export const GroupRecipes = {
  id: (g: GroupRecipe): string => g.recipe.id,
  average: (g: GroupRecipe): number | null => Ratings.average(Object.values(g.votes)),
  voteCount: (g: GroupRecipe): number => Object.values(g.votes).filter(inStars).length,
  myVote(g: GroupRecipe, uid: string | null | undefined): number | null {
    if (uid == null) return null;
    const v = Object.prototype.hasOwnProperty.call(g.votes, uid) ? g.votes[uid] : undefined;
    return v !== undefined && inStars(v) ? v : null;
  },
  /** Copy to > My box (Todd, 2026-12-02: "pull flags and everything as-is (keep original, keep changes)"): the group's
   * copy exactly as it stands (every field, the original steps beside the simplified ones) as a new recipe of the
   * person's own ([id]), with their own marks on it: their vote as the stars, their face, heart and notes. Its Tidy up
   * flags are g.tidy, for the caller to give the saved recipe (RecipeTidyMarks.adopt). */
  myCopy: (g: GroupRecipe, id: string, marks: PersonalMarks, vote: number | null): Recipe =>
    copyRecipe(g.recipe, { id, boxId: MY_BOX, favorite: marks.favorite, rating: vote, easeRating: marks.easeRating, notes: marks.notes, createdAt: 0, updatedAt: 0 }),
};

export const Ratings = {
  /** Mean of the 1..5 values (others ignored); null when there are none. */
  average(values: Iterable<number>): number | null {
    const valid = [...values].filter(inStars);
    if (valid.length === 0) return null;
    return valid.reduce((a, b) => (a + b) | 0, 0) / valid.length;
  },
  /** "4.5" / "4" (one decimal, trailing .0 dropped). */
  format(avg: number): string {
    const r = Number(javaMathRound(avg * 10)) / 10.0;
    return r % 1.0 === 0 ? String(kotlinDoubleToLong(r)) : kotlinDoubleToString(r);
  },
  /** "4.5 · 3 votes · you 5", "No votes yet · tap to vote". */
  summary(r: GroupRecipe, uid: string | null | undefined): string {
    const avg = GroupRecipes.average(r);
    const mine = GroupRecipes.myVote(r, uid);
    const count = GroupRecipes.voteCount(r);
    const base = avg === null ? 'No votes yet' : `${Ratings.format(avg)} · ${count} vote${count === 1 ? '' : 's'}`;
    return mine !== null ? `${base} · you ${mine}` : `${base} · tap to vote`;
  },
};

/** The invite that replaces oldCode when the owner removes someone. */
export interface InviteRotation {
  readonly oldCode: string | null;
  readonly newCode: string;
  /** Epoch milliseconds (Kotlin Long). */
  readonly expiresAt: number;
}
export const inviteRotation = (oldCode: string | null, newCode: string, expiresAt: number): InviteRotation => ({ oldCode, newCode, expiresAt });
export const inviteRotationToString = (r: InviteRotation): string =>
  `InviteRotation(oldCode=${ktS(r.oldCode)}, newCode=${r.newCode}, expiresAt=${r.expiresAt})`;

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 8;
const SHAPE = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);
// coquina.cooking since 2026-12-03 (misc/siteHosts.ts); links on the website's earlier addresses keep working.
const LINK_BASE = `${SITE_ORIGIN}/join/`;
const OLD_LINK_BASE = 'https://recipe-14bb2.web.app/join/';
/** Every earlier web address of an invite link (coquina.classical.coffee, then recipe-14bb2.web.app). */
const LEGACY_LINK_BASES: readonly string[] = LEGACY_SITE_ORIGINS.map((o) => `${o}/join/`);
const APP_LINK_BASE = 'coquina://join/';

/** Kotlin `String.filterNot { predicate(char) }`, per UTF-16 code unit. */
function filterNot(s: string, predicate: (c: number) => boolean): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (!predicate(c)) out += s[i];
  }
  return out;
}

/** Invite codes: 8 characters from an alphabet with no look-alikes (no 0/O, 1/I/L). */
export const InviteCodes = {
  /** Must equal functions/groups.js INVITE_ALPHABET. */
  ALPHABET,
  LENGTH,
  EXPIRY_DAYS: 30,
  /** 2,592,000,000. */
  EXPIRY_MILLIS: 30 * 24 * 60 * 60 * 1000,
  /** Todd's change (1.0.33): invite links point at the web app. Kotlin's `LINK_BASE` was OLD_LINK_BASE. */
  LINK_BASE,
  OLD_LINK_BASE,
  LEGACY_LINK_BASES,
  APP_LINK_BASE,
  PLAY_URL: 'https://play.google.com/store/apps/details?id=digital.bluegrass.coquina',

  /** random defaults to a secure source (security review 1.0.38): the code is the only key to the group. */
  generate(random: KotlinRandom = KotlinRandom.secureRandom): string {
    let sb = '';
    for (let i = 0; i < LENGTH; i++) sb += ALPHABET[random.nextInt(ALPHABET.length)];
    return sb;
  },

  isValidShape: (code: string): boolean => kotlinMatches(code, SHAPE),

  /** What a person typed or pasted -> a code, or null. Case, spaces and dashes are ignored ("abcd-2345" works);
   * a full invite link or app link works too. */
  normalize(input: string | null | undefined): string | null {
    if (input == null) return null;
    const trimmed = kotlinTrim(input);
    const fromLink = InviteCodes.fromLink(trimmed);
    if (fromLink !== null) return fromLink;
    // Space, dash and NO-BREAK SPACE (U+00A0) are dropped.
    const cleaned = filterNot(trimmed.toUpperCase(), (c) => c === 0x20 || c === 0x2d || c === 0xa0);
    return InviteCodes.isValidShape(cleaned) ? cleaned : null;
  },

  /** `https://coquina.cooking/join/CODE`, the same link on an earlier address (coquina.classical.coffee,
   * recipe-14bb2.web.app; http too), or `coquina://join/CODE` (query, slash and fragment ignored). */
  fromLink(link: string | null | undefined): string | null {
    if (link == null) return null;
    const s = kotlinTrim(link);
    let rest: string | null = null;
    if (startsWithIgnoreCase(s, APP_LINK_BASE)) rest = s.substring(APP_LINK_BASE.length);
    else {
      for (const base of [LINK_BASE, ...LEGACY_LINK_BASES]) {
        if (startsWithIgnoreCase(s, base)) { rest = s.substring(base.length); break; }
        if (startsWithIgnoreCase(s, base.replace('https://', 'http://'))) { rest = s.substring(base.length - 1); break; }
      }
    }
    if (rest === null) return null;
    const code = filterNot(trimEndChars(substringBefore(substringBefore(rest, '?'), '#'), '/').toUpperCase(), (c) => c === 0x2d);
    return InviteCodes.isValidShape(code) ? code : null;
  },

  link: (code: string): string => LINK_BASE + code,

  /** The text the share sheet sends. */
  shareText: (groupName: string, code: string): string =>
    `Join "${groupName}" on Coquina, our shared recipe box: ${InviteCodes.link(code)}\n` +
    `No link? Open Coquina > Groups > Join with a code, and type ${code}`,

  /** "ABCD 2345", easier to read aloud. */
  display: (code: string): string => (code.length === LENGTH ? `${code.substring(0, 4)} ${code.substring(4)}` : code),
};

const SPACES = new RegExp(`${JavaRegex.whitespace}+`, 'g');

export const GroupNames = {
  MAX: 40,
  /** Trimmed, inner whitespace (Java `\s`, ASCII only) collapsed, at most MAX characters; null when empty. */
  clean(input: string): string | null {
    const s = kotlinTrim(input).replace(SPACES, ' ');
    const out = kotlinTrim(kotlinTake(s, GroupNames.MAX));
    return out.length > 0 ? out : null;
  },
};

/** Outcome of a group action, in words a person can read. */
export type GroupResult =
  | { readonly kind: 'Ok'; readonly group: Group | null; readonly message: string | null }
  | { readonly kind: 'NeedsSignIn' }
  | { readonly kind: 'Failed'; readonly message: string };

export const GroupResults = {
  // 1.0.13 (App Store 2.3.10): no sign-in provider named (iPhone offers Apple too).
  SIGN_IN_MESSAGE: 'Sign in (Settings) to use groups.',
  OFFLINE_JOIN_MESSAGE: "You're offline. Joining a group needs a connection; try again when you're back online.",
  BAD_CODE_MESSAGE: "That code doesn't look right. Codes are 8 letters and numbers, like ABCD 2345.",
  ok: (f: { group?: Group | null; message?: string | null } = {}): GroupResult => ({ kind: 'Ok', group: f.group ?? null, message: f.message ?? null }),
  needsSignIn: { kind: 'NeedsSignIn' } as GroupResult,
  failed: (message: string): GroupResult => ({ kind: 'Failed', message }),
  toString(r: GroupResult): string {
    switch (r.kind) {
      case 'Ok':
        return `Ok(group=${r.group === null ? 'null' : groupToString(r.group)}, message=${ktS(r.message)})`;
      case 'NeedsSignIn':
        return 'NeedsSignIn';
      case 'Failed':
        return `Failed(message=${r.message})`;
    }
  },
};

/** App 1.0.43: an in-app invite to a group, from someone you share a group or family with. Written only by the server
 * (groupInvites/{toUid}_{groupId}); you join with `code` through joinGroup. */
export interface GroupInvite {
  readonly id: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly fromName: string;
  readonly code: string;
}

export function groupInviteFromDoc(id: string, d: Readonly<Record<string, unknown>>): GroupInvite | null {
  const groupId = d['groupId'];
  const code = d['code'];
  if (typeof groupId !== 'string' || typeof code !== 'string') return null;
  const name = d['groupName'];
  const from = d['fromName'];
  return {
    id,
    groupId,
    groupName: typeof name === 'string' && name.length > 0 ? name : 'A group',
    fromName: typeof from === 'string' && from.length > 0 ? from : 'Someone',
    code,
  };
}

/** What joinGroup answered. */
export interface JoinResponse {
  readonly groupId: string;
  readonly name: string;
  readonly alreadyMember: boolean;
}
export const joinResponse = (groupId: string, name: string, alreadyMember: boolean): JoinResponse => ({ groupId, name, alreadyMember });

/** A failure from the server side, already in plain words. transient = offline / try again later. */
export class GroupsException extends Error {
  constructor(
    message: string,
    readonly transient = false,
  ) {
    super(message);
    this.name = 'GroupsException';
  }
}

/** The server side of groups: Firestore in the app, FakeGroupsRemote in tests. Shared recipes and votes do NOT go
 * through here: they are queued in the sync outbox, so they work offline. Writes are fire-and-forget on Firestore (its
 * own offline cache queues them); join needs the network. */
export interface GroupsRemote {
  /** Every group uid is a member of; called again on each change. Close to stop. */
  listenGroups(uid: string, onGroups: (g: Group[]) => void, onError: (e: Error) => void): Closeable;
  /** Live shared recipes of one group, each with its votes. Deleted ones are left out. */
  listenRecipes(groupId: string, onRecipes: (r: GroupRecipe[]) => void, onError: (e: Error) => void): Closeable;
  /** Creates the group (you are the owner and only member) and its invite in one write. */
  createGroup(g: Group, creator: GroupMember): Promise<void>;
  rename(groupId: string, name: string): Promise<void>;
  /** Owner removes someone, or a member removes themselves (leave). When the owner removes someone else the invite is
   * rotated to `rotation` (null lets the remote pick one). Returns the rotation actually written (null when nothing was
   * rotated, e.g. a member leaving). */
  removeMember(groupId: string, uid: string, rotation?: InviteRotation | null): Promise<InviteRotation | null>;
  /** Owner only, when they are the last member. */
  deleteGroup(groupId: string, inviteCode: string | null): Promise<void>;
  /** Owner: replace the invite code (the old one stops working at once). */
  replaceInvite(groupId: string, oldCode: string | null, newCode: string, createdBy: string, expiresAt: number): Promise<void>;
  /** The callable joinGroup. Throws GroupsException. */
  join(code: string): Promise<JoinResponse>;
  /** Todd's change (1.0.3): takes back uid's vote by deleting its ratings doc. Needs the network. */
  clearVote(groupId: string, recipeId: string, uid: string): Promise<void>;
  /** App 1.0.43: in-app invites addressed to uid. */
  listenInvites(uid: string, onInvites: (i: GroupInvite[]) => void, onError: (e: Error) => void): Closeable;
  /** The callable inviteToGroup. Throws GroupsException. */
  invite(groupId: string, toUid: string): Promise<void>;
  /** 2026-12-01: the callable inviteByEmail. Never says whether that person has an account. Throws GroupsException. */
  inviteByEmail(groupId: string, email: string): Promise<void>;
  /** Deletes an invite addressed to you (joined, or "No thanks"). */
  dismissInvite(inviteId: string): Promise<void>;
  /** Todd (2026-12-02): your own Sounds good on a shared recipe, on or off (the callable groupSoundsGood). Needs the
   * network. Absent on a remote that can't (then Sounds good on a group's recipe stays private to Rate). */
  soundsGood?(groupId: string, recipeId: string, on: boolean): Promise<void>;
}
