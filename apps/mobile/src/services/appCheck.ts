// Firebase App Check (2026-12-02, "prepare for 500,000 users"): every Firestore, Storage and Functions request carries
// a token that says it comes from this app on a real device.
//
// NEEDS A STORE BUILD: @react-native-firebase/app-check is a native module (its config plugin also registers the
// provider factory in the iPhone's AppDelegate, and the App Attest entitlement is in app.config.ts). The module is
// required lazily and every call is wrapped, so this JS in a binary without it (build 1012 and older) does nothing.
//
// Providers:
//   release builds   iPhone: App Attest ('appAttestWithDeviceCheckFallback': React Native Firebase uses DeviceCheck only
//                    below iOS 14, which this app does not support, so in practice App Attest; an iPhone that cannot
//                    attest simply gets no token). Android: Play Integrity.
//
// Never blocks the app: initializeAppCheck() returns at once and only warns if the provider cannot be set up, and when
// a token cannot be fetched (no Play services, over the Play Integrity quota, App Attest unavailable, offline) the
// Firebase SDKs still send the request, without a valid token. That is fine while nothing is enforced (below).
//   __DEV__ builds   the debug provider (simulators, emulators, the dev client). Its token is
//                    EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN when the build has one (EAS "development" environment only, never
//                    production), else the SDK makes one and logs it: register it in the Firebase console
//                    (App Check > Apps > the app > Manage debug tokens).
//
// Nothing is refused yet: the server only LOGS callables without a valid token (Merpenduous/coquina
// firebase/functions/lib/appCheck.js) and Firestore / Storage stay unenforced in the console until Todd turns them on.
type AppCheckModule = {
  ReactNativeFirebaseAppCheckProvider: new () => { configure(options: Record<string, unknown>): void };
  initializeAppCheck(app: unknown, options: { provider: unknown; isTokenAutoRefreshEnabled: boolean }): unknown;
};

let started = false;

/** The providers for this build: debug in __DEV__, the real attestation providers otherwise. */
export function appCheckProviders(dev: boolean, debugToken?: string): Record<string, unknown> {
  const debug = debugToken ? { provider: 'debug', debugToken } : { provider: 'debug' };
  return dev
    ? { android: debug, apple: debug }
    : { android: { provider: 'playIntegrity' }, apple: { provider: 'appAttestWithDeviceCheckFallback' } };
}

/** Once, before the first Firestore / Functions / Storage call. Never throws. */
export function startAppCheck(): void {
  if (started) return;
  started = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@react-native-firebase/app-check') as AppCheckModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getApp } = require('@react-native-firebase/app') as { getApp(): unknown };
    const provider = new mod.ReactNativeFirebaseAppCheckProvider();
    provider.configure(appCheckProviders(__DEV__, process.env.EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN || undefined));
    mod.initializeAppCheck(getApp(), { provider, isTokenAutoRefreshEnabled: true });
  } catch {
    // a binary without the native module, or no Firebase in this build: requests simply go without a token
  }
}
