// Advanced features: the balance and the packs (Flutter features/plus/plus_screen.dart, app 1.0.13). The app is free;
// advanced features run on actions, sold as consumable packs through the store in services/packStore.ts. The balance is
// the server's (getQuota); the app never writes it. Not here yet: "See an example" (the ready-made demo recipe).
import { ACTION_PACKS, PacksController, PacksUi, PackWords, type AuthService, type PacksUiState } from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, ToastAndroid, View } from 'react-native';
import type { Cloud } from '../../services/cloud';
import { packStore } from '../../services/packStore';
import { BackBar } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

export const ADVANCED_TITLE = 'Advanced features';
const SITE = 'https://recipe-14bb2.web.app';

/** What one action buys (functions/config.js ACTION_COSTS). */
const ACTION_COSTS: readonly (readonly [string, string])[] = [
  ['1 action', 'Clean up one recipe, simplify its steps, or one small help (swaps, tags, ideas)'],
  ['3 actions', 'Organize 20 recipes (courses, tags and cuisine)'],
  ['2 actions', 'Read a handwritten recipe card from a photo'],
];

function balanceLine(s: PacksUiState): string {
  const balance = s.quota?.balance ?? null;
  if (!s.signedIn) return 'Sign in to use advanced features';
  if (PacksUi.family(s)) return 'Unlimited through your family';
  if (!s.quotaChecked) return 'Checking…';
  if (balance === null) return s.quota === null ? "Couldn't check just now" : 'Not on sale yet';
  return balance === 1 ? '1 action left' : `${balance} actions left`;
}

export function PacksScreen({ auth, cloud, onBack }: { auth: AuthService; cloud: Cloud; onBack: () => void }) {
  const t = useTheme();
  const [message, setMessage] = useState<string | null>(null);
  const controller = useMemo(
    () =>
      new PacksController(auth, () => cloud.ai.remaining(), packStore, {
        onMessage: (m) => {
          setMessage(m);
          ToastAndroid.show(m, ToastAndroid.LONG);
        },
        recheckGate: () => void cloud.gate.recheck(),
      }),
    [auth, cloud],
  );
  useEffect(() => () => controller.dispose(), [controller]);
  const s = useStateFlow(controller.state);
  const balance = s.quota?.balance ?? null;
  const on = PacksUi.family(s) || (balance ?? 0) > 0;
  const whyNot = PacksUi.whyNot(s);
  const offers = s.offers ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: t.surface }}>
      <BackBar title={ADVANCED_TITLE} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={[styles.balance, { backgroundColor: on ? t.primaryContainer : t.surfaceContainerLow }]}>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Your actions</Text>
          <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface, fontSize: 26, fontWeight: '700' }} accessibilityLiveRegion="polite">
            {balanceLine(s)}
          </Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Actions never expire and follow your account to every phone.</Text>
        </View>
        <Text style={{ color: t.onSurface }}>{PackWords.why}</Text>
        <Text style={{ color: t.onSurfaceVariant }}>{PackWords.backup}</Text>

        {!s.offersChecked && <ActivityIndicator color={t.primary} />}
        {(offers.length > 0 ? offers : s.offersChecked ? ACTION_PACKS.map((pack) => ({ pack, priceText: '' })) : []).map((o) => {
          const canBuy = PacksUi.canBuy(s) && s.busy === null;
          return (
            <Pressable
              key={o.pack.productId}
              onPress={() => {
                setMessage(null);
                void controller.buy(o.pack);
              }}
              disabled={!canBuy}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canBuy, busy: s.busy === o.pack }}
              accessibilityLabel={`${o.pack.actions} actions${o.priceText === '' ? '' : `, ${o.priceText}`}`}
              style={[styles.pack, { borderColor: o.pack.bestValue ? t.primary : t.outlineVariant, opacity: canBuy ? 1 : 0.6 }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }}>{o.pack.actions} actions</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{o.pack.bestValue ? `${o.pack.label} · best value` : o.pack.label}</Text>
              </View>
              {s.busy === o.pack ? <ActivityIndicator color={t.primary} /> : <Text style={{ color: t.primary, fontSize: 18, fontWeight: '700' }}>{o.priceText}</Text>}
            </Pressable>
          );
        })}
        {whyNot !== null && <Text style={{ color: t.onSurfaceVariant }}>{whyNot}</Text>}
        {message !== null && message !== whyNot && <Text style={{ color: t.onSurface }}>{message}</Text>}

        <Text style={{ color: t.onSurface, fontWeight: '700', letterSpacing: 0.5, marginTop: space.md }} accessibilityRole="header">
          WHAT AN ACTION BUYS
        </Text>
        {ACTION_COSTS.map(([cost, what]) => (
          <View key={what} style={styles.cost}>
            <Text style={{ color: t.primary, fontWeight: '700', width: 84 }}>{cost}</Text>
            <Text style={{ color: t.onSurface, flex: 1 }}>{what}</Text>
          </View>
        ))}
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>If something goes wrong or an answer can&apos;t be used, no action is taken.</Text>
        <View style={styles.links}>
          <Pressable onPress={() => void Linking.openURL(`${SITE}/privacy`)} accessibilityRole="link">
            <Text style={{ color: t.primary, fontWeight: '600' }}>Privacy policy</Text>
          </Pressable>
          <Pressable onPress={() => void Linking.openURL(`${SITE}/terms`)} accessibilityRole="link">
            <Text style={{ color: t.primary, fontWeight: '600' }}>Terms of Use</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: space.lg, gap: space.md },
  balance: { borderRadius: radius.lg, padding: space.lg, gap: 4 },
  pack: { flexDirection: 'row', alignItems: 'center', borderWidth: 2, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  cost: { flexDirection: 'row', gap: space.sm },
  links: { flexDirection: 'row', gap: space.xl, paddingVertical: space.md },
});
