// Kroger through the krogerToken callable (Flutter services/kroger/functions_kroger_server.dart and main.dart, app
// 1.0.46). The server decides who sees it (Todd only for now), so the status is asked again on every sign-in change and
// forgotten on sign-out. The sign-in answer comes back as coquina://kroger/callback, which App.tsx's link intake hands
// to KrogerCallbacks before groups and families see it.
import { getApp } from '@react-native-firebase/app';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';
import { HttpKrogerApi, KrogerProblem, type AuthService, type KrogerServer } from '@coquina/core';
import { Linking } from 'react-native';

const TIMEOUT_S = 30;
const OFFLINE = "Couldn't reach Coquina. Check the connection and try again.";

const functionsServer: KrogerServer = {
  async call(action, data = {}) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const call = httpsCallable(getFunctions(getApp(), 'us-central1'), 'krogerToken', { timeout: TIMEOUT_S * 1000 });
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new KrogerProblem(OFFLINE)), (TIMEOUT_S + 5) * 1000);
      });
      const r = await Promise.race([call({ ...data, action }), late]);
      const d = r.data;
      return typeof d === 'object' && d !== null ? (d as Record<string, unknown>) : {};
    } catch (e) {
      if (e instanceof KrogerProblem) throw e;
      const err = e as { code?: unknown; message?: unknown };
      if (typeof err.code === 'string') {
        // not-found: the function isn't deployed; permission-denied: Kroger isn't on for this account.
        const code = err.code.replace(/^functions\//, '');
        throw new KrogerProblem(code === 'unauthenticated' ? 'Sign in to use Kroger.' : typeof err.message === 'string' && err.message !== '' ? err.message : "Kroger isn't available.");
      }
      throw new KrogerProblem(OFFLINE);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  },
};

let api: HttpKrogerApi | null = null;

/** The phone's Kroger, following the signed-in account; null when this build has no Firebase. */
export function krogerFor(auth: AuthService): HttpKrogerApi | null {
  if (api !== null) return api;
  try {
    getApp();
  } catch {
    return null;
  }
  const k = new HttpKrogerApi(functionsServer, async (url) => {
    try {
      await Linking.openURL(url);
      return true;
    } catch {
      return false;
    }
  });
  let uid: string | null | undefined;
  auth.signedInUser.subscribe((u) => {
    const now = u?.uid ?? null;
    if (now === uid) return;
    const first = uid === undefined;
    uid = now;
    if (!first) k.reset();
    if (now !== null) void k.refresh();
  });
  api = k;
  return k;
}
