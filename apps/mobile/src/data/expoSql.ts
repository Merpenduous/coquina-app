// expo-sqlite behind the core's SqlPort.
import type { SqlPort, SqlRow, SqlValue } from '@coquina/core';
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';

export function expoSql(db: SQLiteDatabase): SqlPort & { close(): void } {
  return {
    close: () => db.closeSync(),
    exec: (sql) => db.execSync(sql),
    all: (sql, params = []) => db.getAllSync<SqlRow>(sql, params as SqlValue[] as never[]),
    run: (sql, params = []) => {
      db.runSync(sql, params as SqlValue[] as never[]);
    },
  };
}

/** recipe.db in `databasesDir`, opened in place (never copied or moved). */
export function openRecipeDb(databasesDir: string): SQLiteDatabase {
  return openDatabaseSync('recipe.db', {}, databasesDir);
}

export function openScratch(): SqlPort {
  return expoSql(openDatabaseSync(':memory:'));
}
