// Opens the phone's data in place: recipe.db (created, upgraded or checked as Room would) and the settings file, the
// same files the Flutter (and before it the Kotlin) app used, after the one-time takeover (a backup first). Photos tell
// RecipePhotos whether their files are here.
import { DataContainer, LEGACY_WORK, RecipePhotos, Takeover, type AuthService, type TakeoverReport } from '@coquina/core';
import { File } from 'expo-file-system';
import { Intake } from '../../modules/coquina-intake';
import { expoFiles } from './expoFiles';
import { expoSql, openRecipeDb, openScratch } from './expoSql';
import { phonePaths } from './phonePaths';

let opened: DataContainer | null = null;
let takeoverReport: TakeoverReport | null = null;

/** What the first launch over the old app's data found and did (null before openData). */
export const lastTakeover = (): TakeoverReport | null => takeoverReport;

export function openData(auth?: AuthService): DataContainer {
  if (opened !== null) return opened;
  // A local photo shows only when its file is on this phone and has bytes (java.io.File.isFile && length > 0).
  RecipePhotos.fileOk = (path: string): boolean => {
    try {
      const f = new File(`file://${encodeURI(path)}`);
      return f.exists && (f.size ?? 0) > 0;
    } catch {
      return false;
    }
  };
  const paths = phonePaths();
  // First launch over the Flutter (or Kotlin) app's data: back it up, then open it in place. Throws, changing
  // nothing, for a file Room would refuse.
  takeoverReport = new Takeover(paths, expoFiles, () => expoSql(openRecipeDb(paths.databasesDir)), openScratch, undefined, () =>
    Intake.cancelLegacyWork([...LEGACY_WORK.names], [...LEGACY_WORK.tags]),
  ).run();
  const sql = expoSql(openRecipeDb(paths.databasesDir));
  const { container } = DataContainer.open(sql, openScratch(), expoFiles, { filesDir: paths.filesDir }, { auth });
  opened = container;
  return container;
}
