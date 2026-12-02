// Every callable the app makes goes through here (2026-12-02, the minimum-version gate): the same getFunctions /
// httpsCallable as @react-native-firebase/functions, but each request's data carries this build
// (`_client: {build, platform}`, core AppUpdate.withClient), which the server takes off before the function runs and
// logs with the App Check marker, and a "this build is too old" answer brings up the update screen.
// Import from here, never from '@react-native-firebase/functions' (the lint config refuses it elsewhere).
import { getFunctions, httpsCallable as firebaseCallable } from '@react-native-firebase/functions';
import { AppUpdate } from '@coquina/core';
import { installedClient, noteCallableFailure } from './appVersion';

export { getFunctions };

type Functions = Parameters<typeof firebaseCallable>[0];
type Options = Parameters<typeof firebaseCallable>[2];

/** httpsCallable with the build added to the data. Call it as before: `(await httpsCallable(f, name)(data)).data`. */
export function httpsCallable(functions: Functions, name: string, options?: Options): (data?: unknown) => Promise<{ readonly data: unknown }> {
  const call = firebaseCallable(functions, name, options);
  return async (data?: unknown) => {
    try {
      return await call(AppUpdate.withClient(data, installedClient()));
    } catch (e) {
      noteCallableFailure(e);
      throw e;
    }
  };
}
