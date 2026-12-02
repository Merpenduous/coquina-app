// The minimum-version gate (2026-12-02; core misc/appUpdate.ts, server doc config/app). Over everything, from the
// app's root (index.ts):
//  - below recommendBuild: "A new version of Coquina is ready", Update (the store listing) or Not now (until the next
//    launch);
//  - below minBuild, or a callable answered "update required": a screen that stays until the app is updated. Only the
//    store button works; nothing on the phone is deleted or changed.
// Looked at on launch and when the app comes back to the front (at most hourly, every time while blocked). A doc that
// cannot be read asks nothing (fail open).
import { AppUpdate, AppUpdateWords, type AppVersionConfig, type UpdateNeed } from '@coquina/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { useStateFlow } from './hooks';
import { BRAND, ON_BRAND, radius, space, useTheme } from './theme';
import { installedClient, readAppVersionConfig, updateRequiredByServer } from '../services/appVersion';

/** What to show for [cfg] (null = not read) and the server's own refusal. Exported for tests. */
export function gateNeed(cfg: AppVersionConfig | null, refusedByServer: boolean, client = installedClient()): UpdateNeed {
  if (refusedByServer) return 'required';
  if (cfg === null || client === null) return 'none';
  return AppUpdate.need(cfg, client.platform, client.build);
}

export function UpdateGate() {
  const t = useTheme();
  const refused = useStateFlow(updateRequiredByServer);
  const [cfg, setCfg] = useState<AppVersionConfig | null>(null);
  const [later, setLater] = useState(false);
  const lastCheck = useRef(0);
  const need = gateNeed(cfg, refused);
  const blocked = useRef(false);
  useEffect(() => {
    blocked.current = need === 'required';
  }, [need]);

  const check = useCallback(async () => {
    lastCheck.current = Date.now();
    const got = await readAppVersionConfig();
    if (got === null) return; // could not read: keep what we had (nothing, on launch)
    setCfg(got);
    // The server's refusal came from this doc; once it no longer says too old (Todd lowered it), let the app go.
    const client = installedClient();
    if (client !== null && AppUpdate.need(got, client.platform, client.build) !== 'required') updateRequiredByServer.value = false;
  }, []);

  useEffect(() => {
    if (installedClient() === null) return; // tests, a build without expo-application: nothing to compare
    void check();
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      if (blocked.current || Date.now() - lastCheck.current >= AppUpdate.CHECK_EVERY_MS) void check();
    });
    return () => sub.remove();
  }, [check]);

  const client = installedClient();
  if (client === null || need === 'none' || (need === 'recommended' && later)) return null;
  const store = AppUpdateWords.storeName(client.platform);
  const open = (): void => void Linking.openURL(AppUpdate.storeUrl(client.platform)).catch(() => {});
  const required = need === 'required';
  const message = cfg?.message ?? null;
  return (
    <Modal visible transparent={!required} animationType="fade" onRequestClose={() => (required ? undefined : setLater(true))}>
      <View style={required ? [styles.full, { backgroundColor: t.background }] : styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]} accessibilityViewIsModal>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            {required ? AppUpdateWords.requiredTitle : AppUpdateWords.readyTitle}
          </Text>
          {message !== null && <Text style={{ color: t.onSurface }}>{message}</Text>}
          <Text style={{ color: t.onSurfaceVariant }}>{required ? AppUpdateWords.requiredBody(store) : AppUpdateWords.readyBody(store)}</Text>
          <View style={styles.actions}>
            {!required && (
              <Pressable onPress={() => setLater(true)} accessibilityRole="button" style={styles.action}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>{AppUpdateWords.later}</Text>
              </Pressable>
            )}
            <Pressable onPress={open} accessibilityRole="button" style={[styles.action, styles.go]}>
              <Text style={{ color: ON_BRAND, fontWeight: '700' }}>{AppUpdateWords.update}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.xl },
  full: { flex: 1, justifyContent: 'center', padding: space.xl },
  card: { borderRadius: radius.lg, padding: space.xl, gap: space.md },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.lg },
  action: { paddingVertical: space.sm, paddingHorizontal: space.md },
  go: { backgroundColor: BRAND, borderRadius: radius.pill, paddingHorizontal: space.lg },
});
