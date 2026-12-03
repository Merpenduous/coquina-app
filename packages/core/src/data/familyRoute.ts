// Port of coquina_flutter lib/data/family_route.dart: which plan and grocery list the phone's tables hold. While
// `active` names a family, the plan and grocery tables are THAT family's (synced to families/{fid}/plan|grocery) and the
// person's own plan and list wait in a stash, untouched; leaving puts them back. Recipes and pantry are always personal.
//
// Kept in files/family_state.json, the Flutter app's own file, so after the takeover the tables are still known to hold
// the family's rows (read without it, sync would take the family's plan and list for the person's own). Tests keep it in
// memory.
import { GroceryLists } from '../grocery/merger';
import { kx, KxLiteral } from '../kotlin/jsonElement';
import type { GroceryItem } from '../model/models';
import type { PlanEntry } from '../model/plan';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { FileText, type FilePort } from './filePort';
import { LocalSyncStore } from './localSyncStore';
import type { RecipeDatabase } from './recipeDatabase';
import { groceryItemEquals } from './repositories';
import { SyncMappers, type SyncCollection } from './syncOutboxWriter';

/** One saved row of the person's own plan or list. */
export interface StashedRow {
  readonly id: string;
  readonly fieldsJson: string;
  readonly deleted: boolean;
  readonly pending: boolean;
  readonly updatedAt: number;
}

/** The person's own plan and list, put aside while the tables hold their family's. */
export interface FamilyStash {
  readonly plan: readonly StashedRow[];
  readonly grocery: readonly StashedRow[];
}

export const EMPTY_STASH: FamilyStash = { plan: [], grocery: [] };

export const FamilyStashes = {
  isEmpty: (s: FamilyStash): boolean => s.plan.every((r) => r.deleted) && s.grocery.every((r) => r.deleted),
  rowToJson: (r: StashedRow): Record<string, unknown> => ({ id: r.id, f: r.fieldsJson, d: r.deleted, p: r.pending, u: r.updatedAt }),
  rowFromJson(j: unknown): StashedRow | null {
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return null;
    const o = j as Record<string, unknown>;
    if (typeof o['id'] !== 'string' || typeof o['f'] !== 'string') return null;
    const u = o['u'];
    return { id: o['id'], fieldsJson: o['f'], deleted: o['d'] === true, pending: o['p'] === true, updatedAt: typeof u === 'number' && Number.isInteger(u) ? u : 0 };
  },
  toJson: (s: FamilyStash): Record<string, unknown> => ({ plan: s.plan.map(FamilyStashes.rowToJson), grocery: s.grocery.map(FamilyStashes.rowToJson) }),
  fromJson(j: unknown): FamilyStash {
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return EMPTY_STASH;
    const rows = (v: unknown): StashedRow[] => (Array.isArray(v) ? v.map(FamilyStashes.rowFromJson).filter((r): r is StashedRow => r !== null) : []);
    const o = j as Record<string, unknown>;
    return { plan: rows(o['plan']), grocery: rows(o['grocery']) };
  },
};

export class FamilyRoute {
  private readonly activeFlow = new MutableStateFlow<string | null>(null);
  /** uid -> stash. */
  private readonly stashes = new Map<string, FamilyStash>();
  private routedUid: string | null = null;
  private loaded = false;

  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
  ) {}

  static fileIn(filesDir: string): string {
    return `${filesDir}/family_state.json`;
  }

  /** The family whose plan and list the tables hold (null = the person's own). */
  get active(): StateFlow<string | null> {
    return this.activeFlow;
  }

  /** The account the routing belongs to. */
  get uid(): string | null {
    return this.routedUid;
  }

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (this.files === null || this.path === null) return;
    try {
      const text = FileText.read(this.files, this.path);
      if (text === null) return;
      const j: unknown = JSON.parse(text);
      if (j === null || typeof j !== 'object' || Array.isArray(j)) return;
      const o = j as Record<string, unknown>;
      this.routedUid = typeof o['uid'] === 'string' ? o['uid'] : null;
      const s = o['stashes'];
      if (s !== null && typeof s === 'object' && !Array.isArray(s)) {
        for (const [k, v] of Object.entries(s as Record<string, unknown>)) this.stashes.set(k, FamilyStashes.fromJson(v));
      }
      const fid = o['familyId'];
      this.activeFlow.value = this.routedUid !== null && typeof fid === 'string' && fid !== '' ? fid : null;
    } catch {
      // A broken file: nothing routed, nothing stashed (the cloud still has the person's own plan and list).
    }
  }

  private save(): void {
    if (this.files === null || this.path === null) return;
    const stashes: Record<string, unknown> = {};
    for (const [k, v] of this.stashes) stashes[k] = FamilyStashes.toJson(v);
    FileText.writeAtomic(this.files, this.path, JSON.stringify({ uid: this.routedUid, familyId: this.activeFlow.value, stashes }));
  }

  stashOf(uid: string): FamilyStash | null {
    return this.stashes.get(uid) ?? null;
  }

  /** The person's OWN plan as it waits in the stash while the tables hold their family's (deleted rows left out); []
   * when nothing is stashed for uid. Read only: getting today's meals ready (plan/mealPrefetch.ts) looks at it too. */
  stashedPlan(uid: string): PlanEntry[] {
    const stash = this.stashes.get(uid);
    if (stash === undefined) return [];
    const out: PlanEntry[] = [];
    for (const r of stash.plan) {
      if (r.deleted) continue;
      const e = SyncMappers.decodePlan(r.id, LocalSyncStore.parseFields(r.fieldsJson));
      if (e !== null) out.push(e);
    }
    return out;
  }

  /** Family pantry (Todd 2026-12-01): items from the person's OWN pantry go on their OWN list even while the tables
   * hold the family's. That list waits in the stash, so they are merged into it there (GroceryLists.merge, as the List
   * tab merges), marked pending; leaving the family (or "Me" on the List tab) puts them in the table and sync sends
   * them. Returns false when nothing is stashed for uid (the tables are the person's own: add there instead). */
  addToOwnList(uid: string, items: readonly GroceryItem[], now: number): boolean {
    const stash = this.stashes.get(uid);
    if (stash === undefined || this.routedUid !== uid || this.activeFlow.value === null) return false;
    const live: [GroceryItem, number][] = [];
    for (const r of stash.grocery) {
      if (r.deleted) continue;
      const f = LocalSyncStore.parseFields(r.fieldsJson);
      const g = SyncMappers.decodeGrocery(r.id, f);
      if (g !== null) live.push([g, SyncMappers.intOrNull(f.get(SyncMappers.SORT_ORDER)) ?? 0]);
    }
    const before = new Map(live.map(([g, o]) => [g.id, [g, o] as const]));
    let next = live.reduce((m, [, o]) => Math.max(m, o + 1), 0);
    const changed = new Map<string, StashedRow>();
    for (const g of GroceryLists.merge(live.map(([g]) => g), items)) {
      const was = before.get(g.id);
      if (was !== undefined && groceryItemEquals(was[0], g)) continue;
      const order = was?.[1] ?? next++;
      changed.set(g.id, { id: g.id, fieldsJson: kx.toString(kx.obj(SyncMappers.groceryFields(g, order))), deleted: false, pending: true, updatedAt: now });
    }
    if (changed.size === 0) return true;
    const grocery = [...stash.grocery.filter((r) => !changed.has(r.id)), ...changed.values()];
    this.stashes.set(uid, { ...stash, grocery });
    this.save();
    return true;
  }

  /** The person's OWN plan waits here while the tables hold their family's: its entries on recipe [from] name [to]
   * instead (a recipe moved into a box, or copied back out of one: plan/planFollow.ts). Only `recipeId` changes; each
   * changed row is marked pending, so sync sends it whole when the stash comes back (as addToOwnList). Returns how many
   * changed (0 when nothing is stashed for uid). */
  repointOwnPlan(uid: string, from: string, to: string, now: number): number {
    const stash = this.stashes.get(uid);
    if (stash === undefined || from === to) return 0;
    let n = 0;
    const plan = stash.plan.map((r) => {
      if (r.deleted) return r;
      const fields = LocalSyncStore.parseFields(r.fieldsJson);
      const id = fields.get(PLAN_RECIPE_ID);
      if (!(id instanceof KxLiteral) || !id.isString || id.content !== from) return r;
      n++;
      const next = new Map(fields);
      next.set(PLAN_RECIPE_ID, kx.str(to));
      return { ...r, fieldsJson: kx.toString(kx.obj(next)), pending: true, updatedAt: Math.max(now, r.updatedAt) };
    });
    if (n === 0) return 0;
    this.stashes.set(uid, { ...stash, plan });
    this.save();
    return n;
  }

  route(uid: string | null, familyId: string | null, o: { stash?: FamilyStash; dropStash?: boolean } = {}): void {
    this.routedUid = uid;
    if (uid !== null && o.stash !== undefined) this.stashes.set(uid, o.stash);
    if (uid !== null && o.dropStash === true) this.stashes.delete(uid);
    this.activeFlow.value = uid === null ? null : familyId;
    this.save();
  }
}

const SHARED: readonly SyncCollection[] = ['PLAN', 'GROCERY'];

/** A plan row's recipe field (PlanEntry JSON, SyncMappers.planFields). */
const PLAN_RECIPE_ID = 'recipeId';

/** Moves the plan and grocery tables between the person's own rows and their family's, without queueing anything for
 * sync (the person's own rows are in their cloud already, or wait in the stash with their pending flag). */
export class FamilyTables {
  private readonly store: LocalSyncStore;

  constructor(private readonly db: RecipeDatabase) {
    this.store = new LocalSyncStore(db);
  }

  snapshot(): FamilyStash {
    const rows = (c: SyncCollection): StashedRow[] =>
      this.store.allRows(c).map(([id, r]) => ({ id, fieldsJson: kx.toString(kx.obj(r.fields)), deleted: r.deleted, pending: r.pendingSync, updatedAt: r.updatedAt }));
    return { plan: rows('PLAN'), grocery: rows('GROCERY') };
  }

  clear(): void {
    this.db.transaction(() => {
      for (const c of SHARED) this.store.clear(c);
    });
  }

  restore(stash: FamilyStash): void {
    this.db.transaction(() => {
      for (const [c, rows] of [
        ['PLAN', stash.plan],
        ['GROCERY', stash.grocery],
      ] as const) {
        for (const r of rows) this.store.write(c, r.id, LocalSyncStore.parseFields(r.fieldsJson), { deleted: r.deleted, updatedAt: r.updatedAt, pendingSync: r.pending });
      }
    });
  }
}
