// Opens the phone's data in place: recipe.db (created, upgraded or checked as Room would) and the settings file, the
// same files the Flutter (and before it the Kotlin) app used. Photos tell RecipePhotos whether their files are here.
import { DataContainer, RecipePhotos, type AuthService } from '@coquina/core';
import { File } from 'expo-file-system';
import { expoFiles } from './expoFiles';
import { expoSql, openRecipeDb, openScratch } from './expoSql';
import { phonePaths } from './phonePaths';

let opened: DataContainer | null = null;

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
  const sql = expoSql(openRecipeDb(paths.databasesDir));
  const { container } = DataContainer.open(sql, openScratch(), expoFiles, { filesDir: paths.filesDir }, { auth });
  opened = container;
  return container;
}
