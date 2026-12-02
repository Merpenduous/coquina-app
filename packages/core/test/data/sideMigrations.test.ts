// The side-table migrations (sideMigrations.ts): fresh installs, phones that already have every side table from before
// the framework, partly migrated files, failures, a newer build's ids, and that Room's user_version 6 never moves.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { prepareRoomDatabase, RoomSchema, userVersion } from '../../src/data/roomSchema';
import {
  addColumnIfMissing,
  appliedSideMigrations,
  checkSideMigrations,
  hasColumn,
  lastSideMigrationProblem,
  runSideMigrations,
  SIDE_MIGRATIONS,
  SIDE_SCHEMA_VERSION,
  type SideMigration,
} from '../../src/data/sideMigrations';
import type { SqlPort } from '../../src/data/sqlPort';
import { nodeSql } from './nodeSql';

type Db = SqlPort & { close(): void };
const open: Db[] = [];
const dirs: string[] = [];
afterEach(() => {
  open.splice(0).forEach((d) => d.close());
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SIDE_TABLES = ['pantry_counts', 'pantry_containers', 'pantry_details', 'family_pantry', 'cook_lab', 'recipe_tidy'];

function db(path?: string): Db {
  const d = nodeSql(path);
  open.push(d);
  return d;
}

/** recipe.db as Room / Flutter / the Expo app open it: version 6, Room's ten tables. */
function prepared(path?: string): Db {
  const d = db(path);
  prepareRoomDatabase(d, db(), { wal: false });
  return d;
}

const tables = (d: SqlPort): string[] => d.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => String(r['name']));

/** The side tables exactly as the app made them before the framework (each DAO's CREATE TABLE IF NOT EXISTS). */
function preFrameworkInstall(d: SqlPort): void {
  for (const m of SIDE_MIGRATIONS.filter((x) => x.id <= 6)) m.up(d);
}

test('the shipped list is well-formed and starts with the six baselines', () => {
  expect(() => checkSideMigrations(SIDE_MIGRATIONS)).not.toThrow();
  expect(SIDE_MIGRATIONS.slice(0, 6).map((m) => m.id)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(SIDE_MIGRATIONS.slice(0, 6).every((m) => m.name.startsWith('baseline '))).toBe(true);
  expect(SIDE_SCHEMA_VERSION).toBe(SIDE_MIGRATIONS[SIDE_MIGRATIONS.length - 1]!.id);
  expect(() => checkSideMigrations([{ id: 2, name: 'b', up: () => {} }, { id: 1, name: 'a', up: () => {} }])).toThrow(/increase/);
  expect(() => checkSideMigrations([{ id: 1, name: 'a', up: () => {} }, { id: 1, name: 'a2', up: () => {} }])).toThrow(/increase/);
  expect(() => checkSideMigrations([{ id: 0, name: 'zero', up: () => {} }])).toThrow(/increase/);
});

test('fresh install: opening the database makes every side table and records every migration; user_version stays 6', () => {
  const d = prepared();
  const r = new RecipeDatabase(d).sideMigrations;
  expect(r.applied).toEqual(SIDE_MIGRATIONS.map((m) => m.id));
  expect(r.failed).toBeNull();
  expect(r.unknown).toEqual([]);
  for (const t of SIDE_TABLES) expect(tables(d)).toContain(t);
  expect(appliedSideMigrations(d)).toEqual(SIDE_MIGRATIONS.map((m) => m.id));
  expect(userVersion(d)).toBe(RoomSchema.version);
  expect(userVersion(d)).toBe(6);
});

test('existing install (side tables from before the framework): baselines are no-ops, data is kept, then recorded', () => {
  const d = prepared();
  preFrameworkInstall(d);
  d.run('INSERT INTO pantry_counts (id, count) VALUES (?, ?)', ['salt', 3]);
  d.run('INSERT INTO recipe_tidy (id, tools, `at`) VALUES (?, ?, ?)', ['r1', '{"cleanup":1}', 5]);
  d.run('INSERT INTO family_pantry (familyId, id, fields, ts, pending) VALUES (?, ?, ?, ?, ?)', ['f', 'p', '{}', '{}', 0]);
  expect(tables(d)).not.toContain('schema_migrations');

  const r = new RecipeDatabase(d).sideMigrations;
  expect(r.applied).toEqual(SIDE_MIGRATIONS.map((m) => m.id));
  expect(d.all('SELECT count FROM pantry_counts WHERE id = ?', ['salt'])[0]!['count']).toBe(3);
  expect(d.all('SELECT tools FROM recipe_tidy WHERE id = ?', ['r1'])[0]!['tools']).toBe('{"cleanup":1}');
  expect(d.all('SELECT COUNT(*) AS n FROM family_pantry')[0]!['n']).toBe(1);
  expect(userVersion(d)).toBe(6);
});

test('every later open is a no-op: nothing runs twice', () => {
  const d = prepared();
  new RecipeDatabase(d);
  const runs: number[] = [];
  const counted = SIDE_MIGRATIONS.map((m) => ({ ...m, up: (x: SqlPort) => (runs.push(m.id), m.up(x)) }));
  const r = runSideMigrations(d, counted);
  expect(r.applied).toEqual([]);
  expect(runs).toEqual([]);
  expect(new RecipeDatabase(d).sideMigrations.applied).toEqual([]);
});

test('partially migrated install: only the missing ones run, in order', () => {
  const d = prepared();
  runSideMigrations(d, SIDE_MIGRATIONS.slice(0, 3));
  expect(appliedSideMigrations(d)).toEqual([1, 2, 3]);
  // A table of a later baseline already exists (made by an older build's DAO) and one doesn't.
  SIDE_MIGRATIONS.find((m) => m.id === 5)!.up(d);
  d.run('INSERT INTO cook_lab (id, `json`) VALUES (?, ?)', ['c1', '{}']);
  const order: number[] = [];
  const r = runSideMigrations(d, SIDE_MIGRATIONS.map((m) => ({ ...m, up: (x: SqlPort) => (order.push(m.id), m.up(x)) })));
  expect(order).toEqual(SIDE_MIGRATIONS.filter((m) => m.id > 3).map((m) => m.id));
  expect(r.applied).toEqual(order);
  expect(d.all('SELECT COUNT(*) AS n FROM cook_lab')[0]!['n']).toBe(1);
  for (const t of SIDE_TABLES) expect(tables(d)).toContain(t);
});

test('a migration that throws is rolled back with its record, stops the run, and is retried at the next open', () => {
  const d = prepared();
  let broken = true;
  const list: SideMigration[] = [
    ...SIDE_MIGRATIONS.slice(0, 6),
    { id: 7, name: 'add note column', up: (x) => addColumnIfMissing(x, 'pantry_details', 'note', 'TEXT') },
    {
      id: 8,
      name: 'half done then throws',
      up: (x) => {
        x.exec('CREATE TABLE IF NOT EXISTS `half_done` (`id` TEXT NOT NULL, PRIMARY KEY(`id`))');
        if (broken) throw new Error('disk on fire');
      },
    },
    { id: 9, name: 'after the broken one', up: (x) => x.exec('CREATE TABLE IF NOT EXISTS `after_broken` (`id` TEXT)') },
  ];
  const first = runSideMigrations(d, list);
  expect(first.applied).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(first.failed).toEqual({ id: 8, name: 'half done then throws', message: 'disk on fire' });
  expect(lastSideMigrationProblem?.id).toBe(8);
  expect(tables(d)).not.toContain('half_done'); // its partial change went with it
  expect(tables(d)).not.toContain('after_broken'); // nothing after a failure runs
  expect(appliedSideMigrations(d)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(hasColumn(d, 'pantry_details', 'note')).toBe(true);

  broken = false;
  const second = runSideMigrations(d, list);
  expect(second.applied).toEqual([8, 9]);
  expect(second.failed).toBeNull();
  expect(lastSideMigrationProblem).toBeNull();
  expect(tables(d)).toEqual(expect.arrayContaining(['half_done', 'after_broken']));
});

test('a crash after the change but before its record: the idempotent migration runs again harmlessly', () => {
  const d = prepared();
  runSideMigrations(d);
  // The change landed (an earlier run) but schema_migrations never got the row.
  addColumnIfMissing(d, 'pantry_details', 'note', 'TEXT');
  addColumnIfMissing(d, 'pantry_details', 'note', 'TEXT'); // twice is fine too
  const r = runSideMigrations(d, [...SIDE_MIGRATIONS, { id: SIDE_SCHEMA_VERSION + 1, name: 'note', up: (x) => addColumnIfMissing(x, 'pantry_details', 'note', 'TEXT') }]);
  expect(r.applied).toEqual([SIDE_SCHEMA_VERSION + 1]);
  expect(r.failed).toBeNull();
});

test('ids from a newer build are left alone and reported (an older OTA after a newer one)', () => {
  const d = prepared();
  runSideMigrations(d, [...SIDE_MIGRATIONS, { id: 99, name: 'from the future', up: (x) => x.exec('CREATE TABLE IF NOT EXISTS `future` (`id` TEXT)') }]);
  const r = new RecipeDatabase(d).sideMigrations;
  expect(r.applied).toEqual([]);
  expect(r.unknown).toEqual([99]);
  expect(r.failed).toBeNull();
  expect(appliedSideMigrations(d)).toContain(99);
});

test('runs inside a transaction that is already open (savepoints), and goes with it on rollback', () => {
  const d = prepared();
  d.exec('BEGIN IMMEDIATE');
  const r = runSideMigrations(d);
  expect(r.applied.length).toBe(SIDE_MIGRATIONS.length);
  d.exec('ROLLBACK');
  expect(appliedSideMigrations(d)).toEqual([]);
  expect(runSideMigrations(d).applied.length).toBe(SIDE_MIGRATIONS.length);
});

test('the migrated file still opens as Room version 6 (an older build or the next start)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'side-mig-'));
  dirs.push(dir);
  const path = join(dir, 'recipe.db');
  const d = prepared(path);
  new RecipeDatabase(d);
  d.close();
  open.splice(open.indexOf(d), 1);
  const again = db(path);
  const res = prepareRoomDatabase(again, db(), { wal: false });
  expect(res).toEqual({ versionBefore: 6, created: false, migrated: false });
  expect(new RecipeDatabase(again).sideMigrations.applied).toEqual([]);
});

test('a local wipe empties the side rows but keeps the migration record', () => {
  const d = prepared();
  const rdb = new RecipeDatabase(d);
  d.run('INSERT INTO pantry_counts (id, count) VALUES (?, ?)', ['salt', 3]);
  rdb.clearAllTables(RoomSchema.tables);
  expect(d.all('SELECT COUNT(*) AS n FROM pantry_counts')[0]!['n']).toBe(0);
  expect(appliedSideMigrations(d)).toEqual(SIDE_MIGRATIONS.map((m) => m.id));
});

test('hasColumn / addColumnIfMissing', () => {
  const d = prepared();
  new RecipeDatabase(d);
  expect(hasColumn(d, 'pantry_details', 'brand')).toBe(true);
  expect(hasColumn(d, 'pantry_details', 'nope')).toBe(false);
  expect(hasColumn(d, 'no_such_table', 'id')).toBe(false);
  addColumnIfMissing(d, 'pantry_details', 'nope', 'INTEGER NOT NULL DEFAULT 0');
  expect(hasColumn(d, 'pantry_details', 'nope')).toBe(true);
});
