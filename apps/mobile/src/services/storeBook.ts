// The phone's one StoreBookFile (Flutter providers.dart storeBookProvider): files/grocery-stores.json, shared by the
// List tab, Shop the list and the barcode scanner so they all see the same stores.
import { StoreBookFile } from '@coquina/core';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';

let book: StoreBookFile | null = null;

export function storeBook(): StoreBookFile {
  if (book === null) {
    let made: StoreBookFile;
    try {
      made = new StoreBookFile(expoFiles, StoreBookFile.pathIn(phonePaths().filesDir));
    } catch {
      made = new StoreBookFile(); // no files folder: memory only, as Flutter
    }
    made.load();
    book = made;
  }
  return book;
}
