// What code is running on this phone: the installed build and, when an over-the-air update is applied, its label
// (core misc/updateLabel.ts). Settings shows it under the account; feedback, the Adapt consent record, the backup's
// manifest and crash reports carry the same words (Todd, 2026-12-02: "update the label in feedback"), so a report says
// which update it came from: "2.0.0 (1013) · update 12.02.26.9a", or "· built in" when the store build's own code runs.
import { diagnosticVersionText, versionLineText } from '@coquina/core';
import Constants from 'expo-constants';

/** The update label the release workflow baked into this bundle when it published it ("12.02.26.1a"); undefined in a
 * store build's own code and in updates published before 2026-12-02. Read ONLY in app code (here): never in
 * app.config.ts or anything else the runtime fingerprint hashes, or published updates would stop reaching the
 * installed store builds. Babel inlines it, so it must stay written out as process.env.EXPO_PUBLIC_…. */
const UPDATE_LABEL: string | undefined = process.env.EXPO_PUBLIC_UPDATE_LABEL;

/** Which code runs: the build's own (embedded) or an update, with its label or publish time. */
export interface RunningCode {
  readonly embedded: boolean;
  readonly label: string | null;
  readonly createdAt: Date | null;
}

/** expo-updates' answer; with no expo-updates (tests, a development client) the build's own code. */
export function runningCode(): RunningCode {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const u = require('expo-updates') as { isEmbeddedLaunch?: boolean; createdAt?: Date | null };
    return { embedded: u.isEmbeddedLaunch !== false, label: UPDATE_LABEL ?? null, createdAt: u.createdAt ?? null };
  } catch {
    return { embedded: true, label: null, createdAt: null };
  }
}

/** "2.0.0 (1013)": the installed build's version and number, read with expo-application (a native module, so older
 * builds, and tests, give the version alone). */
export function installedVersion(): string {
  const fallback = `${Constants.expoConfig?.version ?? '2.0.0'}`;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const a = require('expo-application') as { nativeApplicationVersion?: string | null; nativeBuildVersion?: string | null };
    if (a.nativeBuildVersion) return `${a.nativeApplicationVersion ?? fallback} (${a.nativeBuildVersion})`;
  } catch {
    // a build without expo-application: the version alone
  }
  return fallback;
}

/** Settings' line under the account: "Coquina 2.0.0 (1012) · update 12.02.26.1a". */
export function versionLine(): string {
  return versionLineText(`Coquina ${installedVersion()}`, runningCode());
}

/** What feedback, the Adapt consent record and the backup manifest send: "2.0.0 (1013) · update 12.02.26.9a" (at most
 * 40 characters, the rules' limit for `appVersion`). */
export function diagnosticVersion(): string {
  return diagnosticVersionText(installedVersion(), runningCode());
}
