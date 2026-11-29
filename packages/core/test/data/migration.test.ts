// Twin of coquina_flutter test/data/migration_test.dart (Kotlin MigrationTest.kt, 8 tests): real schema migrations
// against Room's exported schemas 1..6. createKotlinDatabase / runMigrationsAndValidate are the twins of
// support/kotlin_db.dart (MigrationTestHelper). The DAO checks of the Dart tests are plain SQL here until the DAOs
// land; the "Room reads" tests open the file with prepareRoomDatabase, which runs every migration it needs.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { SqlPort } from '../../src/data/sqlPort';
import { planSlotFromRecipeJson, prepareRoomDatabase, readTableShape, RoomMigrations, RoomSchema, userVersion, type TableShape } from '../../src/data/roomSchema';
import { nodeSql as openSql } from './nodeSql';

type Db = SqlPort & { close(): void };
const open: Db[] = [];
const nodeSql = (path?: string): Db => {
  const db = openSql(path);
  open.push(db);
  return db;
};

interface RoomExport {
  database: { entities: { tableName: string; createSql: string; indices?: { createSql: string }[] }[]; setupQueries: string[] };
}
const exported = (v: number): RoomExport['database'] =>
  (JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'room_schemas', `${v}.json`), 'utf8')) as RoomExport).database;

/** Every statement Room's createAllTables ran for version, then its setup queries. */
function roomCreateStatements(version: number): string[] {
  const db = exported(version);
  const out: string[] = [];
  for (const e of db.entities) {
    out.push(e.createSql.replaceAll('${TABLE_NAME}', e.tableName));
    for (const i of e.indices ?? []) out.push(i.createSql.replaceAll('${TABLE_NAME}', e.tableName));
  }
  return [...out, ...db.setupQueries];
}

/** MigrationTestHelper.createDatabase(version): WAL, android_metadata, user_version. */
function createKotlinDatabase(path: string, version: number): Db {
  const db = nodeSql(path);
  db.all('PRAGMA journal_mode=WAL');
  db.exec('CREATE TABLE IF NOT EXISTS android_metadata (locale TEXT)');
  db.exec("INSERT INTO android_metadata (locale) VALUES ('en_US')");
  db.exec('BEGIN');
  for (const sql of roomCreateStatements(version)) db.exec(sql);
  db.exec(`PRAGMA user_version = ${version}`);
  db.exec('COMMIT');
  return db;
}

function roomShapes(version: number): Map<string, TableShape> {
  const scratch = nodeSql();
  for (const sql of roomCreateStatements(version)) scratch.exec(sql);
  return new Map(exported(version).entities.map((e) => [e.tableName, readTableShape(scratch, e.tableName)!]));
}

/** MigrationTestHelper.runMigrationsAndValidate(version, migrations). */
function runMigrationsAndValidate(path: string, version: number, migrations: ((db: SqlPort) => void)[]): Db {
  const db = nodeSql(path);
  db.exec('BEGIN');
  try {
    for (const m of migrations) m(db);
    const want = roomShapes(version);
    const have = db
      .all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('android_metadata', 'room_master_table', 'sqlite_sequence')")
      .map((r) => String(r['name']))
      .sort();
    expect(have).toEqual([...want.keys()].sort());
    for (const [t, shape] of want) expect(readTableShape(db, t), t).toEqual(shape);
    db.exec(RoomSchema.createMasterTable);
    db.exec(RoomSchema.insertIdentity(RoomSchema.identityHashes[version]!));
    db.exec(`PRAGMA user_version = ${version}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return db;
}

const count = (db: SqlPort, table: string): number => Number(db.all(`SELECT COUNT(*) AS n FROM ${table}`)[0]!['n']);

const insertRecipe = (db: SqlPort, id: string, json: string): void =>
  db.run(
    'INSERT INTO recipes (id, boxId, title, searchText, favorite, json, createdAt, updatedAt, isDeleted, pendingSync, remoteId) ' +
      "VALUES (?, 'my-box', ?, ?, 0, ?, 1, 2, 0, 0, NULL)",
    [id, id, id, json],
  );

const insertPlan = (db: SqlPort, id: string, recipeId: string | null, kind = 'RECIPE'): void =>
  db.run(
    'INSERT INTO plan (id, epochDay, kind, title, recipeId, servings, note, makesExtra, updatedAt, isDeleted, pendingSync) ' +
      'VALUES (?, 20000, ?, ?, ?, NULL, NULL, 0, 7, 0, 0)',
    [id, kind, id, recipeId],
  );

let dir: string;
let dbFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-migration-'));
  dbFile = join(dir, 'recipe.db');
});
afterEach(() => {
  for (const db of open.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

/** Room.databaseBuilder with ALL_MIGRATIONS: the app's own open. */
function openLikeTheApp(): Db {
  const db = nodeSql(dbFile);
  const r = prepareRoomDatabase(db, nodeSql());
  expect(r.migrated).toBe(true);
  expect(userVersion(db)).toBe(6);
  return db;
}

test('migrate1To2KeepsRecipesAndAddsNewTables', () => {
  const before = createKotlinDatabase(dbFile, 1);
  before.exec(
    'INSERT INTO recipes (id, boxId, title, searchText, favorite, json, createdAt, updatedAt, isDeleted, pendingSync, remoteId) ' +
      "VALUES ('r1', 'mine', 'Tomato soup', 'tomato soup', 1, '{}', 1, 2, 0, 1, NULL)",
  );
  before.exec(
    'INSERT INTO pantry (id, name, category, level, note, usesSinceRestock, updatedAt, isDeleted, pendingSync) ' +
      "VALUES ('p1', 'Salt', 'SPICES', 'FULL', NULL, 0, 3, 0, 1)",
  );
  before.close();
  const db = runMigrationsAndValidate(dbFile, 2, [RoomMigrations.migration1To2]);
  const r = db.all("SELECT title, favorite FROM recipes WHERE id = 'r1'");
  expect(r).toHaveLength(1);
  expect(r[0]!['title']).toBe('Tomato soup');
  expect(Number(r[0]!['favorite'])).toBe(1);
  expect(count(db, 'pantry')).toBe(1);
  db.exec("INSERT INTO sync_outbox (collection, docId, fieldsJson, createdAt, attempts) VALUES ('users/u/recipes', 'r1', '{}', 5, 0)");
  expect(count(db, 'sync_outbox')).toBe(1);
  expect(count(db, 'meal_trains')).toBe(0);
  expect(count(db, 'meal_train_slots')).toBe(0);
});

test('migrate2To3KeepsTheOutboxAndAddsWriterAndOwnership', () => {
  const before = createKotlinDatabase(dbFile, 2);
  before.exec("INSERT INTO sync_outbox (collection, docId, fieldsJson, createdAt, attempts) VALUES ('groups/g/mealTrains', 't1', '{}', 5, 2)");
  before.close();
  const db = runMigrationsAndValidate(dbFile, 3, [RoomMigrations.migration2To3]);
  const r = db.all('SELECT docId, attempts, writerUid FROM sync_outbox');
  expect(r).toHaveLength(1);
  expect(r[0]!['docId']).toBe('t1');
  expect(Number(r[0]!['attempts'])).toBe(2);
  expect(r[0]!['writerUid']).toBeNull();
  db.exec("INSERT INTO sync_owned (tableName, docId, uid) VALUES ('recipes', 'r1', 'u1')");
  expect(count(db, 'sync_owned')).toBe(1);
});

test('migrate3To4TurnsPantryLevelsIntoFractions', () => {
  const before = createKotlinDatabase(dbFile, 3);
  const levels = ['FULL', 'HALF', 'LOW', 'OUT', 'BOGUS'];
  levels.forEach((level, i) =>
    before.run(
      'INSERT INTO pantry (id, name, category, level, note, usesSinceRestock, updatedAt, isDeleted, pendingSync) ' +
        "VALUES (?, ?, 'SPICES', ?, NULL, ?, 7, 0, 0)",
      [`p${i}`, `Item ${i}`, level, i],
    ),
  );
  before.close();
  const db = runMigrationsAndValidate(dbFile, 4, [RoomMigrations.migration3To4]);
  const rows = db.all('SELECT level, fraction, usesSinceRestock, pendingSync FROM pantry ORDER BY id');
  for (const r of rows) expect(Number(r['pendingSync'])).toBe(0); // a migration is not a user edit: nothing to upload
  expect(rows.map((r) => [r['level'], Number(r['fraction'])])).toEqual([
    ['FULL', 1.0],
    ['HALF', 0.66],
    ['LOW', 0.33],
    ['OUT', 0.0],
    ['BOGUS', 1.0],
  ]);
});

test('migrate4To5GivesEveryPlanEntryACourse', () => {
  const before = createKotlinDatabase(dbFile, 4);
  insertRecipe(before, 'r-lunch', '{"id":"r-lunch","title":"Frittata","courses":["LUNCH","DINNER"]}');
  insertRecipe(before, 'r-snack', '{"id":"r-snack","title":"Popcorn","courses":["snacks"]}');
  insertRecipe(before, 'r-dessert', '{"id":"r-dessert","title":"Pie","courses":["DESSERT","LUNCH"]}');
  insertRecipe(before, 'r-none', '{"id":"r-none","title":"Rice"}');
  insertRecipe(before, 'r-bad', 'not json');
  insertPlan(before, 'p-lunch', 'r-lunch');
  insertPlan(before, 'p-snack', 'r-snack');
  insertPlan(before, 'p-dessert', 'r-dessert');
  insertPlan(before, 'p-none', 'r-none');
  insertPlan(before, 'p-bad', 'r-bad');
  insertPlan(before, 'p-missing', 'r-gone');
  insertPlan(before, 'p-note', null, 'NOTE');
  before.close();
  const db = runMigrationsAndValidate(dbFile, 5, [RoomMigrations.migration4To5]);
  const got: Record<string, unknown> = {};
  for (const r of db.all('SELECT id, course, pendingSync, updatedAt FROM plan')) {
    got[String(r['id'])] = r['course'];
    expect(Number(r['pendingSync'])).toBe(0); // a migration is not a user edit: nothing to upload
    expect(Number(r['updatedAt'])).toBe(7);
  }
  expect(got).toEqual({
    'p-lunch': 'LUNCH',
    'p-snack': 'SNACK',
    'p-dessert': 'DINNER',
    'p-none': 'DINNER',
    'p-bad': 'DINNER',
    'p-missing': 'DINNER',
    'p-note': 'DINNER',
  });
});

test('migrate5To6AddsPhotoBackupAndKeepsCooks', () => {
  const before = createKotlinDatabase(dbFile, 5);
  before.exec("INSERT INTO cook_log (id, recipeId, cookedAt, rating, note, photo) VALUES ('c1', 'r1', 9, 5, 'yum', 'file:///x.jpg')");
  before.exec("INSERT INTO cook_log (id, recipeId, cookedAt) VALUES ('c2', 'sample-shakshuka', 9), ('c3', 'ct_g_s', 9), ('c4', 'r_ct_', 9)");
  before.close();
  runMigrationsAndValidate(dbFile, 6, [RoomMigrations.migration5To6]).close();
  const db = nodeSql(dbFile);
  expect(prepareRoomDatabase(db, nodeSql()).migrated).toBe(false); // already 6, identity checks out
  const withPhotos = db.all('SELECT * FROM cook_log WHERE photo IS NOT NULL OR photoRef IS NOT NULL');
  expect(withPhotos.map((r) => [r['id'], r['recipeId'], Number(r['cookedAt']), Number(r['rating']), r['note'], r['photo'], r['photoRef']])).toEqual([
    ['c1', 'r1', 9, 5, 'yum', 'file:///x.jpg', null],
  ]);
  expect(['c1', 'c2', 'c3', 'c4'].map((id) => db.all('SELECT ownerUid FROM cook_log WHERE id = ?', [id])[0]!['ownerUid'])).toEqual([null, '', '', null]);
  db.run('INSERT OR IGNORE INTO photo_notes (`key`, uid, kind, at) VALUES (?, ?, ?, ?)', ['k', 'u', 'DELETE', 1]);
  db.run('INSERT OR IGNORE INTO photo_notes (`key`, uid, kind, at) VALUES (?, ?, ?, ?)', ['k', 'u', 'DELETE', 2]);
  expect(db.all("SELECT at FROM photo_notes WHERE uid = 'u'").map((r) => Number(r['at']))).toEqual([1]);
});

test('roomReadsMigratedPlanCourses', () => {
  const before = createKotlinDatabase(dbFile, 4);
  insertRecipe(before, 'r-oats', '{"id":"r-oats","title":"Oats","courses":["BREAKFAST"]}');
  insertPlan(before, 'p1', 'r-oats');
  before.close();
  const db = openLikeTheApp();
  expect(db.all('SELECT course FROM plan').map((r) => r['course'])).toEqual(['BREAKFAST']);
});

test('roomReadsMigratedFractionsBackInTheirBuckets', () => {
  const before = createKotlinDatabase(dbFile, 3);
  before.exec(
    'INSERT INTO pantry (id, name, category, level, note, usesSinceRestock, updatedAt, isDeleted, pendingSync) ' +
      "VALUES ('p1', 'Cumin', 'SPICES', 'LOW', NULL, 2, 7, 0, 0)",
  );
  before.close();
  const db = openLikeTheApp();
  const row = db.all('SELECT level, fraction FROM pantry')[0]!;
  expect(row['level']).toBe('LOW');
  expect(Number(row['fraction'])).toBeCloseTo(0.33, 9);
});

test('roomOpensAMigratedDatabaseAndTheNewTablesWork', () => {
  createKotlinDatabase(dbFile, 1).close();
  const db = openLikeTheApp();
  db.exec(
    'INSERT INTO meal_trains VALUES ' +
      "('t1', 'g1', 'u1', 'The Parkers', NULL, '5-6 pm', 4, 'nuts', NULL, 20000, 20013, 21, 1, 1, 1, 0, 1, NULL)",
  );
  db.exec(
    'INSERT INTO meal_train_slots VALUES ' +
      "('s2', 't1', 20002, NULL, NULL, NULL, NULL, 0, NULL, 1, 0, 1), ('s1', 't1', 20000, 'u2', 'Sam', 'Lasagna', NULL, 0, NULL, 1, 0, 1)",
  );
  expect(db.all('SELECT id FROM meal_train_slots WHERE isDeleted = 0 AND trainId = ? ORDER BY epochDay', ['t1']).map((r) => r['id'])).toEqual(['s1', 's2']);
  db.run("INSERT INTO sync_outbox (collection, docId, fieldsJson, createdAt, attempts, writerUid) VALUES ('users/u1/recipes', 'r1', '{}', 1, 0, NULL)");
  expect(count(db, 'sync_outbox')).toBe(1);
  expect(db.all('SELECT identity_hash FROM room_master_table WHERE id = 42')[0]!['identity_hash']).toBe(RoomSchema.identityHash);
});

test('every older version migrates in one open to the version-6 schema, rows intact', () => {
  for (const v of [1, 2, 3, 4, 5]) {
    const path = join(dir, `v${v}.db`);
    const before = createKotlinDatabase(path, v);
    insertRecipe(before, 'r1', '{"id":"r1","title":"Soup"}');
    before.close();
    const db = nodeSql(path);
    expect(prepareRoomDatabase(db, nodeSql())).toEqual({ versionBefore: v, created: false, migrated: true });
    expect(count(db, 'recipes')).toBe(1);
    for (const [t, shape] of roomShapes(6)) expect(readTableShape(db, t), `v${v} ${t}`).toEqual(shape);
    db.close();
  }
});

test('planSlotFromRecipeJson reads raw course names', () => {
  expect(planSlotFromRecipeJson(null)).toBe('DINNER');
  expect(planSlotFromRecipeJson('[1]')).toBe('DINNER');
  expect(planSlotFromRecipeJson('{"courses":"LUNCH"}')).toBe('DINNER');
  expect(planSlotFromRecipeJson('{"courses":[3,"BREAKFAST"]}')).toBe('BREAKFAST');
});
