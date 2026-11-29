// The app side of the local CoquinaIntake module (android/.../CoquinaIntakeModule.kt). Optional on purpose: on iOS,
// web or a build without it, every call answers as if nothing arrived.
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

interface NativeIntake {
  takeSharedText(): string | null;
  takeSharedFile(): SharedFile | null;
  copyFile(uri: string, dir: string, maxBytes: number): Promise<{ path?: string; name?: string; error?: 'tooBig' | 'failed' }>;
  cancelLegacyWork(names: string[], tags: string[]): boolean;
  addListener(event: 'onSharedText', listener: (e: { text: string }) => void): EventSubscription;
  addListener(event: 'onSharedFile', listener: (e: SharedFile) => void): EventSubscription;
}

/** A file shared to Coquina or opened with it: its content: or file: uri and the name it is shown with. */
export interface SharedFile {
  readonly uri: string;
  readonly name: string;
}

export type CopiedFile = { readonly kind: 'ok'; readonly path: string; readonly name: string } | { readonly kind: 'tooBig' } | { readonly kind: 'failed' };

const native = requireOptionalNativeModule<NativeIntake>('CoquinaIntake');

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

  /** Cancels the old app's WorkManager jobs. False when it could not (no module or no context yet). */
  cancelLegacyWork(names: string[], tags: string[]): boolean {
    try {
      return native?.cancelLegacyWork(names, tags) ?? false;
    } catch {
      return false;
    }
  },
};
