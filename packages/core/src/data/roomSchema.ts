// Port of coquina_flutter lib/data/database/room_schema.dart: Room's side of recipe.db, done by hand on the raw
// connection. The Kotlin app (Room, @Database version 6) created the file; the Flutter app opens it in place with
// drift and keeps user_version 6; the Expo app does the same, so a phone moving Kotlin -> Flutter -> Expo keeps ONE
// file throughout and an older build could still open it.
//
// Never bump the schema without a plan for older builds: Room and Flutter refuse a user_version above 6
// (DatabaseTooNewException), which would lock a person out of their recipes if they ever went back.
//
// Phase 0 scope: a new file (version 0) and a version-6 file. Versions 1..5 (a Kotlin build older than 0.2.12 that
// never ran Flutter) need Migrations.kt, which comes with the domain port in Phase 3; until then such a file is
// refused unchanged with RoomMigrationNotPortedError.
import type { SqlPort } from './sqlPort';

export class DatabaseTooNewError extends Error {
  constructor(readonly version: number) {
    super(`recipe.db is at version ${version}; this app knows up to ${RoomSchema.version}`);
    this.name = 'DatabaseTooNewError';
  }
}

export class RoomIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoomIntegrityError';
  }
}

export class RoomMigrationNotPortedError extends Error {
  constructor(readonly version: number) {
    super(`recipe.db is at version ${version}; migrations 1..5 are not ported yet`);
    this.name = 'RoomMigrationNotPortedError';
  }
}

export interface RoomOpenResult {
  /** PRAGMA user_version when the file was opened (0 = a new file). */
  readonly versionBefore: number;
  readonly created: boolean;
  readonly migrated: boolean;
}

/** One table as Room's TableInfo sees it: columns and indices, each sorted by name. */
export interface TableShape {
  readonly columns: readonly string[];
  readonly indices: readonly string[];
}

const sameShape = (a: TableShape, b: TableShape): boolean =>
  a.columns.join('|') === b.columns.join('|') && a.indices.join('|') === b.indices.join('|');

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const RoomSchema = {
  version: 6,

  /** Identity hash per exported schema (line 5 of each core/schemas/...RecipeDatabase/N.json). */
  identityHashes: {
    1: 'ce40a527b3ab3ae620726b22ab772fd4',
    2: 'ae2bab05427067ddc0bec1401ce40211',
    3: 'dfc8ca87a38dcd04de1f90c4dc53b9dc',
    4: 'fa7f0cd448bcb370d164bc19a23ac4e3',
    5: 'f34594763c7facd0c148fc00e027d3f6',
    6: '30fad46c811f9dd381ca5271ac002e05',
  } as Record<number, string>,

  get identityHash(): string {
    return RoomSchema.identityHashes[RoomSchema.version]!;
  },

  createMasterTable: 'CREATE TABLE IF NOT EXISTS room_master_table (id INTEGER PRIMARY KEY,identity_hash TEXT)',

  insertIdentity: (hash: string): string =>
    `INSERT OR REPLACE INTO room_master_table (id,identity_hash) VALUES(42, '${hash}')`,

  /** The ten entity tables, in RecipeDatabase's entity order. */
  tables: [
    'recipes', 'pantry', 'plan', 'grocery', 'cook_log', 'meal_trains', 'meal_train_slots', 'sync_outbox', 'sync_owned',
    'photo_notes',
  ] as readonly string[],

  /** RecipeDatabase_Impl.createAllTables for version 6, statement for statement (copied from room_schema.dart). */
  createV6: [
    'CREATE TABLE IF NOT EXISTS `recipes` (`id` TEXT NOT NULL, `boxId` TEXT NOT NULL, `title` TEXT NOT NULL, ' +
      '`searchText` TEXT NOT NULL, `favorite` INTEGER NOT NULL, `json` TEXT NOT NULL, `createdAt` INTEGER NOT NULL, ' +
      '`updatedAt` INTEGER NOT NULL, `isDeleted` INTEGER NOT NULL, `pendingSync` INTEGER NOT NULL, `remoteId` TEXT, ' +
      'PRIMARY KEY(`id`))',
    'CREATE INDEX IF NOT EXISTS `index_recipes_boxId` ON `recipes` (`boxId`)',
    'CREATE INDEX IF NOT EXISTS `index_recipes_updatedAt` ON `recipes` (`updatedAt`)',
    'CREATE TABLE IF NOT EXISTS `pantry` (`id` TEXT NOT NULL, `name` TEXT NOT NULL, `category` TEXT NOT NULL, ' +
      '`level` TEXT NOT NULL, `note` TEXT, `usesSinceRestock` INTEGER NOT NULL, `updatedAt` INTEGER NOT NULL, ' +
      '`isDeleted` INTEGER NOT NULL, `pendingSync` INTEGER NOT NULL, `fraction` REAL NOT NULL DEFAULT 1.0, ' +
      'PRIMARY KEY(`id`))',
    'CREATE TABLE IF NOT EXISTS `plan` (`id` TEXT NOT NULL, `epochDay` INTEGER NOT NULL, `kind` TEXT NOT NULL, ' +
      '`title` TEXT NOT NULL, `recipeId` TEXT, `servings` INTEGER, `note` TEXT, `makesExtra` INTEGER NOT NULL, ' +
      '`updatedAt` INTEGER NOT NULL, `isDeleted` INTEGER NOT NULL, `pendingSync` INTEGER NOT NULL, `course` TEXT, ' +
      'PRIMARY KEY(`id`))',
    'CREATE INDEX IF NOT EXISTS `index_plan_epochDay` ON `plan` (`epochDay`)',
    'CREATE TABLE IF NOT EXISTS `grocery` (`id` TEXT NOT NULL, `checked` INTEGER NOT NULL, `sortOrder` INTEGER NOT NULL, ' +
      '`json` TEXT NOT NULL, `updatedAt` INTEGER NOT NULL, `isDeleted` INTEGER NOT NULL, ' +
      '`pendingSync` INTEGER NOT NULL, PRIMARY KEY(`id`))',
    'CREATE TABLE IF NOT EXISTS `cook_log` (`id` TEXT NOT NULL, `recipeId` TEXT NOT NULL, `cookedAt` INTEGER NOT NULL, ' +
      '`rating` INTEGER, `note` TEXT, `photo` TEXT, `photoRef` TEXT, `ownerUid` TEXT, PRIMARY KEY(`id`))',
    'CREATE INDEX IF NOT EXISTS `index_cook_log_recipeId` ON `cook_log` (`recipeId`)',
    'CREATE TABLE IF NOT EXISTS `meal_trains` (`id` TEXT NOT NULL, `groupId` TEXT NOT NULL, ' +
      '`organizerUid` TEXT NOT NULL, `recipientName` TEXT NOT NULL, `address` TEXT, `dropoffWindow` TEXT, ' +
      '`householdSize` INTEGER, `allergies` TEXT, `notes` TEXT, `startEpochDay` INTEGER NOT NULL, ' +
      '`endEpochDay` INTEGER NOT NULL, `daysNeededMask` INTEGER NOT NULL, `giftCardOk` INTEGER NOT NULL, ' +
      '`createdAt` INTEGER NOT NULL, `updatedAt` INTEGER NOT NULL, `isDeleted` INTEGER NOT NULL, ' +
      '`pendingSync` INTEGER NOT NULL, `remoteId` TEXT, PRIMARY KEY(`id`))',
    'CREATE INDEX IF NOT EXISTS `index_meal_trains_groupId` ON `meal_trains` (`groupId`)',
    'CREATE INDEX IF NOT EXISTS `index_meal_trains_updatedAt` ON `meal_trains` (`updatedAt`)',
    'CREATE TABLE IF NOT EXISTS `meal_train_slots` (`id` TEXT NOT NULL, `trainId` TEXT NOT NULL, ' +
      '`epochDay` INTEGER NOT NULL, `volunteerUid` TEXT, `volunteerName` TEXT, `dishTitle` TEXT, `recipeId` TEXT, ' +
      '`takeout` INTEGER NOT NULL, `note` TEXT, `updatedAt` INTEGER NOT NULL, `isDeleted` INTEGER NOT NULL, ' +
      '`pendingSync` INTEGER NOT NULL, PRIMARY KEY(`id`))',
    'CREATE INDEX IF NOT EXISTS `index_meal_train_slots_trainId` ON `meal_train_slots` (`trainId`)',
    'CREATE INDEX IF NOT EXISTS `index_meal_train_slots_trainId_epochDay` ON `meal_train_slots` (`trainId`, `epochDay`)',
    'CREATE TABLE IF NOT EXISTS `sync_outbox` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, ' +
      '`collection` TEXT NOT NULL, `docId` TEXT NOT NULL, `fieldsJson` TEXT NOT NULL, `createdAt` INTEGER NOT NULL, ' +
      '`attempts` INTEGER NOT NULL, `writerUid` TEXT)',
    'CREATE INDEX IF NOT EXISTS `index_sync_outbox_collection_docId` ON `sync_outbox` (`collection`, `docId`)',
    'CREATE TABLE IF NOT EXISTS `sync_owned` (`tableName` TEXT NOT NULL, `docId` TEXT NOT NULL, `uid` TEXT NOT NULL, ' +
      'PRIMARY KEY(`tableName`, `docId`))',
    'CREATE TABLE IF NOT EXISTS `photo_notes` (`key` TEXT NOT NULL, `uid` TEXT NOT NULL, `kind` TEXT NOT NULL, ' +
      '`at` INTEGER NOT NULL, PRIMARY KEY(`key`))',
  ] as readonly string[],
};

/**
 * Opens recipe.db the way Room would: journal mode, then create / check. Safe on every open (a version-6 file is only
 * checked). Throws without changing anything when the file is too new, damaged, or needs a migration not ported yet.
 * `scratch` is an empty in-memory database used once to learn the expected version-6 shapes.
 */
export function prepareRoomDatabase(db: SqlPort, scratch: SqlPort, opts: { wal?: boolean } = {}): RoomOpenResult {
  // Room's default journal mode is WAL on every phone that is not "low RAM"; a WAL file stays WAL (header).
  if (opts.wal ?? true) db.all('PRAGMA journal_mode=WAL');
  const before = userVersion(db);
  if (before > RoomSchema.version) throw new DatabaseTooNewError(before);
  if (before === RoomSchema.version) {
    checkIdentity(db, scratch);
    return { versionBefore: before, created: false, migrated: false };
  }
  if (before === 0) {
    const existing = entityTablesIn(db);
    if (existing.length > 0) {
      throw new RoomIntegrityError(`user_version is 0 but the file already has tables: ${existing.join(', ')}`);
    }
    inTransaction(db, () => {
      for (const sql of RoomSchema.createV6) db.exec(sql);
      db.exec(RoomSchema.createMasterTable);
      db.exec(RoomSchema.insertIdentity(RoomSchema.identityHash));
      db.exec(`PRAGMA user_version = ${RoomSchema.version}`);
    });
    return { versionBefore: before, created: true, migrated: false };
  }
  throw new RoomMigrationNotPortedError(before);
}

export function userVersion(db: SqlPort): number {
  return Number(db.all('PRAGMA user_version')[0]!['user_version']);
}

export function entityTablesIn(db: SqlPort): string[] {
  return db
    .all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((r) => String(r['name']))
    .filter((n) => RoomSchema.tables.includes(n));
}

function checkIdentity(db: SqlPort, scratch: SqlPort): void {
  const hasMaster =
    db.all("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'room_master_table'").length > 0;
  if (hasMaster) {
    const rows = db.all('SELECT identity_hash FROM room_master_table WHERE id = 42 LIMIT 1');
    const hash = rows.length === 0 ? null : (rows[0]!['identity_hash'] as string | null);
    if (hash === RoomSchema.identityHash) return;
    throw new RoomIntegrityError(
      `identity hash ${hash} does not match version ${RoomSchema.version} (${RoomSchema.identityHash})`,
    );
  }
  const problems = validateV6(db, scratch);
  if (problems.length > 0) throw new RoomIntegrityError(`version-6 file without room_master_table: ${problems}`);
}

function inTransaction(db: SqlPort, body: () => void): void {
  db.exec('BEGIN EXCLUSIVE');
  try {
    body();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Room's onValidateSchema for version 6, as a structural comparison. Empty = valid. Column order is not compared. */
export function validateV6(db: SqlPort, scratch: SqlPort): string[] {
  const want = expectedV6(scratch);
  const problems: string[] = [];
  for (const [table, shape] of want) {
    const got = readTableShape(db, table);
    if (got === null) problems.push(`missing table ${table}`);
    else if (!sameShape(got, shape)) problems.push(`table ${table}: expected ${JSON.stringify(shape)}, found ${JSON.stringify(got)}`);
  }
  return problems;
}

function expectedV6(scratch: SqlPort): Map<string, TableShape> {
  for (const sql of RoomSchema.createV6) scratch.exec(sql);
  return new Map(RoomSchema.tables.map((t) => [t, readTableShape(scratch, t)!]));
}

export function readTableShape(db: SqlPort, table: string): TableShape | null {
  const info = db.all(`PRAGMA table_info(\`${table}\`)`);
  if (info.length === 0) return null;
  const columns = info
    .map(
      (r) =>
        `${r['name']} ${String(r['type']).toUpperCase()} notnull=${r['notnull']} pk=${r['pk']} default=${r['dflt_value']}`,
    )
    .sort(byCodeUnit);
  const indices: string[] = [];
  for (const r of db.all(`PRAGMA index_list(\`${table}\`)`)) {
    const name = String(r['name']);
    if (name.startsWith('sqlite_autoindex_')) continue; // the primary key's own index (Room ignores it too)
    const on = db.all(`PRAGMA index_info(\`${name}\`)`).map((c) => String(c['name']));
    indices.push(`${name} unique=${r['unique']} (${on.join(', ')})`);
  }
  indices.sort(byCodeUnit);
  return { columns, indices };
}
