// Step-through shopping (Todd 2026-11-30) on a Meijer, Walmart or Azure Standard store's list. The retailer's own website opens in a
// panel, already searching for the first item. The person adds it to their cart on the retailer's page, then taps
// "Added, next" (or Skip) here, and the panel loads the search for the next item, through the list.
//
// The hard line, from both retailers' terms (no bots, scraping or unofficial endpoints): this panel only ever opens
// ordinary public search links. There is no injected script, no onMessage, no automated click, nothing reads the page,
// and the person signs in to the retailer on the retailer's own page (Coquina never sees it). So the wording never
// promises prices or what is in the cart: "Added" is the person's word for it.
//
// Azure Standard (Todd 2026-12-02: "make sure user is logged in"): the trip starts with a sign-in check that looks only
// at which address the panel is on (core AzureGate: Azure's account page stays put when signed in and moves to its
// sign-in page when not). Signed out, the first step is Azure's own sign-in page, going on to item 1's search, with
// "I'm signed in, start shopping". The password is typed into Azure's page; Coquina never reads, keeps or fills it.
//
// Not an open browser (Todd 2026-12-03): pages load in the panel only on the store's own site and its subdomains (its
// sign-in too); a link to any other site opens in the phone's browser (core stepShopStep).
import {
  AzureGate,
  AzureSignIn,
  STEP_SHOP_SITES,
  StepShop,
  StepShopRefused,
  partnerNote,
  plainLink,
  stepShopStep,
  stepShopStops,
  type AzureGatePhase,
  type ShopLinkContext,
  type GroceryItem,
  type StepShopChain,
  type StepShopTrip,
} from '@coquina/core';
import { useEffect, useRef, useState, type ComponentType, type RefAttributes } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { WebView as RNWebView } from 'react-native-webview';
import type { AndroidWebViewProps } from 'react-native-webview/lib/WebViewTypes';
import { BackBar, Button } from '../components';
import { Icon } from '../icons';
import { space, useTheme } from '../theme';
import { Text } from '../typography';

interface WebHandle {
  goBack(): void;
  reload(): void;
}

// As BrowserScreen: react-native-webview 14's published type reduces to never, so the shared Android props type it.
const WebView = RNWebView as unknown as ComponentType<AndroidWebViewProps & RefAttributes<WebHandle>>;

export function StepShopScreen({
  chain,
  items,
  links,
  onClose,
  onMarkBought,
}: {
  chain: StepShopChain;
  items: readonly GroceryItem[];
  /** The "Shopping partner links" switch and Walmart's alcohol rule: every link goes through core shop/partnerLinks.ts. */
  links: ShopLinkContext;
  onClose: () => void;
  /** Checks off on the list the items the person said they added. */
  onMarkBought: (items: readonly GroceryItem[]) => void;
}) {
  const t = useTheme();
  const site = STEP_SHOP_SITES[chain];
  // The list as it was when the trip started, so checking items off elsewhere doesn't shift the steps.
  const [stops] = useState(() => stepShopStops(chain, items, links));
  const [trip, setTrip] = useState<StepShopTrip>(StepShop.start);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [canBack, setCanBack] = useState(false);
  const [gate, setGate] = useState<AzureGatePhase>(() => AzureGate.start(chain));
  // Bumped to load the item's search again after a sign-in partway through (a new panel; Azure's cookies stay).
  const [reloads, setReloads] = useState(0);
  // The link the store's site refused (core StepShopRefused), so the note goes away on the next item.
  const [refusedLink, setRefusedLink] = useState<string | null>(null);
  const lastUrl = useRef<string | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const web = useRef<WebHandle>(null);
  const stop = stops[trip.index];
  const added = StepShop.addedItems(trip, stops);
  const signingIn = gate !== 'shopping';
  // Azure's account and sign-in pages (before the items) are never partner links: always plain. Item links went through
  // the partner-link wrapper in stepShopStops.
  const azurePage = AzureGate.pageUrl(gate, stops[0]?.url ?? '');

  // The check never hangs: after CHECK_TIMEOUT_MS it shows the sign-in step, where the person can go on.
  useEffect(() => {
    if (gate !== 'checking') return undefined;
    const t = setTimeout(() => setGate((g) => AzureGate.timedOut(g)), AzureSignIn.CHECK_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [gate]);
  useEffect(() => () => {
    if (settle.current !== null) clearTimeout(settle.current);
  }, []);

  if (stop === undefined) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title={`Shop at ${site.name}`} onBack={onClose} />
        <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', padding: space.xl }}>Nothing left to shop for here.</Text>
      </View>
    );
  }
  // The link the panel opens (Azure's account or sign-in page first, else this item's search).
  const opened = azurePage !== null ? plainLink(azurePage, { store: 'azure' }) : stop.url;

  // The address the panel is on, from every page change (Azure's in-page moves too). Only the address: nothing on the page.
  const onAddress = (url: string): void => {
    const previous = lastUrl.current;
    if (url === previous) return;
    lastUrl.current = url;
    if (chain !== 'azure') return;
    if (gate !== 'shopping') setGate((g) => AzureGate.onPage(g, url));
    else if (AzureGate.backToSearch(previous, url)) setReloads((n) => n + 1);
  };

  const finish = (mark: boolean): void => {
    if (mark && added.length > 0) onMarkBought(added);
    onClose();
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={`Shop at ${site.name}`} onBack={onClose} />
      <View style={[styles.step, { borderBottomColor: t.outlineVariant }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '600' }}>
            {signingIn ? 'Before you start' : trip.done ? 'All the way through' : `Item ${trip.index + 1} of ${stops.length}`}
          </Text>
          <Text style={{ color: t.onSurface, fontSize: 17, fontWeight: '700' }} numberOfLines={2}>
            {gate === 'checking'
              ? AzureSignIn.text.checking
              : gate === 'signIn'
                ? AzureSignIn.text.signIn
                : trip.done
                  ? `${added.length} of ${stops.length} added on ${site.site}`
                  : stop.item.name}
          </Text>
          {/* "Partner link", only while this item's link carries a partner tag (never today: core PARTNER_PROGRAMS is empty). */}
          {!signingIn && !trip.done && partnerNote([stop]) !== null && (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{partnerNote([stop])}</Text>
          )}
        </View>
        <Pressable
          onPress={() => web.current?.goBack()}
          disabled={!canBack}
          accessibilityRole="button"
          accessibilityLabel={`Back a page on ${site.site}`}
          style={{ padding: space.sm }}
        >
          <Icon name="arrow_back_rounded" size={22} color={canBack ? t.onSurface : t.outlineVariant} />
        </Pressable>
        <Pressable
          onPress={() => {
            setRefusedLink(null);
            web.current?.reload();
          }}
          accessibilityRole="button"
          accessibilityLabel="Reload"
          style={{ padding: space.sm }}
        >
          <Icon name="refresh_rounded" size={22} color={t.onSurface} />
        </Pressable>
      </View>
      <View style={{ height: 3 }}>
        {loading && <View style={{ height: 3, width: `${Math.max(progress, 0.05) * 100}%`, backgroundColor: t.primary }} />}
      </View>
      <View style={styles.fill}>
        {/* A plain page load of the retailer's public search link (or, first, Azure's account or sign-in page): no
            injected script, no messages back. */}
        <WebView
          key={`panel-${reloads}`}
          ref={web}
          source={{ uri: opened }}
          javaScriptEnabled
          domStorageEnabled
          thirdPartyCookiesEnabled
          setSupportMultipleWindows={false}
          originWhitelist={['http://*', 'https://*', 'about:*']}
          // The store's own site only (core stepShopStep): any other site goes to the phone's browser.
          onShouldStartLoadWithRequest={(r) => {
            const top = r.isTopFrame !== false;
            const step = stepShopStep(r.url, chain, top, opened);
            if (step.kind === 'outside' && top) void Linking.openURL(step.url).catch(() => {});
            return step.kind === 'load';
          }}
          onLoadStart={() => {
            setLoading(true);
            setProgress(0);
          }}
          onLoadProgress={(e) => setProgress(e.nativeEvent.progress)}
          // The store's site refused the page (Access Denied): say so and offer the phone's browser. Status number only.
          onHttpError={(e) => {
            if (StepShopRefused.isRefusal(e.nativeEvent.statusCode)) setRefusedLink(opened);
          }}
          onLoadEnd={(e) => {
            setLoading(false);
            setProgress(1);
            if (gate !== 'checking') return;
            // Signed out, Azure's account page has moved to sign-in before it finishes loading; still there a moment
            // later means signed in.
            const url = lastUrl.current ?? e.nativeEvent.url;
            if (settle.current !== null) clearTimeout(settle.current);
            settle.current = setTimeout(() => setGate((g) => AzureGate.settled(g, lastUrl.current ?? url)), AzureSignIn.SETTLE_MS);
          }}
          onNavigationStateChange={(n) => {
            setCanBack(n.canGoBack);
            onAddress(n.url);
          }}
        />
      </View>
      {refusedLink === opened && (
        <View style={[styles.refused, { borderTopColor: t.outlineVariant, backgroundColor: t.background }]}>
          <Text style={{ color: t.onSurface, flex: 1 }}>{StepShopRefused.text.note(site.site)}</Text>
          <Button label={StepShopRefused.text.open} kind="outlined" onPress={() => void Linking.openURL(opened).catch(() => {})} />
        </View>
      )}
      <View style={[styles.actions, { borderTopColor: t.outlineVariant, backgroundColor: t.background }]}>
        {signingIn ? (
          <View style={{ flex: 1 }}>
            <Button label={AzureSignIn.text.start} onPress={() => setGate(AzureGate.confirm())} />
          </View>
        ) : trip.done ? (
          <View style={{ gap: space.sm, flex: 1 }}>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>
              {added.length === 0 ? `Check out on ${site.site} when you're ready.` : `Check out on ${site.site} when you're ready. Mark the ${added.length === 1 ? 'item' : `${added.length} items`} you added as bought?`}
            </Text>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Button label="Back" kind="outlined" onPress={() => setTrip((x) => StepShop.back(x))} />
              </View>
              {added.length > 0 && (
                <View style={{ flex: 1 }}>
                  <Button label="Leave on list" kind="outlined" onPress={() => finish(false)} />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <Button label={added.length > 0 ? 'Mark bought' : 'Done'} onPress={() => finish(true)} />
              </View>
            </View>
          </View>
        ) : (
          <>
            <Pressable
              onPress={() => setTrip((x) => StepShop.back(x))}
              disabled={trip.index === 0}
              accessibilityRole="button"
              accessibilityLabel="Previous item"
              style={{ padding: space.sm }}
            >
              <Icon name="arrow_back_rounded" size={24} color={trip.index === 0 ? t.outlineVariant : t.onSurface} />
            </Pressable>
            <View style={{ flex: 1 }}>
              <Button label="Skip" kind="outlined" onPress={() => setTrip((x) => StepShop.skip(x, stops))} />
            </View>
            <View style={{ flex: 1.4 }}>
              <Button label={trip.index + 1 >= stops.length ? 'Added, finish' : 'Added, next'} onPress={() => setTrip((x) => StepShop.added(x, stops))} />
            </View>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  step: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  refused: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', gap: space.sm },
});
