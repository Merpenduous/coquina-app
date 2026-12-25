// Port of coquina_flutter lib/domain/family/family.dart (Flutter-only: Todd, 2026-11-27 15:45Z "Invite to family").
// Each person keeps their own account and recipe box; the family shares ONE meal plan, ONE grocery list and a meal
// wishes list, under families/{fid}/ on Firestore (the same per-field _ts / isDeleted format as personal sync). Flat on
// purpose: no roles, any member invites, edits and removes; anyone leaves. Membership changes only through the
// callables in Claude/firebase/functions/families.js.
import type { Closeable } from '../cooktogether/cookTogether';
import { InviteCodes } from '../groups/groups';
import { LEGACY_SITE_ORIGINS, SITE_ORIGIN } from '../misc/siteHosts';
import { kotlinIsBlank } from '../kotlin/strings';
import { recipe, type Recipe } from '../model/models';
import { step } from '../model/units';
import { IngredientParser } from '../parse/parsing';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';
import { FamilyBoxLists } from './familyBox';

/** The Family switch. On since 1.0.31. False hides every way in, and nothing family-related runs. */
export const FAMILY_ENABLED = true;

/** "One pack covers the family". The ONE switch for who makes a family sync; the server's FAMILY_SYNC_POLICY in
 * functions/families.js must say the same. */
export type FamilySyncPolicy = 'anyMemberEntitled' | 'always';

export const FamilySync = {
  policy: 'anyMemberEntitled' as FamilySyncPolicy,
  /** Does the family sync, given what the server last said (families/{fid}.entitled)? */
  syncs: (serverEntitled: boolean): boolean => FamilySync.policy === 'always' || serverEntitled,
};

/**
 * AI economics review (Todd 2026-12-02, "your recommendations"): a family syncs for [months] after the family's LAST pack
 * purchase by anyone in it (the server's functions/config.js FAMILY_SYNC, which writes families/{fid}.syncUntil), with a
 * gentle reminder [remindDays] before it pauses. [maxMembers] people in one family. One value each, so a later review
 * can retune them; keep them the same as the server's.
 */
export const FAMILY_SYNC = { months: 12, remindDays: 30, maxMembers: 20 } as const;

export interface FamilyMember {
  readonly uid: string;
  readonly name: string;
  readonly photoUrl: string | null;
}
export const familyMember = (uid: string, name: string, photoUrl: string | null = null): FamilyMember => ({ uid, name, photoUrl });

export interface Family {
  readonly id: string;
  readonly name: string;
  /** Sorted by name. */
  readonly members: readonly FamilyMember[];
  /** families/{fid}.entitled, kept by the familyStatus callable. */
  readonly entitled: boolean;
  /** 2026-12-02: families/{fid}.syncUntil (epoch ms) the family's sync window ends; null = no end date (the family
   * allowlist) or no pack yet. Kept by the server only. */
  readonly syncUntil: number | null;
  /** Todd's change (1.0.39): families/{fid}.advancedOff, advanced features off in every member's app. */
  readonly advancedOff: boolean;
}

export const family = (
  id: string,
  name: string,
  members: readonly FamilyMember[],
  f: { entitled?: boolean; advancedOff?: boolean; syncUntil?: number | null } = {},
): Family => ({ id, name, members, entitled: f.entitled ?? false, advancedOff: f.advancedOff ?? false, syncUntil: f.syncUntil ?? null });

export const copyFamily = (fam: Family, f: Partial<Omit<Family, 'id'>>): Family => ({ ...fam, ...f });
/** Does the family share its plan and list now: the server says so, and its window (if it has one) isn't over yet, even
 * before familyStatus has rewritten `entitled`. */
export const familySyncs = (f: Family, now: number = Date.now()): boolean =>
  FamilySync.syncs(f.entitled) && (FamilySync.policy === 'always' || f.syncUntil === null || f.syncUntil > now);

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_MS = 24 * 60 * 60 * 1000;

export type FamilySyncNoteKind = 'none' | 'on' | 'remind' | 'paused' | 'never';

/** The family screen's sync line (the website's model.js familySyncNote says the same words). */
export const FamilySyncStatus = {
  /** "March 3, 2028" (UTC, the day the server's date falls on). */
  date(ms: number): string {
    const d = new Date(ms);
    return `${MONTH_NAMES[d.getUTCMonth()]!} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  },
  note(f: Family, now: number = Date.now()): { readonly kind: FamilySyncNoteKind; readonly text: string | null } {
    const until = f.syncUntil;
    const date = until === null ? '' : FamilySyncStatus.date(until);
    if (familySyncs(f, now)) {
      if (until === null) return { kind: 'none', text: null };
      if (until - now <= FAMILY_SYNC.remindDays * DAY_MS) {
        return { kind: 'remind', text: `Family sync pauses on ${date}. Nothing will be deleted. Any pack purchase by anyone in the family keeps it on for another ${FAMILY_SYNC.months} months.` };
      }
      return { kind: 'on', text: `Sync on until ${date}. Any pack purchase by anyone in the family extends it.` };
    }
    if (until !== null) {
      return { kind: 'paused', text: `Family sync paused on ${date}. Nothing was deleted: the family's plan and list are kept, and everyone has their own meanwhile. Any pack purchase by anyone in the family turns it back on.` };
    }
    return { kind: 'never', text: `Your family shares one plan and one grocery list for ${FAMILY_SYNC.months} months after anyone in it buys a feature pack. Until then, everyone keeps their own.` };
  },
};

const memberEquals = (a: FamilyMember, b: FamilyMember): boolean => a.uid === b.uid && a.name === b.name && a.photoUrl === b.photoUrl;

export const familyEquals = (a: Family | null, b: Family | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.id === b.id &&
    a.name === b.name &&
    a.entitled === b.entitled &&
    a.syncUntil === b.syncUntil &&
    a.advancedOff === b.advancedOff &&
    a.members.length === b.members.length &&
    a.members.every((m, i) => memberEquals(m, b.members[i]!)));

/** A fresh invite from the familyInvite callable. */
export interface FamilyInvite {
  readonly code: string;
  readonly expiresAt: number;
  readonly link: string;
}
export const familyInvite = (code: string, expiresAt: number, link: string): FamilyInvite => ({ code, expiresAt, link });
export const familyInviteShareText = (i: FamilyInvite, familyName: string): string =>
  `Join our family "${familyName}" on Coquina: one meal plan and one grocery list for all of us. Open ${i.link} on your ` +
  `phone, or enter the code ${InviteCodes.display(i.code)} in Coquina (Groups > Join with a code). Get Coquina: ${InviteCodes.PLAY_URL}`;

/** 2026-12-01: an in-app invite to a family, from its owner. Written only by the server (familyInvitesTo/{toUid}_{fid},
 * callables familyInviteTo / inviteByEmail); you join with `code` through joinFamily. */
export interface FamilyInviteTo {
  readonly id: string;
  readonly familyId: string;
  readonly familyName: string;
  readonly fromName: string;
  readonly code: string;
  /** An invite to a Friend Group (the server's kind 'friends'), not to a family: it shares only a recipe box. */
  readonly friends: boolean;
}

export function familyInviteToFromDoc(id: string, d: Readonly<Record<string, unknown>>): FamilyInviteTo | null {
  const familyId = d['familyId'];
  const code = d['code'];
  if (typeof familyId !== 'string' || typeof code !== 'string') return null;
  const name = d['familyName'];
  const from = d['fromName'];
  return {
    id,
    familyId,
    familyName: typeof name === 'string' && name.length > 0 ? name : 'A family',
    fromName: typeof from === 'string' && from.length > 0 ? from : 'Someone',
    code,
    friends: FriendGroups.isFriends(d),
  };
}

/** What the app says after an invite by email, whether or not that person has an account (the server never says). */
export const EmailInviteText = {
  sent: (email: string): string =>
    `If ${email} uses Coquina, they'll see your invite in the app. To be sure it reaches them, send the link too.`,
  BAD_EMAIL: "That email doesn't look right.",
  /** "ann@example.com" -> true. Same test as the server (functions/invites.js). */
  looksLikeEmail: (s: string): boolean => {
    const e = s.trim();
    return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  },
} as const;

/** Links that open a family invite: https://coquina.cooking/family/CODE, the same link on an earlier address
 * (coquina.classical.coffee, recipe-14bb2.web.app), or coquina://family/CODE. */
export const FamilyLinks = {
  /** Todd's change (1.0.33): what familyInvite hands out now (coquina.cooking since 2026-12-03, misc/siteHosts.ts);
   * links on the earlier addresses keep working. */
  LINK_BASE: `${SITE_ORIGIN}/family/`,
  OLD_LINK_BASE: 'https://recipe-14bb2.web.app/family/',
  /** Every earlier web address of a family invite link (coquina.classical.coffee, then recipe-14bb2.web.app). */
  LEGACY_LINK_BASES: LEGACY_SITE_ORIGINS.map((o) => `${o}/family/`) as readonly string[],
  APP_LINK_BASE: 'coquina://family/',
  /** The code inside a family invite link, or null when link is not one. */
  codeFrom(link: string | null | undefined): string | null {
    if (link == null) return null;
    const t = link.trim();
    for (const base of [FamilyLinks.LINK_BASE, ...FamilyLinks.LEGACY_LINK_BASES, FamilyLinks.APP_LINK_BASE]) {
      if (t.toLowerCase().startsWith(base)) {
        let rest = t.substring(base.length);
        for (const stop of ['?', '#', '/']) {
          const i = rest.indexOf(stop);
          if (i >= 0) rest = rest.substring(0, i);
        }
        return InviteCodes.normalize(rest);
      }
    }
    return null;
  },
};

type Doc = Readonly<Record<string, unknown>>;

/** Dart `v is int ? v : (v is num ? v.toInt() : null)`. */
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);
const s = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string') : []);

/** A recipe as the family sees it: families/{fid}/recipes/{recipeId}, written when a plan entry or a wish uses one, so
 * members who don't have the recipe in their own box can open it, cook it, or save it to their box. */
export interface FamilyRecipe {
  readonly id: string;
  readonly title: string;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
  readonly photoUrl: string | null;
  readonly servings: number | null;
  readonly sourceUrl: string | null;
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly totalMinutes: number | null;
  readonly sharedBy: string | null;
  readonly sharedAt: number;
  /** The whole recipe as it stood when shared (Todd, 2026-12-02: a copy carries "flags and everything as-is"), JSON
   * text {at, fields, tidy?}: every recipe field but anyone's own marks, and its Tidy up flags. One string, so a
   * merge write by an app that doesn't know it can't leave half of an old one behind; it counts only while its `at` is
   * the snapshot's sharedAt (an older app or the website sharing again without it makes it stale). Null = none. */
  readonly copy: string | null;
}

export const familyRecipe = (id: string, title: string, f: Partial<Omit<FamilyRecipe, 'id' | 'title'>> = {}): FamilyRecipe => ({
  id,
  title,
  ingredients: f.ingredients ?? [],
  steps: f.steps ?? [],
  photoUrl: f.photoUrl ?? null,
  servings: f.servings ?? null,
  sourceUrl: f.sourceUrl ?? null,
  prepMinutes: f.prepMinutes ?? null,
  cookMinutes: f.cookMinutes ?? null,
  totalMinutes: f.totalMinutes ?? null,
  sharedBy: f.sharedBy ?? null,
  sharedAt: f.sharedAt ?? 0,
  copy: f.copy ?? null,
});

const webPhoto = (photo: string | null): string | null =>
  photo !== null && (photo.startsWith('https://') || photo.startsWith('http://')) ? photo : null;

export const FamilyRecipes = {
  /** From the adder's own recipe. A photo goes along only when it is a web address (a phone's file can't be shared).
   * [tidy]: the recipe's Tidy up flags, kept in the whole copy with it. */
  of: (r: Recipe, sharedBy: string, at: number, tidy: TidyRecord | null = null): FamilyRecipe =>
    familyRecipe(r.id, r.title, {
      ingredients: r.ingredients.map((i) => i.raw),
      steps: r.steps.map((x) => x.text),
      photoUrl: webPhoto(r.photo),
      servings: r.servings,
      sourceUrl: r.sourceUrl,
      prepMinutes: r.prepMinutes,
      cookMinutes: r.cookMinutes,
      totalMinutes: r.totalMinutes,
      sharedBy,
      sharedAt: at,
      copy: FamilyRecipes.copyOf(r, at, tidy),
    }),

  /** The `copy` text for [r] shared at [at]: its fields without anyone's marks (FamilyBoxLists.pulledCopy), and flags. */
  copyOf(r: Recipe, at: number, tidy: TidyRecord | null): string {
    const t = TidyRecords.clean(tidy);
    return JSON.stringify({ at, fields: FamilyBoxLists.fieldsOf(FamilyBoxLists.pulledCopy(r, null)), ...(t !== null ? { tidy: TidyRecords.toJson(t) } : {}) });
  },

  /** The whole recipe and its flags from a snapshot's `copy`, when it is there and current (else null). */
  whole(r: FamilyRecipe): { recipe: Recipe; tidy: TidyRecord | null } | null {
    if (r.copy === null) return null;
    try {
      const c = JSON.parse(r.copy) as { at?: unknown; fields?: unknown; tidy?: unknown };
      if (c.at !== r.sharedAt || c.fields === null || typeof c.fields !== 'object' || Array.isArray(c.fields)) return null;
      const got = FamilyBoxLists.decode(r.id, c.fields as Record<string, unknown>);
      return got === null ? null : { recipe: got, tidy: TidyRecords.parse(c.tidy) };
    } catch {
      return null;
    }
  },

  /** The Firestore doc (absent fields left out). */
  toDoc(r: FamilyRecipe): Record<string, unknown> {
    const out: Record<string, unknown> = { id: r.id, title: r.title, ingredients: [...r.ingredients], steps: [...r.steps] };
    if (r.photoUrl !== null) out['photoUrl'] = r.photoUrl;
    if (r.servings !== null) out['servings'] = r.servings;
    if (r.sourceUrl !== null) out['sourceUrl'] = r.sourceUrl;
    if (r.prepMinutes !== null) out['prepMinutes'] = r.prepMinutes;
    if (r.cookMinutes !== null) out['cookMinutes'] = r.cookMinutes;
    if (r.totalMinutes !== null) out['totalMinutes'] = r.totalMinutes;
    if (r.sharedBy !== null) out['sharedBy'] = r.sharedBy;
    out['sharedAt'] = r.sharedAt;
    if (r.copy !== null) out['copy'] = r.copy;
    return out;
  },

  /** Null when it is not a usable snapshot. */
  fromDoc(id: string, d: Doc): FamilyRecipe | null {
    const title = d['title'];
    if (typeof title !== 'string' || kotlinIsBlank(title)) return null;
    return familyRecipe(id, title, {
      ingredients: strings(d['ingredients']),
      steps: strings(d['steps']),
      photoUrl: s(d['photoUrl']),
      servings: n(d['servings']),
      sourceUrl: s(d['sourceUrl']),
      prepMinutes: n(d['prepMinutes']),
      cookMinutes: n(d['cookMinutes']),
      totalMinutes: n(d['totalMinutes']),
      sharedBy: s(d['sharedBy']),
      sharedAt: n(d['sharedAt']) ?? 0,
      copy: s(d['copy']),
    });
  },

  /** A recipe to show or cook (id kept, so the plan entry still points at it). "Save to my box" gives it a new id.
   * The whole copy when the snapshot has a current one; else what the snapshot's own fields say. */
  toRecipe: (r: FamilyRecipe): Recipe =>
    FamilyRecipes.whole(r)?.recipe ??
    recipe(r.id, r.title, {
      photo: r.photoUrl,
      servings: r.servings,
      sourceUrl: r.sourceUrl,
      prepMinutes: r.prepMinutes,
      cookMinutes: r.cookMinutes,
      totalMinutes: r.totalMinutes,
      ingredients: r.ingredients.map((t) => IngredientParser.parse(t)),
      steps: r.steps.map((t) => step(t)),
    }),
};

/** "Sounds good": families/{fid}/mealWishes/{id}. plannedFor / planEntryId: the day an older build put it on (null =
 * never). Todd (2026-12-02, round 4): planning never takes a Sounds good off, so nothing writes them any more and
 * readers ignore them; they stay in the format for older builds. */
export interface MealWish {
  readonly id: string;
  readonly recipeId: string;
  readonly title: string;
  readonly wishedBy: string;
  readonly wishedByName: string;
  readonly wishedAt: number;
  readonly plannedFor: number | null;
  readonly planEntryId: string | null;
}

export const mealWish = (
  id: string,
  recipeId: string,
  title: string,
  wishedBy: string,
  f: { wishedByName?: string; wishedAt?: number; plannedFor?: number | null; planEntryId?: string | null } = {},
): MealWish => ({
  id,
  recipeId,
  title,
  wishedBy,
  wishedByName: f.wishedByName ?? '',
  wishedAt: f.wishedAt ?? 0,
  plannedFor: f.plannedFor ?? null,
  planEntryId: f.planEntryId ?? null,
});

/** Todd (2026-12-01): "Sounds good" counts as votes. Wishes grouped by recipe, most votes first (planned ones too:
 * Todd, round 4, "Sounds good stays until the person changes it"). */
export interface WishVotes {
  readonly recipeId: string;
  readonly title: string;
  readonly wishes: readonly MealWish[];
  /** One name per member who voted. */
  readonly voters: readonly string[];
}

export function wishVotes(wishes: readonly MealWish[]): WishVotes[] {
  const by = new Map<string, MealWish[]>();
  for (const w of wishes) {
    const list = by.get(w.recipeId) ?? [];
    list.push(w);
    by.set(w.recipeId, list);
  }
  const out: WishVotes[] = [];
  for (const [recipeId, ws] of by) {
    const seen = new Set<string>();
    const voters: string[] = [];
    for (const w of ws) if (!seen.has(w.wishedBy)) (seen.add(w.wishedBy), voters.push(w.wishedByName !== '' ? w.wishedByName : 'Someone'));
    out.push({ recipeId, title: ws[0]!.title, wishes: ws, voters });
  }
  return out.sort((a, b) => b.voters.length - a.voters.length || Math.max(...b.wishes.map((w) => w.wishedAt)) - Math.max(...a.wishes.map((w) => w.wishedAt)));
}

/** A friend group's Sounds good has one wish per person per recipe, so its id is made from both (FamilyService.wishIn):
 * Firestore ids allow neither "/" nor the reserved "__x__" form, so anything but [A-Za-z0-9_-] becomes "_". */
export const FamilyWishIds = {
  of: (uid: string, recipeId: string): string => `sg-${uid}-${recipeId}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 300),
};

export const MealWishes = {
  /** Whether an older build marked it planned (nothing reads this to hide a wish any more). */
  planned: (w: MealWish): boolean => w.plannedFor !== null,
  /** Every field (the per-field _ts and isDeleted are added by the remote). */
  fields: (w: MealWish): Record<string, unknown> => ({
    id: w.id,
    recipeId: w.recipeId,
    title: w.title,
    wishedBy: w.wishedBy,
    wishedByName: w.wishedByName,
    wishedAt: w.wishedAt,
    plannedFor: w.plannedFor,
    planEntryId: w.planEntryId,
  }),
  fromDoc(id: string, d: Doc): MealWish | null {
    if (d['isDeleted'] === true) return null;
    const recipeId = d['recipeId'];
    const title = d['title'];
    const by = d['wishedBy'];
    if (typeof recipeId !== 'string' || typeof title !== 'string' || typeof by !== 'string') return null;
    const entry = d['planEntryId'];
    const name = d['wishedByName'];
    return mealWish(id, recipeId, title, by, {
      wishedByName: typeof name === 'string' ? name : '',
      wishedAt: n(d['wishedAt']) ?? 0,
      plannedFor: n(d['plannedFor']),
      planEntryId: typeof entry === 'string' ? entry : null,
    });
  },
};

/** Errors from the family callables, with the wording to show. */
export class FamilyException extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'FamilyException';
  }
  override toString(): string {
    return this.message;
  }
}

/** Todd's change (1.0.41, family switcher): one of the families a person is in, for the picker. */
export interface FamilyChoice {
  readonly id: string;
  readonly name: string;
}
export const familyChoice = (id: string, name: string): FamilyChoice => ({ id, name });

/** Firestore + the callables (FirestoreFamilyRemote), or FakeFamilyRemote in tests. */
/**
 * Friend Group (Todd, 2026-12-01: "functionally a family group, but no one can limit or use each other's advanced
 * features", then "Friend Group doesn't share meal plan or grocery list (only recipe box)"): a families/{fid} doc with
 * kind 'friends'. It shares only its recipe box (the same family box callables, named by its id), sits beside the
 * person's family in familyMembers/{uid}.friendGroupIds, and is never the current family. Joining one with a code goes
 * through joinFamily like a family, which answers with kind 'friends'.
 */
export interface JoinedFriendGroup {
  readonly friends: true;
  readonly familyId: string;
  readonly name: string;
}

export const FriendGroups = {
  KIND: 'friends',
  /** Is a families/{fid} doc a friend group? */
  isFriends: (d: Readonly<Record<string, unknown>> | null | undefined): boolean => !!d && d['kind'] === 'friends',
  /** What a join answered, as a name (a family's or a friend group's). */
  nameOf: (j: string | JoinedFriendGroup): string => (typeof j === 'string' ? j : j.name),
} as const;

export interface FamilyRemote {
  /** uid's family (null = in none), called again on every change. Close to stop. */
  listenFamily(uid: string, onFamily: (f: Family | null) => void, onError: (e: Error) => void): Closeable;
  /** The family's recipe snapshots, by recipe id. */
  listenRecipes(familyId: string, onRecipes: (r: ReadonlyMap<string, FamilyRecipe>) => void): Closeable;
  /** The family's wishes (deleted ones left out), newest first. */
  listenWishes(familyId: string, onWishes: (w: MealWish[]) => void): Closeable;
  create(name: string): Promise<string>;
  invite(): Promise<FamilyInvite>;
  /** 2026-12-01: in-app family invites addressed to uid (familyInvitesTo). */
  listenInvites(uid: string, onInvites: (i: FamilyInviteTo[]) => void): Closeable;
  /** The callable familyInviteTo (owner only; someone you share a group or family with). */
  inviteTo(familyId: string, toUid: string): Promise<void>;
  /** The callable inviteByEmail for a family (owner only). Never says whether that person has an account. */
  inviteByEmail(familyId: string, email: string): Promise<void>;
  /** Deletes an invite addressed to you (joined, or "No thanks"). */
  dismissInvite(inviteId: string): Promise<void>;
  /** Returns the family's name, or the friend group joined (a friend group's code, 2026-12-01). */
  join(code: string): Promise<string | JoinedFriendGroup>;
  /** uid omitted = leave yourself. Todd's change (1.0.41): familyId = which family (default the current one). */
  leave(f?: { uid?: string | null; familyId?: string | null }): Promise<void>;
  /** Todd's change (1.0.41): every family uid is in (familyMembers/{uid}.familyIds), with names, on every change. */
  listenChoices(uid: string, onChoices: (c: FamilyChoice[]) => void): Closeable;
  /** Todd's change (1.0.41): which family is current on this account (null = "Just me"). */
  switchTo(familyId: string | null): Promise<void>;
  /** Recomputes and returns whether the family syncs (families/{fid}.entitled). */
  refreshEntitlement(): Promise<boolean>;
  rename(familyId: string, name: string): Promise<void>;
  /** Todd's change (1.0.39): the family-wide Advanced features switch (families/{fid}.advancedOff). */
  setAdvancedOff(familyId: string, off: boolean): Promise<void>;
  putRecipe(familyId: string, r: FamilyRecipe): Promise<void>;
  /** Writes the changed wish fields with their per-field stamps (deleted = soft delete). */
  putWish(familyId: string, w: MealWish, deleted?: boolean): Promise<void>;
}
