// Photo backup on the phone (Flutter services/photos photo_encoder.dart and photo_backup_scheduler.dart): the encoder
// that makes the uploaded copy, and the runner that asks for a pass while the app is open.
//
// Encoder: a fresh JPEG of at most 1600 px, aiming for 150 KB, never over 400 KB, the same sizes and quality steps as
// Flutter's JpegPhotoEncoder; expo-image-manipulator redraws the picture, so its metadata (GPS included) is dropped and
// it is turned the right way up. The bytes differ from Flutter's encoder (a different JPEG library), which nothing
// depends on: paths hash whatever bytes are uploaded.
//
// Runner: background jobs are not part of this app yet, so a pass runs while the app is in the front (on Wi-Fi unless
// "use mobile data" is on), retrying with backoff, in stretches of 25 s, and again when the app comes back.
import { PHOTO_UPLOAD, PhotoUpload, type FilePort, type PhotoBackupScheduler, type PhotoEncoder } from '@coquina/core';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { getNetworkStateAsync, NetworkStateType } from 'expo-network';
import { AppState } from 'react-native';

// The same limits as the website's upload (core photoSizes.ts PHOTO_UPLOAD; unchanged numbers).
const SIDES = PHOTO_UPLOAD.sides;
const QUALITIES = PHOTO_UPLOAD.qualities;
const TARGET_BYTES = PHOTO_UPLOAD.targetBytes;
const MAX_BYTES = PHOTO_UPLOAD.maxBytes;

export function jpegPhotoEncoder(files: FilePort): PhotoEncoder {
  return async (path) => {
    const uri = path.startsWith('file://') ? path : `file://${encodeURI(path)}`;
    let width: number;
    let height: number;
    try {
      const probe = await ImageManipulator.manipulate(uri).renderAsync();
      width = probe.width;
      height = probe.height;
    } catch {
      return null; // not a picture this phone can read
    }
    if (width <= 0 || height <= 0) return null;
    const largest = Math.max(width, height);
    let best: Uint8Array | null = null;
    // Never scaled up; a small picture gets one size only.
    for (const side of [...new Set(SIDES.map((s) => Math.min(s, largest)))]) {
      const scale = side / largest;
      const ctx = ImageManipulator.manipulate(uri);
      if (side < largest) ctx.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
      const image = await ctx.renderAsync();
      for (const q of QUALITIES) {
        const saved = await image.saveAsync({ compress: q, format: SaveFormat.JPEG });
        const local = saved.uri.replace(/^file:\/\//, '');
        const bytes = files.read(decodeURI(local));
        try {
          files.delete(decodeURI(local));
        } catch {
          // a cache file
        }
        if (bytes === null) continue;
        if (bytes.length <= TARGET_BYTES) return bytes;
        if (best === null || bytes.length < best.length) best = bytes;
      }
    }
    return best !== null && best.length <= MAX_BYTES ? best : null;
  };
}

/** Runs passes of backup while the app is in the front. */
export class ForegroundPhotoRunner implements PhotoBackupScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private running = false;
  private anyNetwork = false;

  constructor(private readonly backup: () => PhotoUpload) {
    AppState.addEventListener('change', (s) => {
      if (s === 'active') this.backup().kickOnResume();
      else this.cancelTimer();
    });
  }

  schedule(anyNetwork: boolean, replace: boolean): void {
    this.anyNetwork = anyNetwork;
    if (this.running && !replace) return;
    if (this.timer !== null && !replace) return;
    this.cancelTimer();
    this.timer = setTimeout(() => void this.run(), 1000);
  }

  cancel(): void {
    this.cancelTimer();
    this.failures = 0;
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async networkOk(): Promise<boolean> {
    try {
      const n = await getNetworkStateAsync();
      if (n.isConnected !== true) return false;
      return this.anyNetwork || n.type === NetworkStateType.WIFI || n.type === NetworkStateType.ETHERNET;
    } catch {
      return false;
    }
  }

  private async run(): Promise<void> {
    this.timer = null;
    if (this.running || AppState.currentState !== 'active') return;
    if (!(await this.networkOk())) return; // asked again when the app comes back
    this.running = true;
    try {
      for (;;) {
        const outcome = await this.backup().runOnce(Date.now() + 25_000, () => AppState.currentState !== 'active');
        if (outcome === 'MORE') continue;
        if (outcome === 'RETRY') {
          this.failures++;
          const wait = Math.min(30_000 * 2 ** Math.min(this.failures - 1, 6), 30 * 60_000);
          this.timer = setTimeout(() => void this.run(), wait);
        } else {
          this.failures = 0;
        }
        return;
      }
    } finally {
      this.running = false;
    }
  }
}
