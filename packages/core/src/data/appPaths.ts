// Port of coquina_flutter lib/data/app_paths.dart: where the Kotlin and Flutter apps keep their data, and so where
// the Expo app finds it. Pure path arithmetic; the phone supplies filesDir and cacheDir.
//
// Android: filesDir = Context.getFilesDir() (`<dataDir>/files`); databases/, shared_prefs/ and no_backup/ are its
// siblings. iPhone: Flutter used getApplicationSupportDirectory() (`<container>/Library/Application Support`) as
// filesDir, so `Library/` plays the part of dataDir. Stored photo paths are absolute under the REAL filesDir, so
// nothing here may relocate it.

const join = (...parts: string[]): string =>
  parts
    .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
    .filter((p) => p !== '')
    .join('/');

const parent = (path: string): string => {
  const trimmed = path.replace(/\/+$/, '');
  const i = trimmed.lastIndexOf('/');
  return i <= 0 ? '/' : trimmed.substring(0, i);
};

export class AppPaths {
  constructor(
    /** `<dataDir>/files` (Android) or Library/Application Support (iPhone), as a plain path without file://. */
    readonly filesDir: string,
    readonly cacheDir: string,
  ) {}

  get dataDir(): string {
    return parent(this.filesDir);
  }
  get databasesDir(): string {
    return join(this.dataDir, 'databases');
  }
  /** Room's file: `databases/recipe.db` (+ `-wal`, `-shm`). */
  get recipeDb(): string {
    return join(this.databasesDir, 'recipe.db');
  }
  get datastoreDir(): string {
    return join(this.filesDir, 'datastore');
  }
  get settingsFile(): string {
    return join(this.datastoreDir, 'settings.preferences_pb');
  }
  get entitlementFile(): string {
    return join(this.datastoreDir, 'entitlement.preferences_pb');
  }
  get noBackupDir(): string {
    return join(this.dataDir, 'no_backup');
  }
  get recipePhotosDir(): string {
    return join(this.filesDir, 'recipe-photos');
  }
  /** Photo backup's memory of which account each photo was uploaded for. */
  get photoMemoryFile(): string {
    return join(this.recipePhotosDir, 'by-account.json');
  }
  get cookPhotosDir(): string {
    return join(this.filesDir, 'cook-photos');
  }
  get tidyFile(): string {
    return join(this.filesDir, 'tidy-up.json');
  }
  get fileImportsJournal(): string {
    return join(this.filesDir, 'file-imports.json');
  }
  /** Written by the Flutter app once it took over the Kotlin data. */
  get flutterTakeoverMarker(): string {
    return join(this.filesDir, 'flutter-takeover.json');
  }
  /** Written by the Expo app once it has taken over the Flutter data. */
  get expoTakeoverMarker(): string {
    return join(this.filesDir, 'expo-takeover.json');
  }
  /** The untouched copy of recipe.db (+ -wal/-shm) made before the Expo app first opens it. */
  get flutterBackupDir(): string {
    return join(this.databasesDir, 'flutter-backup');
  }
}
