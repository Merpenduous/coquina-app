// Port of coquina_flutter lib/data/sync_outbox_writer.dart (Kotlin SyncOutboxWriter.kt plus SyncMappers.kt):
// SyncCollection, the field maps the outbox stores, their decode half, and the writer the repositories call after a
// local save. fieldsJson is written as kotlinx prints a JsonObject (kx.toString): doubles stay doubles (pantry fraction
// 1.0, never 1), longs have no decimal point, keys keep their order.
import { kx, KxNull, KxObject, type JsonElement } from '../kotlin/jsonElement';
import {
  groceryItemFromJson,
  groceryItemToJson,
  pantryItemFromJson,
  pantryItemToJson,
  recipeFromJson,
  recipeToJson,
  type GroceryItem,
  type PantryItem,
  type Recipe,
} from '../model/models';
import { planEntryFromJson, planEntryToJson, type PlanEntry } from '../model/plan';
import { reconciled } from '../pantry/draw';
import { FieldMerge } from '../sync/fieldMerge';
import { RecipePhotos } from '../tidy/duplicates';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';
import { SYNC_OWNED_NEVER_SENT, type RecipeDatabase } from './recipeDatabase';
import type { SyncStamper } from './syncSeen';

/** Kotlin `typealias Clock = () -> Long` (epoch millis). */
export type Clock = () => number;

export type Fields = ReadonlyMap<string, JsonElement>;

/** Kotlin SyncCollection: the four per-user collections, `users/{uid}/{segment}/{docId}`. */
export type SyncCollection = 'RECIPES' | 'PANTRY' | 'PLAN' | 'GROCERY';
export const SYNC_COLLECTIONS: readonly SyncCollection[] = ['RECIPES', 'PANTRY', 'PLAN', 'GROCERY'];

const SEGMENT: Record<SyncCollection, string> = { RECIPES: 'recipes', PANTRY: 'pantry', PLAN: 'plan', GROCERY: 'grocery' };

export const SyncCollections = {
  segment: (c: SyncCollection): string => SEGMENT[c],
  table: (c: SyncCollection): string => SEGMENT[c],
  path: (c: SyncCollection, uid: string): string => `users/${uid}/${SEGMENT[c]}`,
  /** Family (2026-11-27): the plan and the grocery list can be a family's, `families/{fid}/{segment}`. */
  familyShared: (c: SyncCollection): boolean => c === 'PLAN' || c === 'GROCERY',
  familyPath: (c: SyncCollection, familyId: string): string => `families/${familyId}/${SEGMENT[c]}`,
  /** Where uid's writes go: the family's copy while familyId is routed, else their own. */
  pathFor: (c: SyncCollection, uid: string, familyId: string | null): string =>
    familyId !== null && SyncCollections.familyShared(c) ? SyncCollections.familyPath(c, familyId) : SyncCollections.path(c, uid),
  /** `users/{uid}/recipes` -> RECIPES; `families/{fid}/plan|grocery` -> PLAN / GROCERY; anything else -> null. */
  fromPath(path: string): SyncCollection | null {
    const parts = path.split('/');
    if (parts.length !== 3 || parts[1]!.trim() === '') return null;
    if (parts[0] !== 'users' && parts[0] !== 'families') return null;
    const c = SYNC_COLLECTIONS.find((it) => SEGMENT[it] === parts[2]);
    if (c === undefined) return null;
    return parts[0] === 'users' || SyncCollections.familyShared(c) ? c : null;
  },
  familyOf(path: string): string | null {
    const parts = path.split('/');
    return parts.length >= 2 && parts[0] === 'families' ? parts[1]! : null;
  },
  uidOf(path: string): string | null {
    const parts = path.split('/');
    return parts.length >= 2 && parts[0] === 'users' ? parts[1]! : null;
  },
};

const PHOTO = 'photo';
const UPDATED_AT = 'updatedAt';

function fieldsOf(full: Record<string, unknown>): Map<string, JsonElement> {
  const o = kx.from(full) as KxObject;
  return new Map([...o.content].filter(([k]) => k !== 'id'));
}

const without = (m: Fields, key: string): Map<string, JsonElement> => new Map([...m].filter(([k]) => k !== key));

const sameFields = (a: Fields, b: Fields): boolean => a.size === b.size && [...a].every(([k, v]) => b.has(k) && kx.equals(v, b.get(k)));

const INTEGER = /^-?[0-9]+$/;

/** Kotlin SyncMappers: domain object <-> synced fields. */
export const SyncMappers = {
  SORT_ORDER: 'sortOrder',
  /** Only photo backup and an explicit change of photo write this field: never part of a whole-row upload. */
  PHOTO_REF: 'photoRef',

  /** Every serial property, defaults included (encodeDefaults = true), without "id". */
  recipeFields: (r: Recipe): Map<string, JsonElement> => fieldsOf(recipeToJson(r, true)),
  pantryFields: (p: PantryItem): Map<string, JsonElement> => fieldsOf(pantryItemToJson(p, true)),
  planFields: (p: PlanEntry): Map<string, JsonElement> => fieldsOf(planEntryToJson(p, true)),
  groceryFields: (g: GroceryItem, order: number): Map<string, JsonElement> => {
    const m = fieldsOf(groceryItemToJson(g, true));
    m.set(SyncMappers.SORT_ORDER, kx.long(order));
    return m;
  },

  /** Tidy up's flags as the synced field (always in the same order, longs). */
  tidyElement: (r: TidyRecord): JsonElement => kx.obj(Object.fromEntries(Object.entries(TidyRecords.toJson(r)).map(([k, v]) => [k, kx.long(v)]))),

  /** A recipe's `tidy` field read back (null = none, or not readable). */
  tidyOf(fields: Fields): TidyRecord | null {
    const e = fields.get(TidyRecords.field);
    return e === undefined || e instanceof KxNull ? null : TidyRecords.parse(kx.toModelJson(e));
  },

  /** A recipe's fields with its tidy flags (none: without the field). */
  withTidy(fields: Map<string, JsonElement>, tidy: TidyRecord | null): Map<string, JsonElement> {
    fields.delete(TidyRecords.field);
    if (tidy !== null) fields.set(TidyRecords.field, SyncMappers.tidyElement(tidy));
    return fields;
  },

  photoOf(fields: Fields): string | null {
    const p = fields.get(PHOTO);
    return p !== undefined && !(p instanceof KxNull) && 'isString' in p ? kx.contentOrNull(p) : null;
  },

  /** A recipe's photo file lives on one phone, so its path is not uploaded (0.2.11). */
  withoutLocalPhoto: (collectionPath: string, fields: Fields): Fields =>
    SyncCollections.fromPath(collectionPath) === 'RECIPES' && RecipePhotos.isLocal(SyncMappers.photoOf(fields)) ? without(fields, PHOTO) : fields,

  /** overlaid with the photo this phone should show: see RecipePhotos.afterSync. */
  keepPhoto(local: Fields | null, overlaid: Fields): Fields {
    const here = local === null ? null : SyncMappers.photoOf(local);
    if (here === null) return overlaid;
    const keep = RecipePhotos.afterSync(here, SyncMappers.photoOf(overlaid));
    if (keep !== here) return overlaid;
    const m = new Map(overlaid);
    m.set(PHOTO, kx.str(here));
    return m;
  },

  /** Is incoming already what this phone has? The object's own updatedAt alone, when this phone's is the same or
   * later, is not a difference (up to 0.2.10 a row's time ran a few milliseconds ahead of the echoed field). */
  alreadyHere(local: Fields, incoming: Fields): boolean {
    if (sameFields(local, incoming)) return true;
    if (!sameFields(without(local, UPDATED_AT), without(incoming, UPDATED_AT))) return false;
    return (SyncMappers.longOrNull(local.get(UPDATED_AT)) ?? 0) >= (SyncMappers.longOrNull(incoming.get(UPDATED_AT)) ?? 0);
  },

  /** kotlinx `longOrNull`: an integer literal (quoted or not) that fits 64 bits (as a JS number). */
  longOrNull(e: JsonElement | undefined): number | null {
    if (e === undefined || e instanceof KxNull || !('isString' in e)) return null;
    if (!INTEGER.test(e.content)) return null;
    const big = BigInt(e.content);
    return big >= -0x8000000000000000n && big <= 0x7fffffffffffffffn ? Number(big) : null;
  },

  /** kotlinx `intOrNull`: longOrNull within 32 bits. */
  intOrNull(e: JsonElement | undefined): number | null {
    const v = SyncMappers.longOrNull(e);
    return v !== null && v === (v | 0) ? v : null;
  },

  /** Kotlin decode: the fields minus isDeleted, plus id, decoded with Room's rules. Null when they don't decode. */
  decode<T>(fromJson: (v: unknown) => T, id: string, fields: Fields): T | null {
    try {
      const m = new Map([...fields].filter(([k]) => k !== FieldMerge.deleted));
      m.set('id', kx.str(id));
      return fromJson(kx.toModelJson(new KxObject(m)));
    } catch {
      return null;
    }
  },

  decodeRecipe: (id: string, fields: Fields): Recipe | null => SyncMappers.decode(recipeFromJson, id, fields),
  decodePlan: (id: string, fields: Fields): PlanEntry | null => SyncMappers.decode(planEntryFromJson, id, fields),
  decodeGrocery: (id: string, fields: Fields): GroceryItem | null => SyncMappers.decode(groceryItemFromJson, id, fields),
  /** A pantry doc, sync-compatible both ways (0.2.4): see reconciled. */
  decodePantry(id: string, fields: Fields): PantryItem | null {
    const p = SyncMappers.decode(pantryItemFromJson, id, fields);
    return p === null ? null : reconciled(p);
  },

  /** Re-encodes so two field maps that mean the same object compare equal (full field set). Null = undecodable. */
  normalize(c: SyncCollection, id: string, fields: Fields): Map<string, JsonElement> | null {
    switch (c) {
      case 'RECIPES': {
        const r = SyncMappers.decodeRecipe(id, fields);
        return r === null ? null : SyncMappers.withTidy(SyncMappers.recipeFields(r), SyncMappers.tidyOf(fields));
      }
      case 'PANTRY': {
        const p = SyncMappers.decodePantry(id, fields);
        return p === null ? null : SyncMappers.pantryFields(p);
      }
      case 'PLAN': {
        const e = SyncMappers.decodePlan(id, fields);
        return e === null ? null : SyncMappers.planFields(e);
      }
      case 'GROCERY': {
        const g = SyncMappers.decodeGrocery(id, fields);
        return g === null ? null : SyncMappers.groceryFields(g, SyncMappers.intOrNull(fields.get(SyncMappers.SORT_ORDER)) ?? 0);
      }
    }
  },
};

const SIGNED_IN = Symbol('signed in');

/** Kotlin SyncOutboxWriter: the repositories' hook into sync. After a local save they hand over the object before and
 * after; only the fields that changed are queued in sync_outbox, stamped with the write's time. Does nothing while
 * nobody is signed in: rows keep pendingSync = 1 and are uploaded whole at the next sign-in.
 *
 * SY-1: with a stamper (the app's, data/syncSeen.ts + sync/syncClock.ts), an edit or delete is stamped after the
 * newest stamp this phone knows for that document, so an edit made after seeing a value always beats it. Every other
 * write (enqueue, photoRef, tidy flags) keeps the stamp it is given. */
export class SyncOutboxWriter {
  constructor(
    private readonly db: RecipeDatabase,
    private readonly uid: () => string | null,
    private readonly clock: Clock,
    /** Family (2026-11-27): the family whose plan and list the tables hold (FamilyRoute.active), or null. */
    private readonly familyId: (() => string | null) | null = null,
    /** SY-1: the stamp for a local edit of a document (null = the stamp as given, the old behaviour). */
    private readonly stamper: SyncStamper | null = null,
  ) {}

  /** The stamp for a local edit or delete of collectionPath/docId made at at: see the class comment. Tombstones and
   * other writers of local edits call this too, so the rule stays in one place. */
  stampFor(collectionPath: string, docId: string, at: number): number {
    return this.stamper === null ? at : this.stamper.forEdit(collectionPath, docId, at);
  }

  /** Kotlin `SyncOutboxWriter.none(db)`: never records. */
  static none(db: RecipeDatabase): SyncOutboxWriter {
    return new SyncOutboxWriter(db, () => null, () => 0);
  }

  /** True while someone is signed in, i.e. when computing a "before" copy is worth the read. */
  get active(): boolean {
    return this.uid() !== null;
  }

  get owner(): string | null {
    return this.uid();
  }

  /** The family whose plan and list the tables hold now (null = the person's own). */
  get family(): string | null {
    return this.familyId?.() ?? null;
  }

  /** at = the write's last-write-wins stamp (the seeded samples pass their fixed, very old time). */
  recipe(before: Recipe | null, after: Recipe, at?: number): void {
    this.record('RECIPES', after.id, before === null ? null : SyncMappers.recipeFields(before), SyncMappers.recipeFields(after), at ?? this.clock());
  }

  pantry(before: PantryItem | null, after: PantryItem, at?: number): void {
    this.record('PANTRY', after.id, before === null ? null : SyncMappers.pantryFields(before), SyncMappers.pantryFields(after), at ?? this.clock());
  }

  plan(before: PlanEntry | null, after: PlanEntry, at?: number): void {
    this.record('PLAN', after.id, before === null ? null : SyncMappers.planFields(before), SyncMappers.planFields(after), at ?? this.clock());
  }

  grocery(before: readonly [GroceryItem, number] | null, after: GroceryItem, sortOrder: number, at?: number): void {
    this.record(
      'GROCERY',
      after.id,
      before === null ? null : SyncMappers.groceryFields(before[0], before[1]),
      SyncMappers.groceryFields(after, sortOrder),
      at ?? this.clock(),
    );
  }

  /** Photo backup: where the recipe's photo is kept, stamped just after the recipe's own last edit. */
  photoRef(owner: string, recipe: Recipe, ref: string): void {
    this.enqueue(SyncCollections.path('RECIPES', owner), recipe.id, new Map([[SyncMappers.PHOTO_REF, kx.str(ref)]]), recipe.updatedAt + 1);
  }

  /** Tidy up's flags on one of the person's recipes (tidy/tidyMarks.ts): the `tidy` field alone, stamped at. False when
   * nobody is signed in (then the recipe is uploaded whole at the next sign-in). */
  recipeTidy(docId: string, tidy: TidyRecord, at: number): boolean {
    const u = this.uid();
    if (u === null) return false;
    const to = this.neverSentOwner('RECIPES', docId, u) ?? u;
    this.enqueue(SyncCollections.path('RECIPES', to), docId, new Map([[TidyRecords.field, SyncMappers.tidyElement(tidy)]]), at, to);
    return true;
  }

  /** A soft delete: an isDeleted = true tombstone with its own timestamp. */
  deleted(c: SyncCollection, docId: string, at?: number): void {
    const u = this.uid();
    if (u === null) return;
    const to = this.neverSentOwner(c, docId, u) ?? u;
    const path = SyncCollections.pathFor(c, to, this.familyId?.() ?? null);
    this.enqueue(path, docId, new Map([[FieldMerge.deleted, kx.bool(true)]]), this.stampFor(path, docId, at ?? this.clock()), to);
  }

  /** The account that made docId while signed in but never got to send it (sync_owned `<table>!`), when that is not
   * signedIn: a change to such a row is queued for that account and waits for it. */
  private neverSentOwner(c: SyncCollection, docId: string, signedIn: string): string | null {
    const rows = this.db.column('SELECT uid FROM sync_owned WHERE `tableName` = ? AND docId = ? AND uid != ? LIMIT 1', [
      SyncCollections.table(c) + SYNC_OWNED_NEVER_SENT,
      docId,
      signedIn,
    ]);
    return rows.length === 0 ? null : String(rows[0]);
  }

  /** before null = a new object: every field is queued, defaults included, except photoRef. */
  private record(c: SyncCollection, docId: string, before: Fields | null, after: Fields, at: number): void {
    const u = this.uid();
    if (u === null) return;
    let changed = FieldMerge.diff(before, after);
    if (before === null) changed = without(changed, SyncMappers.PHOTO_REF);
    // Several containers (2026-12-01): `containers` always goes with the level and fraction it was written with, so
    // the three carry one stamp and a later level from an older phone is told apart (pantry/containers.ts).
    if (c === 'PANTRY' && changed.has('containers')) {
      const m = new Map(changed);
      for (const k of ['level', 'fraction']) {
        const v = after.get(k);
        if (v !== undefined) m.set(k, v);
      }
      changed = m;
    }
    if (changed.size === 0) return;
    const to = this.neverSentOwner(c, docId, u) ?? u;
    const path = SyncCollections.pathFor(c, to, this.familyId?.() ?? null);
    this.enqueue(path, docId, changed, this.stampFor(path, docId, at), to);
  }

  /** Todd's change (1.0.3): drops every queued write to collectionPath/docId. Returns how many rows went. */
  dropQueued(collectionPath: string, docId: string): number {
    const ids: number[] = [];
    let after = 0;
    for (;;) {
      const page = this.db.syncOutbox.nextAfter(after, 200);
      if (page.length === 0) break;
      for (const e of page) if (e.collection === collectionPath && e.docId === docId) ids.push(e.id);
      after = page[page.length - 1]!.id;
    }
    if (ids.length > 0) this.db.syncOutbox.delete(ids);
    return ids.length;
  }

  /** Queues fields for collectionPath/docId, stamped at, tagged with the signed-in uid (writerUid overrides). */
  enqueue(collectionPath: string, docId: string, fields: Fields, at: number, writerUid: string | null | typeof SIGNED_IN = SIGNED_IN): void {
    const sent = SyncMappers.withoutLocalPhoto(collectionPath, fields);
    if (sent.size === 0) return;
    this.db.syncOutbox.enqueue({
      id: 0,
      collection: collectionPath,
      docId,
      fieldsJson: kx.toString(new KxObject(sent)),
      createdAt: at,
      attempts: 0,
      writerUid: writerUid === SIGNED_IN ? this.uid() : writerUid,
    });
  }
}
