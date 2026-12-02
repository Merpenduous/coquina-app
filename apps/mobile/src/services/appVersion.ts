// The minimum-version gate's phone side (2026-12-02; core misc/appUpdate.ts): which build this is, the server's
// config/app doc, and the server's "this build is too old" from a callable. JavaScript only (no new native module, so
// the runtime fingerprint is unchanged and this ships over the air to store build 1012): the build number comes from
// expo-application, which store builds already have (Settings shows it since 1011).
import { AppUpdate, MutableStateFlow, type AppVersionConfig, type ClientInfo } from '@coquina/core';
import { Platform } from 'react-native';

/** A phone's client: always Android or iPhone. */
export type PhoneClient = ClientInfo & { readonly platform: 'android' | 'ios' };

let client: PhoneClient | null | undefined;

/** This installed build (its native build number, NOT the update's), or null where it cannot be told (tests, web). */
export function installedClient(): PhoneClient | null {
  if (client !== undefined) return client;
  client = null;
  try {
    const platform = Platform.OS === 'android' || Platform.OS === 'ios' ? Platform.OS : null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const a = require('expo-application') as { nativeBuildVersion?: string | null };
    const build = Number(a.nativeBuildVersion);
    if (platform !== null && Number.isSafeInteger(build) && build > 0) client = { build, platform };
  } catch {
    // a build without expo-application: no build number, so nothing is ever asked of it
  }
  return client;
}

/** Set when a callable answered "this build is too old" (the server's switch, functions/lib/appVersion.js). */
export const updateRequiredByServer = new MutableStateFlow(false);

/** A callable's failure: if it is the server's "update required", the blocking screen comes up. */
export function noteCallableFailure(e: unknown): void {
  if (AppUpdate.isUpdateRequired(e)) updateRequiredByServer.value = true;
}

const READ_TIMEOUT_MS = 10_000;

/** The server's config/app, or null when it cannot be read (offline, no Firebase in this build, rules say no):
 * the gate then asks nothing. Never throws. */
export async function readAppVersionConfig(): Promise<AppVersionConfig | null> {
  try {
    const { getApp } = await import('@react-native-firebase/app');
    const { doc, getDoc, getFirestore } = await import('@react-native-firebase/firestore');
    getApp(); // throws in a build without Firebase
    const read = getDoc(doc(getFirestore(), AppUpdate.DOC_PATH)).then((s) => AppUpdate.parse(s.exists() ? s.data() : null));
    const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), READ_TIMEOUT_MS));
    return await Promise.race([read, late]);
  } catch {
    return null;
  }
}
