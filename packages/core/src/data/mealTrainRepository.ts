// Port of coquina_flutter lib/data/meal_train_repository.dart (Kotlin core/data/MealTrainRepository.kt): meal trains over
// the meal_trains / meal_train_slots tables. The database is the truth; it works signed out and offline. When someone is
// signed in AND the train's group is a shared (Firestore) group, every write also queues merge writes in sync_outbox
// (the Firestore layout the rules read). The local stub groups (ids starting "group-") stay on the phone.
//
// The tables are synchronous here, so the writes need no lock: each runs to the end before another can start.
import { PersonNames } from '../account/personName';
import type { AuthService } from '../cloud/cloudContracts';
import type { Closeable } from '../cooktogether/cookTogether';
import { newId } from '../grocery/merger';
import { kx, type JsonElement } from '../kotlin/jsonElement';
import { kotlinIsBlank, kotlinTrim } from '../kotlin/strings';
import { LocalDate } from '../kotlin/time';
import { claim as makeClaim, MealTrainLogic, mealTrainSlot, type ClaimKind, type ClaimResult, type MealTrain, type MealTrainSlot } from '../mealtrain/mealTrain';
import { mealTrainEntity, mealTrainSlotEntity, syncOutboxEntity, type MealTrainEntity, type MealTrainSlotEntity, type RecipeDatabase } from './recipeDatabase';

/** What updateDetails did. */
export type EditTrainResult =
  /** Saved. removedSlotIds = the days taken out (their reminders are cancelled by the screen). */
  | { readonly kind: 'Saved'; readonly removedSlotIds: readonly string[] }
  /** Nothing written: these claimed days would be removed. Ask, then call again with releaseClaimed. */
  | { readonly kind: 'NeedsConfirm'; readonly claimed: readonly MealTrainSlot[] }
  | { readonly kind: 'NotAllowed' }
  | { readonly kind: 'Missing' }
  | { readonly kind: 'NoName' }
  | { readonly kind: 'NoDays' };

const CURRENT = Symbol('current');
const byDay = (a: LocalDate, b: LocalDate): number => a.compareTo(b);
const obj = (pairs: Record<string, JsonElement>): string => kx.toString(kx.obj(pairs));
const str = (s: string | null | undefined): JsonElement => (s == null ? kx.NULL : kx.str(s));
const num = (n: number | null | undefined): JsonElement => (n == null ? kx.NULL : kx.long(n));
const trimmedOrNull = (s: string | null): string | null => {
  if (s === null) return null;
  const t = kotlinTrim(s);
  return t === '' ? null : t;
};
/** Kotlin LocalDate.now() from the clock's millis, in the phone's zone. */
const localDayOf = (ms: number): LocalDate => {
  const d = new Date(ms);
  return LocalDate.of(d.getFullYear(), d.getMonth() + 1, d.getDate());
};

export class MealTrainRepository {
  /** The signed-out user. */
  static readonly localUid = 'local-me';
  static readonly localName = 'You';
  /** Local stub groups are not in Firestore. */
  static readonly localGroupPrefix = 'group-';
  static readonly privateDoc = 'details';
  static trainCollection = (groupId: string): string => `groups/${groupId}/mealTrains`;

  constructor(
    private readonly db: RecipeDatabase,
    private readonly clock: () => number,
    private readonly auth: AuthService,
    private readonly isSharedGroup: (groupId: string) => boolean = (it) => !it.startsWith(MealTrainRepository.localGroupPrefix),
  ) {}

  private get dao() {
    return this.db.mealTrains;
  }

  currentUid(): string {
    return this.auth.signedInUser.value?.uid ?? MealTrainRepository.localUid;
  }

  /** Every uid that means "me" on this phone: the signed-in uid and the signed-out placeholder. */
  myIds(): Set<string> {
    const s = new Set([MealTrainRepository.localUid]);
    const u = this.auth.signedInUser.value?.uid;
    if (u !== undefined) s.add(u);
    return s;
  }

  /** The volunteer name on a day I take, which the group sees: signed out (never synced) "You"; signed in, the first
   * name from the sign-in, or "A Coquina cook". Never any part of the email address (core PersonNames). */
  currentName(): string {
    const u = this.auth.signedInUser.value;
    if (u === null) return MealTrainRepository.localName;
    return PersonNames.firstName(u.displayName);
  }

  observeAll(onValue: (t: MealTrain[]) => void): Closeable {
    return this.dao.observeAll((l) => onValue(l.map((e) => this.trainModel(e))));
  }
  observeForGroup(groupId: string, onValue: (t: MealTrain[]) => void): Closeable {
    return this.dao.observeForGroup(groupId, (l) => onValue(l.map((e) => this.trainModel(e))));
  }
  observe(id: string, onValue: (t: MealTrain | null) => void): Closeable {
    return this.dao.observe(id, (e) => onValue(e === null ? null : this.trainModel(e)));
  }
  observeSlots(trainId: string, onValue: (s: MealTrainSlot[]) => void): Closeable {
    return this.dao.observeSlots(trainId, (l) => onValue(l.map((e) => this.slotModel(e))));
  }
  get(id: string): MealTrain | null {
    const e = this.dao.get(id);
    return e === null ? null : this.trainModel(e);
  }
  slots(trainId: string): MealTrainSlot[] {
    return this.dao.slots(trainId).map((e) => this.slotModel(e));
  }

  /** May the current user see the train's address / drop-off details? Mirrors the Firestore rule. */
  canSeePrivate(train: MealTrain, slots: readonly MealTrainSlot[]): boolean {
    return [...this.myIds()].some((it) => MealTrainLogic.canSeePrivateDetails(train, slots, it));
  }

  /** Start a train organised by the current user, with one open slot per day (days outside the range are dropped). */
  create(draft: MealTrain, days: Iterable<LocalDate>): string {
    const now = this.clock();
    const id = kotlinIsBlank(draft.id) ? newId() : draft.id;
    const seen = new Map<number, LocalDate>();
    for (const it of days) if (!it.isBefore(draft.start) && !it.isAfter(draft.end)) seen.set(it.toEpochDay(), it);
    const wanted = [...seen.values()].sort(byDay);
    const train: MealTrain = {
      ...draft,
      id,
      organizerUid: this.currentUid(),
      daysNeededMask: wanted.length === 0 ? draft.daysNeededMask : MealTrainLogic.maskOf(wanted),
      createdAt: now,
      updatedAt: now,
    };
    const slots = wanted.map((it) => mealTrainSlot(`${id}-${it.toEpochDay()}`, id, it, { updatedAt: now }));
    const sync = this.shouldSync(train.groupId);
    this.dao.upsert(this.trainEntity(train, sync));
    this.dao.upsertSlots(slots.map((s) => this.slotEntity(s, sync)));
    if (sync) {
      this.enqueueTrain(train, now);
      for (const s of slots) this.enqueueSlot(train, s, false);
    }
    return id;
  }

  /** Claim day for the current user, by MealTrainLogic.claim's rules. */
  claim(trainId: string, day: LocalDate, dishTitle: string, kind: ClaimKind, o: { recipeId?: string | null; note?: string | null } = {}): ClaimResult {
    const te = this.dao.get(trainId);
    if (te === null) return { kind: 'NotNeeded' };
    const train = this.trainModel(te);
    const slots = this.slots(trainId);
    const now = this.clock();
    const note = o.note != null && !kotlinIsBlank(o.note) ? o.note : null;
    const volunteer = makeClaim(this.currentUid(), this.currentName(), dishTitle, { kind, recipeId: o.recipeId ?? null, note });
    const result = MealTrainLogic.claim(train, slots, day, volunteer, now, localDayOf(now));
    if (result.kind === 'Claimed') {
      const sync = this.shouldSync(train.groupId);
      this.dao.upsertSlots([this.slotEntity(result.slot, sync)]);
      if (sync) {
        this.enqueueSlot(train, result.slot, false);
        this.enqueueClaimIndex(train, [...slots.filter((s) => !s.day.equals(day)), result.slot], now);
      }
    }
    return result;
  }

  /** Give a claimed day back. Only the volunteer or the organiser may. */
  unclaim(trainId: string, day: LocalDate): boolean {
    const te = this.dao.get(trainId);
    if (te === null) return false;
    const train = this.trainModel(te);
    const slots = this.slots(trainId);
    const slot = slots.find((it) => it.day.equals(day)) ?? null;
    if (slot === null) return false;
    if (![...this.myIds()].some((it) => MealTrainLogic.canUnclaim(train, slot, it))) return false;
    const now = this.clock();
    const freed: MealTrainSlot = { ...slot, claim: null, updatedAt: now };
    const sync = this.shouldSync(train.groupId);
    this.dao.upsertSlots([this.slotEntity(freed, sync)]);
    if (sync) {
      this.enqueueSlot(train, freed, false);
      this.enqueueClaimIndex(train, [...slots.filter((s) => !s.day.equals(day)), freed], now, slot.claim?.volunteerUid ?? null);
    }
    return true;
  }

  /** The organiser changes the train's details, dates and meal days. A claimed day still wanted is kept; an unclaimed day
   * no longer wanted goes; a new day gets an open slot. A claimed day that would go is never removed silently. */
  updateDetails(trainId: string, edited: MealTrain, days: Iterable<LocalDate>, releaseClaimed = false): EditTrainResult {
    const te = this.dao.get(trainId);
    if (te === null) return { kind: 'Missing' };
    const before = this.trainModel(te);
    if (!this.myIds().has(before.organizerUid)) return { kind: 'NotAllowed' };
    if (kotlinIsBlank(edited.recipientName)) return { kind: 'NoName' };
    const wanted = new Map<number, LocalDate>();
    for (const d of days) if (!d.isBefore(edited.start) && !d.isAfter(edited.end)) wanted.set(d.toEpochDay(), d);
    if (wanted.size === 0 || edited.end.isBefore(edited.start)) return { kind: 'NoDays' };
    const slots = this.slots(trainId);
    const claimedGoing = slots.filter((s) => s.claim !== null && !wanted.has(s.day.toEpochDay()));
    if (claimedGoing.length > 0 && !releaseClaimed) return { kind: 'NeedsConfirm', claimed: claimedGoing };
    const now = this.clock();
    const train: MealTrain = {
      ...before,
      recipientName: kotlinTrim(edited.recipientName),
      start: edited.start,
      end: edited.end,
      daysNeededMask: MealTrainLogic.maskOf(wanted.values()),
      takeoutOk: edited.takeoutOk,
      householdSize: edited.householdSize,
      allergies: edited.allergies,
      address: edited.address,
      dropoffWindow: edited.dropoffWindow,
      dropoffNotes: edited.dropoffNotes,
      updatedAt: now,
    };
    const have = new Set(slots.map((s) => s.day.toEpochDay()));
    const removed = slots.filter((s) => !wanted.has(s.day.toEpochDay())).map((s): MealTrainSlot => ({ ...s, claim: null, updatedAt: now }));
    const added = [...wanted.values()]
      .sort(byDay)
      .filter((d) => !have.has(d.toEpochDay()))
      .map((d) => mealTrainSlot(`${trainId}-${d.toEpochDay()}`, trainId, d, { updatedAt: now }));
    const sync = this.shouldSync(train.groupId);
    if (removed.length > 0) {
      this.dao.upsertSlots(removed.map((s) => this.slotEntity(s, sync)));
      for (const s of removed) this.dao.softDeleteSlot(s.id, now);
    }
    this.dao.upsert(this.trainEntity(train, sync));
    this.dao.upsertSlots(added.map((s) => this.slotEntity(s, sync)));
    if (sync) {
      for (const s of removed) this.enqueueSlot(train, s, true);
      this.enqueueTrain(train, now);
      for (const s of added) this.enqueueSlot(train, s, false);
    }
    return { kind: 'Saved', removedSlotIds: removed.map((s) => s.id) };
  }

  /** Organiser only: remove the train. */
  delete(trainId: string): boolean {
    const te = this.dao.get(trainId);
    if (te === null) return false;
    const train = this.trainModel(te);
    if (!this.myIds().has(train.organizerUid)) return false;
    const now = this.clock();
    this.dao.softDelete(trainId, now);
    if (this.shouldSync(train.groupId)) {
      this.db.syncOutbox.enqueue(
        syncOutboxEntity({ collection: MealTrainRepository.trainCollection(train.groupId), docId: trainId, fieldsJson: obj({ isDeleted: kx.bool(true), updatedAt: kx.long(now) }), createdAt: now, writerUid: this.auth.signedInUser.value?.uid ?? null }),
      );
    }
    return true;
  }

  /** After uid signs in: queues again every meal-train row still waiting to sync that this account wrote and that has
   * nothing queued, stamped with the row's own updatedAt. Returns the count. */
  requeuePending(uid: string): number {
    if (this.auth.signedInUser.value?.uid !== uid) return 0;
    let n = 0;
    for (const e of this.dao.pendingTrains()) {
      if (!this.isSharedGroup(e.groupId) || this.remoteUid(e.organizerUid) !== uid) continue;
      const path = MealTrainRepository.trainCollection(e.groupId);
      if (this.db.syncOutbox.countForDoc(path, e.id) > 0) continue;
      if (e.isDeleted) {
        this.db.syncOutbox.enqueue(syncOutboxEntity({ collection: path, docId: e.id, fieldsJson: obj({ isDeleted: kx.bool(true), updatedAt: kx.long(e.updatedAt) }), createdAt: e.updatedAt, writerUid: uid }));
      } else {
        this.enqueueTrain(this.trainModel(e), e.updatedAt);
      }
      n++;
    }
    const claimedIn = new Map<string, MealTrain>();
    for (const s of this.dao.pendingSlots()) {
      const te = this.dao.getIncludingDeleted(s.trainId);
      if (te === null || !this.isSharedGroup(te.groupId)) continue;
      const mineAsOrganizer = this.remoteUid(te.organizerUid) === uid;
      const mineAsVolunteer = s.volunteerUid !== null && this.remoteUid(s.volunteerUid) === uid;
      if (!mineAsOrganizer && !mineAsVolunteer) continue;
      const train = this.trainModel(te);
      if (this.db.syncOutbox.countForDoc(`${MealTrainRepository.trainCollection(train.groupId)}/${train.id}/slots`, s.id) > 0) continue;
      this.enqueueSlot(train, this.slotModel(s), s.isDeleted);
      if (mineAsVolunteer && !s.isDeleted) claimedIn.set(train.id, train);
      n++;
    }
    for (const train of claimedIn.values()) {
      const slots = this.slots(train.id);
      const at = slots.length === 0 ? this.clock() : Math.max(...slots.map((it) => it.updatedAt));
      this.enqueueClaimIndex(train, slots, at);
    }
    return n;
  }

  // ---- sync ----

  private shouldSync(groupId: string): boolean {
    return this.auth.signedInUser.value !== null && this.isSharedGroup(groupId);
  }

  private remoteUid(uid: string | null): string | null {
    return uid === MealTrainRepository.localUid ? (this.auth.signedInUser.value?.uid ?? uid) : uid;
  }

  private outboxPut(collection: string, docId: string, fieldsJson: string, createdAt: number): void {
    this.db.syncOutbox.enqueue(syncOutboxEntity({ collection, docId, fieldsJson, createdAt, writerUid: this.auth.signedInUser.value?.uid ?? null }));
  }

  private enqueueTrain(train: MealTrain, now: number): void {
    const path = MealTrainRepository.trainCollection(train.groupId);
    this.outboxPut(
      path,
      train.id,
      obj({
        groupId: kx.str(train.groupId),
        organizerUid: str(this.remoteUid(train.organizerUid)),
        recipientName: kx.str(train.recipientName),
        householdSize: num(train.householdSize),
        allergies: str(train.allergies),
        startEpochDay: kx.long(train.start.toEpochDay()),
        endEpochDay: kx.long(train.end.toEpochDay()),
        daysNeededMask: kx.long(train.daysNeededMask),
        takeoutOk: kx.bool(train.takeoutOk),
        createdAt: kx.long(train.createdAt),
        updatedAt: kx.long(train.updatedAt),
        isDeleted: kx.bool(false),
      }),
      now,
    );
    this.outboxPut(
      `${path}/${train.id}/private`,
      MealTrainRepository.privateDoc,
      obj({ address: str(train.address), dropoffWindow: str(train.dropoffWindow), dropoffNotes: str(train.dropoffNotes), updatedAt: kx.long(train.updatedAt) }),
      now,
    );
  }

  private enqueueSlot(train: MealTrain, slot: MealTrainSlot, deleted: boolean): void {
    const c = slot.claim;
    this.outboxPut(
      `${MealTrainRepository.trainCollection(train.groupId)}/${train.id}/slots`,
      slot.id,
      obj({
        trainId: kx.str(train.id),
        epochDay: kx.long(slot.day.toEpochDay()),
        volunteerUid: str(this.remoteUid(c?.volunteerUid ?? null)),
        volunteerName: str(c?.volunteerName),
        dishTitle: str(c?.dishTitle),
        recipeId: str(c?.recipeId),
        takeout: kx.bool(c?.kind === 'TAKEOUT'),
        note: str(c?.note),
        updatedAt: kx.long(slot.updatedAt),
        isDeleted: kx.bool(deleted),
      }),
      slot.updatedAt,
    );
  }

  /** claims/{uid} = {slotId, updatedAt}: points at one slot uid holds right now (nothing when none). The volunteer only. */
  private enqueueClaimIndex(train: MealTrain, slots: readonly MealTrainSlot[], now: number, uid: string | null | typeof CURRENT = CURRENT): void {
    const remote = this.remoteUid(uid === CURRENT ? this.currentUid() : uid);
    if (remote === null || remote !== this.remoteUid(this.currentUid())) return;
    const held = slots.filter((s) => this.remoteUid(s.claim?.volunteerUid ?? null) === remote).sort((a, b) => byDay(a.day, b.day))[0];
    if (held === undefined) return;
    this.outboxPut(`${MealTrainRepository.trainCollection(train.groupId)}/${train.id}/claims`, remote, obj({ slotId: kx.str(held.id), updatedAt: kx.long(now) }), now);
  }

  // ---- mapping ----

  private trainModel(e: MealTrainEntity): MealTrain {
    return {
      id: e.id,
      groupId: e.groupId,
      organizerUid: e.organizerUid,
      recipientName: e.recipientName,
      start: LocalDate.ofEpochDay(e.startEpochDay),
      end: LocalDate.ofEpochDay(e.endEpochDay),
      daysNeededMask: e.daysNeededMask,
      takeoutOk: e.giftCardOk,
      householdSize: e.householdSize,
      allergies: e.allergies,
      address: e.address,
      dropoffWindow: e.dropoffWindow,
      dropoffNotes: e.notes,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  }

  private trainEntity(t: MealTrain, pendingSync: boolean): MealTrainEntity {
    return mealTrainEntity({
      id: t.id,
      groupId: t.groupId,
      organizerUid: t.organizerUid,
      recipientName: kotlinTrim(t.recipientName),
      address: trimmedOrNull(t.address),
      dropoffWindow: trimmedOrNull(t.dropoffWindow),
      householdSize: t.householdSize,
      allergies: trimmedOrNull(t.allergies),
      notes: trimmedOrNull(t.dropoffNotes),
      startEpochDay: t.start.toEpochDay(),
      endEpochDay: t.end.toEpochDay(),
      daysNeededMask: t.daysNeededMask,
      giftCardOk: t.takeoutOk,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      pendingSync,
    });
  }

  private slotModel(e: MealTrainSlotEntity): MealTrainSlot {
    return mealTrainSlot(e.id, e.trainId, LocalDate.ofEpochDay(e.epochDay), {
      updatedAt: e.updatedAt,
      claim: e.volunteerUid === null ? null : makeClaim(e.volunteerUid, e.volunteerName ?? 'A neighbour', e.dishTitle ?? '', { kind: e.takeout ? 'TAKEOUT' : 'MEAL', recipeId: e.recipeId, note: e.note }),
    });
  }

  private slotEntity(s: MealTrainSlot, pendingSync: boolean): MealTrainSlotEntity {
    return mealTrainSlotEntity({
      id: s.id,
      trainId: s.trainId,
      epochDay: s.day.toEpochDay(),
      volunteerUid: s.claim?.volunteerUid ?? null,
      volunteerName: s.claim?.volunteerName ?? null,
      dishTitle: s.claim?.dishTitle ?? null,
      recipeId: s.claim?.recipeId ?? null,
      takeout: s.claim?.kind === 'TAKEOUT',
      note: s.claim?.note ?? null,
      updatedAt: s.updatedAt,
      pendingSync,
    });
  }
}
