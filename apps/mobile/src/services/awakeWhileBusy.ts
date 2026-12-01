// Todd (2026-12-01): "when screen goes dark, sync stops now". Sync and photo backup run only while the app is in
// front (Android and iPhone pause a backgrounded app's JavaScript), so a long restore or backup stopped every time the
// screen timed out. Until the next store build adds real background work, the screen stays on while there is work in
// flight: the outbox has rows to send, or photo backup has photos left. It goes back to normal the moment that is done,
// or when the person leaves the app. expo-keep-awake is in the store builds already (a dependency of expo itself), so
// this goes out over the air. Nothing here reads anything from the server.
import type { PhotoBackupStatus, StateFlow, SyncStatus } from '@coquina/core';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { AppState } from 'react-native';

const TAG = 'coquina-busy';

/** True while sync or photo backup has work it is doing now. Exported for tests. */
export function busyNow(sync: SyncStatus, photos: PhotoBackupStatus): boolean {
  const syncing = sync.kind === 'Syncing' || (sync.kind === 'Pending' && sync.count > 0);
  // WAITING with `ask` = backup was never switched on for this phone: nothing will run.
  const backingUp = photos.state === 'RUNNING' || (photos.state === 'WAITING' && !photos.ask);
  return syncing || backingUp;
}

/** Keeps the screen on while busyNow is true and the app is in front. Returns a stop function. */
export function keepAwakeWhileBusy(sync: StateFlow<SyncStatus>, photos: StateFlow<PhotoBackupStatus>): () => void {
  let on = false;
  const update = (): void => {
    const want = AppState.currentState === 'active' && busyNow(sync.value, photos.value);
    if (want === on) return;
    on = want;
    if (want) void activateKeepAwakeAsync(TAG).catch(() => (on = false));
    else void deactivateKeepAwake(TAG).catch(() => {});
  };
  const subs = [sync.subscribe(update), photos.subscribe(update)];
  const app = AppState.addEventListener('change', update);
  update();
  return () => {
    for (const s of subs) s.close();
    app.remove();
    if (on) void deactivateKeepAwake(TAG).catch(() => {});
    on = false;
  };
}
