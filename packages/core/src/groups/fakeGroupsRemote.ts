// Port of coquina_flutter lib/domain/groups/fake_groups_remote.dart (Kotlin FakeGroupsRemote.kt).
import type { Closeable } from '../cooktogether/cookTogether';
import {
  copyGroup,
  copyGroupRecipe,
  GroupResults,
  Groups,
  GroupsException,
  InviteCodes,
  inviteRotation,
  joinResponse,
  type Group,
  type GroupInvite,
  type GroupMember,
  type GroupRecipe,
  type GroupsRemote,
  type InviteRotation,
  type JoinResponse,
} from './groups';

interface Invite {
  readonly groupId: string;
  readonly createdBy: string;
  readonly expiresAt: number;
}

const LONG_MAX = Number.MAX_SAFE_INTEGER;

/** In-memory stand-in for Firestore + the joinGroup callable, with the same rules the server enforces (owner-only
 * rename/remove, join only with a live invite code). currentMember says who is calling. Listeners fire synchronously,
 * so tests need no waiting. */
export class FakeGroupsRemote implements GroupsRemote {
  // A family code typed into the Groups box also lands here; joinAnyCode then tries it as a family code.
  static readonly NOT_FOUND = "That invite code isn't valid. Check it, or ask for a new one.";
  static readonly EXPIRED = "That invite has expired. Ask the group's owner for a new code.";
  /** joinGroup's permission-denied: the owner removed this person (see removedUids in firestore.rules). */
  static readonly REMOVED = 'The group owner removed you from this group.';

  now: () => number;
  currentMember: () => GroupMember | null;

  private readonly groups = new Map<string, Group>();
  private readonly invites = new Map<string, Invite>();
  private readonly recipes = new Map<string, Map<string, GroupRecipe>>();
  private readonly removed = new Map<string, Set<string>>();
  private readonly groupListeners: { uid: string; cb: (g: Group[]) => void }[] = [];
  private readonly recipeListeners: { groupId: string; cb: (r: GroupRecipe[]) => void }[] = [];
  private readonly inviteListeners: { uid: string; cb: (i: GroupInvite[]) => void }[] = [];

  /** Set to make every call fail as if offline. */
  offline = false;
  private joinCount = 0;

  /** App 1.0.43: invites on the "server", by id ({toUid}_{groupId}), with who they are for. */
  readonly inbox = new Map<string, { toUid: string; invite: GroupInvite }>();
  /** [groupId, toUid] for every invite sent. */
  readonly sentInvites: [string, string][] = [];

  constructor(f: { now?: () => number; currentMember?: () => GroupMember | null } = {}) {
    this.now = f.now ?? (() => 1700000000000);
    this.currentMember = f.currentMember ?? (() => null);
  }

  get joinCalls(): number {
    return this.joinCount;
  }

  group(id: string): Group | null {
    return this.groups.get(id) ?? null;
  }

  allGroups(): Group[] {
    return [...this.groups.values()];
  }

  inviteFor(code: string): string | null {
    return this.invites.get(code)?.groupId ?? null;
  }

  private uid(): string {
    const m = this.currentMember();
    if (m === null) throw new GroupsException(GroupResults.SIGN_IN_MESSAGE);
    return m.uid;
  }

  private checkOnline(): void {
    if (this.offline) throw new GroupsException("You're offline.", true);
  }

  listenGroups(uid: string, onGroups: (g: Group[]) => void, _onError: (e: Error) => void): Closeable {
    const entry = { uid, cb: onGroups };
    this.groupListeners.push(entry);
    onGroups(this.groupsOf(uid));
    return { close: () => remove(this.groupListeners, entry) };
  }

  listenRecipes(groupId: string, onRecipes: (r: GroupRecipe[]) => void, _onError: (e: Error) => void): Closeable {
    const entry = { groupId, cb: onRecipes };
    this.recipeListeners.push(entry);
    onRecipes([...(this.recipes.get(groupId)?.values() ?? [])]);
    return { close: () => remove(this.recipeListeners, entry) };
  }

  async createGroup(g: Group, creator: GroupMember): Promise<void> {
    this.checkOnline();
    // Kotlin `require(...)`: IllegalArgumentException.
    if (!(creator.uid === this.uid() && g.ownerUid === creator.uid)) throw new Error('Only you can be the owner');
    this.groups.set(g.id, copyGroup(g, { members: [{ ...creator, role: 'OWNER' }] }));
    if (g.inviteCode !== null) this.invites.set(g.inviteCode, { groupId: g.id, createdBy: creator.uid, expiresAt: g.inviteExpiresAt ?? LONG_MAX });
    this.notifyGroups();
  }

  async rename(groupId: string, name: string): Promise<void> {
    this.checkOnline();
    const g = this.ownedGroup(groupId);
    this.groups.set(groupId, copyGroup(g, { name }));
    this.notifyGroups();
  }

  async removeMember(groupId: string, uid: string, rotation: InviteRotation | null = null): Promise<InviteRotation | null> {
    this.checkOnline();
    const me = this.uid();
    const g = this.groups.get(groupId);
    if (g === undefined) throw new GroupsException('That group no longer exists.');
    if (uid !== me && !Groups.isOwner(g, me)) throw new GroupsException("Only the group's owner can remove people.");
    if (uid === g.ownerUid) throw new GroupsException("The owner can't leave while others are in the group.");
    let updated = copyGroup(g, { members: g.members.filter((m) => m.uid !== uid) });
    let written: InviteRotation | null = null;
    if (uid !== me) {
      // Same as the server: the removed person is barred from rejoining and the invite is rotated.
      let set = this.removed.get(groupId);
      if (set === undefined) this.removed.set(groupId, (set = new Set()));
      set.add(uid);
      const r = rotation ?? inviteRotation(g.inviteCode, InviteCodes.generate(), this.now() + InviteCodes.EXPIRY_MILLIS);
      const old = r.oldCode ?? g.inviteCode;
      if (old !== null) this.invites.delete(old);
      this.invites.set(r.newCode, { groupId, createdBy: me, expiresAt: r.expiresAt });
      updated = copyGroup(updated, { inviteCode: r.newCode, inviteExpiresAt: r.expiresAt });
      written = inviteRotation(g.inviteCode, r.newCode, r.expiresAt);
    }
    this.groups.set(groupId, updated);
    this.notifyGroups();
    return written;
  }

  async deleteGroup(groupId: string, inviteCode: string | null): Promise<void> {
    this.checkOnline();
    const g = this.ownedGroup(groupId);
    if (g.members.length > 1) throw new GroupsException('Remove the other members first.');
    this.groups.delete(groupId);
    if (inviteCode !== null) this.invites.delete(inviteCode);
    this.notifyGroups();
  }

  async replaceInvite(groupId: string, oldCode: string | null, newCode: string, createdBy: string, expiresAt: number): Promise<void> {
    this.checkOnline();
    const g = this.ownedGroup(groupId);
    if (oldCode !== null) this.invites.delete(oldCode);
    this.invites.set(newCode, { groupId, createdBy, expiresAt });
    this.groups.set(groupId, copyGroup(g, { inviteCode: newCode, inviteExpiresAt: expiresAt }));
    this.notifyGroups();
  }

  async join(code: string): Promise<JoinResponse> {
    this.joinCount++;
    this.checkOnline();
    const me = this.currentMember();
    if (me === null) throw new GroupsException(GroupResults.SIGN_IN_MESSAGE);
    const normalized = InviteCodes.normalize(code);
    if (normalized === null) throw new GroupsException(GroupResults.BAD_CODE_MESSAGE);
    const invite = this.invites.get(normalized);
    if (invite === undefined) throw new GroupsException(FakeGroupsRemote.NOT_FOUND);
    if (invite.expiresAt <= this.now()) throw new GroupsException(FakeGroupsRemote.EXPIRED);
    const g = this.groups.get(invite.groupId);
    if (g === undefined || g.inviteCode !== normalized) throw new GroupsException(FakeGroupsRemote.NOT_FOUND);
    if (Groups.isMember(g, me.uid)) return joinResponse(g.id, g.name, true);
    if (this.removed.get(g.id)?.has(me.uid) ?? false) throw new GroupsException(FakeGroupsRemote.REMOVED);
    this.groups.set(g.id, copyGroup(g, { members: [...g.members, { ...me, role: 'MEMBER', joinedAt: this.now() }] }));
    this.notifyGroups();
    return joinResponse(g.id, g.name, false);
  }

  /** Todd's change (1.0.3). Like the rules: a member, and only their own vote. */
  async clearVote(groupId: string, recipeId: string, uid: string): Promise<void> {
    this.checkOnline();
    const g = this.groups.get(groupId);
    if (g === undefined) throw new GroupsException('That group no longer exists.');
    if (!Groups.isMember(g, this.uid()) || uid !== this.uid()) throw new GroupsException('Missing or insufficient permissions.');
    const r = this.recipes.get(groupId)?.get(recipeId);
    if (r === undefined || !Object.prototype.hasOwnProperty.call(r.votes, uid)) return;
    const votes = { ...r.votes };
    delete votes[uid];
    this.putRecipe(copyGroupRecipe(r, { votes }));
  }

  /** Like the callable groupSoundsGood: a member, their own mark, on a recipe the group still has (on). */
  async soundsGood(groupId: string, recipeId: string, on: boolean): Promise<void> {
    this.checkOnline();
    const g = this.groups.get(groupId);
    if (g === undefined || !Groups.isMember(g, this.uid())) throw new GroupsException("You're not in that group.");
    const r = this.recipes.get(groupId)?.get(recipeId);
    if (r === undefined) {
      if (on) throw new GroupsException('That recipe is no longer in the group.');
      return;
    }
    const sg = { ...(r.soundsGood ?? {}) };
    if (on) sg[this.uid()] = this.now();
    else delete sg[this.uid()];
    const next: GroupRecipe = { ...r, soundsGood: sg };
    if (Object.keys(sg).length === 0) delete (next as { soundsGood?: unknown }).soundsGood;
    this.putRecipe(next);
  }

  private invitesFor(uid: string): GroupInvite[] {
    return [...this.inbox.values()].filter((e) => e.toUid === uid).map((e) => e.invite);
  }

  private emitInvites(): void {
    for (const l of [...this.inviteListeners]) l.cb(this.invitesFor(l.uid));
  }

  /** An invite for toUid arrives (as if someone invited them). */
  putInvite(toUid: string, invite: GroupInvite): void {
    this.inbox.set(invite.id, { toUid, invite });
    this.emitInvites();
  }

  listenInvites(uid: string, onInvites: (i: GroupInvite[]) => void, _onError: (e: Error) => void): Closeable {
    const entry = { uid, cb: onInvites };
    this.inviteListeners.push(entry);
    onInvites(this.invitesFor(uid));
    return { close: () => remove(this.inviteListeners, entry) };
  }

  async invite(groupId: string, toUid: string): Promise<void> {
    this.checkOnline();
    const g = this.groups.get(groupId);
    if (g === undefined) throw new GroupsException("That group isn't there any more.");
    if (!Groups.isMember(g, this.uid())) throw new GroupsException("You're not in that group.");
    if (Groups.isMember(g, toUid)) throw new GroupsException("They're already in the group.");
    this.sentInvites.push([groupId, toUid]);
    this.putInvite(toUid, {
      id: `${toUid}_${groupId}`,
      groupId,
      groupName: g.name,
      fromName: this.currentMember()?.name ?? 'Someone',
      code: g.inviteCode ?? '',
    });
  }

  /** 2026-12-01: which uid an email belongs to, for inviteByEmail. */
  readonly accounts = new Map<string, string>();

  async inviteByEmail(groupId: string, email: string): Promise<void> {
    this.checkOnline();
    const g = this.groups.get(groupId);
    if (g === undefined) throw new GroupsException("That group isn't there any more.");
    if (!Groups.isMember(g, this.uid())) throw new GroupsException("You're not in that group.");
    const to = this.accounts.get(email.trim().toLowerCase());
    if (to === undefined || to === this.uid() || Groups.isMember(g, to)) return; // never says
    await this.invite(groupId, to);
  }

  async dismissInvite(inviteId: string): Promise<void> {
    this.checkOnline();
    this.inbox.delete(inviteId);
    this.emitInvites();
  }

  // ---- test helpers: what other members do on their phones ----

  /** Puts a group on the "server" directly (another person's group). */
  seedGroup(g: Group): void {
    this.groups.set(g.id, g);
    if (g.inviteCode !== null) this.invites.set(g.inviteCode, { groupId: g.id, createdBy: g.ownerUid, expiresAt: g.inviteExpiresAt ?? LONG_MAX });
    this.notifyGroups();
  }

  /** Another member shares or updates a recipe (or the outbox delivered ours). */
  putRecipe(r: GroupRecipe): void {
    let m = this.recipes.get(r.groupId);
    if (m === undefined) this.recipes.set(r.groupId, (m = new Map()));
    m.set(r.recipe.id, r);
    this.notifyRecipes(r.groupId);
  }

  setVote(groupId: string, recipeId: string, uid: string, stars: number): void {
    const r = this.recipes.get(groupId)?.get(recipeId);
    if (r === undefined) return;
    this.putRecipe(copyGroupRecipe(r, { votes: { ...r.votes, [uid]: stars } }));
  }

  private ownedGroup(groupId: string): Group {
    const g = this.groups.get(groupId);
    if (g === undefined) throw new GroupsException('That group no longer exists.');
    if (!Groups.isOwner(g, this.uid())) throw new GroupsException("Only the group's owner can do that.");
    return g;
  }

  private groupsOf(uid: string): Group[] {
    return [...this.groups.values()].filter((g) => Groups.isMember(g, uid));
  }

  private notifyGroups(): void {
    for (const l of [...this.groupListeners]) l.cb(this.groupsOf(l.uid));
  }

  private notifyRecipes(groupId: string): void {
    const list = [...(this.recipes.get(groupId)?.values() ?? [])];
    for (const l of [...this.recipeListeners]) if (l.groupId === groupId) l.cb(list);
  }
}

function remove<T>(arr: T[], entry: T): void {
  const i = arr.indexOf(entry);
  if (i >= 0) arr.splice(i, 1);
}
