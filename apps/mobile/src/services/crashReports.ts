// Crash and AI-failure reports through Firebase Crashlytics (audit item 12, 2026-12-01).
//
// NEEDS A STORE BUILD: @react-native-firebase/crashlytics is a native module. The module is required lazily and every
// call is wrapped, so JS that runs in a binary without it (an older build) does nothing instead of crashing.
//
// What is sent: crashes (the native SDK catches them, JS ones included), and for each advanced-feature call that
// fails, a non-fatal report naming only the callable, the error code and how long it took. Never a payload, an answer,
// a recipe, a name or an email. Collection is off in debug builds.
type Crashlytics = {
  setCrashlyticsCollectionEnabled(on: boolean): Promise<void>;
  log(message: string): void;
  recordError(error: Error, name?: string): void;
  setAttribute?(name: string, value: string): Promise<null>;
};

let instance: Crashlytics | null | undefined;

function crashlytics(): Crashlytics | null {
  if (instance !== undefined) return instance;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@react-native-firebase/crashlytics') as { default: () => Crashlytics };
    instance = mod.default();
  } catch {
    instance = null; // a binary without the native module: reports are simply not sent
  }
  return instance;
}

/** Once at startup: collect in release builds only. [version] (runningVersion.ts diagnosticVersion, e.g.
 * "2.0.0 (1013) · update 12.02.26.9a") is kept on every report as "update", so a crash names the over-the-air update it
 * came from, not only the store build. */
export function startCrashReports(version?: string): void {
  const c = crashlytics();
  if (c === null) return;
  c.setCrashlyticsCollectionEnabled(!__DEV__).catch(() => {});
  if (version !== undefined) {
    try {
      c.setAttribute?.('update', version)?.catch(() => {});
    } catch {
      // reporting never breaks the app
    }
  }
}

/** A failed callable: name, error code and milliseconds only. */
export function reportCallFailure(name: string, code: string, ms: number): void {
  const c = crashlytics();
  if (c === null) return;
  try {
    c.log(`callable ${name} failed ${code} after ${Math.round(ms)} ms`);
    c.recordError(new Error(`callable ${name}: ${code}`), 'CallableFailure');
  } catch {
    // reporting never breaks the app
  }
}
