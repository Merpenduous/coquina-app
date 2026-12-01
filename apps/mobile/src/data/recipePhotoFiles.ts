// A recipe's own photo files (Flutter data/recipe_photo_files.dart, features/common/platform_actions.dart pickPhoto and
// copyPhotoInto): a photo picked from the gallery is copied into files/recipe-photos/<id>.jpg at once (the picker's
// file does not last) and named by a file:// uri, as the Flutter app stores it.
import { newId } from '@coquina/core';
import { Directory, File } from 'expo-file-system';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { expoFiles } from './expoFiles';
import { phonePaths } from './phonePaths';

/** Picks a photo and copies it into the app's recipe photos: its file:// uri, or null when cancelled or it failed. */
export async function pickRecipePhoto(): Promise<string | null> {
  try {
    const r = await launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
    const picked = r.canceled ? null : (r.assets?.[0]?.uri ?? null);
    if (picked === null) return null;
    const dir = new Directory(`file://${encodeURI(phonePaths().recipePhotosDir)}`);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const out = new File(dir, `${newId()}.jpg`);
    new File(picked).copy(out);
    if (!out.exists || (out.size ?? 0) === 0) {
      if (out.exists) out.delete();
      return null;
    }
    return out.uri;
  } catch {
    return null;
  }
}

/** A photo that came with a recipe pulled from the family box: written into the app's recipe photos. Its file:// uri, or
 * null when it could not be written. */
export async function saveRecipePhotoBytes(jpeg: Uint8Array): Promise<string | null> {
  try {
    const dir = new Directory(`file://${encodeURI(phonePaths().recipePhotosDir)}`);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const path = `${phonePaths().recipePhotosDir}/${newId()}.jpg`;
    // The same writer photo download uses (a plain path), then named by its file:// uri like a picked photo.
    expoFiles.write(path, jpeg);
    const out = new File(`file://${encodeURI(path)}`);
    if (!out.exists || (out.size ?? 0) === 0) {
      if (out.exists) out.delete();
      return null;
    }
    return out.uri;
  } catch {
    return null;
  }
}

/** "I made this" photo (Flutter CookingController.pickPhoto): copied into files/cook-photos/<cookId>-<now>.jpg, a
 * new name each time so the image cache never shows the previous pick. Its file:// uri, or null. */
export async function pickCookPhoto(cookId: string): Promise<string | null> {
  try {
    const r = await launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
    const picked = r.canceled ? null : (r.assets?.[0]?.uri ?? null);
    if (picked === null) return null;
    const dir = new Directory(`file://${encodeURI(phonePaths().cookPhotosDir)}`);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const out = new File(dir, `${cookId}-${Date.now()}.jpg`);
    new File(picked).copy(out);
    if (!out.exists || (out.size ?? 0) === 0) {
      if (out.exists) out.delete();
      return null;
    }
    return out.uri;
  } catch {
    return null;
  }
}

/** A picked photo that did not end up on a recipe (Cancel, or picked again): its file goes. */
export function dropPickedPhoto(uri: string | null): void {
  if (uri === null) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // already gone
  }
}
