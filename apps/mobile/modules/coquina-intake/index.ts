// The app side of the local CoquinaIntake module (android/.../CoquinaIntakeModule.kt). Optional on purpose: on iOS,
// web or a build without it, every call answers as if nothing arrived.
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

interface NativeIntake {
  takeSharedText(): string | null;
  cancelLegacyWork(names: string[], tags: string[]): boolean;
  addListener(event: 'onSharedText', listener: (e: { text: string }) => void): EventSubscription;
}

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

  /** Cancels the old app's WorkManager jobs. False when it could not (no module or no context yet). */
  cancelLegacyWork(names: string[], tags: string[]): boolean {
    try {
      return native?.cancelLegacyWork(names, tags) ?? false;
    } catch {
      return false;
    }
  },
};
