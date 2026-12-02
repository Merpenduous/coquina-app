// Port of coquina_flutter lib/services/groups/groups_repository.dart (Kotlin core/groups/GroupsRepository.kt): real
// groups. Follows AuthService.signedInUser: signed out = no groups (just "My box"); signed in = the cached copy at once,
// then live Firestore data.
//
// - Group admin (create, rename, invite, remove, leave) goes through GroupsRemote (Firestore batches its offline cache
//   queues). Joining is the joinGroup callable and needs a connection.
// - Sharing a recipe and voting are queued in the sync outbox (groups/{g}/recipes/{id}, .../ratings/{uid}), shown at
//   once from GroupsSnapshot.pendingShares / pendingVotes until the server copy catches up, so both work offline.
//
// The cache and the outbox are synchronous here, so switching accounts needs no lock: it runs to the end at once.
import type { AuthService, AuthUser } from '../cloud/cloudContracts';
import { SyncMappers, type SyncOutboxWriter } from '../data/syncOutboxWriter';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';
import type { Closeable } from '../cooktogether/cookTogether';
import { EmailInviteText } from '../family/family';
import { KotlinRandom } from '../kotlin/random';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { kotlinIsBlank, kotlinLowercase } from '../kotlin/strings';
import { box, MY_BOX, type Box, type Recipe } from '../model/models';
import { EMPTY_GROUPS, GroupDocs, GroupsSnapshots, type GroupsCache, type GroupsSnapshot, type PendingVote } from './groupDocs';
import {
  copyGroup,
  copyGroupRecipe,
  group as makeGroup,
  groupEquals,
  groupMember,
  groupRecipe,
  groupRecipeEquals,
  GroupNames,
  GroupResults,
  Groups,
  GroupsException,
  InviteCodes,
  inviteRotation,
  type Group,
  type GroupInvite,
  type GroupMember,
  type GroupRecipe,
  type GroupResult,
  type GroupRole,
  type GroupsRemote,
} from './groups';

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const listEq = <T>(eq: (a: T, b: T) => boolean) => (a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((x, i) => eq(x, b[i]!));
const groupsEq = listEq(groupEquals);
const recipesEq = listEq(groupRecipeEquals);
const boxesEq = listEq<Box>((a, b) => a.id === b.id && a.name === b.name && a.isGroup === b.isGroup);

export class GroupsRepository {
  static readonly myBoxEntry: Box = box(MY_BOX, 'My box', false);
  static readonly generic = 'Something went wrong with the group. Try again in a minute.';
  static readonly gone = "That group isn't on this phone any more.";
  static readonly ownerOnly = "Only the group's owner can do that.";
  static readonly noServer = "Groups can't reach the server from this phone yet.";
  /** Todd's change (1.0.3). */
  static readonly clearVoteFailed = "Couldn't clear your vote. Check your connection and try again.";
  static readonly unshareNotYours = "Only the person who shared it, or the group's owner, can take it out.";

  private state: GroupsSnapshot = EMPTY_GROUPS;
  private readonly stateListeners = new Set<() => void>();
  private readonly loadedUidFlow = new MutableStateFlow<string | null>(null);
  private groupsHandle: Closeable | null = null;
  private readonly groupsFlow = new MutableStateFlow<readonly Group[]>([], groupsEq);
  private readonly boxesFlow = new MutableStateFlow<readonly Box[]>([GroupsRepository.myBoxEntry], boxesEq);
  private readonly pendingJoin = new MutableStateFlow<string | null>(null);
  private readonly boxRequest = new MutableStateFlow<string | null>(null);
  private readonly blocked = new MutableStateFlow<ReadonlySet<string>>(new Set());
  /** Unshared here and not yet gone from the server copy: "group\u0000recipe" -> when. Memory only. */
  private readonly unshared = new Map<string, number>();
  private readonly authSub: Closeable;
  /** The last error from a live listener, for diagnostics; never shown raw. */
  lastListenError: Error | null = null;

  constructor(
    private readonly auth: AuthService,
    private readonly remote: () => GroupsRemote | null,
    private readonly cache: GroupsCache,
    private readonly outbox: SyncOutboxWriter,
    private readonly clock: () => number,
    // Invite codes and group ids (security review 1.0.38).
    private readonly random: KotlinRandom = KotlinRandom.secureRandom,
  ) {
    let last: string | null | undefined;
    this.authSub = auth.signedInUser.subscribe((u) => {
      const uid = u?.uid ?? null;
      if (last !== undefined && uid === last) return;
      last = uid;
      this.switchTo(this.auth.signedInUser.value?.uid ?? null);
    });
  }

  /** My groups, by name. Empty while signed out. */
  get groups(): StateFlow<readonly Group[]> {
    return this.groupsFlow;
  }
  /** "My box" then one box per group: the Library switcher and meal trains read this. */
  get boxes(): StateFlow<readonly Box[]> {
    return this.boxesFlow;
  }
  /** A code from an invite link the app was opened with, waiting for the Groups screen. */
  get pendingJoinCode(): StateFlow<string | null> {
    return this.pendingJoin;
  }

  /** A box the Recipes tab should switch to (set after joining a group; the tab clears it once the box is there). */
  get requestedBox(): StateFlow<string | null> {
    return this.boxRequest;
  }
  showBox(groupId: string | null): void {
    this.boxRequest.value = groupId;
  }

  /** The group once the live listener has it (a join's answer comes before the listener's), or null after [ms]. */
  waitForGroup(id: string, ms = 6000): Promise<Group | null> {
    const now = this.group(id);
    if (now !== null) return Promise.resolve(now);
    return new Promise((resolve) => {
      let done = false;
      let sub: { close(): void } | null = null;
      const finish = (g: Group | null): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        sub?.close();
        resolve(g);
      };
      const timer = setTimeout(() => finish(this.group(id)), ms);
      sub = this.groupsFlow.subscribe(() => {
        const g = this.group(id);
        if (g !== null) finish(g);
      });
      if (done) sub.close();
    });
  }
  get uid(): string | null {
    return this.auth.signedInUser.value?.uid ?? null;
  }

  /** 1.0.13 (UGC): people the signed-in person blocked; their shared recipes are hidden. */
  setBlocked(uids: ReadonlySet<string>): void {
    const now = this.blocked.value;
    if (now.size === uids.size && [...uids].every((u) => now.has(u))) return;
    this.blocked.value = new Set(uids);
    this.emit();
  }

  /** The signed-in person may add recipes to class [id] now: its teacher (Groups.canAdd). False when not signed in or
   * not in it. */
  canAddTo(id: string): boolean {
    const g = this.group(id);
    return g !== null && Groups.canAdd(g, this.auth.signedInUser.value?.uid);
  }

  group(id: string): Group | null {
    return this.state.groups.find((it) => it.id === id) ?? null;
  }

  close(): void {
    this.authSub.close();
    this.groupsHandle?.close();
    this.groupsHandle = null;
  }

  // ------------------------------------------------------------------ invite links

  /** Called with an opened link (coquina://join/CODE or the https invite page). True if it was one. */
  offerJoinLink(link: string | null | undefined): boolean {
    const code = InviteCodes.fromLink(link);
    if (code === null) return false;
    this.pendingJoin.value = code;
    return true;
  }

  consumeJoinCode(): string | null {
    const code = this.pendingJoin.value;
    this.pendingJoin.value = null;
    return code;
  }

  // ------------------------------------------------------------------ reading

  /** A group's shared recipes right now (newest first), with my not-yet-synced shares and votes applied. */
  recipesNow(groupId: string): GroupRecipe[] {
    const uid = this.loadedUidFlow.value;
    return uid === null ? [] : this.visibleRecipes(this.state, groupId, uid);
  }

  /** A group's shared recipes as the server has them now, for Copy to's duplicate check on a group nobody has open:
   * listens once and lets go. Falls back to what this phone already has after [ms] or on an error. */
  recipesFresh(groupId: string, ms = 4000): Promise<GroupRecipe[]> {
    const uid = this.loadedUidFlow.value;
    const remote = uid === null ? null : this.remote();
    if (uid === null || remote === null || remote === undefined) return Promise.resolve(this.recipesNow(groupId));
    return new Promise((resolve) => {
      let handle: Closeable | null = null;
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        handle?.close();
        resolve(this.recipesNow(groupId));
      };
      const timer = setTimeout(finish, ms);
      try {
        handle = remote.listenRecipes(
          groupId,
          (list) => {
            this.onRemoteRecipes(uid, groupId, list);
            finish();
          },
          () => finish(),
        );
      } catch {
        finish();
      }
      if (done) handle?.close();
    });
  }

  /** The same, live: attaches the group's remote listener while observed (and for the account then signed in). */
  observeRecipes(groupId: string, onValue: (r: GroupRecipe[]) => void): Closeable {
    let handle: Closeable | null = null;
    let last: GroupRecipe[] | null = null;
    const push = (): void => {
      const now = this.recipesNow(groupId);
      if (last !== null && recipesEq(last, now)) return;
      last = now;
      onValue(now);
    };
    const uidSub = this.loadedUidFlow.subscribe((uid) => {
      handle?.close();
      handle = null;
      if (uid !== null) {
        try {
          handle = this.remote()?.listenRecipes(
            groupId,
            (list) => this.onRemoteRecipes(uid, groupId, list),
            (e) => (this.lastListenError = e),
          ) ?? null;
        } catch {
          handle = null;
        }
      }
      push();
    });
    this.stateListeners.add(push);
    return {
      close: () => {
        this.stateListeners.delete(push);
        uidSub.close();
        handle?.close();
        handle = null;
      },
    };
  }

  /** Invites addressed to the signed-in person (app 1.0.43). */
  observeInvites(onValue: (i: GroupInvite[]) => void): Closeable {
    let handle: Closeable | null = null;
    const uidSub = this.loadedUidFlow.subscribe((uid) => {
      handle?.close();
      handle = null;
      const remote = this.remote();
      if (uid === null || remote === null) return onValue([]);
      try {
        handle = remote.listenInvites(uid, (l) => onValue([...l]), (e) => (this.lastListenError = e));
      } catch {
        onValue([]);
      }
    });
    return {
      close: () => {
        uidSub.close();
        handle?.close();
      },
    };
  }

  // ------------------------------------------------------------------ actions

  create(name: string): Promise<GroupResult> {
    return this.withUser(async (user, remote) => {
      const clean = GroupNames.clean(name);
      if (clean === null) return GroupResults.failed('Give the group a name.');
      const now = this.clock();
      const me = this.memberFor(user, 'OWNER', now);
      const g = makeGroup(this.newGroupId(), clean, user.uid, {
        members: [me],
        inviteCode: InviteCodes.generate(this.random),
        inviteExpiresAt: now + InviteCodes.EXPIRY_MILLIS,
        createdAt: now,
      });
      await remote.createGroup(g, me);
      this.upsertGroup(user.uid, g);
      return GroupResults.ok({ group: g, message: `Made "${g.name}". Invite people with the code ${InviteCodes.display(g.inviteCode!)}.` });
    });
  }

  async join(input: string): Promise<GroupResult> {
    const code = InviteCodes.normalize(input);
    if (code === null) return this.uid === null ? GroupResults.needsSignIn : GroupResults.failed(GroupResults.BAD_CODE_MESSAGE);
    return this.withUser(async (_user, remote) => {
      let r;
      try {
        r = await remote.join(code);
      } catch (e) {
        if (e instanceof GroupsException) return GroupResults.failed(e.transient ? GroupResults.OFFLINE_JOIN_MESSAGE : e.message);
        throw e;
      }
      return GroupResults.ok({
        group: await this.waitForGroup(r.groupId),
        // Feedback syz3YiYaQNFzoDTlE0xQ: say where the group's recipes are and how yours get there.
        message: r.alreadyMember ? `You're already in "${r.name}".` : `You joined "${r.name}". Its recipes are under Recipes > ${r.name}. The teacher adds them; you can vote and copy any to My box.`,
      });
    });
  }

  rename(groupId: string, name: string): Promise<GroupResult> {
    return this.withUser(async (user, remote) => {
      const g = this.group(groupId);
      if (g === null) return GroupResults.failed(GroupsRepository.gone);
      if (!Groups.isOwner(g, user.uid)) return GroupResults.failed(GroupsRepository.ownerOnly);
      const clean = GroupNames.clean(name);
      if (clean === null) return GroupResults.failed('Give the group a name.');
      await remote.rename(groupId, clean);
      const renamed = copyGroup(g, { name: clean });
      this.upsertGroup(user.uid, renamed);
      return GroupResults.ok({ group: renamed });
    });
  }

  removeMember(groupId: string, memberUid: string): Promise<GroupResult> {
    return this.withUser(async (user, remote) => {
      const g = this.group(groupId);
      if (g === null) return GroupResults.failed(GroupsRepository.gone);
      if (!Groups.isOwner(g, user.uid)) return GroupResults.failed(GroupsRepository.ownerOnly);
      if (memberUid === user.uid) return GroupResults.failed("You can't remove yourself; use Leave group.");
      // The invite rotates with the removal; keep the NEW code locally so the owner never shares a dead one.
      const rotation = inviteRotation(g.inviteCode, InviteCodes.generate(this.random), this.clock() + InviteCodes.EXPIRY_MILLIS);
      const written = await remote.removeMember(groupId, memberUid, rotation);
      // Re-read after the await: the live listener may have delivered a newer copy meanwhile.
      const latest = this.group(groupId) ?? g;
      const updated = copyGroup(latest, {
        members: latest.members.filter((it) => it.uid !== memberUid),
        inviteCode: written?.newCode ?? latest.inviteCode,
        inviteExpiresAt: written?.expiresAt ?? latest.inviteExpiresAt,
      });
      this.upsertGroup(user.uid, updated);
      return GroupResults.ok({ group: updated });
    });
  }

  /** A member leaves. The owner can only leave once alone, which deletes the group. */
  leave(groupId: string): Promise<GroupResult> {
    return this.withUser(async (user, remote) => {
      const g = this.group(groupId);
      if (g === null) return GroupResults.failed(GroupsRepository.gone);
      if (Groups.isOwner(g, user.uid)) {
        if (g.members.some((it) => it.uid !== user.uid)) return GroupResults.failed('You own this group. Remove the other members first, then you can delete it.');
        await remote.deleteGroup(groupId, g.inviteCode);
      } else {
        await remote.removeMember(groupId, user.uid);
      }
      this.update(user.uid, (s) => {
        const recipes = { ...s.recipes };
        delete recipes[groupId];
        return { ...s, groups: s.groups.filter((it) => it.id !== groupId), recipes };
      });
      return GroupResults.ok({ message: `You left "${g.name}".` });
    });
  }

  regenerateInvite(groupId: string): Promise<GroupResult> {
    return this.withUser(async (user, remote) => {
      const g = this.group(groupId);
      if (g === null) return GroupResults.failed(GroupsRepository.gone);
      if (!Groups.isOwner(g, user.uid)) return GroupResults.failed(GroupsRepository.ownerOnly);
      const code = InviteCodes.generate(this.random);
      const expires = this.clock() + InviteCodes.EXPIRY_MILLIS;
      await remote.replaceInvite(groupId, g.inviteCode, code, user.uid, expires);
      const updated = copyGroup(g, { inviteCode: code, inviteExpiresAt: expires });
      this.upsertGroup(user.uid, updated);
      return GroupResults.ok({ group: updated, message: `New code ${InviteCodes.display(code)}. The old one no longer works.` });
    });
  }

  /** Copies recipe into the group's box (queued in the outbox; shows at once). Sharing again updates the copy.
   * [tidy] (Todd, 2026-12-02: a copy carries "flags and everything as-is"): the recipe's Tidy up flags where it is now,
   * written as the copy's `tidy` field (merged per tool on the server's side by the outbox's per-field write; flags
   * only add up here). Undefined leaves the copy's flags as they are (Tidy up on a group saves them on its own). */
  async shareRecipe(groupId: string, recipe: Recipe, tidy?: TidyRecord | null): Promise<GroupResult> {
    const user = this.auth.signedInUser.value;
    if (user === null) return GroupResults.needsSignIn;
    this.switchTo(user.uid);
    const g = this.group(groupId);
    if (g === null) return GroupResults.failed(GroupsRepository.gone);
    // Teacher only (2026-12-02): a member may still update a recipe of theirs that is in the class (shared before);
    // nothing new. firestore.rules refuse the same.
    if (!Groups.canAdd(g, user.uid) && !this.visibleRecipes(this.state, groupId, user.uid).some((it) => it.recipe.id === recipe.id && it.ownerUid === user.uid)) {
      return GroupResults.failed(Groups.TEACHER_ONLY);
    }
    const now = this.clock();
    const existing = this.state.recipes[groupId]?.find((it) => it.recipe.id === recipe.id) ?? null;
    const flags = tidy === undefined ? null : TidyRecords.merge(existing?.tidy ?? null, TidyRecords.clean(tidy));
    const shared = groupRecipe(groupId, { ...GroupDocs.forGroup(recipe), boxId: groupId }, user.uid, {
      ownerName: this.displayName(user),
      sharedAt: now,
      votes: existing?.votes ?? {},
      tidy: flags ?? existing?.tidy ?? null,
    });
    const fields = GroupDocs.shareFields(shared);
    if (flags !== null) fields.set(TidyRecords.field, SyncMappers.tidyElement(flags));
    this.outbox.enqueue(GroupDocs.recipesPath(groupId), recipe.id, fields, now);
    this.unshared.delete(key(groupId, recipe.id));
    this.update(user.uid, (s) => ({ ...s, pendingShares: [...s.pendingShares.filter((it) => !(it.groupId === groupId && it.recipe.id === recipe.id)), shared] }));
    return GroupResults.ok({ group: g, message: `Shared with "${g.name}".` });
  }

  /** Tidy up's flags on recipes the person shared here (tidy/tidyMarks.ts, 2026-12-01): the `tidy` field of their
   * own copies, queued like a share (firestore.rules let the sharer write their copy; nothing else changes). */
  markTidy(groupId: string, marks: readonly (readonly [string, TidyRecord])[]): GroupResult {
    const user = this.auth.signedInUser.value;
    if (user === null) return GroupResults.needsSignIn;
    this.switchTo(user.uid);
    const g = this.group(groupId);
    if (g === null) return GroupResults.failed(GroupsRepository.gone);
    const now = this.clock();
    for (const [id, tidy] of marks) {
      const mine = this.visibleRecipes(this.state, groupId, user.uid).some((it) => it.recipe.id === id && it.ownerUid === user.uid);
      if (mine) this.outbox.enqueue(GroupDocs.recipesPath(groupId), id, new Map([[TidyRecords.field, SyncMappers.tidyElement(tidy)]]), now);
    }
    return GroupResults.ok({ group: g, message: '' });
  }

  /** Takes recipeId back out of the group's box: allowed for the member who shared it and the group's owner (exactly
   * what firestore.rules let write the isDeleted tombstone). Queued like a share, and hidden at once. */
  async unshareRecipe(groupId: string, recipeId: string): Promise<GroupResult> {
    const user = this.auth.signedInUser.value;
    if (user === null) return GroupResults.needsSignIn;
    this.switchTo(user.uid);
    const g = this.group(groupId);
    if (g === null) return GroupResults.failed(GroupsRepository.gone);
    const shared = this.visibleRecipes(this.state, groupId, user.uid).find((it) => it.recipe.id === recipeId) ?? null;
    if (shared !== null && shared.ownerUid !== user.uid && !Groups.isOwner(g, user.uid)) return GroupResults.failed(GroupsRepository.unshareNotYours);
    const now = this.clock();
    this.outbox.enqueue(GroupDocs.recipesPath(groupId), recipeId, GroupDocs.unshareFields(), now);
    this.unshared.set(key(groupId, recipeId), now);
    this.update(user.uid, (s) => ({
      ...s,
      pendingShares: s.pendingShares.filter((it) => !(it.groupId === groupId && it.recipe.id === recipeId)),
      recipes: s.recipes[groupId] === undefined ? s.recipes : { ...s.recipes, [groupId]: s.recipes[groupId]!.filter((it) => it.recipe.id !== recipeId) },
    }));
    const title = shared?.recipe.title ?? null;
    return GroupResults.ok({ group: g, message: title === null ? `Taken out of "${g.name}".` : `Took "${title}" out of "${g.name}".` });
  }

  /** One vote per member; voting again changes it. */
  async vote(groupId: string, recipeId: string, stars: number): Promise<GroupResult> {
    const user = this.auth.signedInUser.value;
    if (user === null) return GroupResults.needsSignIn;
    if (stars < 1 || stars > 5) return GroupResults.failed('Pick 1 to 5 stars.');
    this.switchTo(user.uid);
    const g = this.group(groupId);
    if (g === null) return GroupResults.failed(GroupsRepository.gone);
    const now = this.clock();
    this.outbox.enqueue(GroupDocs.ratingsPath(groupId, recipeId), user.uid, GroupDocs.voteFields(stars, now), now);
    this.update(user.uid, (s) => ({
      ...s,
      pendingVotes: [...s.pendingVotes.filter((it) => !(it.groupId === groupId && it.recipeId === recipeId)), { groupId, recipeId, stars, at: now }],
    }));
    return GroupResults.ok({ group: g });
  }

  /** Todd (2026-12-02): my Sounds good on a group's shared recipe (Rate's thumbs up), on or off, through the callable
   * groupSoundsGood, so the group's members see who said it. Throws when it didn't reach (Rate says so). */
  async soundsGood(groupId: string, recipeId: string, on: boolean): Promise<void> {
    const user = this.auth.signedInUser.value;
    if (user === null) throw new GroupsException('Sign in first.');
    const remote = this.remote();
    if (remote === null || remote.soundsGood === undefined) throw new GroupsException(GroupsRepository.noServer);
    await remote.soundsGood(groupId, recipeId, on);
  }

  /** Todd's change (1.0.3): takes back my vote. A queued vote is dropped first (it must not recreate the doc after the
   * delete); the delete needs the network. When it fails the vote is put back as it was and keeps showing. */
  async clearVote(groupId: string, recipeId: string): Promise<GroupResult> {
    const user = this.auth.signedInUser.value;
    if (user === null) return GroupResults.needsSignIn;
    this.switchTo(user.uid);
    const g = this.group(groupId);
    if (g === null) return GroupResults.failed(GroupsRepository.gone);
    const path = GroupDocs.ratingsPath(groupId, recipeId);
    const pending = [...this.state.pendingVotes].reverse().find((it) => it.groupId === groupId && it.recipeId === recipeId) ?? null;
    this.outbox.dropQueued(path, user.uid);
    this.update(user.uid, (s) => ({ ...s, pendingVotes: s.pendingVotes.filter((it) => !(it.groupId === groupId && it.recipeId === recipeId)) }));
    const result = await this.withUser(async (me, remote) => {
      try {
        await remote.clearVote(groupId, recipeId, me.uid);
      } catch {
        return GroupResults.failed(GroupsRepository.clearVoteFailed);
      }
      return GroupResults.ok({ group: g });
    });
    if (result.kind !== 'Ok' && pending !== null) {
      this.outbox.enqueue(path, user.uid, GroupDocs.voteFields(pending.stars, pending.at), pending.at);
      this.update(user.uid, (s) => ({ ...s, pendingVotes: [...s.pendingVotes, pending] }));
    }
    return result;
  }

  /** People you could invite to groupId from inside the app: members of your other groups and family, minus the
   * group's members and you. [uid, name], by name. */
  invitable(groupId: string, family: readonly (readonly [string, string])[] = []): [string, string][] {
    const me = this.uid;
    const g = this.group(groupId);
    const people = new Map<string, string>();
    for (const other of this.state.groups) {
      if (other.id === groupId) continue;
      for (const m of Groups.sortedMembers(other)) people.set(m.uid, m.name);
    }
    for (const [u, name] of family) if (!people.has(u)) people.set(u, name);
    for (const u of [...people.keys()]) if (u === me || (g !== null && Groups.isMember(g, u))) people.delete(u);
    return [...people].sort((a, b) => byName(a[1].toLowerCase(), b[1].toLowerCase()));
  }

  inviteFriend(groupId: string, toUid: string, toName: string): Promise<GroupResult> {
    return this.withUser(async (_user, remote) => {
      await remote.invite(groupId, toUid);
      return GroupResults.ok({ group: this.group(groupId), message: `Invited ${toName}. They will see it in Groups.` });
    });
  }

  /** 2026-12-01: invite by email. The same answer whether or not that person has an account. */
  inviteByEmail(groupId: string, email: string): Promise<GroupResult> {
    if (!EmailInviteText.looksLikeEmail(email)) return Promise.resolve(GroupResults.failed(EmailInviteText.BAD_EMAIL));
    return this.withUser(async (_user, remote) => {
      await remote.inviteByEmail(groupId, email.trim());
      return GroupResults.ok({ group: this.group(groupId), message: EmailInviteText.sent(email.trim()) });
    });
  }

  /** Joins with the invite's code, then clears the invite. */
  async acceptInvite(invite: GroupInvite): Promise<GroupResult> {
    const r = await this.join(invite.code);
    if (r.kind === 'Ok') {
      try {
        await this.remote()?.dismissInvite(invite.id);
      } catch {
        // it is cleared next time; joining again just says "already in"
      }
    }
    return r;
  }

  async dismissInvite(invite: GroupInvite): Promise<void> {
    try {
      await this.remote()?.dismissInvite(invite.id);
    } catch {
      // offline: it comes back next time
    }
  }

  // ------------------------------------------------------------------ internals

  private async withUser(block: (user: AuthUser, remote: GroupsRemote) => Promise<GroupResult>): Promise<GroupResult> {
    const user = this.auth.signedInUser.value;
    if (user === null) return GroupResults.needsSignIn;
    this.switchTo(user.uid);
    const remote = this.remote();
    if (remote === null) return GroupResults.failed(GroupsRepository.noServer);
    try {
      return await block(user, remote);
    } catch (e) {
      if (e instanceof GroupsException) return GroupResults.failed(e.message);
      return GroupResults.failed(GroupsRepository.generic);
    }
  }

  /** Loads uid's cached groups and (re)attaches the live listener. Idempotent. */
  private switchTo(uid: string | null): void {
    if (uid === this.loadedUidFlow.value && (uid === null || this.groupsHandle !== null || this.remote() === null)) return;
    this.groupsHandle?.close();
    this.groupsHandle = null;
    this.state = uid === null ? EMPTY_GROUPS : uid === this.loadedUidFlow.value ? this.state : (this.cache.load(uid) ?? EMPTY_GROUPS);
    this.loadedUidFlow.value = uid;
    this.publish();
    if (uid !== null) {
      try {
        this.groupsHandle =
          this.remote()?.listenGroups(
            uid,
            (list) => this.onRemoteGroups(uid, list),
            (e) => (this.lastListenError = e),
          ) ?? null;
      } catch {
        this.groupsHandle = null;
      }
    }
  }

  private onRemoteGroups(uid: string, list: readonly Group[]): void {
    this.update(uid, (s) => {
      const ids = new Set(list.map((it) => it.id));
      return { ...s, groups: [...list], recipes: Object.fromEntries(Object.entries(s.recipes).filter(([k]) => ids.has(k))) };
    });
  }

  private onRemoteRecipes(uid: string, groupId: string, list: readonly GroupRecipe[]): void {
    // An unshare has landed once the server copy is gone (or was shared again since).
    for (const [k, at] of [...this.unshared]) {
      const [g, r] = k.split('\u0000');
      if (g === groupId && !list.some((it) => it.recipe.id === r && it.sharedAt <= at)) this.unshared.delete(k);
    }
    this.update(uid, (s) => {
      const byId = new Map(list.map((r) => [r.recipe.id, r] as const));
      return {
        ...s,
        recipes: { ...s.recipes, [groupId]: [...list] },
        // Our share has landed once the server copy is at least as new.
        pendingShares: s.pendingShares.filter((p) => !(p.groupId === groupId && (byId.get(p.recipe.id)?.sharedAt ?? -1) >= p.sharedAt)),
        pendingVotes: s.pendingVotes.filter((v) => !(v.groupId === groupId && byId.get(v.recipeId)?.votes[uid] === v.stars)),
      };
    });
  }

  private upsertGroup(uid: string, g: Group): void {
    this.update(uid, (s) => ({ ...s, groups: [...s.groups.filter((it) => it.id !== g.id), g] }));
  }

  private update(uid: string, change: (s: GroupsSnapshot) => GroupsSnapshot): void {
    if (this.loadedUidFlow.value !== uid) return;
    const next = change(this.state);
    if (GroupsSnapshots.equals(next, this.state)) return;
    this.state = next;
    this.publish();
    try {
      this.cache.save(uid, next);
    } catch {
      // Kotlin runCatching.
    }
  }

  private publish(): void {
    const sorted = [...this.state.groups].sort((a, b) => byName(kotlinLowercase(a.name), kotlinLowercase(b.name)));
    this.groupsFlow.value = sorted;
    this.boxesFlow.value = [GroupsRepository.myBoxEntry, ...sorted.map((it) => Groups.box(it))];
    this.emit();
  }

  private emit(): void {
    for (const l of [...this.stateListeners]) l();
  }

  private visibleRecipes(s: GroupsSnapshot, groupId: string, uid: string): GroupRecipe[] {
    const merged = new Map<string, GroupRecipe>();
    for (const r of s.recipes[groupId] ?? []) {
      const unsharedAt = this.unshared.get(key(groupId, r.recipe.id));
      if (unsharedAt !== undefined && r.sharedAt <= unsharedAt) continue;
      if (this.blocked.value.has(r.ownerUid)) continue;
      merged.set(r.recipe.id, r);
    }
    for (const p of s.pendingShares.filter((it) => it.groupId === groupId)) {
      const remote = merged.get(p.recipe.id);
      if (remote === undefined || remote.sharedAt < p.sharedAt) merged.set(p.recipe.id, copyGroupRecipe(p, { votes: remote?.votes ?? p.votes, tidy: TidyRecords.merge(remote?.tidy ?? null, p.tidy ?? null), ...(remote?.soundsGood !== undefined ? { soundsGood: remote.soundsGood } : {}) }));
    }
    for (const v of s.pendingVotes.filter((it: PendingVote) => it.groupId === groupId)) {
      const r = merged.get(v.recipeId);
      if (r !== undefined) merged.set(v.recipeId, copyGroupRecipe(r, { votes: { ...r.votes, [uid]: v.stars } }));
    }
    // Kotlin sortedByDescending: stable.
    return [...merged.values()].map((r, i) => [r, i] as const).sort((a, b) => b[0].sharedAt - a[0].sharedAt || a[1] - b[1]).map((x) => x[0]);
  }

  private memberFor(user: AuthUser, role: GroupRole, now: number): GroupMember {
    return groupMember(user.uid, this.displayName(user), { photoUrl: user.photoUrl, role, joinedAt: now });
  }

  private displayName(user: AuthUser): string {
    const d = user.displayName;
    if (d !== null && !kotlinIsBlank(d)) return d;
    const at = user.email?.indexOf('@') ?? -1;
    const local = user.email === null ? null : at < 0 ? user.email : user.email.substring(0, at);
    if (local !== null && !kotlinIsBlank(local)) return local;
    return 'Me';
  }

  /** Firestore-style id: 20 letters and digits (never starts with the old stub prefix "group-"). */
  private newGroupId(): string {
    let s = '';
    for (let i = 0; i < 20; i++) s += ID_CHARS[this.random.nextInt(ID_CHARS.length)];
    return s;
  }
}

const key = (groupId: string, recipeId: string): string => `${groupId}\u0000${recipeId}`;
