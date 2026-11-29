// Firebase Storage with the signed-in person's own credentials (Flutter services/photos/firebase_photo_store.dart).
// No download URLs are ever asked for or stored. React Native Firebase has no getBytes, so a photo is checked for size
// (getMetadata), downloaded to a temporary file (writeToFile) and read back; an upload goes from a temporary file
// (putFile). Metadata as Kotlin: image/jpeg, "private, max-age=31536000, immutable".
import { newId, photoStoreMeaningOf, PhotoStoreResults, type FilePort, type PhotoStore, type PhotoStoreResult } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { deleteObject, getMetadata, getStorage, putFile, ref, writeToFile } from '@react-native-firebase/storage';

const failure = (e: unknown, writing: boolean): PhotoStoreResult<never> => {
  const code = (e as { code?: unknown })?.code;
  // Codes only: messages can name paths. React Native Firebase reports no HTTP status (0 = unknown).
  const meaning = photoStoreMeaningOf(typeof code === 'string' ? code : null, 0, writing);
  return meaning === 'NotFound' ? PhotoStoreResults.notFound : meaning === 'NotAvailable' ? PhotoStoreResults.notAvailable : PhotoStoreResults.tryLater;
};

export function firebasePhotoStore(files: FilePort, cacheDir: string): PhotoStore {
  const storage = () => getStorage(getApp());
  const temp = (): string => `${cacheDir}/photo-transfer/${newId()}.tmp`;
  const drop = (path: string): void => {
    try {
      if (files.exists(path)) files.delete(path);
    } catch {
      // temporary
    }
  };
  return {
    async put(path: string, jpeg: Uint8Array): Promise<PhotoStoreResult<void>> {
      const r = ref(storage(), path);
      const tmp = temp();
      try {
        files.write(tmp, jpeg);
        await putFile(r, tmp, { contentType: 'image/jpeg', cacheControl: 'private, max-age=31536000, immutable' });
        return PhotoStoreResults.okUnit;
      } catch (e) {
        const result = failure(e, true);
        // The rules refuse to overwrite: an earlier upload cut short before it was recorded is success.
        if (result.kind === 'NotAvailable') {
          try {
            await getMetadata(r);
            return PhotoStoreResults.okUnit;
          } catch {
            // really not available
          }
        }
        return result;
      } finally {
        drop(tmp);
      }
    },

    async get(path: string, maxBytes: number): Promise<PhotoStoreResult<Uint8Array>> {
      const r = ref(storage(), path);
      const tmp = temp();
      try {
        const meta = await getMetadata(r);
        if (typeof meta.size === 'number' && meta.size > maxBytes) return PhotoStoreResults.notFound;
        files.mkdirs(tmp.replace(/\/[^/]*$/, ''));
        await writeToFile(r, tmp);
        const bytes = files.read(tmp);
        return bytes === null || bytes.length > maxBytes ? PhotoStoreResults.notFound : PhotoStoreResults.ok(bytes);
      } catch (e) {
        return failure(e, false);
      } finally {
        drop(tmp);
      }
    },

    async delete(path: string): Promise<PhotoStoreResult<void>> {
      try {
        await deleteObject(ref(storage(), path));
        return PhotoStoreResults.okUnit;
      } catch (e) {
        return failure(e, false);
      }
    },
  };
}
