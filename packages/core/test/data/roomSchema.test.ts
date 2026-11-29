// recipe.db opened the way Room (Kotlin) and drift (Flutter) open it. The reference is Room's own exported schema,
// core/schemas/.../RecipeDatabase/6.json, built independently of RoomSchema.createV6.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  DatabaseTooNewError,
  prepareRoomDatabase,
  RoomIntegrityError,
  RoomMigrationNotPortedError,
  RoomSchema,
  userVersion,
  validateV6,
} from '../../src/data/roomSchema';
import { nodeSql as openSql } from './nodeSql';

// Windows will not delete a folder with an open SQLite file in it, so every test connection is closed after the test.
const open: { close(): void }[] = [];
const nodeSql = (path?: string) => {
  const db = openSql(path);
  open.push(db);
  return db;
};

interface RoomExport {
  database: {
    version: number;
    identityHash: string;
    entities: { tableName: string; createSql: string; indices?: { createSql: string }[] }[];
    setupQueries: string[];
  };
}

const exported = (v: number): RoomExport =>
  JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'room_schemas', `${v}.json`), 'utf8')) as RoomExport;

/** A file exactly as Room would have created it at version 6 (its exported createSql + setup queries). */
function roomCreatedV6(path: string): void {
  const db = nodeSql(path);
  const s = exported(6).database;
  db.exec('PRAGMA journal_mode=WAL');
  for (const e of s.entities) {
    db.exec(e.createSql.replace('${TABLE_NAME}', e.tableName));
    for (const i of e.indices ?? []) db.exec(i.createSql.replace('${TABLE_NAME}', e.tableName));
  }
  for (const q of s.setupQueries) db.exec(q);
  db.exec('PRAGMA user_version = 6');
  db.run('INSERT INTO recipes VALUES (?,?,?,?,?,?,?,?,?,?,?)', [
    'r1', 'box', 'Tomato soup', 'tomato soup', 1, '{"title":"Tomato soup"}', 1, 2, 0, 0, null,
  ]);
  db.close();
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-room-'));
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

describe('prepareRoomDatabase', () => {
  test('the hard-coded identity hash is Room 6.json\'s', () => {
    expect(RoomSchema.identityHash).toBe(exported(6).database.identityHash);
  });

  test('a Room-created version-6 file opens unchanged, rows intact', () => {
    const path = join(dir, 'recipe.db');
    roomCreatedV6(path);
    const db = nodeSql(path);
    const res = prepareRoomDatabase(db, nodeSql());
    expect(res).toEqual({ versionBefore: 6, created: false, migrated: false });
    expect(validateV6(db, nodeSql())).toEqual([]);
    expect(db.all('SELECT title FROM recipes')).toEqual([{ title: 'Tomato soup' }]);
    db.close();
  });

  test('a new file gets the version-6 schema that matches Room 6.json', () => {
    const path = join(dir, 'recipe.db');
    const db = nodeSql(path);
    expect(prepareRoomDatabase(db, nodeSql())).toEqual({ versionBefore: 0, created: true, migrated: false });
    expect(userVersion(db)).toBe(6);
    db.close();
    const ref = join(dir, 'room.db');
    roomCreatedV6(ref);
    // The new file passes the check against Room's own file, and vice versa.
    expect(validateV6(nodeSql(path), nodeSql(ref))).toEqual([]);
    expect(validateV6(nodeSql(ref), nodeSql(path))).toEqual([]);
    expect(prepareRoomDatabase(nodeSql(path), nodeSql())).toEqual({ versionBefore: 6, created: false, migrated: false });
  });

  test('a newer file is refused unchanged', () => {
    const db = nodeSql(join(dir, 'recipe.db'));
    db.exec('PRAGMA user_version = 7');
    expect(() => prepareRoomDatabase(db, nodeSql())).toThrow(DatabaseTooNewError);
    expect(userVersion(db)).toBe(7);
  });

  test('a wrong identity hash is refused', () => {
    const path = join(dir, 'recipe.db');
    roomCreatedV6(path);
    const db = nodeSql(path);
    db.exec("UPDATE room_master_table SET identity_hash = 'nope' WHERE id = 42");
    expect(() => prepareRoomDatabase(db, nodeSql())).toThrow(RoomIntegrityError);
  });

  test('version 0 with tables already in it is refused', () => {
    const db = nodeSql(join(dir, 'recipe.db'));
    db.exec('CREATE TABLE recipes (id TEXT)');
    expect(() => prepareRoomDatabase(db, nodeSql())).toThrow(RoomIntegrityError);
  });

  test('versions 1..5 are refused unchanged until the migrations are ported', () => {
    const db = nodeSql(join(dir, 'recipe.db'));
    db.exec('PRAGMA user_version = 5');
    expect(() => prepareRoomDatabase(db, nodeSql())).toThrow(RoomMigrationNotPortedError);
    expect(userVersion(db)).toBe(5);
  });
});
