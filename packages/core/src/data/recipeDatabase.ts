// Port of coquina_flutter lib/data/database/recipe_database.dart, recipe_database.drift and entities.dart (Kotlin
// Database.kt and M2Tables.kt): Room's entities and DAOs over recipe.db, on the core's SqlPort.
//
// The file is opened in place: prepareRoomDatabase creates, upgrades or checks it first, so it is at user_version 6.
// Every query's SQL is the Kotlin @Query text. Room's Flow queries are `observe*` here: a callback that runs at once and
// again after every write to a table the query reads (RecipeDatabase.watch), which is how Room's InvalidationTracker
// and drift's watch streams behave. Room's @Upsert writes every column of the entity, nulls included
// (INSERT ... ON CONFLICT DO UPDATE).
//
// Storage (unchanged from Room): booleans INTEGER 0/1, times INTEGER epoch ms, epochDay INTEGER LocalDate.toEpochDay,
// enums TEXT holding the exact Kotlin name. An unknown enum name in a row throws on read, as Room's converters do.
import type { Closeable } from '../cooktogether/cookTogether';
import { PANTRY_LEVELS, topFraction, type MealSlot, type PantryCategory, type PantryLevel, type PlanKind } from '../model/models';
import { MEAL_SLOTS } from '../model/plan';
import type { SqlPort, SqlRow, SqlValue } from './sqlPort';
import { runSideMigrations, type SideMigrationResult } from './sideMigrations';

// ---------------------------------------------------------------------------------------------- entities

/** Kotlin declaration order (Room stores the name). */
export const PANTRY_CATEGORIES: readonly PantryCategory[] = ['HERBS', 'SPICES', 'BASICS', 'BAKING', 'PANTRY', 'FRIDGE', 'FREEZER', 'PRODUCE', 'OTHER'];
export const PLAN_KINDS: readonly PlanKind[] = ['RECIPE', 'LEFTOVERS', 'NOTE'];

export interface RecipeEntity {
  readonly id: string;
  readonly boxId: string;
  readonly title: string;
  /** Lower-cased title + ingredient names + tags, for LIKE search. */
  readonly searchText: string;
  readonly favorite: boolean;
  /** Full Recipe as JSON (kotlinx.serialization, encodeDefaults = false). */
  readonly json: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly isDeleted: boolean;
  readonly pendingSync: boolean;
  readonly remoteId: string | null;
}

export interface PantryEntity {
  readonly id: string;
  readonly name: string;
  readonly category: PantryCategory;
  readonly level: PantryLevel;
  readonly note: string | null;
  readonly usesSinceRestock: number;
  readonly updatedAt: number;
  readonly isDeleted: boolean;
  readonly pendingSync: boolean;
  /** Version 4 (0.2.4): amount left, 0.0..1.0; level is its bucket and stays for older phones. */
  readonly fraction: number;
}

export interface PlanEntity {
  readonly id: string;
  readonly epochDay: number;
  readonly kind: PlanKind;
  readonly title: string;
  readonly recipeId: string | null;
  readonly servings: number | null;
  readonly note: string | null;
  readonly makesExtra: boolean;
  readonly updatedAt: number;
  readonly isDeleted: boolean;
  readonly pendingSync: boolean;
  /** Null = not set (a 0.2.4 phone wrote it); resolved on read. */
  readonly course: MealSlot | null;
}

export interface GroceryEntity {
  readonly id: string;
  readonly checked: boolean;
  readonly sortOrder: number;
  readonly json: string;
  readonly updatedAt: number;
  readonly isDeleted: boolean;
  readonly pendingSync: boolean;
}

export interface CookLogEntity {
  readonly id: string;
  readonly recipeId: string;
  readonly cookedAt: number;
  readonly rating: number | null;
  readonly note: string | null;
  readonly photo: string | null;
  readonly photoRef: string | null;
  readonly ownerUid: string | null;
}

/** Table photo_notes (version 6). Never synced. */
export interface PhotoNoteEntity {
  readonly key: string;
  readonly uid: string;
  readonly kind: string;
  readonly at: number;
}

export const PhotoNoteKinds = {
  /** Replaced or removed at `at`: its object goes after the grace time, if nothing points at it then. */
  DELETE: 'DELETE',
  /** Its object was deleted (by this phone): a reference to it is not a backup. */
  GONE: 'GONE',
  /** The file is not a picture that can be read. */
  UNREADABLE: 'UNREADABLE',
  /** Storage is not set up or refuses: no calls at all until `at`. */
  HOLD: 'HOLD',
  /** The account's cook docs were read at `at`. */
  COOKS_READ: 'COOKS_READ',
  /** The clean-up last asked the server for the whole box at `at` (it does so at most once a week). */
  SWEPT: 'SWEPT',
} as const;

export interface LastCooked {
  readonly recipeId: string;
  readonly cookedAt: number;
}

/** daysNeededMask: bit 0 = Monday ... bit 6 = Sunday. */
export interface MealTrainEntity {
  readonly id: string;
  readonly groupId: string;
  readonly organizerUid: string;
  readonly recipientName: string;
  readonly address: string | null;
  readonly dropoffWindow: string | null;
  readonly householdSize: number | null;
  readonly allergies: string | null;
  readonly notes: string | null;
  readonly startEpochDay: number;
  readonly endEpochDay: number;
  readonly daysNeededMask: number;
  readonly giftCardOk: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly isDeleted: boolean;
  readonly pendingSync: boolean;
  readonly remoteId: string | null;
}

export interface MealTrainSlotEntity {
  readonly id: string;
  readonly trainId: string;
  readonly epochDay: number;
  readonly volunteerUid: string | null;
  readonly volunteerName: string | null;
  readonly dishTitle: string | null;
  readonly recipeId: string | null;
  readonly takeout: boolean;
  readonly note: string | null;
  readonly updatedAt: number;
  readonly isDeleted: boolean;
  readonly pendingSync: boolean;
}

export interface SyncOutboxEntity {
  /** 0 = not set: SQLite picks the next AUTOINCREMENT id. */
  readonly id: number;
  readonly collection: string;
  readonly docId: string;
  readonly fieldsJson: string;
  readonly createdAt: number;
  readonly attempts: number;
  readonly writerUid: string | null;
}

export interface SyncOwnedEntity {
  readonly tableName: string;
  readonly docId: string;
  readonly uid: string;
}

/** Kotlin NEVER_SENT (0.2.12): `<table>!` = made while that account was signed in but never reached its cloud. */
export const SYNC_OWNED_NEVER_SENT = '!';

export interface OutboxDoc {
  readonly collection: string;
  readonly docId: string;
}

// Kotlin's defaults (isDeleted = false, pendingSync = true, remoteId = null, fraction = level.topFraction, id = 0,
// attempts = 0), for code that builds a row.
type Defaulted<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

export const recipeEntity = (e: Defaulted<RecipeEntity, 'isDeleted' | 'pendingSync' | 'remoteId'>): RecipeEntity => ({
  isDeleted: false, pendingSync: true, remoteId: null, ...e,
});
export const pantryEntity = (e: Defaulted<PantryEntity, 'isDeleted' | 'pendingSync' | 'fraction'>): PantryEntity => ({
  isDeleted: false, pendingSync: true, fraction: topFraction(e.level), ...e,
});
export const planEntity = (e: Defaulted<PlanEntity, 'isDeleted' | 'pendingSync' | 'course'>): PlanEntity => ({
  isDeleted: false, pendingSync: true, course: null, ...e,
});
export const groceryEntity = (e: Defaulted<GroceryEntity, 'isDeleted' | 'pendingSync'>): GroceryEntity => ({
  isDeleted: false, pendingSync: true, ...e,
});
export const cookLogEntity = (e: Defaulted<CookLogEntity, 'photoRef' | 'ownerUid'>): CookLogEntity => ({
  photoRef: null, ownerUid: null, ...e,
});
export const mealTrainEntity = (e: Defaulted<MealTrainEntity, 'isDeleted' | 'pendingSync' | 'remoteId'>): MealTrainEntity => ({
  isDeleted: false, pendingSync: true, remoteId: null, ...e,
});
export const mealTrainSlotEntity = (e: Defaulted<MealTrainSlotEntity, 'isDeleted' | 'pendingSync'>): MealTrainSlotEntity => ({
  isDeleted: false, pendingSync: true, ...e,
});
export const syncOutboxEntity = (e: Defaulted<SyncOutboxEntity, 'id' | 'attempts' | 'writerUid'>): SyncOutboxEntity => ({
  id: 0, attempts: 0, writerUid: null, ...e,
});

// ---------------------------------------------------------------------------------------------- columns

type Kind = 'text' | 'textN' | 'int' | 'intN' | 'real' | 'bool' | readonly string[] | { nullable: readonly string[] };

interface Table<T> {
  readonly name: string;
  readonly key: readonly (keyof T & string)[];
  readonly columns: readonly (readonly [keyof T & string, Kind])[];
}

const T = <E>(name: string, key: (keyof E & string)[], columns: [keyof E & string, Kind][]): Table<E> => ({ name, key, columns });

export const RecipesTable = T<RecipeEntity>('recipes', ['id'], [
  ['id', 'text'], ['boxId', 'text'], ['title', 'text'], ['searchText', 'text'], ['favorite', 'bool'], ['json', 'text'],
  ['createdAt', 'int'], ['updatedAt', 'int'], ['isDeleted', 'bool'], ['pendingSync', 'bool'], ['remoteId', 'textN'],
]);
export const PantryTable = T<PantryEntity>('pantry', ['id'], [
  ['id', 'text'], ['name', 'text'], ['category', PANTRY_CATEGORIES], ['level', PANTRY_LEVELS], ['note', 'textN'],
  ['usesSinceRestock', 'int'], ['updatedAt', 'int'], ['isDeleted', 'bool'], ['pendingSync', 'bool'], ['fraction', 'real'],
]);
export const PlanTable = T<PlanEntity>('plan', ['id'], [
  ['id', 'text'], ['epochDay', 'int'], ['kind', PLAN_KINDS], ['title', 'text'], ['recipeId', 'textN'], ['servings', 'intN'],
  ['note', 'textN'], ['makesExtra', 'bool'], ['updatedAt', 'int'], ['isDeleted', 'bool'], ['pendingSync', 'bool'],
  ['course', { nullable: MEAL_SLOTS }],
]);
export const GroceryTable = T<GroceryEntity>('grocery', ['id'], [
  ['id', 'text'], ['checked', 'bool'], ['sortOrder', 'int'], ['json', 'text'], ['updatedAt', 'int'], ['isDeleted', 'bool'],
  ['pendingSync', 'bool'],
]);
export const CookLogTable = T<CookLogEntity>('cook_log', ['id'], [
  ['id', 'text'], ['recipeId', 'text'], ['cookedAt', 'int'], ['rating', 'intN'], ['note', 'textN'], ['photo', 'textN'],
  ['photoRef', 'textN'], ['ownerUid', 'textN'],
]);
export const PhotoNotesTable = T<PhotoNoteEntity>('photo_notes', ['key'], [
  ['key', 'text'], ['uid', 'text'], ['kind', 'text'], ['at', 'int'],
]);
export const MealTrainsTable = T<MealTrainEntity>('meal_trains', ['id'], [
  ['id', 'text'], ['groupId', 'text'], ['organizerUid', 'text'], ['recipientName', 'text'], ['address', 'textN'],
  ['dropoffWindow', 'textN'], ['householdSize', 'intN'], ['allergies', 'textN'], ['notes', 'textN'], ['startEpochDay', 'int'],
  ['endEpochDay', 'int'], ['daysNeededMask', 'int'], ['giftCardOk', 'bool'], ['createdAt', 'int'], ['updatedAt', 'int'],
  ['isDeleted', 'bool'], ['pendingSync', 'bool'], ['remoteId', 'textN'],
]);
export const MealTrainSlotsTable = T<MealTrainSlotEntity>('meal_train_slots', ['id'], [
  ['id', 'text'], ['trainId', 'text'], ['epochDay', 'int'], ['volunteerUid', 'textN'], ['volunteerName', 'textN'],
  ['dishTitle', 'textN'], ['recipeId', 'textN'], ['takeout', 'bool'], ['note', 'textN'], ['updatedAt', 'int'],
  ['isDeleted', 'bool'], ['pendingSync', 'bool'],
]);
export const SyncOutboxTable = T<SyncOutboxEntity>('sync_outbox', ['id'], [
  ['id', 'int'], ['collection', 'text'], ['docId', 'text'], ['fieldsJson', 'text'], ['createdAt', 'int'], ['attempts', 'int'],
  ['writerUid', 'textN'],
]);
export const SyncOwnedTable = T<SyncOwnedEntity>('sync_owned', ['tableName', 'docId'], [
  ['tableName', 'text'], ['docId', 'text'], ['uid', 'text'],
]);

function readValue(table: string, column: string, kind: Kind, v: SqlValue | undefined): unknown {
  const nullable = kind === 'textN' || kind === 'intN' || (typeof kind === 'object' && 'nullable' in kind);
  if (v === null || v === undefined) {
    if (nullable) return null;
    throw new Error(`${table}.${column} is NULL`);
  }
  if (kind === 'bool') return Number(v) !== 0;
  if (kind === 'int' || kind === 'intN' || kind === 'real') return Number(v);
  if (kind === 'text' || kind === 'textN') return String(v);
  const names = Array.isArray(kind) ? kind : (kind as { nullable: readonly string[] }).nullable;
  const s = String(v);
  if (!names.includes(s)) throw new Error(`Can't convert value to enum, unknown value: ${s}`);
  return s;
}

const writeValue = (kind: Kind, v: unknown): SqlValue => (v === null || v === undefined ? null : kind === 'bool' ? (v ? 1 : 0) : (v as SqlValue));

export function rowTo<E>(t: Table<E>, r: SqlRow): E {
  const out: Record<string, unknown> = {};
  for (const [c, k] of t.columns) out[c] = readValue(t.name, c, k, r[c]);
  return out as E;
}

const q = (name: string): string => `\`${name}\``;

function upsertSql<E>(t: Table<E>): string {
  const cols = t.columns.map(([c]) => q(c));
  const set = t.columns.filter(([c]) => !t.key.includes(c)).map(([c]) => `${q(c)} = excluded.${q(c)}`);
  return (
    `INSERT INTO ${q(t.name)} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ` +
    `ON CONFLICT(${t.key.map(q).join(', ')}) DO ${set.length === 0 ? 'NOTHING' : `UPDATE SET ${set.join(', ')}`}`
  );
}

const valuesOf = <E>(t: Table<E>, e: E): SqlValue[] => t.columns.map(([c, k]) => writeValue(k, (e as Record<string, unknown>)[c]));

const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

// ---------------------------------------------------------------------------------------------- database

/** recipe.db (already prepared by prepareRoomDatabase) with Room's DAOs. */
export class RecipeDatabase {
  private readonly watchers = new Set<{ tables: ReadonlySet<string>; run: () => void }>();
  private txDepth = 0;
  private readonly dirty = new Set<string>();
  private readonly rowListeners = new Set<{ table: string; changed: (ids: readonly string[] | null) => void }>();

  readonly recipes: RecipeDao;
  readonly pantry: PantryDao;
  readonly plan: PlanDao;
  readonly grocery: GroceryDao;
  readonly cookLog: CookLogDao;
  readonly cookLab: CookLabDao;
  readonly recipeTidy: RecipeTidyDao;
  readonly photoNotes: PhotoNoteDao;
  readonly mealTrains: MealTrainDao;
  readonly syncOutbox: SyncOutboxDao;

  /** What the side-table migrations did when this database was opened (sideMigrations.ts). */
  readonly sideMigrations: SideMigrationResult;

  constructor(readonly sql: SqlPort) {
    // The side tables first (Room's ten are prepareRoomDatabase's): every DAO below may read them.
    this.sideMigrations = runSideMigrations(sql);
    this.recipes = new RecipeDao(this);
    this.pantry = new PantryDao(this);
    this.plan = new PlanDao(this);
    this.grocery = new GroceryDao(this);
    this.cookLog = new CookLogDao(this);
    this.cookLab = new CookLabDao(this);
    this.recipeTidy = new RecipeTidyDao(this);
    this.photoNotes = new PhotoNoteDao(this);
    this.mealTrains = new MealTrainDao(this);
    this.syncOutbox = new SyncOutboxDao(this);
  }

  /** Rows of a SELECT, read with a table's column kinds. */
  select<E>(t: Table<E>, sql: string, params: readonly SqlValue[] = []): E[] {
    return this.sql.all(sql, params).map((r) => rowTo(t, r));
  }

  /** The first column of every row. */
  column(sql: string, params: readonly SqlValue[] = []): SqlValue[] {
    return this.sql.all(sql, params).map((r) => Object.values(r)[0] ?? null);
  }

  scalar(sql: string, params: readonly SqlValue[] = []): number {
    return Number(this.column(sql, params)[0] ?? 0);
  }

  /** A write that changes only sync bookkeeping (the pendingSync flag), which no screen shows: watchers are NOT re-run.
   * Sync marks every pushed document this way, so a bulk change (Tidy everything on 951 recipes) used to re-read the
   * whole recipe box once per watcher for every document sent: 34 s of JavaScript on a PC for 951 recipes, minutes on
   * a phone, with the screen stuck between pushes. */
  writeQuietly(sql: string, params: readonly SqlValue[] = []): void {
    this.sql.run(sql, params);
  }

  /** A write that touches `tables`: watchers re-run after it (or after the outermost transaction). */
  /** ids: the rows it changed, when the caller knows them all (see onRows); left out = any row may have changed. */
  write(tables: readonly string[], sql: string, params: readonly SqlValue[] = [], ids: readonly string[] | null = null): void {
    this.sql.run(sql, params);
    this.changed(tables, ids);
  }

  upsert<E>(t: Table<E>, rows: readonly E[], ids: readonly string[] | null = null): void {
    if (rows.length === 0) return;
    const sql = upsertSql(t);
    this.transaction(() => {
      for (const e of rows) this.sql.run(sql, valuesOf(t, e));
      this.changed([t.name], ids);
    });
  }

  /** Kotlin `db.withTransaction { }` (nested calls join the outer one). */
  transaction<R>(block: () => R): R {
    if (this.txDepth > 0) {
      this.txDepth++;
      try {
        return block();
      } finally {
        this.txDepth--;
      }
    }
    this.sql.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    let r: R;
    try {
      r = block();
      this.sql.exec('COMMIT');
    } catch (e) {
      this.sql.exec('ROLLBACK');
      this.dirty.clear();
      // Whatever a listener read inside the transaction is not in the table after all.
      for (const l of [...this.rowListeners]) l.changed(null);
      throw e;
    } finally {
      this.txDepth = 0;
    }
    this.flush();
    return r;
  }

  /** Room's InvalidationTracker: `read` runs now and after every change to one of `tables`, until closed. */
  watch<R>(tables: readonly string[], read: () => R, onValue: (value: R) => void): Closeable {
    const w = { tables: new Set(tables), run: () => onValue(read()) };
    this.watchers.add(w);
    w.run();
    return { close: () => void this.watchers.delete(w) };
  }

  /** Room's clearAllTables: every row of every entity table in one transaction, then a WAL checkpoint and VACUUM. */
  clearAllTables(tables: readonly string[]): void {
    this.transaction(() => {
      for (const t of tables) this.write([t], `DELETE FROM ${q(t)}`);
      if (tables.includes('pantry')) this.write(['pantry'], 'DELETE FROM pantry_counts');
      if (tables.includes('pantry')) this.write(['pantry'], 'DELETE FROM pantry_containers');
      if (tables.includes('pantry')) this.write(['pantry'], 'DELETE FROM pantry_details');
      // The family pantry's copy on this phone (pantry/familyPantry.ts); the family keeps it in the cloud.
      if (tables.includes('pantry')) this.write(['family_pantry'], 'DELETE FROM family_pantry');
      if (tables.includes('cook_log')) this.write(['cook_lab'], 'DELETE FROM cook_lab');
      if (tables.includes('recipes')) this.write(['recipe_tidy'], 'DELETE FROM recipe_tidy');
      // The sync clock's per-document floors (data/syncSeen.ts) belong to the synced data that goes with them.
      if (tables.includes('sync_outbox')) this.writeQuietly('DELETE FROM sync_seen');
    });
    this.sql.all('PRAGMA wal_checkpoint(FULL)');
    this.sql.exec('VACUUM');
  }

  /** Told at once (inside the transaction, before any watcher runs) which rows of `table` a write changed, or null
   * when the write could not say (a bulk statement, a rollback): for a cache that then reads only those rows again
   * instead of the whole table. A write made with writeQuietly is not reported. */
  onRows(table: string, changed: (ids: readonly string[] | null) => void): Closeable {
    const l = { table, changed };
    this.rowListeners.add(l);
    return { close: () => void this.rowListeners.delete(l) };
  }

  private changed(tables: readonly string[], ids: readonly string[] | null = null): void {
    for (const t of tables) this.dirty.add(t);
    if (this.rowListeners.size > 0) {
      for (const l of [...this.rowListeners]) if (tables.includes(l.table)) l.changed(tables.length === 1 ? ids : null);
    }
    if (this.txDepth === 0) this.flush();
  }

  private flush(): void {
    if (this.dirty.size === 0) return;
    const touched = new Set(this.dirty);
    this.dirty.clear();
    for (const w of [...this.watchers]) {
      if (this.watchers.has(w) && [...w.tables].some((t) => touched.has(t))) w.run();
    }
  }
}

// ---------------------------------------------------------------------------------------------- DAOs

export class PhotoNoteDao {
  constructor(private readonly db: RecipeDatabase) {}

  /** @Insert(onConflict = IGNORE). */
  addIfNew(note: PhotoNoteEntity): void {
    this.db.write(['photo_notes'], 'INSERT OR IGNORE INTO `photo_notes` (`key`, `uid`, `kind`, `at`) VALUES (?, ?, ?, ?)', [note.key, note.uid, note.kind, note.at]);
  }

  /** @Upsert. */
  put(note: PhotoNoteEntity): void {
    this.db.upsert(PhotoNotesTable, [note]);
  }

  of(uid: string): PhotoNoteEntity[] {
    return this.db.select(PhotoNotesTable, 'SELECT * FROM photo_notes WHERE uid = ?', [uid]);
  }

  remove(key: string): void {
    this.db.write(['photo_notes'], 'DELETE FROM photo_notes WHERE `key` = ?', [key]);
  }
}

export class RecipeDao {
  constructor(private readonly db: RecipeDatabase) {}

  private box(boxId: string): RecipeEntity[] {
    return this.db.select(RecipesTable, 'SELECT * FROM recipes WHERE isDeleted = 0 AND boxId = ? ORDER BY updatedAt DESC', [boxId]);
  }

  observeBox(boxId: string, onValue: (rows: RecipeEntity[]) => void): Closeable {
    return this.db.watch(['recipes'], () => this.box(boxId), onValue);
  }

  observeAll(onValue: (rows: RecipeEntity[]) => void): Closeable {
    return this.db.watch(['recipes'], () => this.all(), onValue);
  }

  all(): RecipeEntity[] {
    return this.db.select(RecipesTable, 'SELECT * FROM recipes WHERE isDeleted = 0 ORDER BY updatedAt DESC');
  }

  /** The rows of all() (boxId null) or of a box, in their order, ids only: the same statements but for the columns. */
  ids(boxId: string | null): string[] {
    return boxId === null
      ? this.db.column('SELECT id FROM recipes WHERE isDeleted = 0 ORDER BY updatedAt DESC').map(String)
      : this.db.column('SELECT id FROM recipes WHERE isDeleted = 0 AND boxId = ? ORDER BY updatedAt DESC', [boxId]).map(String);
  }

  /** all() or a box, whole rows. */
  rows(boxId: string | null): RecipeEntity[] {
    return boxId === null ? this.all() : this.box(boxId);
  }

  /** Those of ids that are not deleted, in no particular order. */
  byIds(ids: readonly string[]): RecipeEntity[] {
    if (ids.length === 0) return [];
    return this.db.select(RecipesTable, `SELECT * FROM recipes WHERE isDeleted = 0 AND id IN (${placeholders(ids.length)})`, ids);
  }

  observe(id: string, onValue: (row: RecipeEntity | null) => void): Closeable {
    return this.db.watch(['recipes'], () => this.get(id), onValue);
  }

  get(id: string): RecipeEntity | null {
    return this.db.select(RecipesTable, 'SELECT * FROM recipes WHERE id = ? AND isDeleted = 0', [id])[0] ?? null;
  }

  count(): number {
    return this.db.scalar('SELECT COUNT(*) FROM recipes WHERE isDeleted = 0');
  }

  upsert(entity: RecipeEntity): void {
    this.db.upsert(RecipesTable, [entity], [entity.id]);
  }

  upsertAll(entities: readonly RecipeEntity[]): void {
    this.db.upsert(RecipesTable, entities, entities.map((e) => e.id));
  }

  /** This phone's photo only: no updatedAt, no sync flag (local photo paths are never uploaded). */
  setJson(id: string, json: string): void {
    this.db.write(['recipes'], 'UPDATE recipes SET json = ? WHERE id = ?', [json, id], [id]);
  }

  softDelete(id: string, now: number): void {
    this.db.write(['recipes'], 'UPDATE recipes SET isDeleted = 1, pendingSync = 1, updatedAt = ? WHERE id = ?', [now, id], [id]);
  }

  /** Deleted recipes that still name a backed-up photo (their json). */
  deletedWithPhotoRef(): string[] {
    return this.db.column(`SELECT json FROM recipes WHERE isDeleted = 1 AND json LIKE '%"photoRef":"%'`).map(String);
  }

  deletedIds(): string[] {
    return this.db.column('SELECT id FROM recipes WHERE isDeleted = 1').map(String);
  }
}

/**
 * Counted pantry items (2026-11-30) keep their count in a table of their own, `pantry_counts`, beside Room's tables.
 * The `pantry` table is left exactly as Room's version 6 has it: a new column would fail Room's and Flutter's schema
 * check and lock an older build out of the file, while a table they don't know is ignored by both.
 */
// Every side table (this one and the ones below) is made by its baseline migration in sideMigrations.ts, which runs
// before any DAO is built; later changes to them go through that file too.
export { PANTRY_COUNTS_TABLE } from './sideMigrations';

/**
 * Several containers of one thing (Todd 2026-12-01, "two containers of pepper"): an item with two or more keeps the
 * amount left in each as a JSON list ("[1.0,0.4]") in a table of its own, `pantry_containers`, for the same reason as
 * pantry_counts (Room's `pantry` table keeps its version-6 shape; older builds ignore a table they don't know). One row
 * per item, not per container: nothing reads one container alone, and the list syncs as one field.
 */
export { PANTRY_CONTAINERS_TABLE } from './sideMigrations';

/**
 * The brand and the package size (Todd 2026-12-01, "Store it properly", "have a field for quantity and another for
 * note"): `pantry_details`, one row per item that has either, for the same reason as pantry_counts (Room's `pantry`
 * table keeps its version-6 shape, so recipe.db stays at user_version 6 and an older build still opens it; it ignores a
 * table it doesn't know). One table for both: they are read and written together, and more per-item text can join.
 */
/** Same text as pantry/familyPantry.ts FAMILY_PANTRY_TABLE (kept here so this file needs no import from pantry/). */
export { FAMILY_PANTRY_TABLE_SQL, PANTRY_DETAILS_TABLE } from './sideMigrations';

/** An item's brand and package size (null = none). */
export interface PantryDetails {
  readonly brand: string | null;
  readonly quantity: string | null;
}

const NO_DETAILS: PantryDetails = { brand: null, quantity: null };
const textOrNull = (v: unknown): string | null => (v === null || v === undefined || String(v).trim() === '' ? null : String(v));

/** A stored amounts list, or null when it isn't a list of numbers (then the item is one container). */
function amountsFromText(text: string): number[] | null {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null;
  } catch {
    return null;
  }
}

export class PantryDao {
  // pantry_counts, pantry_containers, pantry_details and family_pantry come from their baseline side migrations.
  constructor(private readonly db: RecipeDatabase) {}

  /** id -> brand and package size, for the items that have either. */
  details(): Map<string, PantryDetails> {
    const out = new Map<string, PantryDetails>();
    for (const r of this.db.sql.all('SELECT id, brand, quantity FROM pantry_details')) out.set(String(r['id']), { brand: textOrNull(r['brand']), quantity: textOrNull(r['quantity']) });
    return out;
  }

  detailsOf(id: string): PantryDetails {
    const r = this.db.sql.all('SELECT brand, quantity FROM pantry_details WHERE id = ?', [id])[0];
    return r === undefined ? NO_DETAILS : { brand: textOrNull(r['brand']), quantity: textOrNull(r['quantity']) };
  }

  brandOf(id: string): string | null {
    return this.detailsOf(id).brand;
  }

  /** Sets each item's brand and package size (both blank: the row goes). Pantry watchers re-run. */
  setDetails(entries: readonly (readonly [string, PantryDetails])[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const [id, d] of entries) {
        const brand = d.brand?.trim() || null;
        const quantity = d.quantity?.trim() || null;
        if (brand === null && quantity === null) this.db.write(['pantry'], 'DELETE FROM pantry_details WHERE id = ?', [id]);
        else this.db.write(['pantry'], 'INSERT OR REPLACE INTO pantry_details (id, brand, quantity) VALUES (?, ?, ?)', [id, brand, quantity]);
      }
    });
  }

  /** id -> the amount in each container, for items with two or more (no row = one container). */
  containers(): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const r of this.db.sql.all('SELECT id, amounts FROM pantry_containers')) {
      const a = amountsFromText(String(r['amounts']));
      if (a !== null) out.set(String(r['id']), a);
    }
    return out;
  }

  containersOf(id: string): number[] | null {
    const r = this.db.sql.all('SELECT amounts FROM pantry_containers WHERE id = ?', [id])[0];
    return r === undefined ? null : amountsFromText(String(r['amounts']));
  }

  /** Sets (or, with null, clears) each item's containers. Pantry watchers re-run. */
  setContainers(entries: readonly (readonly [string, readonly number[] | null])[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const [id, amounts] of entries) {
        if (amounts === null) this.db.write(['pantry'], 'DELETE FROM pantry_containers WHERE id = ?', [id]);
        else this.db.write(['pantry'], 'INSERT OR REPLACE INTO pantry_containers (id, amounts) VALUES (?, ?)', [id, JSON.stringify(amounts)]);
      }
    });
  }

  /** id -> count, for the counted items (a row with no count here is on the five bars). */
  counts(): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of this.db.sql.all('SELECT id, `count` FROM pantry_counts')) out.set(String(r['id']), Number(r['count']));
    return out;
  }

  countOf(id: string): number | null {
    const r = this.db.sql.all('SELECT `count` FROM pantry_counts WHERE id = ?', [id])[0];
    return r === undefined ? null : Number(r['count']);
  }

  /** Sets (or, with null, clears) each item's count. Pantry watchers re-run. */
  setCounts(entries: readonly (readonly [string, number | null])[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const [id, count] of entries) {
        if (count === null) this.db.write(['pantry'], 'DELETE FROM pantry_counts WHERE id = ?', [id]);
        else this.db.write(['pantry'], 'INSERT OR REPLACE INTO pantry_counts (id, `count`) VALUES (?, ?)', [id, count]);
      }
    });
  }

  observe(onValue: (rows: PantryEntity[]) => void): Closeable {
    return this.db.watch(['pantry'], () => this.db.select(PantryTable, 'SELECT * FROM pantry WHERE isDeleted = 0 ORDER BY category, name COLLATE NOCASE'), onValue);
  }

  all(): PantryEntity[] {
    return this.db.select(PantryTable, 'SELECT * FROM pantry WHERE isDeleted = 0');
  }

  upsertAll(items: readonly PantryEntity[]): void {
    this.db.upsert(PantryTable, items);
  }

  softDelete(id: string, now: number): void {
    this.db.write(['pantry'], 'UPDATE pantry SET isDeleted = 1, pendingSync = 1, updatedAt = ? WHERE id = ?', [now, id]);
  }
}

export class PlanDao {
  constructor(private readonly db: RecipeDatabase) {}

  observeRange(from: number, to: number, onValue: (rows: PlanEntity[]) => void): Closeable {
    return this.db.watch(['plan'], () => this.range(from, to), onValue);
  }

  range(from: number, to: number): PlanEntity[] {
    return this.db.select(PlanTable, 'SELECT * FROM `plan` WHERE isDeleted = 0 AND epochDay BETWEEN ? AND ? ORDER BY epochDay, updatedAt', [from, to]);
  }

  /** One entry as stored (not deleted), or null. */
  get(id: string): PlanEntity | null {
    return this.db.select(PlanTable, 'SELECT * FROM `plan` WHERE isDeleted = 0 AND id = ?', [id])[0] ?? null;
  }

  upsertAll(items: readonly PlanEntity[]): void {
    this.db.upsert(PlanTable, items);
  }

  softDelete(id: string, now: number): void {
    this.db.write(['plan'], 'UPDATE `plan` SET isDeleted = 1, pendingSync = 1, updatedAt = ? WHERE id = ?', [now, id]);
  }
}

export class GroceryDao {
  constructor(private readonly db: RecipeDatabase) {}

  observe(onValue: (rows: GroceryEntity[]) => void): Closeable {
    return this.db.watch(['grocery'], () => this.all(), onValue);
  }

  all(): GroceryEntity[] {
    return this.db.select(GroceryTable, 'SELECT * FROM grocery WHERE isDeleted = 0 ORDER BY checked, sortOrder');
  }

  upsertAll(items: readonly GroceryEntity[]): void {
    this.db.upsert(GroceryTable, items);
  }

  softDelete(ids: readonly string[], now: number): void {
    if (ids.length === 0) return;
    this.db.write(['grocery'], `UPDATE grocery SET isDeleted = 1, pendingSync = 1, updatedAt = ? WHERE id IN (${placeholders(ids.length)})`, [now, ...ids]);
  }
}

export class CookLogDao {
  constructor(private readonly db: RecipeDatabase) {}

  lastCooked(): LastCooked[] {
    return this.db.sql
      .all('SELECT recipeId, MAX(cookedAt) AS cookedAt FROM cook_log GROUP BY recipeId')
      .map((r) => ({ recipeId: String(r['recipeId']), cookedAt: Number(r['cookedAt']) }));
  }

  upsert(log: CookLogEntity): void {
    this.db.upsert(CookLogTable, [log]);
  }

  /** Each cook's recipe and time from [fromMs] (included) to [toMs] (not included): which planned meals were made
   * (plan/madeMeals.ts). */
  stampsBetween(fromMs: number, toMs: number): { recipeId: string; cookedAt: number }[] {
    return this.db.sql
      .all('SELECT recipeId, cookedAt FROM cook_log WHERE cookedAt >= ? AND cookedAt < ?', [fromMs, toMs])
      .map((r) => ({ recipeId: String(r['recipeId']), cookedAt: Number(r['cookedAt']) }));
  }

  observeFor(recipeId: string, onValue: (rows: CookLogEntity[]) => void): Closeable {
    return this.db.watch(['cook_log'], () => this.db.select(CookLogTable, 'SELECT * FROM cook_log WHERE recipeId = ? ORDER BY cookedAt DESC', [recipeId]), onValue);
  }

  withPhotos(): CookLogEntity[] {
    return this.db.select(CookLogTable, 'SELECT * FROM cook_log WHERE photo IS NOT NULL OR photoRef IS NOT NULL');
  }

  get(id: string): CookLogEntity | null {
    return this.db.select(CookLogTable, 'SELECT * FROM cook_log WHERE id = ?', [id])[0] ?? null;
  }

  of(ids: readonly string[], recipeId: string): CookLogEntity[] {
    if (ids.length === 0) return [];
    return this.db.select(CookLogTable, `SELECT * FROM cook_log WHERE recipeId = ? AND id IN (${placeholders(ids.length)})`, [recipeId, ...ids]);
  }

  dropRefWithPhoto(id: string, ref: string): void {
    this.db.write(['cook_log'], 'UPDATE cook_log SET photoRef = NULL WHERE id = ? AND photoRef = ? AND photo IS NOT NULL', [id, ref]);
  }

  ids(): string[] {
    return this.db.column('SELECT id FROM cook_log').map(String);
  }

  /** Todd's change (1.0.15): every cook, for Export my recipes. */
  all(): CookLogEntity[] {
    return this.db.select(CookLogTable, 'SELECT * FROM cook_log');
  }

  setPhotoRef(id: string, ref: string | null): void {
    this.db.write(['cook_log'], 'UPDATE cook_log SET photoRef = ? WHERE id = ?', [ref, id]);
  }

  idsFor(recipeId: string): string[] {
    return this.db.column('SELECT id FROM cook_log WHERE recipeId = ?', [recipeId]).map(String);
  }

  /** Merging duplicates: the cook history follows the copy that stays (and back again on Undo). */
  move(ids: readonly string[], from: string, to: string): void {
    if (ids.length === 0) return;
    this.db.write(['cook_log'], `UPDATE cook_log SET recipeId = ? WHERE recipeId = ? AND id IN (${placeholders(ids.length)})`, [to, from, ...ids]);
  }
}

/**
 * Cooking lab (2026-12-01): each cook's notes (worked, failed, changes, minutes, occasion) as JSON in a table of its
 * own, `cook_lab`, beside Room's `cook_log`, for the same reason as pantry_counts: a new column would lock an older
 * build out of the file, while a table it doesn't know is ignored.
 */
export { COOK_LAB_TABLE } from './sideMigrations';

export class CookLabDao {
  // cook_lab comes from its baseline side migration (sideMigrations.ts).
  constructor(private readonly db: RecipeDatabase) {}

  /** cook id -> its lab JSON. */
  all(): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of this.db.sql.all('SELECT id, `json` FROM cook_lab')) out.set(String(r['id']), String(r['json']));
    return out;
  }

  /** json null deletes the row. */
  put(id: string, json: string | null): void {
    if (json === null) this.db.write(['cook_lab'], 'DELETE FROM cook_lab WHERE id = ?', [id]);
    else this.db.write(['cook_lab'], 'INSERT INTO cook_lab (id, `json`) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET `json` = excluded.`json`', [id, json]);
  }
}

/**
 * Tidy up's per-recipe flags (Todd, 2026-12-01: "tidy up needs to have a flag on every recipe for what's been done"):
 * which tools already ran on each recipe, as JSON ({"cleanup":1764600000000,...}, tidy/tidyMarks.ts), in a table of
 * its own beside Room's `recipes`, for the same reason as pantry_counts: a new column would lock an older build out of
 * recipe.db, while a table it doesn't know is ignored. `at` is when the row last changed here. Synced as the recipe's
 * `tidy` field (LocalSyncStore).
 */
export { RECIPE_TIDY_TABLE } from './sideMigrations';

export class RecipeTidyDao {
  // recipe_tidy comes from its baseline side migration (sideMigrations.ts).
  constructor(private readonly db: RecipeDatabase) {}

  /** recipe id -> its tools JSON. */
  all(): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of this.db.sql.all('SELECT id, tools FROM recipe_tidy')) out.set(String(r['id']), String(r['tools']));
    return out;
  }

  get(id: string): string | null {
    const r = this.db.sql.all('SELECT tools FROM recipe_tidy WHERE id = ?', [id])[0];
    return r === undefined ? null : String(r['tools']);
  }

  /** tools null deletes the row. Watchers of `recipe_tidy` re-run. */
  put(id: string, tools: string | null, at: number): void {
    if (tools === null) this.db.write(['recipe_tidy'], 'DELETE FROM recipe_tidy WHERE id = ?', [id]);
    else this.db.write(['recipe_tidy'], 'INSERT INTO recipe_tidy (id, tools, `at`) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET tools = excluded.tools, `at` = excluded.`at`', [id, tools, at]);
  }

  /** Flags of recipes no longer on this phone (another account's, after a switch). */
  dropOrphans(): void {
    this.db.write(['recipe_tidy'], 'DELETE FROM recipe_tidy WHERE id NOT IN (SELECT id FROM recipes)');
  }
}

export class MealTrainDao {
  constructor(private readonly db: RecipeDatabase) {}

  observeAll(onValue: (rows: MealTrainEntity[]) => void): Closeable {
    return this.db.watch(['meal_trains'], () => this.db.select(MealTrainsTable, 'SELECT * FROM meal_trains WHERE isDeleted = 0 ORDER BY startEpochDay DESC'), onValue);
  }

  forGroup(groupId: string): MealTrainEntity[] {
    return this.db.select(MealTrainsTable, 'SELECT * FROM meal_trains WHERE isDeleted = 0 AND groupId = ? ORDER BY startEpochDay DESC', [groupId]);
  }

  observeForGroup(groupId: string, onValue: (rows: MealTrainEntity[]) => void): Closeable {
    return this.db.watch(['meal_trains'], () => this.forGroup(groupId), onValue);
  }

  observe(id: string, onValue: (row: MealTrainEntity | null) => void): Closeable {
    return this.db.watch(['meal_trains'], () => this.get(id), onValue);
  }

  get(id: string): MealTrainEntity | null {
    return this.db.select(MealTrainsTable, 'SELECT * FROM meal_trains WHERE id = ? AND isDeleted = 0', [id])[0] ?? null;
  }

  upsert(train: MealTrainEntity): void {
    this.db.upsert(MealTrainsTable, [train]);
  }

  softDelete(id: string, now: number): void {
    this.db.write(['meal_trains'], 'UPDATE meal_trains SET isDeleted = 1, pendingSync = 1, updatedAt = ? WHERE id = ?', [now, id]);
  }

  observeSlots(trainId: string, onValue: (rows: MealTrainSlotEntity[]) => void): Closeable {
    return this.db.watch(['meal_train_slots'], () => this.slots(trainId), onValue);
  }

  slots(trainId: string): MealTrainSlotEntity[] {
    return this.db.select(MealTrainSlotsTable, 'SELECT * FROM meal_train_slots WHERE isDeleted = 0 AND trainId = ? ORDER BY epochDay', [trainId]);
  }

  upsertSlots(slots: readonly MealTrainSlotEntity[]): void {
    this.db.upsert(MealTrainSlotsTable, slots);
  }

  softDeleteSlot(id: string, now: number): void {
    this.db.write(['meal_train_slots'], 'UPDATE meal_train_slots SET isDeleted = 1, pendingSync = 1, updatedAt = ? WHERE id = ?', [now, id]);
  }

  pendingTrains(): MealTrainEntity[] {
    return this.db.select(MealTrainsTable, 'SELECT * FROM meal_trains WHERE pendingSync = 1');
  }

  getIncludingDeleted(id: string): MealTrainEntity | null {
    return this.db.select(MealTrainsTable, 'SELECT * FROM meal_trains WHERE id = ?', [id])[0] ?? null;
  }

  pendingSlots(): MealTrainSlotEntity[] {
    return this.db.select(MealTrainSlotsTable, 'SELECT * FROM meal_train_slots WHERE pendingSync = 1');
  }

  markTrainSynced(id: string, upTo: number): void {
    this.db.write(['meal_trains'], 'UPDATE meal_trains SET pendingSync = 0 WHERE id = ? AND updatedAt <= ?', [id, upTo]);
  }

  markSlotSynced(id: string, upTo: number): void {
    this.db.write(['meal_train_slots'], 'UPDATE meal_train_slots SET pendingSync = 0 WHERE id = ? AND updatedAt <= ?', [id, upTo]);
  }
}

// DRAINABLE_COUNT / OWN_PATH / NOT_OWN_PATH spelled out, with every :uid bound in place.
const OWN_PATH = "substr(collection, 1, length(?) + 7) = 'users/' || ? || '/'";
const NOT_OWN_PATH = "substr(collection, 1, 6) = 'users/' AND substr(collection, 1, length(?) + 7) != 'users/' || ? || '/'";
const DRAINABLE = `${OWN_PATH} OR (substr(collection, 1, 6) != 'users/' AND (writerUid IS NULL OR writerUid = ?))`;

export class SyncOutboxDao {
  constructor(private readonly db: RecipeDatabase) {}

  /** @Insert: returns the new row id. An id of 0 means "not set", so SQLite picks the next AUTOINCREMENT id. */
  enqueue(item: SyncOutboxEntity): number {
    const withId = item.id !== 0;
    const cols = ['collection', 'docId', 'fieldsJson', 'createdAt', 'attempts', 'writerUid'];
    const values: SqlValue[] = [item.collection, item.docId, item.fieldsJson, item.createdAt, item.attempts, item.writerUid];
    if (withId) {
      cols.unshift('id');
      values.unshift(item.id);
    }
    return this.db.transaction(() => {
      this.db.write(['sync_outbox'], `INSERT INTO sync_outbox (${cols.map(q).join(', ')}) VALUES (${placeholders(cols.length)})`, values);
      return this.db.scalar('SELECT last_insert_rowid()');
    });
  }

  /** Oldest first. */
  next(limit: number): SyncOutboxEntity[] {
    return this.db.select(SyncOutboxTable, 'SELECT * FROM sync_outbox ORDER BY id LIMIT ?', [limit]);
  }

  observeCount(onValue: (n: number) => void): Closeable {
    return this.db.watch(['sync_outbox'], () => this.count(), onValue);
  }

  count(): number {
    return this.db.scalar('SELECT COUNT(*) FROM sync_outbox');
  }

  delete(ids: readonly number[]): void {
    if (ids.length === 0) return;
    this.db.write(['sync_outbox'], `DELETE FROM sync_outbox WHERE id IN (${placeholders(ids.length)})`, ids);
  }

  markAttempt(id: number): void {
    this.db.write(['sync_outbox'], 'UPDATE sync_outbox SET attempts = attempts + 1 WHERE id = ?', [id]);
  }

  /** Everything (local data wipe). */
  clear(): void {
    this.db.write(['sync_outbox'], 'DELETE FROM sync_outbox');
  }

  /** Rows uid may push now: its own `users/{uid}/...` paths and other paths it wrote (or untagged). */
  observeCountFor(uid: string, onValue: (n: number) => void): Closeable {
    return this.db.watch(['sync_outbox'], () => this.countFor(uid), onValue);
  }

  countFor(uid: string): number {
    return this.db.scalar(`SELECT COUNT(*) FROM sync_outbox WHERE ${DRAINABLE}`, [uid, uid, uid]);
  }

  /** Oldest first, after afterId. */
  nextAfter(afterId: number, limit: number): SyncOutboxEntity[] {
    return this.db.select(SyncOutboxTable, 'SELECT * FROM sync_outbox WHERE id > ? ORDER BY id LIMIT ?', [afterId, limit]);
  }

  /** Sign-out: untagged non-`users/` writes belonged to the account that was signed in. */
  tagUntagged(uid: string): void {
    this.db.write(['sync_outbox'], "UPDATE sync_outbox SET writerUid = ? WHERE writerUid IS NULL AND substr(collection, 1, 6) != 'users/'", [uid]);
  }

  /** Drops queued `users/{x}/...` writes for every x except uid. */
  deleteUserPathsExcept(uid: string): void {
    this.db.write(['sync_outbox'], `DELETE FROM sync_outbox WHERE ${NOT_OWN_PATH}`, [uid, uid]);
  }

  countForDoc(collection: string, docId: string): number {
    return this.db.scalar('SELECT COUNT(*) FROM sync_outbox WHERE collection = ? AND docId = ?', [collection, docId]);
  }

  docIds(collection: string): string[] {
    return this.db.column('SELECT DISTINCT docId FROM sync_outbox WHERE collection = ?', [collection]).map(String);
  }

  /** @Upsert. */
  markOwned(rows: readonly SyncOwnedEntity[]): void {
    this.db.upsert(SyncOwnedTable, rows);
  }

  ownedByOthers(table: string, uid: string): string[] {
    return this.db.column('SELECT docId FROM sync_owned WHERE `tableName` = ? AND uid != ?', [table, uid]).map(String);
  }

  othersRows(table: string, uid: string): SyncOwnedEntity[] {
    return this.db.select(SyncOwnedTable, 'SELECT * FROM sync_owned WHERE `tableName` = ? AND uid != ?', [table, uid]);
  }

  othersQueued(uid: string): OutboxDoc[] {
    return this.db.sql
      .all(`SELECT DISTINCT collection, docId FROM sync_outbox WHERE ${NOT_OWN_PATH}`, [uid, uid])
      .map((r) => ({ collection: String(r['collection']), docId: String(r['docId']) }));
  }

  isOwned(table: string, docId: string): number {
    return this.db.scalar('SELECT COUNT(*) FROM sync_owned WHERE `tableName` = ? AND docId = ?', [table, docId]);
  }

  /** Its never-sent rows are offered again now. */
  forgetNeverSent(uid: string): void {
    this.db.write(['sync_owned'], "DELETE FROM sync_owned WHERE uid = ? AND substr(`tableName`, -1) = '!'", [uid]);
  }

  /** Cooks nobody has claimed, of a recipe that is another account's: that account's. */
  leaveCooksToOthers(uid: string): void {
    this.db.write(
      ['cook_log'],
      "UPDATE cook_log SET ownerUid = (SELECT o.uid FROM sync_owned o WHERE o.docId = cook_log.recipeId AND o.`tableName` IN ('recipes', 'recipes!') AND o.uid != ? LIMIT 1) " +
        "WHERE ownerUid IS NULL AND recipeId IN (SELECT docId FROM sync_owned WHERE `tableName` IN ('recipes', 'recipes!') AND uid != ?)",
      [uid, uid],
    );
  }

  /** Cooks made signed out, of a recipe that is here: uid's from now on. */
  claimCooks(uid: string): void {
    this.db.write(['cook_log'], 'UPDATE cook_log SET ownerUid = ? WHERE ownerUid IS NULL AND recipeId IN (SELECT id FROM recipes)', [uid]);
  }

  forgetOwnersExcept(uid: string): void {
    this.db.write(['sync_owned'], "DELETE FROM sync_owned WHERE uid != ? AND substr(`tableName`, -1) != '!'", [uid]);
  }

  private deleteOwnedByOthers(table: string, uid: string): void {
    this.db.write([table], `DELETE FROM ${q(table)} WHERE id IN (SELECT docId FROM sync_owned WHERE \`tableName\` = '${table}' AND uid != ?)`, [uid]);
  }

  deleteRecipesOwnedByOthers(uid: string): void {
    this.deleteOwnedByOthers('recipes', uid);
  }

  deletePantryOwnedByOthers(uid: string): void {
    this.deleteOwnedByOthers('pantry', uid);
  }

  deletePlanOwnedByOthers(uid: string): void {
    this.deleteOwnedByOthers('plan', uid);
  }

  deleteGroceryOwnedByOthers(uid: string): void {
    this.deleteOwnedByOthers('grocery', uid);
  }
}
