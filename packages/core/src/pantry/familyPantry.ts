// Family pantry. Todd (2026-12-01): "family should share a pantry (you should switch between 'Me' and 'Family' in
// pantry)".
//
// Cloud: families/{fid}/pantry/{id}, the SAME document shape and per-field sync as users/{uid}/pantry (every field of
// PantryItem incl. count, containers, brand, quantity, note, category; `_ts` per field, `_m` server time, a delete is an
// `isDeleted` tombstone), as families/{fid}/grocery follows users/{uid}/grocery. Every family member reads and writes
// it; Friend Groups have none. Like the family list it is in use only while the person's current family syncs (any
// member has a pack): then a member without a pack of their own still shares it.
//
// Phone: one new table, `family_pantry`, beside Room's (recipe.db stays at user_version 6; an older build ignores a
// table it doesn't know, as with pantry_counts). Each row is one document as the cloud has it (fields + their stamps,
// tombstones included) plus a pending flag, keyed by family id, so the person's own `pantry` table and its sync are
// never touched. The family list swaps tables in and out of a stash instead (data/familyRoute.ts); the pantry can't,
// because the person flips between their own and the family's pantry on one phone at any time.
//
// FamilyPantryRepository keeps every action of the Pantry tab (PantryRepository's) over those rows. FamilyPantrySync
// sends pending rows (one per-field last-write-wins transaction per document, the same SyncRemote.push as all sync)
// and listens to the family's collection. PantryPlaces is the Me | Family switch: which pantry the Pantry tab, the
// barcode scanner, Have everything and Cook mode use on this phone.
import type { Closeable } from '../cooktogether/cookTogether';
import type { DataContainer } from '../data/dataContainer';
import { LocalSyncStore } from '../data/localSyncStore';
import { FAMILY_PANTRY_TABLE_SQL, type RecipeDatabase } from '../data/recipeDatabase';
import { pantryItemEquals, PantryRepository } from '../data/repositories';
import { SyncMappers, type Clock } from '../data/syncOutboxWriter';
import { pantryDuplicateOf } from '../grocery/groceryList';
import { newId } from '../grocery/merger';
import { KxNull, kx, type JsonElement } from '../kotlin/jsonElement';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { kotlinIsBlank } from '../kotlin/strings';
import type { GroceryItem, PantryItem } from '../model/models';
import type { SettingsStore } from '../settings/settingsStore';
import { FieldMerge, StampedDocs, type StampedDoc } from '../sync/fieldMerge';
import type { ListenHandle, RemoteDoc, SyncRemote } from '../sync/syncSupport';
import { reconciled } from './draw';
import { PantryTidy } from '../tidy/pantryTidy';

const TABLE = 'family_pantry';

/** See the top of this file: a table of its own, so Room's `pantry` keeps its version-6 shape. */
export const FAMILY_PANTRY_TABLE = FAMILY_PANTRY_TABLE_SQL;

export const FamilyPantryPaths = {
  path: (familyId: string): string => `families/${familyId}/pantry`,
  is: (collectionPath: string): boolean => /^families\/[^/]+\/pantry$/.test(collectionPath),
};

/** One stored document: what the cloud has (or will have) and whether this phone still has to send it. */
export interface FamilyPantryRow {
  readonly id: string;
  readonly doc: StampedDoc;
  readonly pending: boolean;
}

function tsFromText(text: string): Map<string, number> {
  try {
    const o: unknown = JSON.parse(text);
    if (o === null || typeof o !== 'object' || Array.isArray(o)) return new Map();
    return new Map(Object.entries(o as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch {
    return new Map();
  }
}

/** The document as the model reads it: a cleared field (JsonNull) is left out, so the default applies. */
function liveFields(doc: StampedDoc): Map<string, JsonElement> {
  return new Map([...doc.fields].filter(([, v]) => !(v instanceof KxNull)));
}

/** A document's pantry item, or null when it is deleted or doesn't decode. */
export function familyPantryItem(id: string, doc: StampedDoc): PantryItem | null {
  if (StampedDocs.isDeleted(doc)) return null;
  return SyncMappers.decodePantry(id, liveFields(doc));
}

const byCategoryThenName = (a: PantryItem, b: PantryItem): number =>
  a.category < b.category ? -1 : a.category > b.category ? 1 : a.name.toLowerCase().localeCompare(b.name.toLowerCase());

/** The family pantry's rows on this phone. */
export class FamilyPantryRows {
  constructor(private readonly db: RecipeDatabase) {
    db.sql.exec(FAMILY_PANTRY_TABLE);
  }

  private static row(r: Record<string, unknown>): FamilyPantryRow {
    return {
      id: String(r['id']),
      doc: { fields: LocalSyncStore.parseFields(String(r['fields'])), ts: tsFromText(String(r['ts'])) },
      pending: Number(r['pending']) === 1,
    };
  }

  get(familyId: string, id: string): FamilyPantryRow | null {
    const r = this.db.sql.all('SELECT * FROM family_pantry WHERE familyId = ? AND id = ?', [familyId, id])[0];
    return r === undefined ? null : FamilyPantryRows.row(r);
  }

  all(familyId: string): FamilyPantryRow[] {
    return this.db.sql.all('SELECT * FROM family_pantry WHERE familyId = ?', [familyId]).map(FamilyPantryRows.row);
  }

  pending(familyId: string): FamilyPantryRow[] {
    return this.db.sql.all('SELECT * FROM family_pantry WHERE familyId = ? AND pending = 1', [familyId]).map(FamilyPantryRows.row);
  }

  put(familyId: string, id: string, doc: StampedDoc, pending: boolean): void {
    const ts: Record<string, number> = {};
    for (const [k, v] of doc.ts) ts[k] = v;
    this.db.write(
      [TABLE],
      'INSERT OR REPLACE INTO family_pantry (familyId, id, fields, ts, pending) VALUES (?, ?, ?, ?, ?)',
      [familyId, id, kx.toString(kx.obj(doc.fields)), JSON.stringify(ts), pending ? 1 : 0],
    );
  }

  /** Runs read now and after every change to the family pantry (any family), until closed. */
  watch<R>(read: () => R, onValue: (value: R) => void): Closeable {
    return this.db.watch([TABLE], read, onValue);
  }
}

export class NoFamilyPantry extends Error {
  constructor() {
    super('No family pantry is shown.');
  }
}

/**
 * Every action of the Pantry tab (levels, bars, containers, counts, Undo, draw-down...) over the family's pantry: the
 * base class's logic, with the rows kept in `family_pantry` for the family [familyId] names (null = none: reads are
 * empty and a write throws NoFamilyPantry).
 */
export class FamilyPantryRepository extends PantryRepository {
  readonly rows: FamilyPantryRows;

  constructor(db: RecipeDatabase, clock: Clock, private readonly familyId: () => string | null) {
    super(db, clock);
    this.rows = new FamilyPantryRows(db);
  }

  /** The family whose pantry this is right now (null = none). */
  get family(): string | null {
    return this.familyId();
  }

  private readonly fixed = new Map<string, FamilyPantryRepository>();

  /** Family [familyId]'s pantry, whichever one the Pantry tab shows (the family list's check-offs fill it). This one
   * when it is that family's; else one kept per family, so its write stamps stay in order. */
  forFamily(familyId: string): FamilyPantryRepository {
    if (this.familyId() === familyId) return this;
    let r = this.fixed.get(familyId);
    if (r === undefined) {
      r = new FamilyPantryRepository(this.db, this.clock, () => familyId);
      this.fixed.set(familyId, r);
    }
    return r;
  }

  override observe(onValue: (items: PantryItem[]) => void): Closeable {
    let has = false;
    let last: PantryItem[] = [];
    return this.rows.watch(
      () => this.all(),
      (items) => {
        if (has && items.length === last.length && items.every((it, i) => pantryItemEquals(it, last[i]!))) return;
        has = true;
        last = items;
        onValue(items);
      },
    );
  }

  override all(): PantryItem[] {
    const fid = this.familyId();
    return fid === null ? [] : this.itemsOf(fid);
  }

  /** Family familyId's pantry on this phone (whichever pantry the Pantry tab shows): the family list's "at home". */
  itemsOf(familyId: string): PantryItem[] {
    const out: PantryItem[] = [];
    for (const r of this.rows.all(familyId)) {
      const p = familyPantryItem(r.id, r.doc);
      if (p !== null) out.push(p);
    }
    return out.sort(byCategoryThenName);
  }

  private fid(): string {
    const fid = this.familyId();
    if (fid === null) throw new NoFamilyPantry();
    return fid;
  }

  /** As the personal write + its outbox: only the fields that changed get the new stamp (containers keep their level
   * and fraction with them, as SyncOutboxWriter does), merged into the stored document and left pending. */
  protected override write(items: readonly PantryItem[]): void {
    const fid = this.fid();
    const now = this.stamp();
    for (const it of items) {
      const p = { ...reconciled(it), id: kotlinIsBlank(it.id) ? newId() : it.id, updatedAt: now };
      const row = this.rows.get(fid, p.id);
      const was = row === null ? null : familyPantryItem(p.id, row.doc);
      const after = SyncMappers.pantryFields(p);
      const changed = new Map(FieldMerge.diff(was === null ? null : SyncMappers.pantryFields(was), after));
      if (changed.has('containers')) for (const k of ['level', 'fraction']) if (after.has(k)) changed.set(k, after.get(k)!);
      // Brought back (Undo of a remove): the edit is newer than the tombstone, and says so outright.
      if (row !== null && StampedDocs.isDeleted(row.doc)) changed.set(FieldMerge.deleted, kx.bool(false));
      if (changed.size === 0) continue;
      this.rows.put(fid, p.id, FieldMerge.merge(row?.doc ?? StampedDocs.empty, StampedDocs.stamped(changed, now)), true);
    }
  }

  override delete(id: string): void {
    this.db.transaction(() => {
      const fid = this.fid();
      const row = this.rows.get(fid, id);
      if (row === null) return;
      this.rows.put(fid, id, FieldMerge.merge(row.doc, StampedDocs.deleted(this.stamp())), true);
    });
  }

  /** Documents from the cloud, merged field by field into what this phone has (its own unsent changes kept). */
  applyRemote(familyId: string, docs: readonly RemoteDoc[]): void {
    if (docs.length === 0) return;
    this.db.transaction(() => {
      for (const d of docs) {
        const row = this.rows.get(familyId, d.id);
        const merged = row === null ? d.doc : FieldMerge.merge(row.doc, d.doc);
        if (row !== null && StampedDocs.equals(row.doc, merged)) continue;
        this.rows.put(familyId, d.id, merged, row !== null && row.pending && !StampedDocs.equals(merged, d.doc));
      }
    });
  }

  /** After a push of [sent]: the server's merged copy, still pending if the row changed meanwhile. */
  settle(familyId: string, id: string, sent: StampedDoc, merged: StampedDoc): void {
    this.db.transaction(() => {
      const row = this.rows.get(familyId, id);
      if (row !== null && StampedDocs.equals(row.doc, sent)) this.rows.put(familyId, id, merged, false);
      else this.rows.put(familyId, id, FieldMerge.merge(row?.doc ?? StampedDocs.empty, merged), true);
    });
  }
}

/**
 * Sends the shown family's pending rows and listens to families/{fid}/pantry while the app is in front (start / stop,
 * as the main sync). A refusal (permission denied: not a member any more, or the rules not deployed yet) stops sending
 * until the family changes or the app comes back; an offline failure is tried again at the next change or start.
 */
export class FamilyPantrySync {
  private listener: ListenHandle | null = null;
  private familySub: Closeable | null = null;
  private pendingSub: Closeable | null = null;
  private following: string | null = null;
  private pushing = false;
  private again = false;
  private refused = false;

  constructor(
    private readonly repo: FamilyPantryRepository,
    private readonly remote: () => SyncRemote | null,
    private readonly familyId: StateFlow<string | null>,
  ) {}

  start(): void {
    if (this.familySub !== null) return;
    this.refused = false;
    this.familySub = this.familyId.subscribe((fid) => this.follow(fid));
    let first = true;
    this.pendingSub = this.repo.rows.watch(
      () => (this.following === null ? 0 : this.repo.rows.pending(this.following).length),
      (n) => {
        if (first) first = false;
        else if (n > 0) void this.push();
      },
    );
  }

  stop(): void {
    this.familySub?.close();
    this.familySub = null;
    this.pendingSub?.close();
    this.pendingSub = null;
    this.listener?.close();
    this.listener = null;
    this.following = null;
  }

  private follow(fid: string | null): void {
    if (fid === this.following && (fid === null || this.listener !== null)) return;
    this.listener?.close();
    this.listener = null;
    this.following = fid;
    this.refused = false;
    const r = this.remote();
    if (fid === null || r === null) return;
    this.listener = r.listen(FamilyPantryPaths.path(fid), {
      onDocs: (docs) => {
        if (this.following === fid) this.repo.applyRemote(fid, docs);
      },
      onReady: () => void this.push(),
      onError: () => {
        if (this.following === fid) this.listener = null;
      },
    });
    void this.push();
  }

  /** Sends every pending row of the followed family; resolves when nothing more can be sent now. */
  async push(): Promise<void> {
    if (this.pushing) {
      this.again = true;
      return;
    }
    this.pushing = true;
    try {
      do {
        this.again = false;
        await this.pushOnce();
      } while (this.again);
    } finally {
      this.pushing = false;
    }
  }

  private async pushOnce(): Promise<void> {
    const fid = this.following;
    const r = this.remote();
    if (fid === null || r === null || this.refused) return;
    for (const row of this.repo.rows.pending(fid)) {
      let merged: StampedDoc;
      try {
        merged = await r.push(FamilyPantryPaths.path(fid), row.id, row.doc);
      } catch (e) {
        if (r.isPermissionDenied(e)) this.refused = true;
        return;
      }
      if (this.following !== fid) return;
      this.repo.settle(fid, row.id, row.doc, merged);
    }
  }
}

// ------------------------------------------------------------------ the Me | Family switch

export type PantrySide = 'me' | 'family';

export interface PantryPlace {
  /** What the Pantry tab shows: 'family' only while a family pantry is there to show. */
  readonly side: PantrySide;
  /** The family whose pantry the Family side shows, or null (then there is no switch). */
  readonly familyId: string | null;
  readonly familyName: string | null;
}

const placeEquals = (a: PantryPlace, b: PantryPlace): boolean => a.side === b.side && a.familyId === b.familyId && a.familyName === b.familyName;

/**
 * Which pantry is in use on this phone. The Family side is there while the person's current family syncs (the app
 * calls setFamily from FamilyService, as the family list follows it); the last choice is kept per phone
 * (settings pantry_side). The Pantry tab, the scanner's Pantry target, Have everything and Cook mode all use current().
 */
export class PantryPlaces {
  private familyNow: { readonly id: string; readonly name: string } | null = null;
  /** The choice when there are no settings (tests). */
  private chosen: PantrySide = 'me';
  private readonly placeFlow = new MutableStateFlow<PantryPlace>({ side: 'me', familyId: null, familyName: null }, placeEquals);
  private readonly familyIdFlow = new MutableStateFlow<string | null>(null);

  constructor(
    readonly personal: PantryRepository,
    readonly family: FamilyPantryRepository,
    private readonly settings: SettingsStore | null,
  ) {
    settings?.pantrySide.subscribe(() => this.publish());
  }

  get place(): StateFlow<PantryPlace> {
    return this.placeFlow;
  }

  /** The family whose pantry may be shown (FamilyPantrySync follows it). */
  get familyId(): StateFlow<string | null> {
    return this.familyIdFlow;
  }

  /** The person's current family when it syncs, else null. */
  setFamily(f: { readonly id: string; readonly name: string } | null): void {
    this.familyNow = f;
    this.familyIdFlow.value = f?.id ?? null;
    this.publish();
  }

  private publish(): void {
    const stored = this.settings?.pantrySide.value ?? this.chosen;
    const f = this.familyNow;
    this.placeFlow.value = { side: f !== null && stored === 'family' ? 'family' : 'me', familyId: f?.id ?? null, familyName: f?.name ?? null };
  }

  /** The switch: remembered on this phone. */
  show(side: PantrySide): void {
    this.chosen = side;
    if (this.settings !== null) this.settings.setPantrySide(side);
    this.publish();
  }

  pantryFor(side: PantrySide): PantryRepository {
    return side === 'family' && this.familyNow !== null ? this.family : this.personal;
  }

  /** The pantry in use right now. */
  current(): PantryRepository {
    return this.pantryFor(this.placeFlow.value.side);
  }

  /** The other side's pantry for "Move to ...", or null when there is no family pantry. */
  other(): PantryRepository | null {
    if (this.familyNow === null) return null;
    return this.placeFlow.value.side === 'family' ? this.personal : this.family;
  }
}

/** The data container with [pantry] in place of the person's own: the barcode scanner and the starter write into
 * whichever pantry they were opened from. */
export function withPantry(data: DataContainer, pantry: PantryRepository): DataContainer {
  if (pantry === data.pantry) return data;
  return Object.create(data, { pantry: { value: pantry, enumerable: true } }) as DataContainer;
}

// ------------------------------------------------------------------ low items -> which grocery list

/** Where "Add to grocery list" put things: the family's list, the person's own (on screen), or the person's own while
 * the List tab shows the family's (it waits there until they switch the List tab to Me). */
export type PantryListTarget = 'family' | 'mine' | 'mineWaiting';

/**
 * Family pantry items go on the family's list, the person's own pantry items on their own list. The phone's grocery
 * table holds the family's list whenever the family syncs (the only time there is a family pantry), so the family side
 * adds there; the person's own side adds there only when the table is their own, else into their own list's stash.
 */
export function addPantryItemsToList(
  data: Pick<DataContainer, 'familyRoute' | 'grocery' | 'clock'>,
  side: PantrySide,
  items: readonly GroceryItem[],
): PantryListTarget {
  const route = data.familyRoute;
  if (side === 'family') {
    data.grocery.addItems(items);
    return route.active.value !== null ? 'family' : 'mine';
  }
  const uid = route.uid;
  if (route.active.value !== null && uid !== null && route.addToOwnList(uid, items, data.clock())) return 'mineWaiting';
  data.grocery.addItems(items);
  return 'mine';
}

export const FamilyPantryWords = {
  me: 'Me',
  family: 'Family',
  switchLabel: 'Whose pantry',
  addedTo(what: string, target: PantryListTarget): string {
    if (target === 'family') return `Added ${what} to the family list.`;
    if (target === 'mineWaiting') return `Added ${what} to your own list. Switch the List tab to Me to see it.`;
    return `Added ${what} to your list.`;
  },
  moveToFamily: 'Move to Family pantry',
  moveToMine: 'Move to my pantry',
  moved(name: string, to: PantrySide): string {
    return to === 'family' ? `Moved ${name} to the family pantry.` : `Moved ${name} to your pantry.`;
  },
  alreadyThere(name: string, to: PantrySide): string {
    return to === 'family' ? `The family pantry already has ${name}, so it kept that one.` : `Your pantry already has ${name}, so it kept that one.`;
  },
  emptyTitle: "YOUR FAMILY'S PANTRY IS EMPTY",
  emptyText: 'Everyone in the family sees and changes this pantry. Add what is in the kitchen with +, or start from yours.',
  copyMine: 'Copy my pantry to Family',
  copyConfirm(n: number): string {
    return `Copy ${n === 1 ? 'the 1 item' : `all ${n} items`} in your pantry into the family pantry? Yours stays as it is.`;
  },
  copied(n: number): string {
    return n === 0 ? 'The family pantry already had everything in yours.' : `Copied ${n === 1 ? '1 item' : `${n} items`} to the family pantry.`;
  },
  // Todd (2026-12-02): "Move my pantry to the family pantry" (the whole pantry, with a confirm saying how many).
  moveAllMenu: 'Move my pantry to the family pantry',
  moveAllTitle: 'Move your pantry to the family pantry?',
  moveAllConfirm(n: number, combined: number): string {
    const all = n === 1 ? 'The 1 item in your pantry goes' : `All ${n} items in your pantry go`;
    const join = combined === 0 ? '' : combined === 1 ? ' 1 the family pantry already has is combined with its own.' : ` ${combined} the family pantry already has are combined with its own.`;
    return `${all} into the family pantry, where everyone in the family sees them.${join} Nothing is lost, and your own pantry is left empty.`;
  },
  moveAllButton: 'Move',
  movedAll(n: number): string {
    return `Moved ${n === 1 ? '1 item' : `${n} items`} to the family pantry.`;
  },
  moveSelected(n: number): string {
    return `Move ${n} to the family pantry`;
  },
} as const;

// ------------------------------------------------------------------ moving between the two pantries

export interface PantryMove {
  /** The item as it was in the pantry it left. */
  readonly moved: PantryItem;
  /** What it became in the other pantry (null: that pantry already had it, so nothing was added). */
  readonly placed: PantryItem | null;
}

/** A whole pantry (or the picked items) moved into the other one: what left, what was added there, and what there was
 * combined with an item that moved (as it was before, for Undo). */
export interface PantryMoveAll {
  readonly moved: readonly PantryItem[];
  readonly placed: readonly PantryItem[];
  readonly combined: readonly { readonly before: PantryItem; readonly after: PantryItem }[];
}

export const PantryMoves = {
  /** Moves item from one pantry to the other. If the other already has it (the same check as the add dialog's
   * duplicate warning), that one is kept as it is and this one just leaves. */
  move(from: PantryRepository, to: PantryRepository, item: PantryItem): PantryMove {
    const dup = pantryDuplicateOf(to.all(), item.name, item.category);
    const placed = dup === null ? { ...item, id: newId() } : null;
    if (placed !== null) to.upsert([placed]);
    from.delete(item.id);
    return { moved: item, placed };
  },

  /** Undo of move: the item back where it was; what was added to the other pantry goes again. */
  undo(from: PantryRepository, to: PantryRepository, m: PantryMove): void {
    if (m.placed !== null) to.delete(m.placed.id);
    from.upsert([m.moved]);
  },

  /** What copyAll would add: from's items the other pantry doesn't have yet (one of each). */
  toCopy(from: readonly PantryItem[], to: readonly PantryItem[]): PantryItem[] {
    const have = [...to];
    const out: PantryItem[] = [];
    for (const it of from) {
      if (pantryDuplicateOf(have, it.name, it.category) !== null) continue;
      const copy = { ...it, id: newId() };
      have.push(copy);
      out.push(copy);
    }
    return out;
  },

  /** Pure: what moving [items] into [to] does. An item the other pantry already has (the add dialog's duplicate check)
   * is combined with it as Tidy pantry combines duplicates (core tidy/pantryTidy.ts: counts add up, containers each
   * keep their amount, notes, brand and size kept): that item keeps its id there, so it is one edit; anything else is
   * added with a new id. Nothing is lost. */
  planMoveAll(items: readonly PantryItem[], to: readonly PantryItem[]): PantryMoveAll {
    const there = [...to];
    const placed: PantryItem[] = [];
    const firstBefore = new Map<string, PantryItem>();
    const after = new Map<string, PantryItem>();
    for (const it of items) {
      const dup = pantryDuplicateOf(there, it.name, it.category);
      const m = dup === null ? null : PantryTidy.merges([dup, it]).find((x) => x.items.some((y) => y.id === dup.id) && x.items.some((y) => y.id === it.id));
      if (dup !== null && m !== undefined && m !== null) {
        const next: PantryItem = { ...m.merged, id: dup.id };
        if (!firstBefore.has(dup.id) && !placed.some((p) => p.id === dup.id)) firstBefore.set(dup.id, dup);
        there.splice(there.indexOf(dup), 1, next);
        const i = placed.findIndex((p) => p.id === dup.id);
        if (i >= 0) placed[i] = next;
        else after.set(dup.id, next);
        continue;
      }
      const fresh = { ...it, id: newId() };
      there.push(fresh);
      placed.push(fresh);
    }
    const combined = [...after.entries()].map(([id, a]) => ({ before: firstBefore.get(id)!, after: a }));
    return { moved: [...items], placed, combined };
  },

  /** Moves [items] (default: all of [from]) into [to] (planMoveAll), then takes them out of [from]. */
  moveAll(from: PantryRepository, to: PantryRepository, items: readonly PantryItem[] = from.all()): PantryMoveAll {
    const plan = PantryMoves.planMoveAll(items, to.all());
    const writes = [...plan.placed, ...plan.combined.map((c) => c.after)];
    if (writes.length > 0) to.upsert(writes);
    for (const it of plan.moved) from.delete(it.id);
    return plan;
  },

  /** Undo of moveAll: what was added there goes, what was combined there is as it was, and the items are back. */
  undoAll(from: PantryRepository, to: PantryRepository, m: PantryMoveAll): void {
    for (const p of m.placed) to.delete(p.id);
    if (m.combined.length > 0) to.upsert(m.combined.map((c) => c.before));
    if (m.moved.length > 0) from.upsert([...m.moved]);
  },

  /** "Copy my pantry to Family": copies (new ids) of everything the family pantry doesn't have. Returns how many. */
  copyAll(from: PantryRepository, to: PantryRepository): number {
    const copies = PantryMoves.toCopy(from.all(), to.all());
    if (copies.length > 0) to.upsert(copies);
    return copies.length;
  },
};
