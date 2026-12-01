// The app side of the local CoquinaIntake module (android/.../CoquinaIntakeModule.kt, ios/CoquinaIntakeModule.swift).
// Optional on purpose: on web or a build without it, every call answers as if nothing arrived. On iOS nothing is shared
// through it: the Share Extension's inbox is drained by src/services/iosShareInbox.ts.
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

interface NativeIntake {
  takeSharedText(): string | null;
  takeSharedFile(): SharedFile | null;
  copyFile(uri: string, dir: string, maxBytes: number): Promise<{ path?: string; name?: string; error?: 'tooBig' | 'failed' }>;
  cancelLegacyWork(names: string[], tags: string[]): boolean;
  prepareJpeg(inPath: string, outPath: string, quarterTurns: number, crop: number[], maxSide: number, quality: number): Promise<boolean>;
  readText(path: string): Promise<string>;
  /** From 2.0.0 (1011). */
  readTextLines?(path: string): Promise<TextLine[]>;
  /** Android: writes under the app's data folder outside files/ and cache/, which expo-file-system refuses. */
  privateMkdirs?(path: string): void;
  privateCopy?(from: string, to: string): void;
  privateRename?(from: string, to: string): void;
  privateWrite?(path: string, bytes: Uint8Array): void;
  /** iOS only: the Share Extension's App Group inbox as a file: URL, or null. */
  shareInbox?(): string | null;
  addListener(event: 'onSharedText', listener: (e: { text: string }) => void): EventSubscription;
  addListener(event: 'onSharedFile', listener: (e: SharedFile) => void): EventSubscription;
}

/** A file shared to Coquina or opened with it: its content: or file: uri and the name it is shown with. */
export interface SharedFile {
  readonly uri: string;
  readonly name: string;
}

/** One line of text read from a photo: its box is 0..1 of the photo, top-left origin. `block` groups lines that
 * Android's ML Kit read as one block; on iPhone every line is its own block. */
export interface TextLine {
  readonly text: string;
  readonly block: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export type CopiedFile = { readonly kind: 'ok'; readonly path: string; readonly name: string } | { readonly kind: 'tooBig' } | { readonly kind: 'failed' };

const native = requireOptionalNativeModule<NativeIntake>('CoquinaIntake');

/** The Android helpers for databases/ and no_backup/ (see CoquinaIntakeModule.kt), or null where the build has none. */
export const PrivateFiles: Required<Pick<NativeIntake, 'privateMkdirs' | 'privateCopy' | 'privateRename' | 'privateWrite'>> | null =
  native?.privateMkdirs && native.privateCopy && native.privateRename && native.privateWrite
    ? {
        privateMkdirs: (p) => native.privateMkdirs!(p),
        privateCopy: (a, b) => native.privateCopy!(a, b),
        privateRename: (a, b) => native.privateRename!(a, b),
        privateWrite: (p, b) => native.privateWrite!(p, b),
      }
    : null;

export const Intake = {
  /** The text shared at launch, once. */
  takeSharedText(): string | null {
    try {
      return native?.takeSharedText() ?? null;
    } catch {
      return null;
    }
  },

  /** Text shared while the app is open. */
  onSharedText(listener: (text: string) => void): () => void {
    if (native === null) return () => {};
    const sub = native.addListener('onSharedText', (e) => listener(e.text));
    return () => sub.remove();
  },

  /** The file shared or opened at launch, once. */
  takeSharedFile(): SharedFile | null {
    try {
      return native?.takeSharedFile() ?? null;
    } catch {
      return null;
    }
  },

  /** A file shared or opened while the app is open. */
  onSharedFile(listener: (f: SharedFile) => void): () => void {
    if (native === null) return () => {};
    const sub = native.addListener('onSharedFile', listener);
    return () => sub.remove();
  },

  /** Copies a shared file into dir before anything reads it (the read grant lasts only as long as this activity). */
  async copyFile(uri: string, dir: string, maxBytes: number): Promise<CopiedFile> {
    if (native === null) return { kind: 'failed' };
    try {
      const r = await native.copyFile(uri, dir, maxBytes);
      if (r.path !== undefined) return { kind: 'ok', path: r.path, name: r.name ?? '' };
      return { kind: r.error === 'tooBig' ? 'tooBig' : 'failed' };
    } catch {
      return { kind: 'failed' };
    }
  },

  /** Snap: the photo upright, turned, cropped and scaled, as a JPEG at outPath. False when it can't. */
  async prepareJpeg(inPath: string, outPath: string, quarterTurns: number, crop: readonly number[], maxSide: number, quality: number): Promise<boolean> {
    if (native === null) return false;
    try {
      return await native.prepareJpeg(inPath, outPath, quarterTurns, [...crop], maxSide, quality);
    } catch {
      return false;
    }
  },

  /** Snap: the text in a photo, read on the phone; "" when there is none, null when the phone can't read text. */
  async readText(path: string): Promise<string | null> {
    if (native === null) return null;
    try {
      return (await native.readText(path)) ?? '';
    } catch {
      return null;
    }
  },

  /** Snap: the text in a photo line by line, with where each line sits; null when the phone can't (a build before
   * 1011, or reading failed). Nothing uses it yet: the cookbook page column logic comes over the air. */
  async readTextLines(path: string): Promise<readonly TextLine[] | null> {
    if (native?.readTextLines === undefined) return null;
    try {
      return await native.readTextLines(path);
    } catch {
      return null;
    }
  },

  /** iOS: the Share Extension's App Group inbox (a file: URL), or null (Android, or no App Group in the build). */
  shareInbox(): string | null {
    try {
      return native?.shareInbox?.() ?? null;
    } catch {
      return null;
    }
  },

  /** Cancels the old app's WorkManager jobs. False when it could not (no module or no context yet). */
  cancelLegacyWork(names: string[], tags: string[]): boolean {
    try {
      return native?.cancelLegacyWork(names, tags) ?? false;
    } catch {
      return false;
    }
  },
};
