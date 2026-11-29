// The Expo app's first launch over the Flutter (or, for a phone that skipped Flutter, the Kotlin) app's data: a port of
// coquina_flutter lib/data/kotlin_takeover.dart, run before the data container opens anything. Everything stays where
// the old app left it; nothing it wrote is deleted or rewritten except what Room itself would do at its next open
// (upgrading an old-schema recipe.db).
//
// Steps, in order (each is safe to repeat; the marker is written last, so a crash anywhere means the whole thing runs
// again next launch):
//  1. Inventory: which old-app files exist (for the report; nothing depends on it).
//  2. Crash leftovers: tidy-up.json, file-imports.json and recipe-photos/by-account.json are written as `<name>.tmp`
//     then renamed. A missing file with a complete, readable `.tmp` beside it is a crash between those two steps, so
//     the `.tmp` is renamed into place. When both exist the target is the last good copy and is kept.
//  3. Backup: before the Expo app opens recipe.db for the first time, recipe.db and its -wal / -shm / -journal are
//     copied as they are into databases/flutter-backup/ (via flutter-backup.tmp and a folder rename, so a crash never
//     leaves a half copy that looks complete). An existing backup is never overwritten.
//  4. Database: recipe.db is opened in place with its WAL, exactly as Room would (prepareRoomDatabase): version 6 is
//     checked, 1..5 are upgraded in one transaction; anything newer, or a file Room would refuse, stops here with the
//     file untouched and no marker.
//  5. Settings: the DataStore file is read in place, so a corrupt one is found now (and kept aside as `.corrupt`).
//  6. Marker: files/expo-takeover.json, written atomically.
//
// Left to the app: cancelling the old app's background jobs (Flutter's workmanager, Kotlin's WorkManager), which need
// a native module; the report says they were left.
import { FileText, type FilePort } from './filePort';
import type { AppPaths } from './appPaths';
import { prepareRoomDatabase, RoomSchema } from './roomSchema';
import type { SqlPort } from './sqlPort';
import { PreferencesFile } from '../settings/settingsStore';

export interface TakeoverReport {
  /** The marker was already there: nothing was done (recipe.db is still checked by every open). */
  readonly alreadyDone: boolean;
  /** Which app's data this was: the Flutter marker was there ('flutter'), only older files ('kotlin'), or nothing. */
  readonly from: 'flutter' | 'kotlin' | 'none' | null;
  readonly found: readonly string[];
  readonly recovered: readonly string[];
  readonly backedUp: boolean;
  /** recipe.db's user_version before this open (null = there was no recipe.db). */
  readonly dbVersionBefore: number | null;
  readonly dbCreated: boolean;
  readonly dbMigrated: boolean;
  readonly rowCounts: Readonly<Record<string, number>>;
  readonly settingsKeys: number;
  readonly settingsWereCorrupt: boolean;
  readonly legacyWorkCancelled: boolean;
}

const DONE: TakeoverReport = {
  alreadyDone: true, from: null, found: [], recovered: [], backedUp: false, dbVersionBefore: null, dbCreated: false, dbMigrated: false,
  rowCounts: {}, settingsKeys: 0, settingsWereCorrupt: false, legacyWorkCancelled: false,
};

export const EXPO_TAKEOVER_MARKER_VERSION = 1;

/** The old apps' WorkManager jobs whose worker classes this app does not have (Flutter LegacyWorkCanceller's unique
 * names). Meal-train reminders ("meal-train-reminder") are NOT cancelled: the CoquinaNotify module keeps their worker
 * class, so the reminders an older app queued still post. */
export const LEGACY_WORK = { names: ['coquina-sync-outbox', 'coquina-photo-backup'], tags: [] as string[] } as const;

function safely(f: () => boolean): boolean {
  try {
    return f();
  } catch {
    return false;
  }
}

const relative = (paths: AppPaths, path: string): string => path.substring(paths.dataDir.length + 1).replace(/\\/g, '/');

export class Takeover {
  constructor(
    private readonly paths: AppPaths,
    private readonly files: FilePort,
    /** Opens recipe.db (at paths.recipeDb) as a SqlPort; called once, after the backup. Closed again by close. */
    private readonly openDb: () => SqlPort & { close?(): void },
    private readonly scratch: () => SqlPort,
    private readonly clock: () => number = () => Date.now(),
    /** Cancels the old app's WorkManager jobs (their worker classes are gone from this APK); true when done. */
    private readonly cancelLegacyWork: () => boolean = () => false,
  ) {}

  run(): TakeoverReport {
    const p = this.paths;
    const f = this.files;
    if (f.exists(p.expoTakeoverMarker)) return DONE;

    // 1. Inventory.
    const candidates = [
      p.recipeDb, `${p.recipeDb}-wal`, `${p.recipeDb}-shm`, p.settingsFile, p.entitlementFile, `${p.dataDir}/shared_prefs/coquina_auth.xml`,
      p.recipePhotosDir, p.cookPhotosDir, `${p.filesDir}/groups`, p.tidyFile, p.fileImportsJournal, p.flutterTakeoverMarker,
    ];
    const found = candidates.filter((c) => f.exists(c)).map((c) => relative(p, c));
    const from = f.exists(p.flutterTakeoverMarker) ? 'flutter' : found.length > 0 ? 'kotlin' : 'none';

    // 2. Crash leftovers.
    const recovered: string[] = [];
    for (const target of [p.tidyFile, p.fileImportsJournal, p.photoMemoryFile]) {
      const tmp = `${target}.tmp`;
      if (f.exists(target) || !f.exists(tmp)) continue;
      try {
        JSON.parse(FileText.read(f, tmp) ?? ''); // complete and readable, or it stays where it is
      } catch {
        continue;
      }
      f.rename(tmp, target);
      recovered.push(relative(p, target));
    }

    // 3. Backup.
    const backedUp = this.backupDatabase();

    // 4. Database (in place, with its WAL).
    const hadDb = f.exists(p.recipeDb);
    f.mkdirs(p.databasesDir);
    const db = this.openDb();
    const counts: Record<string, number> = {};
    let room;
    try {
      room = prepareRoomDatabase(db, this.scratch());
      for (const t of RoomSchema.tables) counts[t] = Number(db.all(`SELECT COUNT(*) AS n FROM \`${t}\``)[0]!['n']);
    } finally {
      db.close?.();
    }

    // 5. Settings, read in place.
    const settings = new PreferencesFile(f, p.settingsFile);
    const settingsKeys = settings.current().size;

    const report: TakeoverReport = {
      alreadyDone: false,
      from,
      found,
      recovered,
      backedUp,
      dbVersionBefore: hadDb ? room.versionBefore : null,
      dbCreated: room.created,
      dbMigrated: room.migrated,
      rowCounts: counts,
      settingsKeys,
      settingsWereCorrupt: settings.replacedCorruptFile,
      // Only where an older app left data (and so maybe jobs). A failure is reported, never fatal.
      legacyWorkCancelled: from === 'flutter' || from === 'kotlin' ? safely(this.cancelLegacyWork) : false,
    };

    // 6. Marker, last.
    const { alreadyDone: _done, ...body } = report;
    FileText.writeAtomic(f, p.expoTakeoverMarker, JSON.stringify({ version: EXPO_TAKEOVER_MARKER_VERSION, at: this.clock(), ...body }, null, 2));
    return report;
  }

  /** Copies recipe.db and its side files into databases/flutter-backup/ once, before the first Expo open. */
  private backupDatabase(): boolean {
    const p = this.paths;
    const f = this.files;
    const backup = p.flutterBackupDir;
    if (!f.exists(p.recipeDb) || f.exists(backup)) return false;
    const staging = `${backup}.tmp`;
    if (f.exists(staging)) f.delete(staging); // an interrupted earlier copy
    f.mkdirs(staging);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const from = `${p.recipeDb}${suffix}`;
      if (f.exists(from)) f.copy(from, `${staging}/recipe.db${suffix}`);
    }
    f.rename(staging, backup);
    return true;
  }
}
