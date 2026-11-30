// Phase 0 spike: can the Expo app read the Flutter app's own data where it lies? Read-only except what Room itself
// does on open (WAL journal mode; a brand-new install gets the empty version-6 schema). Nothing is copied, moved or
// deleted; the real takeover (backup first, outbox, photos, marker) is Phase 3.
import {
  decodePreferences,
  prepareRoomDatabase,
  type PreferenceValue,
  type RoomOpenResult,
} from '@coquina/core';
import { File } from 'expo-file-system';
import { expoFiles } from './expoFiles';
import { expoSql, openRecipeDb, openScratch } from './expoSql';
import { phonePaths } from './phonePaths';

export interface ProbeReport {
  readonly filesDir: string;
  readonly recipeDb: string;
  readonly flutterTookOver: boolean;
  readonly room?: RoomOpenResult;
  readonly roomError?: string;
  readonly counts?: Record<string, number>;
  readonly settings?: Record<string, string>;
  readonly settingsError?: string;
}

const show = (v: PreferenceValue): string => {
  switch (v.kind) {
    case 'stringSet':
      return `[${v.value.join(', ')}]`;
    case 'bytes':
      return `${v.value.length} bytes`;
    default:
      return String(v.value);
  }
};

export async function runTakeoverProbe(): Promise<ProbeReport> {
  const paths = phonePaths();
  const flutterTookOver = new File(`file://${paths.flutterTakeoverMarker}`).exists;
  const report: { -readonly [K in keyof ProbeReport]: ProbeReport[K] } = {
    filesDir: paths.filesDir,
    recipeDb: paths.recipeDb,
    flutterTookOver,
  };

  try {
    expoFiles.mkdirs(paths.databasesDir); // outside files/: expo-file-system alone cannot create it
    const raw = openRecipeDb(paths.databasesDir);
    try {
      const db = expoSql(raw);
      report.room = prepareRoomDatabase(db, openScratch());
      const counts: Record<string, number> = {};
      for (const t of ['recipes', 'plan', 'grocery', 'pantry', 'sync_outbox']) {
        counts[t] = Number(db.all(`SELECT COUNT(*) AS n FROM \`${t}\` WHERE ${t === 'sync_outbox' ? '1' : 'isDeleted = 0'}`)[0]?.['n']);
      }
      report.counts = counts;
    } finally {
      raw.closeSync();
    }
  } catch (e) {
    report.roomError = String(e);
  }

  try {
    const f = new File(`file://${paths.settingsFile}`);
    if (f.exists) {
      const prefs = decodePreferences(await f.bytes());
      report.settings = Object.fromEntries([...prefs].map(([k, v]) => [k, show(v)]));
    } else {
      report.settings = {};
    }
  } catch (e) {
    report.settingsError = String(e);
  }
  return report;
}
