// Screenshots with feedback (Todd, 2026-11-30): up to three pictures a signed-in sender attaches, shrunk to a JPEG of at
// most 500 KB and uploaded to feedbackImages/{uid}/{feedbackDocId}/{1|2|3}.jpg. storage.rules (Merpenduous/coquina)
// let the sender create each once and ONLY Todd's verified account read them: never public, never on the Ideas board.
// Deleted after 90 days and with the sender's account. Uses the picker, image manipulator and Storage the app already
// ships, so this needs no store build.
import { getApp } from '@react-native-firebase/app';
import { getStorage, putFile, ref } from '@react-native-firebase/storage';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { File } from 'expo-file-system';

export const FEEDBACK_IMAGES_MAX = 3;
/** The rules allow 512 KB; aim a little under. */
const TARGET_BYTES = 500 * 1024;
const SIDES = [1600, 1200, 900] as const;
const QUALITIES = [0.7, 0.5, 0.35] as const;

const sizeOf = (uri: string): number => {
  try {
    const f = new File(uri);
    return f.exists ? (f.size ?? 0) : 0;
  } catch {
    return 0;
  }
};

const drop = (uri: string): void => {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // a cache file
  }
};

/** Shrinks one picked picture to a JPEG under the limit: its file:// uri in the cache, or null if it can't. */
async function shrink(uri: string): Promise<string | null> {
  let width: number;
  let height: number;
  try {
    const probe = await ImageManipulator.manipulate(uri).renderAsync();
    width = probe.width;
    height = probe.height;
  } catch {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  const largest = Math.max(width, height);
  for (const side of [...new Set(SIDES.map((s) => Math.min(s, largest)))]) {
    const ctx = ImageManipulator.manipulate(uri);
    if (side < largest) {
      const scale = side / largest;
      ctx.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
    }
    const image = await ctx.renderAsync();
    for (const q of QUALITIES) {
      const saved = await image.saveAsync({ compress: q, format: SaveFormat.JPEG });
      const n = sizeOf(saved.uri);
      if (n > 0 && n <= TARGET_BYTES) return saved.uri;
      drop(saved.uri);
    }
  }
  return null;
}

/** Opens the photo library for up to [room] pictures and shrinks each: the file:// uris that worked. */
export async function pickFeedbackImages(room: number): Promise<string[]> {
  if (room <= 0) return [];
  const r = await launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: room > 1, selectionLimit: room, quality: 1 });
  if (r.canceled) return [];
  const out: string[] = [];
  for (const a of (r.assets ?? []).slice(0, room)) {
    const small = await shrink(a.uri);
    if (small !== null) out.push(small);
  }
  return out;
}

/** Forgets shrunk pictures that were removed or not sent. */
export function discardFeedbackImages(uris: readonly string[]): void {
  uris.forEach(drop);
}

/** Uploads the shrunk pictures for one feedback doc; how many made it. The cache files go either way. */
export async function uploadFeedbackImages(uid: string, feedbackId: string, uris: readonly string[]): Promise<number> {
  const storage = getStorage(getApp());
  let sent = 0;
  for (const [i, uri] of uris.slice(0, FEEDBACK_IMAGES_MAX).entries()) {
    try {
      const path = decodeURI(uri.replace(/^file:\/\//, ''));
      await putFile(ref(storage, `feedbackImages/${uid}/${feedbackId}/${i + 1}.jpg`), path, { contentType: 'image/jpeg', cacheControl: 'private, max-age=0' });
      sent += 1;
    } catch {
      // counted as not sent
    } finally {
      drop(uri);
    }
  }
  return sent;
}
