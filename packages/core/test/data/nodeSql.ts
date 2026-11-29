// node:sqlite behind the core's SqlPort, for tests on the PC.
import { DatabaseSync } from 'node:sqlite';
import type { SqlPort, SqlRow, SqlValue } from '../../src/data/sqlPort';

export function nodeSql(path = ':memory:'): SqlPort & { close(): void } {
  const db = new DatabaseSync(path);
  return {
    exec: (sql) => db.exec(sql),
    all: (sql, params = []) => db.prepare(sql).all(...(params as SqlValue[] as never[])) as SqlRow[],
    run: (sql, params = []) => {
      db.prepare(sql).run(...(params as SqlValue[] as never[]));
    },
    close: () => db.close(),
  };
}
