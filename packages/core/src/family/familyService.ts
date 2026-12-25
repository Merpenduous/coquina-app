// Port of coquina_flutter lib/services/family/family_service.dart: follows the signed-in person's family and keeps the
// phone's plan and grocery tables on the right copy:
//   - in a family that syncs (FamilySync: any member has a pack): the tables hold the FAMILY's plan and list, synced to
//     families/{fid}/plan|grocery; the person's own plan and list wait in a stash (FamilyRoute), untouched;
//   - not in one, or the family doesn't sync: the person's own, as always.
// Joining offers to add the person's own plan and list to the family's (mergeOffer); leaving puts their own back.
// Recipe snapshots (families/{fid}/recipes) go up whenever the family's plan or a wish uses a recipe, so every member can
// open, cook and save it.
//
// The tables are synchronous here, so moving them needs no lock: each move runs to the end at once.
import type { AuthService, AuthUser } from '../cloud/cloudContracts';
import type { Closeable } from '../cooktogether/cookTogether';
import { FamilyStashes, type FamilyRoute, type FamilyTables } from '../data/familyRoute';
import { LocalSyncStore } from '../data/localSyncStore';
import type { GroceryRepository, PlanRepository, RecipeRepository } from '../data/repositories';
import { SyncMappers } from '../data/syncOutboxWriter';
import { newId } from '../grocery/merger';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { GroceryItem, MealSlot, Recipe } from '../model/models';
import { planEntry, type PlanEntry } from '../model/plan';
import type { TidyRecord } from '../tidy/tidyMarks';
import {
  EmailInviteText,
  FamilyException,
  FamilyLinks,
  FamilyRecipes,
  FamilyWishIds,
  familyEquals,
  familySyncs,
  mealWish,
  type Family,
  type FamilyChoice,
  type FamilyInvite,
  type FamilyInviteTo,
  type FamilyRecipe,
  type FamilyRemote,
  type JoinedFriendGroup,
  type MealWish,
} from './family';

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31;

export class FamilyService {
  private readonly familyFlow = new MutableStateFlow<Family | null>(null, familyEquals);
  private readonly snapshotsFlow = new MutableStateFlow<ReadonlyMap<string, FamilyRecipe>>(new Map());
  private readonly wishesFlow = new MutableStateFlow<readonly MealWish[]>([]);
  private readonly mergeOfferFlow = new MutableStateFlow(false);
  private readonly pendingCodeFlow = new MutableStateFlow<string | null>(null);
  private readonly choicesFlow = new MutableStateFlow<readonly FamilyChoice[]>([]);
  private readonly invitesFlow = new MutableStateFlow<readonly FamilyInviteTo[]>([]);
  private readonly planSideFlow = new MutableStateFlow<'me' | 'family'>('family');
  private invitesSub: Closeable | null = null;
  private authSub: Closeable | null = null;
  private familySub: Closeable | null = null;
  private choicesSub: Closeable | null = null;
  private recipesSub: Closeable | null = null;
  private wishesSub: Closeable | null = null;
  private planSub: Closeable | null = null;
  private uid: string | null | undefined = undefined;
  private listeningFamily: string | null = null;
  private expectJoin = false;
  private checkedEntitlement = false;
  private readonly shared = new Set<string>();
  private lastFamily: string | null = null;

  constructor(
    private readonly remote: FamilyRemote,
    private readonly auth: AuthService,
    private readonly route: FamilyRoute,
    private readonly tables: FamilyTables,
    private readonly recipes: RecipeRepository,
    private readonly plan: PlanRepository,
    private readonly grocery: GroceryRepository,
    private readonly o: {
      onFamilySyncs?: (syncs: boolean) => void;
      now?: () => number;
      /** The person picked a family here (started, joined or switched to one: its id or name; null = "Your own plan and
       * list"): the place switcher shows it (2026-12-02, library/places.ts). */
      onChosen?: (family: string | null) => void;
      /** Tidy up's flags on the person's own recipes (2026-12-02): a snapshot carries them, and Save a copy keeps them. */
      tidy?: { get(id: string): TidyRecord | null; adopt(id: string, t: TidyRecord, at: number): void };
    } = {},
  ) {}

  private now(): number {
    return (this.o.now ?? (() => Date.now()))();
  }

  /** A family invite opened from a link (coquina://family/CODE), waiting for Settings > Family. */
  get pendingCode(): StateFlow<string | null> {
    return this.pendingCodeFlow;
  }
  /** The signed-in person's family, or null. */
  get family(): StateFlow<Family | null> {
    return this.familyFlow;
  }
  /** Todd's change (1.0.41): every family this account is in (the picker on Plan and List). */
  /** 2026-12-01: in-app invites to a family, addressed to the signed-in person. */
  get invites(): StateFlow<readonly FamilyInviteTo[]> {
    return this.invitesFlow;
  }

  get choices(): StateFlow<readonly FamilyChoice[]> {
    return this.choicesFlow;
  }
  /** The family's recipe snapshots by recipe id. */
  get snapshots(): StateFlow<ReadonlyMap<string, FamilyRecipe>> {
    return this.snapshotsFlow;
  }
  /** The family's wishes, newest first (planned ones included). */
  get wishes(): StateFlow<readonly MealWish[]> {
    return this.wishesFlow;
  }
  /** Just joined, and the person had a plan or list of their own: "add them to the family's, or keep for later?". */
  get mergeOffer(): StateFlow<boolean> {
    return this.mergeOfferFlow;
  }
  /** The family whose plan and list are on screen (null = the person's own). */
  get routed(): StateFlow<string | null> {
    return this.route.active;
  }
  /** Which plan and list this phone shows while the person's family shares them (Todd 2026-12-02: one place switcher
   * for Recipes, Plan and Pantry, library/places.ts): 'family' = the family's (as before), 'me' = the person's own,
   * while they stay in the family (its recipe box, pantry and wishes stay there). Only this phone; the account's current
   * family (switchTo) is not changed. */
  get planSide(): StateFlow<'me' | 'family'> {
    return this.planSideFlow;
  }

  /** Shows the person's own plan and list ('me') or the family's ('family', when it shares them). The tables move at
   * once, as they do when the current family changes; nothing is sent to the server. */
  setPlanSide(side: 'me' | 'family'): void {
    if (side === this.planSideFlow.value) return;
    this.planSideFlow.value = side;
    const uid = this.uid ?? null;
    const f = this.familyFlow.value;
    if (uid === null || f === null) return;
    if (side === 'family' && familySyncs(f)) this.enterTables(uid, f.id);
    else this.leaveTables(uid);
  }

  /** Todd's change (1.0.43): the family this account was last in on this phone (the toggle's Family side). */
  get lastFamilyId(): string | null {
    return this.lastFamily;
  }

  /** Any opened link; true when it was a family invite (then it waits in pendingCode). */
  offerLink(link: string | null | undefined): boolean {
    const code = FamilyLinks.codeFrom(link);
    if (code === null) return false;
    this.pendingCodeFlow.value = code;
    return true;
  }

  consumeCode(): string | null {
    const code = this.pendingCodeFlow.value;
    this.pendingCodeFlow.value = null;
    return code;
  }

  start(): void {
    this.authSub ??= this.auth.signedInUser.subscribe((u) => this.follow(u));
  }

  private follow(u: AuthUser | null): void {
    const uid = u?.uid ?? null;
    if (uid === this.uid) return;
    this.uid = uid;
    this.familySub?.close();
    this.familySub = null;
    this.choicesSub?.close();
    this.choicesSub = null;
    this.choicesFlow.value = [];
    this.invitesSub?.close();
    this.invitesSub = null;
    this.invitesFlow.value = [];
    this.closeData();
    this.familyFlow.value = null;
    this.lastFamily = null;
    this.o.onFamilySyncs?.(false);
    // Another account than the one the tables were routed for: its family rows go with the account switch (sync
    // deletes rows owned by others); its stash stays for when it comes back.
    if (uid !== null && this.route.uid !== null && this.route.uid !== uid && this.route.active.value !== null) this.route.route(uid, null);
    if (uid === null) return;
    this.familySub = this.remote.listenFamily(
      uid,
      (f) => this.onFamily(uid, f),
      () => {},
    );
    this.choicesSub = this.remote.listenChoices(uid, (c) => {
      if (this.uid === uid) this.choicesFlow.value = c;
    });
    this.invitesSub = this.remote.listenInvites(uid, (i) => {
      if (this.uid === uid) this.invitesFlow.value = i;
    });
  }

  private onFamily(uid: string, f: Family | null): void {
    if (this.uid !== uid) return;
    this.familyFlow.value = f;
    if (f !== null) this.lastFamily = f.id;
    if (f === null) {
      this.checkedEntitlement = false;
      this.closeData();
      this.o.onFamilySyncs?.(false);
      this.leaveTables(uid);
      return;
    }
    if (this.listeningFamily !== f.id) {
      this.closeData();
      this.listeningFamily = f.id;
      this.recipesSub = this.remote.listenRecipes(f.id, (m) => (this.snapshotsFlow.value = m));
      this.wishesSub = this.remote.listenWishes(f.id, (w) => (this.wishesFlow.value = w));
    }
    if (!this.checkedEntitlement) {
      this.checkedEntitlement = true;
      // The doc's flag may be stale (someone bought a pack since): ask the server once per session.
      this.remote.refreshEntitlement().catch(() => {});
    }
    const syncs = familySyncs(f);
    this.o.onFamilySyncs?.(syncs);
    if (syncs && this.planSideFlow.value === 'family') this.enterTables(uid, f.id);
    else this.leaveTables(uid);
  }

  private closeData(): void {
    this.recipesSub?.close();
    this.wishesSub?.close();
    this.recipesSub = null;
    this.wishesSub = null;
    this.listeningFamily = null;
    this.snapshotsFlow.value = new Map();
    this.wishesFlow.value = [];
  }

  private enterTables(uid: string, fid: string): void {
    if (this.route.active.value === fid && this.route.uid === uid) return this.watchPlan();
    const kept = this.route.stashOf(uid);
    const stash = kept ?? this.tables.snapshot();
    this.tables.clear();
    this.route.route(uid, fid, { stash });
    if (kept === null && this.expectJoin && !FamilyStashes.isEmpty(stash)) this.mergeOfferFlow.value = true;
    this.expectJoin = false;
    this.watchPlan();
  }

  /** Whatever puts one of the person's own recipes on the family's plan, its snapshot goes up once. */
  private watchPlan(): void {
    this.planSub ??= this.plan.observeRange(INT_MIN, INT_MAX, (entries) => {
      for (const e of entries) {
        const id = e.recipeId;
        if (id === null || this.snapshotsFlow.value.has(id) || this.shared.has(id)) continue;
        this.shared.add(id);
        void this.shareRecipeOf(id);
      }
    });
  }

  private stopPlanWatch(): void {
    this.planSub?.close();
    this.planSub = null;
    this.shared.clear();
  }

  private leaveTables(uid: string): void {
    this.stopPlanWatch();
    if (this.route.active.value === null) return;
    this.tables.clear();
    const stash = this.route.stashOf(uid);
    if (stash !== null) this.tables.restore(stash);
    this.route.route(uid, null, { dropStash: true });
    this.mergeOfferFlow.value = false;
  }

  // ------------------------------------------------------------------ actions

  async create(name: string): Promise<string> {
    this.expectJoin = true;
    const id = await this.remote.create(name);
    this.o.onChosen?.(id);
    return id;
  }

  async join(code: string): Promise<string | JoinedFriendGroup> {
    this.expectJoin = true;
    const j = await this.remote.join(code);
    // A friend group is never the current family: no plan or list to merge.
    if (typeof j !== 'string') this.expectJoin = false;
    else this.o.onChosen?.(j);
    return j;
  }

  invite(): Promise<FamilyInvite> {
    return this.remote.invite();
  }

  /** 2026-12-01: the owner invites someone they share a group or family with; it shows inside their app. */
  inviteTo(toUid: string): Promise<void> {
    const f = this.familyFlow.value;
    if (f === null) return Promise.reject(new FamilyException("You're not in a family yet.", 'failed-precondition'));
    return this.remote.inviteTo(f.id, toUid);
  }

  /** 2026-12-01: the owner invites by email; the answer never says whether that person has an account. */
  inviteByEmail(email: string): Promise<void> {
    const f = this.familyFlow.value;
    if (f === null) return Promise.reject(new FamilyException("You're not in a family yet.", 'failed-precondition'));
    if (!EmailInviteText.looksLikeEmail(email)) return Promise.reject(new FamilyException(EmailInviteText.BAD_EMAIL, 'invalid-argument'));
    return this.remote.inviteByEmail(f.id, email.trim());
  }

  /** Joins with the invite's code (the family then shows), then clears the invite. Returns the family's name, or the
   * friend group joined. */
  async acceptInvite(invite: FamilyInviteTo): Promise<string | JoinedFriendGroup> {
    const joined = await this.join(invite.code);
    await this.remote.dismissInvite(invite.id).catch(() => {});
    return joined;
  }

  async dismissInvite(invite: FamilyInviteTo): Promise<void> {
    await this.remote.dismissInvite(invite.id).catch(() => {});
  }

  leave(familyId: string | null = null): Promise<void> {
    return this.remote.leave({ familyId });
  }

  /** Todd's change (1.0.41): make familyId this account's current family (null = "Just me"). */
  async switchTo(familyId: string | null): Promise<void> {
    if (familyId !== (this.familyFlow.value?.id ?? null)) await this.remote.switchTo(familyId);
    this.o.onChosen?.(familyId);
  }

  remove(uid: string): Promise<void> {
    return this.remote.leave({ uid });
  }

  async rename(name: string): Promise<void> {
    const f = this.familyFlow.value;
    if (f !== null) await this.remote.rename(f.id, name);
  }

  /** Todd's change (1.0.39): advanced features off (or back on) for every member. */
  async setAdvancedOff(off: boolean): Promise<void> {
    const f = this.familyFlow.value;
    if (f !== null) await this.remote.setAdvancedOff(f.id, off);
  }

  /** After a pack purchase: the family may sync now. */
  async recheck(): Promise<void> {
    if (this.familyFlow.value === null) return;
    try {
      await this.remote.refreshEntitlement();
    } catch {
      // offline: the doc's flag stays
    }
  }

  /** "Keep them for later": the person's own plan and list stay in the stash until they leave. */
  keepForLater(): void {
    this.mergeOfferFlow.value = false;
  }

  /** "Add them to the family's": copies the stashed plan (new ids) and list into the family's. */
  async mergeMine(): Promise<void> {
    this.mergeOfferFlow.value = false;
    const uid = this.uid ?? null;
    const f = this.familyFlow.value;
    if (uid === null || f === null) return;
    const stash = this.route.stashOf(uid);
    if (stash === null) return;
    const entries: PlanEntry[] = [];
    for (const r of stash.plan) {
      if (r.deleted) continue;
      const e = SyncMappers.decodePlan(r.id, LocalSyncStore.parseFields(r.fieldsJson));
      if (e !== null) entries.push({ ...e, id: newId() });
    }
    if (entries.length > 0) {
      this.plan.upsertAll(entries);
      for (const e of entries) await this.shareRecipeOf(e.recipeId);
    }
    const items: GroceryItem[] = [];
    for (const r of stash.grocery) {
      if (r.deleted) continue;
      const g = SyncMappers.decodeGrocery(r.id, LocalSyncStore.parseFields(r.fieldsJson));
      if (g !== null) items.push(g);
    }
    if (items.length > 0) this.grocery.addItems(items);
  }

  /** Puts the snapshot of the person's own recipe up for the family (nothing when it isn't theirs). */
  async shareRecipeOf(recipeId: string | null): Promise<void> {
    const f = this.familyFlow.value;
    const uid = this.uid ?? null;
    if (recipeId === null || f === null || uid === null || this.route.active.value !== f.id) return;
    const r = this.recipes.get(recipeId);
    if (r === null) return;
    try {
      await this.remote.putRecipe(f.id, FamilyRecipes.of(r, uid, this.now(), this.o.tidy?.get(r.id) ?? null));
    } catch {
      // Firestore keeps it queued offline; a refusal (left meanwhile) has nowhere to go.
    }
  }

  /** A recipe moved into the family box keeps its place on the family's plan under its box id (plan/planFollow.ts): it
   * goes up as the family's snapshot under that id, so every member, older apps and the website included, still opens
   * it from the plan. Nothing when [familyId] isn't the current family. */
  async shareSnapshotAs(familyId: string, recipe: Recipe, id: string): Promise<void> {
    const f = this.familyFlow.value;
    const uid = this.uid ?? null;
    if (f === null || uid === null || f.id !== familyId) return;
    this.shared.add(id);
    try {
      await this.remote.putRecipe(f.id, FamilyRecipes.of({ ...recipe, id }, uid, this.now(), this.o.tidy?.get(recipe.id) ?? null));
    } catch {
      // Firestore keeps it queued offline; a refusal (left meanwhile) has nowhere to go.
    }
  }

  /** The recipe for a plan entry or wish: the person's own copy, else the family's snapshot. */
  recipeFor(recipeId: string): Recipe | null {
    const own = this.recipes.get(recipeId);
    if (own !== null) return own;
    const s = this.snapshotsFlow.value.get(recipeId);
    return s === undefined ? null : FamilyRecipes.toRecipe(s);
  }

  /** "Save to my box": a copy of the family's snapshot as a new recipe of the person's own: the whole recipe as it
   * stood and its Tidy up flags when the snapshot carries them (Todd, 2026-12-02: "pull flags and everything as-is"). */
  saveToMyBox(recipeId: string): Recipe | null {
    const s = this.snapshotsFlow.value.get(recipeId);
    if (s === undefined) return null;
    const whole = FamilyRecipes.whole(s);
    const saved = this.recipes.save({ ...(whole?.recipe ?? FamilyRecipes.toRecipe(s)), id: '', createdAt: 0, updatedAt: 0 });
    if (whole?.tidy) this.o.tidy?.adopt(saved.id, whole.tidy, this.now());
    return saved;
  }

  /** "Sounds good" on a recipe of the person's own (or a family-box recipe, by its family box id). Todd (2026-12-01):
   * each member's tap is a vote, so a second tap by the same person on the same recipe adds nothing (whether or not it
   * has been on the plan since: planning never takes it off, round 4). */
  async wish(recipe: Recipe): Promise<MealWish | null> {
    const f = this.familyFlow.value;
    const uid = this.uid ?? null;
    if (f === null || uid === null) return null;
    const mine = this.wishesFlow.value.find((w) => w.recipeId === recipe.id && w.wishedBy === uid);
    if (mine !== undefined) return mine;
    let name = '';
    for (const m of f.members) if (m.uid === uid) name = m.name;
    const w = mealWish(newId(), recipe.id, recipe.title, uid, { wishedByName: name, wishedAt: this.now() });
    await this.remote.putRecipe(f.id, FamilyRecipes.of(recipe, uid, this.now(), this.o.tidy?.get(recipe.id) ?? null));
    await this.remote.putWish(f.id, w);
    return w;
  }

  /**
   * Sounds good in a friend group (Todd, 2026-12-02: "sounds good filter by people in family or group"): Rate's thumbs
   * up on a recipe of that group's box, by its box key, so the group's members see who said it. No snapshot (a friend
   * group has no plan). One per person per recipe: the wish's id is made from both, and [known] (that group's wishes,
   * when the caller has them) saves a write.
   */
  async wishIn(fid: string, recipe: { readonly id: string; readonly title: string }, name: string, known: readonly MealWish[] = []): Promise<MealWish | null> {
    const uid = this.uid ?? null;
    if (uid === null || recipe.id === '') return null;
    const mine = known.find((w) => w.recipeId === recipe.id && w.wishedBy === uid);
    if (mine !== undefined) return mine;
    const w = mealWish(FamilyWishIds.of(uid, recipe.id), recipe.id, recipe.title, uid, { wishedByName: name, wishedAt: this.now() });
    await this.remote.putWish(fid, w);
    return w;
  }

  /** A family's or friend group's Sounds good, live (the Recipes filter on a friend group's box). */
  listenWishesOf(fid: string, onWishes: (w: MealWish[]) => void): Closeable {
    if (fid === this.listeningFamily) return this.wishesFlow.subscribe((w) => onWishes([...w]));
    return this.remote.listenWishes(fid, onWishes);
  }

  /** Puts a wish on epochDay (through the plan, so it lands in the family's plan). The wish stays a Sounds good (Todd,
   * round 4: planning never takes one off), so nothing is written to it. */
  async planWish(w: MealWish, epochDay: number, slot: MealSlot | null = null): Promise<PlanEntry | null> {
    const f = this.familyFlow.value;
    // Only onto the family's plan: with the person's own plan showing (planSide 'me') the tables are theirs.
    if (f === null || this.route.active.value !== f.id) return null;
    const entry = planEntry(newId(), epochDay, 'RECIPE', w.title, { recipeId: w.recipeId, course: slot });
    this.plan.upsert(entry);
    return entry;
  }

  /** Todd (2026-12-01): a family-box recipe on a day of the family's plan (its snapshot goes up so every member can
   * open it from the plan). */
  async planRecipe(recipe: Recipe, epochDay: number, slot: MealSlot | null = null, tidy: TidyRecord | null = null): Promise<PlanEntry | null> {
    const f = this.familyFlow.value;
    const uid = this.uid ?? null;
    if (f === null || uid === null) return null;
    // The person's own plan showing (planSide 'me'): the entry goes there, naming the recipe by its id in the box (the
    // plan opens it there, plan/planFollow.ts); no family snapshot is needed for a plan only they see.
    if (this.route.active.value !== f.id) {
      const own = planEntry(newId(), epochDay, 'RECIPE', recipe.title, { recipeId: recipe.id, course: slot });
      this.plan.upsert(own);
      return own;
    }
    try {
      await this.remote.putRecipe(f.id, FamilyRecipes.of(recipe, uid, this.now(), tidy));
    } catch {
      // queued offline
    }
    const entry = planEntry(newId(), epochDay, 'RECIPE', recipe.title, { recipeId: recipe.id, course: slot });
    this.plan.upsert(entry);
    return entry;
  }

  /** Votes: every wish for the same recipe goes on the day together (one plan entry); they all stay Sounds good. */
  async planWishes(ws: readonly MealWish[], epochDay: number, slot: MealSlot | null = null): Promise<void> {
    const first = ws[0];
    if (first === undefined) return;
    await this.planWish(first, epochDay, slot);
  }

  async dropWish(w: MealWish): Promise<void> {
    const f = this.familyFlow.value;
    if (f !== null) await this.remote.putWish(f.id, w, true);
  }

  close(): void {
    this.authSub?.close();
    this.authSub = null;
    this.familySub?.close();
    this.choicesSub?.close();
    this.invitesSub?.close();
    this.closeData();
    this.stopPlanWatch();
  }
}
