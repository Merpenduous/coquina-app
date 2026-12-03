// Advanced features: the balance and the packs (Flutter features/plus/plus_screen.dart, app 1.0.13). The app is free;
// advanced features run on actions, sold as consumable packs through the store in services/packStore.ts. The balance is
// the server's (getQuota); the app never writes it. "See an example" shows the made-ahead demo (DemoScreen below).
import { ACTION_PACKS, ActionCosts, COURSE_LABELS, DemoContents, DemoWords, PacksController, PacksUi, PackWords, SITE_ORIGIN, StarterWords, demoCleanUpRows, type AuthService, type DemoContent, type PacksUiState } from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from '../typography';
import type { Cloud } from '../../services/cloud';
import { packStore } from '../../services/packStore';
import { AboveNavBar, BackBar, Button, photoSource } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

export const ADVANCED_TITLE = 'Advanced features';
// The public website (core misc/siteHosts.ts: coquina.cooking since 2026-12-03), where Settings > About links too.
const SITE = SITE_ORIGIN;

/** What one action buys (functions/config.js ACTION_COSTS). AI economics review (2026-12-02): Adapt, Snap and Organize at
 * the server's current price (getQuota `costs`: Adapt is 2 actions while it runs on Opus, 1 on Sonnet). */
function snapRow(quota: PacksUiState['quota']): readonly [string, string] {
  const two = ActionCosts.of(quota, 'scan');
  const three = ActionCosts.of(quota, 'scan3');
  const what = 'Read a handwritten recipe card from a photo';
  return [ActionCosts.words(two), three === two ? what : `${what} (${three} for three photos)`];
}

const actionCosts = (quota: PacksUiState['quota']): readonly (readonly [string, string])[] => [
  ['1 action', 'Clean up one recipe, simplify its steps, or one small help (swaps, tags, ideas)'],
  // Todd 2026-12-02: the server's Organize price (getQuota `costs.organize`), not a fixed "3 actions".
  [ActionCosts.words(ActionCosts.of(quota, 'organize')), 'Organize 20 recipes (courses, tags and cuisine)'],
  // "2 actions (3 for three photos)": the price in the narrow column, the three-photo price after the words.
  snapRow(quota),
  [ActionCosts.words(ActionCosts.of(quota, 'adapt')), 'Adapt a recipe to your preferences'],
];

function balanceLine(s: PacksUiState): string {
  const balance = s.quota?.balance ?? null;
  if (!s.signedIn) return 'Sign in to use advanced features';
  if (PacksUi.family(s)) return PackWords.family;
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
  const [demo, setDemo] = useState(false);

  return (
    <View style={{ flex: 1, backgroundColor: t.surface }}>
      <BackBar title={ADVANCED_TITLE} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={[styles.balance, { backgroundColor: on ? t.primaryContainer : t.surfaceContainerLow }]}>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Your actions</Text>
          <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface, fontSize: 26, fontWeight: '700' }} accessibilityLiveRegion="polite">
            {balanceLine(s)}
          </Text>
          {/* 2026-12-02: the one-time starter, said plainly: how many are free and what they cover (never "unlimited"). */}
          {!s.signedIn && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{StarterWords.offer}</Text>}
          {s.signedIn && StarterWords.line(s.quota) !== null && <Text style={{ color: t.onSurface, fontSize: 13 }}>{StarterWords.line(s.quota)}</Text>}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Actions never expire and follow your account to every phone.</Text>
        </View>
        <Text style={{ color: t.onSurface }}>{PackWords.why}</Text>
        <Button label={DemoWords.seeExample} kind="outlined" onPress={() => setDemo(true)} />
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
        {actionCosts(s.quota).map(([cost, what]) => (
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
      <Modal visible={demo} animationType="slide" onRequestClose={() => setDemo(false)}>
        {demo && <AboveNavBar><DemoScreen onBack={() => setDemo(false)} /></AboveNavBar>}
      </Modal>
    </View>
  );
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const DEMO_JSON = require('../../../assets/demo/advanced_features_demo.json') as object;

/** The made-ahead example (Flutter AdvancedDemoScreen): one sample recipe before and after Clean up, Simplify and
 * Organize. Nothing is sent and no action is used. Deviation: the packs are on the screen this opens from. */
function DemoScreen({ onBack }: { onBack: () => void }) {
  const t = useTheme();
  const d = useMemo<DemoContent | null>(() => {
    try {
      return DemoContents.parse(DEMO_JSON);
    } catch {
      return null;
    }
  }, []);
  const card = { backgroundColor: t.surfaceContainerLow, borderRadius: radius.lg, padding: space.md, gap: space.sm } as const;
  const head = (label: string) => (
    <Text style={{ color: t.onSurface, fontWeight: '700', letterSpacing: 0.5, marginTop: space.sm }} accessibilityRole="header">
      {label.toUpperCase()}
    </Text>
  );
  const chips = (label: string, items: readonly string[]) => (
    <View style={{ gap: 4 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
        {items.map((i) => (
          <View key={i} style={{ borderWidth: 1, borderColor: t.outlineVariant, borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 4 }}>
            <Text style={{ color: t.onSurface, fontSize: 13 }}>{i}</Text>
          </View>
        ))}
      </View>
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: t.surface }}>
      <BackBar title={DemoWords.title} onBack={onBack} />
      {d === null ? (
        <Text style={{ color: t.onSurface, padding: space.xl }}>Couldn't open the example.</Text>
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <View style={[styles.balance, { backgroundColor: t.tertiaryContainer }]}>
            <Text style={{ color: t.onSurface, fontWeight: '700' }}>{DemoWords.banner}</Text>
            <Text style={{ color: t.onSurface }}>{DemoWords.bannerDetail(PackWords.why)}</Text>
          </View>
          {photoSource(d.photo) !== null && <Image source={photoSource(d.photo)!} style={{ width: '100%', aspectRatio: 1.8, borderRadius: radius.lg }} accessibilityLabel={d.cleaned.title} />}
          {head('Clean up')}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{DemoWords.cleanUpNote}</Text>
          <View style={card}>
            {demoCleanUpRows(d).map(([before, after], i) => (
              <View key={i} style={{ gap: 2 }}>
                <Text style={{ color: t.onSurfaceVariant, textDecorationLine: 'line-through' }}>{before}</Text>
                <Text style={{ color: t.onSurface }}>{after}</Text>
              </View>
            ))}
            {d.changes.map((c) => (
              <Text key={c} style={{ color: t.onSurfaceVariant, fontSize: 13 }}>• {c}</Text>
            ))}
          </View>
          {head('Simplify')}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{DemoWords.simplifyNote(d.cleaned.steps.length, d.simplified.length)}</Text>
          <View style={card}>
            {d.simplified.map((step, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: space.sm }}>
                <Text style={{ color: t.primary, fontWeight: '700', width: 20 }}>{i + 1}</Text>
                <Text style={{ color: t.onSurface, flex: 1 }}>{step}</Text>
              </View>
            ))}
          </View>
          {head('Organize')}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{DemoWords.organizeNote}</Text>
          <View style={card}>
            {chips('Courses', d.courses.filter((c) => Object.values(COURSE_LABELS).includes(c)))}
            {chips('Tags', d.tags)}
            {chips('Cuisine', [d.cuisine])}
          </View>
          <Button label="Back to your actions" onPress={onBack} />
        </ScrollView>
      )}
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
