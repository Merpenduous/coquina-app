// Port of coquina_flutter lib/data/local_sync_store.dart (Kotlin LocalSyncStore in SyncMappers.kt): raw access to the
// synced tables, soft-deleted rows and the sync columns the DAOs hide included. Reads are plain SQL; writes go through
// the DAOs' upserts so the watchers refresh. Called inside db.transaction, everything here runs in that transaction.
import { kx, KxObject, type JsonElement } from '../kotlin/jsonElement';
import { pantryItem, type PantryCategory, type PantryLevel, type PlanKind } from '../model/models';
import { MealSlots, planEntry } from '../model/plan';
import { reconciled } from '../pantry/draw';
import { PANTRY_CATEGORIES, PLAN_KINDS, type RecipeDatabase } from './recipeDatabase';
import { RecipeJson, toRecipeEntity } from './repositories';
import type { SqlRow } from './sqlPort';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';
import { SyncMappers, type Fields, type SyncCollection } from './syncOutboxWriter';

/** Kotlin LocalSyncStore.Row. */
export interface LocalSyncRow {
  readonly fields: Fields;
  readonly deleted: boolean;
  readonly pendingSync: boolean;
  readonly updatedAt: number;
}

const TABLE: Record<SyncCollection, string> = { RECIPES: 'recipes', PANTRY: 'pantry', PLAN: 'plan', GROCERY: 'grocery' };
const quoted = (c: SyncCollection): string => `\`${TABLE[c]}\``;
const toInt32 = (n: number): number => n | 0;

export class LocalSyncStore {
  constructor(private readonly db: RecipeDatabase) {}

  row(c: SyncCollection, id: string): LocalSyncRow | null {
    return this.rows(c, `SELECT * FROM ${quoted(c)} WHERE id = ?`, [id])[0]?.[1] ?? null;
  }

  /** Rows changed locally since their last sync (pendingSync = 1), deleted ones included. */
  pendingRows(c: SyncCollection): [string, LocalSyncRow][] {
    return this.rows(c, `SELECT * FROM ${quoted(c)} WHERE pendingSync = 1`, []);
  }

  /** Every row (kept for tests and repair). */
  allRows(c: SyncCollection): [string, LocalSyncRow][] {
    return this.rows(c, `SELECT * FROM ${quoted(c)}`, []);
  }

  /** Queued outbox writes for one document, oldest first: [fields, createdAt]. */
  outboxFor(collection: string, docId: string): [Fields, number][] {
    return this.db.sql
      .all('SELECT fieldsJson, createdAt FROM sync_outbox WHERE collection = ? AND docId = ? ORDER BY id', [collection, docId])
      .map((r) => [LocalSyncStore.parseFields(String(r['fieldsJson'])), Number(r['createdAt'])]);
  }

  outboxDocIds(collection: string): Set<string> {
    return new Set(this.db.syncOutbox.docIds(collection));
  }

  markSynced(c: SyncCollection, id: string): void {
    // Only the flag changes, and nothing on screen reads it: no watcher needs to run again (see writeQuietly).
    this.db.writeQuietly(`UPDATE ${quoted(c)} SET pendingSync = 0 WHERE id = ?`, [id]);
  }

  /** Writes merged fields as the row (through the DAO). False when the fields don't decode (bad remote data). */
  write(c: SyncCollection, id: string, fields: Fields, o: { deleted: boolean; updatedAt: number; pendingSync: boolean }): boolean {
    switch (c) {
      case 'RECIPES': {
        const r = SyncMappers.decodeRecipe(id, fields);
        if (r === null) return false;
        const stamped = r.updatedAt > 0 ? r : { ...r, updatedAt: o.updatedAt };
        this.db.recipes.upsert({ ...toRecipeEntity(stamped), isDeleted: o.deleted, pendingSync: o.pendingSync });
        // Tidy up's flags (2026-12-01): their own table, so recipe.db stays readable by older builds.
        const tidy = SyncMappers.tidyOf(fields);
        const was = this.db.recipeTidy.get(id);
        const now = tidy === null ? null : JSON.stringify(TidyRecords.toJson(tidy));
        if (was !== now) this.db.recipeTidy.put(id, now, o.updatedAt);
        return true;
      }
      case 'PANTRY': {
        const p = SyncMappers.decodePantry(id, fields);
        if (p === null) return false;
        this.db.pantry.upsertAll([
          {
            id: p.id, name: p.name, category: p.category, level: p.level, note: p.note, usesSinceRestock: p.usesSinceRestock,
            updatedAt: p.updatedAt > o.updatedAt ? p.updatedAt : o.updatedAt, isDeleted: o.deleted, pendingSync: o.pendingSync, fraction: p.fraction,
          },
        ]);
        this.db.pantry.setCounts([[p.id, p.count]]);
        this.db.pantry.setContainers([[p.id, p.containers]]);
        this.db.pantry.setDetails([[p.id, { brand: p.brand, quantity: p.quantity }]]);
        return true;
      }
      case 'PLAN': {
        const e = SyncMappers.decodePlan(id, fields);
        if (e === null) return false;
        // course stays null when the doc has none (a 0.2.4 phone): PlanRepository picks the default on read.
        this.db.plan.upsertAll([
          {
            id: e.id, epochDay: e.epochDay, kind: e.kind, title: e.title, recipeId: e.recipeId, servings: e.servings, note: e.note,
            makesExtra: e.makesExtra, updatedAt: o.updatedAt, isDeleted: o.deleted, pendingSync: o.pendingSync, course: e.course,
          },
        ]);
        return true;
      }
      case 'GROCERY': {
        const g = SyncMappers.decodeGrocery(id, fields);
        if (g === null) return false;
        const order = SyncMappers.intOrNull(fields.get(SyncMappers.SORT_ORDER)) ?? 0;
        this.db.grocery.upsertAll([
          { id: g.id, checked: g.checked, sortOrder: order, json: RecipeJson.encodeGrocery(g), updatedAt: o.updatedAt, isDeleted: o.deleted, pendingSync: o.pendingSync },
        ]);
        return true;
      }
    }
  }

  /** Family (2026-11-27): empties a table WITHOUT queueing anything (FamilyTables moves the rows aside first). */
  clear(c: SyncCollection): void {
    this.db.write([TABLE[c]], `DELETE FROM ${quoted(c)}`);
  }

  private rows(c: SyncCollection, sql: string, args: readonly (string | number)[]): [string, LocalSyncRow][] {
    const out: [string, LocalSyncRow][] = [];
    for (const r of this.db.sql.all(sql, args)) {
      try {
        out.push(this.readRow(c, r));
      } catch {
        // Kotlin runCatching per row: an unreadable row is left out.
      }
    }
    return out;
  }

  private readRow(c: SyncCollection, d: SqlRow): [string, LocalSyncRow] {
    const str = (col: string): string => {
      const v = d[col];
      if (v === null || v === undefined) throw new Error(`${col} is null`);
      return String(v);
    };
    const strOrNull = (col: string): string | null => (d[col] === null || d[col] === undefined ? null : String(d[col]));
    const long = (col: string): number => {
      const v = d[col];
      if (v === null || v === undefined) throw new Error(`${col} is null`);
      return Number(v);
    };
    const intOrNull = (col: string): number | null => (d[col] === null || d[col] === undefined ? null : toInt32(Number(d[col])));
    const id = str('id');
    let fields: Fields;
    switch (c) {
      case 'RECIPES':
        fields = SyncMappers.withTidy(SyncMappers.recipeFields(RecipeJson.decodeRecipe(str('json'))), this.tidyOf(id));
        break;
      case 'PANTRY': {
        const cat = str('category');
        const lvl = str('level');
        fields = SyncMappers.pantryFields(
          reconciled(
            pantryItem(id, str('name'), {
              category: (PANTRY_CATEGORIES as readonly string[]).includes(cat) ? (cat as PantryCategory) : 'OTHER',
              level: ['FULL', 'HALF', 'LOW', 'OUT'].includes(lvl) ? (lvl as PantryLevel) : 'FULL',
              note: strOrNull('note'),
              usesSinceRestock: toInt32(long('usesSinceRestock')),
              updatedAt: long('updatedAt'),
              fraction: Number(d['fraction']),
              count: this.db.pantry.countOf(id),
              containers: this.db.pantry.containersOf(id),
              ...this.db.pantry.detailsOf(id),
            }),
          ),
        );
        break;
      }
      case 'PLAN': {
        const kind = str('kind');
        fields = SyncMappers.planFields(
          planEntry(id, long('epochDay'), (PLAN_KINDS as readonly string[]).includes(kind) ? (kind as PlanKind) : 'NOTE', str('title'), {
            recipeId: strOrNull('recipeId'),
            servings: intOrNull('servings'),
            note: strOrNull('note'),
            makesExtra: long('makesExtra') !== 0,
            course: MealSlots.fromName(strOrNull('course')),
          }),
        );
        break;
      }
      case 'GROCERY':
        fields = SyncMappers.groceryFields(RecipeJson.decodeGrocery(str('json')), toInt32(long('sortOrder')));
        break;
    }
    return [id, { fields, deleted: long('isDeleted') !== 0, pendingSync: long('pendingSync') !== 0, updatedAt: long('updatedAt') }];
  }

  private tidyOf(id: string): TidyRecord | null {
    const t = this.db.recipeTidy.get(id);
    if (t === null) return null;
    try {
      return TidyRecords.parse(JSON.parse(t));
    } catch {
      return null;
    }
  }

  /** Kotlin LocalSyncStore.parseFields: a JSON object's fields, or empty when the text is not one. */
  static parseFields(json: string): Map<string, JsonElement> {
    try {
      const e = kx.parse(json);
      return e instanceof KxObject ? new Map(e.content) : new Map();
    } catch {
      return new Map();
    }
  }
}
