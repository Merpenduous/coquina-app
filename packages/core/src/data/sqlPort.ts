// The one thing the core needs from a SQLite library: run statements and read rows, synchronously. The phone plugs in
// expo-sqlite (execSync / getAllSync), tests plug in node:sqlite (DatabaseSync). Keeping it this small is what lets
// the same schema checks and repositories run on both.
export type SqlValue = string | number | bigint | null | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

export interface SqlPort {
  /** Runs one or more statements with no parameters and no result. */
  exec(sql: string): void;
  /** Runs one statement with positional parameters and returns every row. */
  all(sql: string, params?: readonly SqlValue[]): SqlRow[];
  /** Runs one statement with positional parameters, ignoring rows. */
  run(sql: string, params?: readonly SqlValue[]): void;
}
