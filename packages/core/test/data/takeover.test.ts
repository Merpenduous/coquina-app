// The Expo app's first launch over the old app's data (the Flutter takeover_test.dart cases, for the Expo marker and
// backup): inventory, crash leftovers, a pristine backup before the first open, Room's upgrade in place, the marker
// written last, and a refused file left exactly as it was.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AppPaths } from '../../src/data/appPaths';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { Takeover } from '../../src/data/takeover';
import { nodeFiles } from './nodeFiles';
import { nodeSql } from './nodeSql';

let root: string;
let paths: AppPaths;
const open: { close(): void }[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coquina-takeover-')).replace(/\\/g, '/');
  paths = new AppPaths(`${root}/files`, `${root}/cache`);
  mkdirSync(paths.filesDir, { recursive: true });
  mkdirSync(paths.databasesDir, { recursive: true });
});
afterEach(() => {
  open.splice(0).forEach((d) => {
    try {
      d.close();
    } catch {
      // closed
    }
  });
  rmSync(root, { recursive: true, force: true });
});

const takeover = (cancel?: () => boolean): Takeover =>
  new Takeover(
    paths,
    nodeFiles,
    () => {
      const db = nodeSql(paths.recipeDb);
      open.push(db);
      return db;
    },
    () => {
      const s = nodeSql();
      open.push(s);
      return s;
    },
    () => 42,
    cancel,
  );

/** A Flutter phone: a version-6 recipe.db with a row, the Flutter marker, settings. */
function flutterPhone(): void {
  const db = nodeSql(paths.recipeDb);
  prepareRoomDatabase(db, nodeSql());
  db.run("INSERT INTO recipes VALUES ('r1','my-box','Soup','soup ',0,'{\"id\":\"r1\",\"title\":\"Soup\"}',1,2,0,0,NULL)");
  db.close();
  writeFileSync(paths.flutterTakeoverMarker, '{"version":1}');
  mkdirSync(paths.datastoreDir, { recursive: true });
  copyFileSync(join(__dirname, '..', 'fixtures', 'datastore', 'settings.preferences_pb'), paths.settingsFile);
}

test('a Flutter phone is backed up, opened in place and marked; a second run does nothing', () => {
  flutterPhone();
  const before = readFileSync(paths.recipeDb);
  const r = takeover().run();
  expect(r.alreadyDone).toBe(false);
  expect(r.from).toBe('flutter');
  expect(r.found).toContain('databases/recipe.db');
  expect(r.found).toContain('files/datastore/settings.preferences_pb');
  expect(r.backedUp).toBe(true);
  expect(r.dbVersionBefore).toBe(6);
  expect(r.dbMigrated).toBe(false);
  expect(r.rowCounts['recipes']).toBe(1);
  expect(r.settingsKeys).toBe(9);
  expect([...readFileSync(`${paths.flutterBackupDir}/recipe.db`)]).toEqual([...before]);
  expect(existsSync(`${paths.flutterBackupDir}.tmp`)).toBe(false);
  const marker = JSON.parse(readFileSync(paths.expoTakeoverMarker, 'utf8')) as Record<string, unknown>;
  expect(marker['version']).toBe(1);
  expect(marker['at']).toBe(42);
  expect(marker['backedUp']).toBe(true);
  expect(takeover().run().alreadyDone).toBe(true);
});

test('a fresh install creates recipe.db, has nothing to back up, and is marked', () => {
  const r = takeover().run();
  expect(r.from).toBe('none');
  expect(r.backedUp).toBe(false);
  expect(r.dbVersionBefore).toBeNull();
  expect(r.dbCreated).toBe(true);
  expect(existsSync(paths.expoTakeoverMarker)).toBe(true);
});

test('a crash between .tmp and rename is finished; a half-written .tmp, or one beside its file, stays', () => {
  writeFileSync(`${paths.tidyFile}.tmp`, '{"batches":[]}');
  writeFileSync(`${paths.fileImportsJournal}.tmp`, '{"half');
  const r = takeover().run();
  expect(r.recovered).toEqual(['files/tidy-up.json']);
  expect(readFileSync(paths.tidyFile, 'utf8')).toBe('{"batches":[]}');
  expect(existsSync(`${paths.fileImportsJournal}.tmp`)).toBe(true);
  expect(existsSync(paths.fileImportsJournal)).toBe(false);
});

test('a newer app\'s recipe.db is refused unchanged: no marker, the backup is kept for next time', () => {
  const db = nodeSql(paths.recipeDb);
  db.exec('PRAGMA user_version = 7');
  db.close();
  const before = readFileSync(paths.recipeDb);
  expect(() => takeover().run()).toThrow(/version 7/);
  expect([...readFileSync(paths.recipeDb)]).toEqual([...before]);
  expect(existsSync(paths.expoTakeoverMarker)).toBe(false);
  expect(existsSync(`${paths.flutterBackupDir}/recipe.db`)).toBe(true);
  // An existing backup is never overwritten: the next try keeps the first copy.
  writeFileSync(`${paths.flutterBackupDir}/recipe.db-shm`, 'marker');
  expect(() => takeover().run()).toThrow(/version 7/);
  expect(readFileSync(`${paths.flutterBackupDir}/recipe.db-shm`, 'utf8')).toBe('marker');
});

test("the old app's background jobs are cancelled only where an old app left data, and a failure is not fatal", () => {
  let calls = 0;
  expect(takeover(() => (calls++, true)).run().legacyWorkCancelled).toBe(false); // fresh install: nothing to cancel
  expect(calls).toBe(0);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(paths.databasesDir, { recursive: true });
  mkdirSync(paths.filesDir, { recursive: true });
  flutterPhone();
  expect(
    takeover(() => {
      throw new Error('no WorkManager');
    }).run().legacyWorkCancelled,
  ).toBe(false);
  expect(JSON.parse(readFileSync(paths.expoTakeoverMarker, 'utf8')).legacyWorkCancelled).toBe(false);
  rmSync(paths.expoTakeoverMarker);
  expect(takeover(() => (calls++, true)).run().legacyWorkCancelled).toBe(true);
  expect(calls).toBe(1);
  expect(takeover(() => (calls++, true)).run().alreadyDone).toBe(true); // marked: never again
  expect(calls).toBe(1);
});
