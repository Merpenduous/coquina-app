// Port of coquina_flutter lib/domain/family/fake_family_remote.dart: an in-memory FamilyRemote for tests and for a build
// without Firebase; one process plays the server (families.js). Like the Dart fake (scheduleMicrotask + a broadcast
// stream), listeners fire on a microtask, never inside the call: `await` a tick before reading what they got.
import type { Closeable } from '../cooktogether/cookTogether';
import { InviteCodes } from '../groups/groups';
import {
  copyFamily,
  family,
  familyChoice,
  familyEquals,
  FamilyException,
  familyInvite,
  FamilyLinks,
  familyMember,
  type Family,
  type FamilyChoice,
  type FamilyInvite,
  type FamilyInviteTo,
  type FamilyRecipe,
  type FamilyRemote,
  type JoinedFriendGroup,
  type MealWish,
} from './family';

export class FakeFamilyRemote implements FamilyRemote {
  /** Who is calling (the signed-in person). */
  uid: string;
  name: string;

  /** families by id; the CURRENT family by uid. */
  readonly families = new Map<string, Family>();
  readonly memberOf = new Map<string, string>();
  /** 1.0.41: every family a uid is in (memberOf is the CURRENT one; absent = just me). */
  readonly allOf = new Map<string, string[]>();
  /** code -> familyId */
  readonly invites = new Map<string, string>();
  readonly recipes = new Map<string, Map<string, FamilyRecipe>>();
  readonly wishes = new Map<string, Map<string, MealWish>>();
  /** 2026-12-01: in-app invites by id ({toUid}_{fid}), and which uid an email belongs to (for inviteByEmail). */
  readonly invitesTo = new Map<string, FamilyInviteTo & { toUid: string }>();
  readonly accounts = new Map<string, string>();

  /** What familyStatus answers. */
  entitled = false;
  /** Set to make every call fail as if offline. */
  offline = false;

  private readonly subscribers = new Set<() => void>();
  private ids = 0;

  constructor(uid: string, name = 'Me') {
    this.uid = uid;
    this.name = name;
  }

  private all(u: string): string[] {
    const out = [...(this.allOf.get(u) ?? [])];
    const cur = this.memberOf.get(u);
    if (cur !== undefined && !out.includes(cur)) out.push(cur);
    return out;
  }

  private changed(): void {
    const subs = [...this.subscribers];
    queueMicrotask(() => {
      for (const f of subs) if (this.subscribers.has(f)) f();
    });
  }

  private check(): void {
    if (this.offline) throw new FamilyException("Can't reach Coquina right now.", 'unavailable');
  }

  private subscribe(emit: () => void): Closeable {
    queueMicrotask(emit);
    this.subscribers.add(emit);
    return { close: () => void this.subscribers.delete(emit) };
  }

  /** Seeds a family with members (uid -> name), as if created elsewhere. */
  seed(id: string, familyName: string, members: Readonly<Record<string, string>>, isEntitled = false): Family {
    const f = family(
      id,
      familyName,
      Object.entries(members).map(([u, n]) => familyMember(u, n)),
      { entitled: isEntitled },
    );
    this.families.set(id, f);
    for (const m of Object.keys(members)) {
      this.memberOf.set(m, id);
      const prev = this.allOf.get(m) ?? [];
      this.allOf.set(m, prev.includes(id) ? prev : [...prev, id]);
    }
    this.changed();
    return f;
  }

  listenFamily(forUid: string, onFamily: (f: Family | null) => void, _onError: (e: Error) => void): Closeable {
    let last: Family | null = null;
    let first = true;
    return this.subscribe(() => {
      const fid = this.memberOf.get(forUid);
      const f = fid === undefined ? null : (this.families.get(fid) ?? null);
      if (!first && familyEquals(f, last)) return;
      first = false;
      last = f;
      onFamily(f);
    });
  }

  listenRecipes(familyId: string, onRecipes: (r: ReadonlyMap<string, FamilyRecipe>) => void): Closeable {
    return this.subscribe(() => onRecipes(new Map(this.recipes.get(familyId) ?? [])));
  }

  listenWishes(familyId: string, onWishes: (w: MealWish[]) => void): Closeable {
    // Dart's List.sort is not stable; JS's is. Newest first either way.
    return this.subscribe(() => onWishes([...(this.wishes.get(familyId)?.values() ?? [])].sort((a, b) => b.wishedAt - a.wishedAt)));
  }

  async create(familyName: string): Promise<string> {
    this.check();
    // 1.0.41: the app always sends keep (several families); at most 5.
    if (this.all(this.uid).length >= 5) throw new FamilyException('You can be in up to 5 families.', 'resource-exhausted');
    const id = `fam${++this.ids}`;
    this.seed(id, familyName.trim() === '' ? 'Our family' : familyName.trim(), { [this.uid]: this.name });
    return id;
  }

  listenInvites(forUid: string, onInvites: (i: FamilyInviteTo[]) => void): Closeable {
    return this.subscribe(() => onInvites([...this.invitesTo.values()].filter((i) => i.toUid === forUid).map(({ toUid: _t, ...i }) => i)));
  }

  async inviteTo(familyId: string, toUid: string): Promise<void> {
    this.check();
    const f = this.families.get(familyId);
    if (f === undefined || !f.members.some((m) => m.uid === this.uid)) throw new FamilyException("You're not in that family.", 'not-found');
    if (f.members.some((m) => m.uid === toUid)) throw new FamilyException("They're already in the family.", 'already-exists');
    const code = InviteCodes.generate();
    this.invites.set(code, familyId);
    this.invitesTo.set(`${toUid}_${familyId}`, { id: `${toUid}_${familyId}`, toUid, familyId, familyName: f.name, fromName: this.name, code, friends: false });
    this.changed();
  }

  async inviteByEmail(familyId: string, email: string): Promise<void> {
    this.check();
    const f = this.families.get(familyId);
    if (f === undefined || !f.members.some((m) => m.uid === this.uid)) throw new FamilyException("You're not in that family.", 'not-found');
    const to = this.accounts.get(email.trim().toLowerCase());
    if (to === undefined || to === this.uid || f.members.some((m) => m.uid === to)) return; // never says
    await this.inviteTo(familyId, to);
  }

  async dismissInvite(inviteId: string): Promise<void> {
    this.check();
    this.invitesTo.delete(inviteId);
    this.changed();
  }

  async invite(): Promise<FamilyInvite> {
    this.check();
    const fid = this.memberOf.get(this.uid);
    if (fid === undefined) throw new FamilyException("You're not in a family yet.", 'failed-precondition');
    const code = InviteCodes.generate();
    this.invites.set(code, fid);
    return familyInvite(code, 0, FamilyLinks.LINK_BASE + code);
  }

  async join(code: string): Promise<string | JoinedFriendGroup> {
    this.check();
    const c = InviteCodes.normalize(code);
    const fid = c === null ? undefined : this.invites.get(c);
    const f = fid === undefined ? undefined : this.families.get(fid);
    if (fid === undefined || f === undefined) throw new FamilyException("That invite code isn't valid.", 'not-found');
    if (!f.members.some((m) => m.uid === this.uid)) {
      this.families.set(fid, copyFamily(f, { members: [...f.members, familyMember(this.uid, this.name)] }));
      const all = this.all(this.uid);
      this.allOf.set(this.uid, all.includes(fid) ? all : [...all, fid]);
      this.memberOf.set(this.uid, fid);
      this.changed();
    }
    return f.name;
  }

  async leave(opts: { uid?: string | null; familyId?: string | null } = {}): Promise<void> {
    this.check();
    const target = opts.uid ?? this.uid;
    const fid = opts.familyId ?? this.memberOf.get(this.uid);
    if (fid === undefined || !this.all(this.uid).includes(fid)) throw new FamilyException("You're not in a family.", 'not-found');
    const f = this.families.get(fid)!;
    const left = f.members.filter((m) => m.uid !== target);
    const rest = this.all(target).filter((id) => id !== fid);
    this.allOf.set(target, rest);
    if (this.memberOf.get(target) === fid) {
      if (rest.length === 0) this.memberOf.delete(target);
      else this.memberOf.set(target, rest[0]!);
    }
    if (left.length === 0) this.families.delete(fid);
    else this.families.set(fid, copyFamily(f, { members: left }));
    this.changed();
  }

  async switchTo(familyId: string | null): Promise<void> {
    this.check();
    if (familyId === null) {
      this.memberOf.delete(this.uid);
    } else {
      if (!this.all(this.uid).includes(familyId)) throw new FamilyException("You're not in that family.", 'not-found');
      this.allOf.set(this.uid, this.all(this.uid));
      this.memberOf.set(this.uid, familyId);
    }
    this.changed();
  }

  listenChoices(forUid: string, onChoices: (c: FamilyChoice[]) => void): Closeable {
    return this.subscribe(() =>
      onChoices(
        this.all(forUid).flatMap((id) => {
          const f = this.families.get(id);
          return f === undefined ? [] : [familyChoice(id, f.name)];
        }),
      ),
    );
  }

  async refreshEntitlement(): Promise<boolean> {
    this.check();
    const fid = this.memberOf.get(this.uid);
    if (fid === undefined) return false;
    this.families.set(fid, copyFamily(this.families.get(fid)!, { entitled: this.entitled }));
    this.changed();
    return this.entitled;
  }

  async setAdvancedOff(familyId: string, off: boolean): Promise<void> {
    this.check();
    this.families.set(familyId, copyFamily(this.families.get(familyId)!, { advancedOff: off }));
    this.changed();
  }

  async rename(familyId: string, newName: string): Promise<void> {
    this.check();
    this.families.set(familyId, copyFamily(this.families.get(familyId)!, { name: newName }));
    this.changed();
  }

  async putRecipe(familyId: string, r: FamilyRecipe): Promise<void> {
    let m = this.recipes.get(familyId);
    if (m === undefined) this.recipes.set(familyId, (m = new Map()));
    m.set(r.id, r);
    this.changed();
  }

  /** How many wish writes there were (planning a wish writes none any more). */
  wishWrites = 0;

  async putWish(familyId: string, w: MealWish, deleted = false): Promise<void> {
    this.wishWrites++;
    let m = this.wishes.get(familyId);
    if (m === undefined) this.wishes.set(familyId, (m = new Map()));
    if (deleted) m.delete(w.id);
    else m.set(w.id, w);
    this.changed();
  }
}
