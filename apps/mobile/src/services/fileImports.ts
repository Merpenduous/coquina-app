// The phone's one FileImports (Flutter CloudServices.fileImports): the journal in filesDir, photos in recipe-photos, the
// copies of picked files in cacheDir/file-import. One per process, so an import goes on when its screen is left.
import { CoquinaImport, FileImports, StoreBook, type DataContainer, type ImportedRecipe, type ImportSession } from '@coquina/core';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';
import { storeBook } from './storeBook';

let made: { data: DataContainer; imports: FileImports } | null = null;

export function fileImportsFor(data: DataContainer): FileImports {
  if (made !== null && made.data === data) return made.imports;
  const paths = phonePaths();
  const imports = new FileImports({
    recipes: data.recipes,
    files: expoFiles,
    journal: `${paths.filesDir}/${FileImports.journalName}`,
    photosDir: paths.recipePhotosDir,
    copiesDir: `${paths.cacheDir}/${FileImports.cacheDirName}`,
    clock: () => Date.now(),
    uid: () => data.auth.signedInUser.value?.uid ?? null,
  });
  made = { data, imports };
  return imports;
}

/** Where a picked or shared file is copied before it is read. */
export const importCopiesDir = (): string => `${phonePaths().cacheDir}/${FileImports.cacheDirName}`;

/** Todd's change (1.0.15): a Coquina export's cooks, plan, pantry, grocery list and stores, once its recipes are in.
 * Stores as Flutter's import_file_controller: an empty store book takes the file's whole book (aisles and all); one
 * that has stores only gains the names it does not know yet. */
export function applyCoquinaExtras(
  data: DataContainer,
  session: ImportSession,
  picked: readonly ImportedRecipe[],
  idsByKey: ReadonlyMap<string, string>,
  alreadyHere: ReadonlyMap<string, string>,
): void {
  CoquinaImport.apply(
    { recipes: data.recipes, plan: data.plan, pantry: data.pantry, grocery: data.grocery, files: expoFiles, cookPhotosDir: `${phonePaths().filesDir}/${CoquinaImport.cookPhotosDir}` },
    session,
    picked,
    idsByKey,
    alreadyHere,
    (json) =>
      storeBook().update((b) => {
        const other = StoreBook.fromJson(json['book']);
        return b.stores.length === 0 ? other : b.withNames(other.stores);
      }),
  );
}
