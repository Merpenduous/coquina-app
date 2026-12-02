// Versioned migrations for recipe.db's SIDE tables: the tables the Expo app keeps beside Room's ten (pantry_counts,
// pantry_containers, pantry_details, family_pantry, cook_lab, recipe_tidy, ...).
//
// Why a second version number. recipe.db's `PRAGMA user_version` stays at 6 (roomSchema.ts): Room and Flutter refuse
// a higher one, and they check the shape of Room's own tables, so those ten tables never change. Tables they don't
// know are ignored by both, which is why every new piece of phone data went into a side table. Until now each side
// table was made with `CREATE TABLE IF NOT EXISTS` when its DAO was built, which works only while tables are ADDED:
// there was no version to branch on for a new column, an index or a data fix. This file is that version.
//
// How it works.
// - `schema_migrations (id, name, appliedAt)` lists the side migrations that ran on this file. It is a side table
//   itself, so older builds ignore it.
// - SIDE_MIGRATIONS is an ordered list with fixed, increasing ids. runSideMigrations (called when RecipeDatabase is
//   built, i.e. at every app start, before any DAO reads) runs each one not yet listed, oldest first, each in its own
//   SAVEPOINT together with the row that records it: a migration and its record land together or not at all.
// - Ids 1..6 are the BASELINE: the side tables that existed before this file, with exactly the statements that made
//   them. On a phone that already has them they are no-ops (IF NOT EXISTS) and are just recorded.
// - A migration that throws is rolled back, reported in the result and in `lastSideMigrationProblem`, and stops the
//   run (later ones depend on earlier ones). Nothing is thrown at the app: the next start tries again.
// - Ids in schema_migrations that this build doesn't know (a newer build ran, then an older OTA came back) are left
//   alone and reported. That is safe only because migrations are additive: see the rules below.
//
// Rules for a new migration (append to SIDE_MIGRATIONS; never edit, reorder or remove a shipped one):
// 1. Take the next id. Give it a short name. Write `up` in plain SQL through SqlPort (JS only: no native change).
// 2. Idempotent: running it on a file that already has its change must do nothing (IF NOT EXISTS, addColumnIfMissing
//    below, UPDATE ... WHERE that matches only unfixed rows). A crash between the change and its record is then
//    harmless.
// 3. Additive, so an older build (or an OTA rollback) still works on the migrated file: new tables, new NULLable or
//    DEFAULTed columns, new indexes, data fixes old code can read. Never drop or rename a column an older build reads.
// 4. Side tables only. Never touch Room's ten tables' shape or user_version (roomSchema.ts owns those; changing them
//    is the separate, deliberate move to an Expo-owned version 7).
// 5. Add the table to RecipeDatabase.clearAllTables when its rows belong to the account (a local wipe empties it).
// 6. Test it on a fresh file, on a file with every earlier migration applied, and on one that already has the change.
import type { SqlPort } from './sqlPort';

export interface SideMigration {
  /** Fixed for ever once shipped; strictly increasing through SIDE_MIGRATIONS. */
  readonly id: number;
  readonly name: string;
  readonly up: (db: SqlPort) => void;
}

export interface SideMigrationResult {
  /** Ids run (and recorded) by this call, in order. */
  readonly applied: readonly number[];
  /** The migration that threw, with its message; it and every later one were left for the next start. */
  readonly failed: { readonly id: number; readonly name: string; readonly message: string } | null;
  /** Ids recorded in the file that this build doesn't know (a newer build ran here). */
  readonly unknown: readonly number[];
}

export const SCHEMA_MIGRATIONS_TABLE =
  'CREATE TABLE IF NOT EXISTS `schema_migrations` (`id` INTEGER NOT NULL, `name` TEXT NOT NULL, `appliedAt` INTEGER NOT NULL, PRIMARY KEY(`id`))';

// The baseline statements, byte for byte as the DAOs ran them before this file (recipeDatabase.ts re-exports them).
export const PANTRY_COUNTS_TABLE =
  'CREATE TABLE IF NOT EXISTS `pantry_counts` (`id` TEXT NOT NULL, `count` INTEGER NOT NULL, PRIMARY KEY(`id`))';
export const PANTRY_CONTAINERS_TABLE =
  'CREATE TABLE IF NOT EXISTS `pantry_containers` (`id` TEXT NOT NULL, `amounts` TEXT NOT NULL, PRIMARY KEY(`id`))';
export const PANTRY_DETAILS_TABLE =
  'CREATE TABLE IF NOT EXISTS `pantry_details` (`id` TEXT NOT NULL, `brand` TEXT, `quantity` TEXT, PRIMARY KEY(`id`))';
export const FAMILY_PANTRY_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS `family_pantry` (`familyId` TEXT NOT NULL, `id` TEXT NOT NULL, `fields` TEXT NOT NULL, `ts` TEXT NOT NULL, `pending` INTEGER NOT NULL, PRIMARY KEY(`familyId`, `id`))';
export const COOK_LAB_TABLE = 'CREATE TABLE IF NOT EXISTS `cook_lab` (`id` TEXT NOT NULL, `json` TEXT NOT NULL, PRIMARY KEY(`id`))';
export const RECIPE_TIDY_TABLE =
  'CREATE TABLE IF NOT EXISTS `recipe_tidy` (`id` TEXT NOT NULL, `tools` TEXT NOT NULL, `at` INTEGER NOT NULL, PRIMARY KEY(`id`))';

/** The newest stamp known per synced document (data/syncSeen.ts; SY-1, the sync clock's per-document rule). */
export const SYNC_SEEN_TABLE =
  'CREATE TABLE IF NOT EXISTS `sync_seen` (`path` TEXT NOT NULL, `docId` TEXT NOT NULL, `ts` INTEGER NOT NULL, PRIMARY KEY(`path`, `docId`))';

const exec = (sql: string) => (db: SqlPort): void => db.exec(sql);

/** The side migrations, oldest first. Append only (see the rules at the top). */
export const SIDE_MIGRATIONS: readonly SideMigration[] = [
  // Baseline (2026-12-02): the side tables made by their DAOs before migrations existed.
  { id: 1, name: 'baseline pantry_counts', up: exec(PANTRY_COUNTS_TABLE) },
  { id: 2, name: 'baseline pantry_containers', up: exec(PANTRY_CONTAINERS_TABLE) },
  { id: 3, name: 'baseline pantry_details', up: exec(PANTRY_DETAILS_TABLE) },
  { id: 4, name: 'baseline family_pantry', up: exec(FAMILY_PANTRY_TABLE_SQL) },
  { id: 5, name: 'baseline cook_lab', up: exec(COOK_LAB_TABLE) },
  { id: 6, name: 'baseline recipe_tidy', up: exec(RECIPE_TIDY_TABLE) },
  // 2026-12-02 (SY-1): the sync clock's per-document floor. Starts empty; filled as server copies are applied.
  { id: 7, name: 'sync_seen', up: exec(SYNC_SEEN_TABLE) },
];

/** The newest side-schema id this build knows. */
export const SIDE_SCHEMA_VERSION = SIDE_MIGRATIONS[SIDE_MIGRATIONS.length - 1]!.id;

/** What the last run at startup could not do (null = nothing went wrong), for a diagnostics line. */
export let lastSideMigrationProblem: SideMigrationResult['failed'] = null;

const quoteId = (name: string): string => '`' + name.replaceAll('`', '``') + '`';

/** True when table has column (PRAGMA table_info). False when the table doesn't exist. */
export function hasColumn(db: SqlPort, table: string, column: string): boolean {
  return db.all(`PRAGMA table_info(${quoteId(table)})`).some((r) => r['name'] === column);
}

/** `ALTER TABLE ... ADD COLUMN`, skipped when the column is already there (the idempotent form a migration needs).
 * definition is the column's type and constraints, e.g. "TEXT" or "INTEGER NOT NULL DEFAULT 0". */
export function addColumnIfMissing(db: SqlPort, table: string, column: string, definition: string): void {
  if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${quoteId(table)} ADD COLUMN ${quoteId(column)} ${definition}`);
}

/** Throws when ids are not positive integers in strictly increasing order: a programming error, caught by the tests. */
export function checkSideMigrations(list: readonly SideMigration[]): void {
  let prev = 0;
  for (const m of list) {
    if (!Number.isInteger(m.id) || m.id <= prev) throw new Error(`side migration ids must increase: ${m.id} after ${prev}`);
    prev = m.id;
  }
}

/** The ids recorded in schema_migrations (none when the table doesn't exist yet). */
export function appliedSideMigrations(db: SqlPort): number[] {
  const exists = db.all("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").length > 0;
  if (!exists) return [];
  return db.all('SELECT id FROM schema_migrations ORDER BY id').map((r) => Number(r['id']));
}

/**
 * Brings the side tables up to date: every migration of list not yet recorded in schema_migrations, in order, each in
 * its own SAVEPOINT with its record (so it also works when a transaction is already open). Never throws for a failing
 * migration (see the top of the file); throws only when list itself is malformed. user_version is never touched.
 */
export function runSideMigrations(db: SqlPort, list: readonly SideMigration[] = SIDE_MIGRATIONS, now: () => number = () => Date.now()): SideMigrationResult {
  checkSideMigrations(list);
  db.exec(SCHEMA_MIGRATIONS_TABLE);
  const done = new Set(appliedSideMigrations(db));
  const known = new Set(list.map((m) => m.id));
  const unknown = [...done].filter((id) => !known.has(id)).sort((a, b) => a - b);
  const applied: number[] = [];
  let failed: SideMigrationResult['failed'] = null;
  for (const m of list) {
    if (done.has(m.id)) continue;
    const sp = `side_migration_${m.id}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      m.up(db);
      db.run('INSERT INTO schema_migrations (id, name, appliedAt) VALUES (?, ?, ?)', [m.id, m.name, now()]);
      db.exec(`RELEASE ${sp}`);
      applied.push(m.id);
    } catch (e) {
      try {
        db.exec(`ROLLBACK TO ${sp}`);
        db.exec(`RELEASE ${sp}`);
      } catch {
        // the savepoint is gone with a failed outer transaction; nothing more to undo here
      }
      failed = { id: m.id, name: m.name, message: e instanceof Error ? e.message : String(e) };
      break;
    }
  }
  lastSideMigrationProblem = failed;
  return { applied, failed, unknown };
}
