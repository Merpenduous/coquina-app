// Shopping mode on the List (Todd 2026-12-03: "on grocery list, can you add something similar to the ladle where it's
// basically actively shopping for stuff? if someone adds something while you are shopping (regardless of store) it
// puts a huge popup on the screen and says <family member> added X"). The rules are the core's (grocery/
// shoppingMode.ts); this is the phone's half:
// - the cart button, drawn like Cook mode's ladle (a filled rounded square at the bottom right, stacked over the scan
//   button as the recipe page's + is over the ladle);
// - the "Shopping · End" bar over the list (the List makes its rows bigger while it shows), whose cart wiggles as the
//   ladle's Start cooking invite does when shopping starts and when someone adds something;
// - the screen kept on while the List is in sight (expo-keep-awake, in the store builds already: awakeWhileBusy.ts);
// - the popup over the List when another family member adds a line, with a short buzz (React Native's own Vibration;
//   the coquina-notify module's manifest already holds VIBRATE), stacked while it is open;
// - this phone's shoppingUntil on its device document, so the server pushes those adds at once while the screen is
//   locked (functions/familyNotify.js). Until the server takes that field the write is refused and nothing else changes.
// It ends from the bar, after 2 hours, or once the List has been out of sight for 30 minutes (core SHOPPING_MAX_MS /
// SHOPPING_AWAY_MS); JavaScript sleeps in the background, so it is checked again the moment the List is back.
import {
  AddPopup,
  AddWatch,
  addedByLine,
  MutableStateFlow,
  Shopping,
  SHOPPING_HEARTBEAT_MS,
  SHOPPING_SETTLE_MS,
  ShoppingWords,
  type DataContainer,
  type Family,
  type FamilyService,
  type ListAdd,
  type ShoppingEnd,
  type ShoppingState,
} from '@coquina/core';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, AppState, Modal, Pressable, StyleSheet, Vibration, View } from 'react-native';
import { wobble, wobbleRotate, WOBBLES } from './CookInvite';
import { useScreenVisible, useStateFlow } from './hooks';
import { Icon } from './icons';
import { useReduceMotion } from './listControls';
import { radius, space, useTheme } from './theme';
import { Text } from './typography';

/** Shopping mode now, kept outside the List so that a remount doesn't end it. */
export const shoppingNow = new MutableStateFlow<ShoppingState | null>(null);
/** True while the List is in sight with Shopping mode on: a shopping push that arrives then is not also a toast. */
export const shoppingInSight = new MutableStateFlow(false);

/** Tells the server until when this phone is shopping (FamilyNotifyDevices.setShopping). */
export interface ShoppingPush {
  setShopping(until: number | null): Promise<void>;
}

const KEEP_AWAKE_TAG = 'coquina-shopping';
/** Two short buzzes: noticeable in a pocket, gone before it annoys. */
const BUZZ = [0, 220, 120, 220];
const NO_ROUTE = new MutableStateFlow<string | null>(null);
const NO_FAMILY = new MutableStateFlow<Family | null>(null);
const NO_UID = new MutableStateFlow<{ uid: string } | null>(null);

const buzz = (): void => {
  try {
    Vibration.vibrate(BUZZ);
  } catch {
    // no vibrator: the popup alone
  }
};

export interface PopupText {
  readonly line: string;
  readonly store: string | null;
  /** The whole line, store included, for a screen reader. */
  readonly text: string;
}

export interface ShoppingMode {
  readonly on: boolean;
  /** The List shows a shared (family) list: others' adds pop up. On Me only the bigger rows. */
  readonly shared: boolean;
  start(): void;
  end(): void;
  /** The popup ("Sarah added eggs" and its store), or null. */
  readonly popup: PopupText | null;
  closePopup(): void;
  /** Goes up by one each time the cart should wiggle. */
  readonly wiggle: number;
  /** "Added by Sarah" for a line of the family's list (core addedByLine); null on your own list. */
  addedBy(by: string | null | undefined): string | null;
}

/** Shopping mode for the List: [onEnded] hears the line to say when it ended by itself. */
export function useShoppingMode(o: { data: DataContainer; family?: FamilyService | null; push?: ShoppingPush | null; onEnded?: (text: string) => void }): ShoppingMode {
  const { data } = o;
  const state = useStateFlow(shoppingNow);
  const on = state !== null;
  const visible = useScreenVisible();
  const [active, setActive] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);
  const inSight = visible && active;
  const route = useStateFlow(data.familyRoute?.active ?? NO_ROUTE);
  const shared = route !== null;
  const fam = useStateFlow(o.family?.family ?? NO_FAMILY);
  const [adds, setAdds] = useState<readonly ListAdd[] | null>(null);
  const [wiggle, setWiggle] = useState(0);
  const onEnded = useRef(o.onEnded);
  onEnded.current = o.onEnded;

  const stop = useCallback((why: ShoppingEnd | null) => {
    shoppingNow.value = null;
    setAdds(null);
    if (why !== null) onEnded.current?.(Shopping.endedText(why));
  }, []);

  // Out of sight (another tab, the app in the background) and back: the 30 minutes count from the first moment away;
  // coming back after them ends it.
  useEffect(() => {
    const s = shoppingNow.value;
    if (s === null) return;
    const now = Date.now();
    const why = Shopping.endsWhy(s, now);
    if (why !== null) {
      stop(why);
      return;
    }
    const next = inSight ? Shopping.back(s) : Shopping.away(s, now);
    if (next !== s) shoppingNow.value = next;
  }, [inSight, on, stop]);

  // Ends by itself at the nearer of the two limits (checked again on coming back, above, as timers sleep with the app).
  useEffect(() => {
    if (state === null) return;
    const left = Shopping.msLeft(state, Date.now()) ?? 0;
    const timer = setTimeout(() => {
      const why = Shopping.endsWhy(shoppingNow.value, Date.now());
      if (why !== null) stop(why);
    }, Math.min(left + 50, 0x7fffffff));
    return () => clearTimeout(timer);
  }, [state, stop]);

  // The screen stays on while shopping and the List is in sight.
  useEffect(() => {
    if (!on || !inSight) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
  }, [on, inSight]);

  useEffect(() => {
    shoppingInSight.value = on && inSight;
    return () => {
      shoppingInSight.value = false;
    };
  }, [on, inSight]);

  // The server's half (push while locked): this phone's shoppingUntil, told at the start, on leaving and coming back,
  // and every few minutes while the List is in sight; cleared when it ends.
  const told = useRef(false);
  const push = o.push ?? null;
  useEffect(() => {
    if (push === null) return;
    if (!on || !shared) {
      if (told.current) {
        told.current = false;
        void push.setShopping(null);
      }
      return;
    }
    const tell = (): void => {
      const until = Shopping.until(shoppingNow.value, Date.now());
      told.current = until !== null;
      void push.setShopping(until);
    };
    tell();
    if (!inSight) return;
    const timer = setInterval(tell, SHOPPING_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [on, shared, inSight, push]);

  // Who added what: the list watched only while shopping. After the place changes the tables fill from the server for
  // a moment: those lines are learned, not popped.
  const watch = useRef(new AddWatch()).current;
  const routeChangedAt = useRef<number | null>(null);
  const firstRoute = useRef(true);
  useEffect(() => {
    if (firstRoute.current) firstRoute.current = false;
    else routeChangedAt.current = Date.now();
  }, [route]);
  const me = data.auth?.signedInUser ?? NO_UID;
  useEffect(() => {
    if (!on) return;
    const changed = routeChangedAt.current;
    watch.reset(changed !== null && Date.now() - changed < SHOPPING_SETTLE_MS ? changed + SHOPPING_SETTLE_MS : 0);
    setAdds(null);
    const sub = data.grocery.observe((items) => {
      const found = watch.see(items, { me: me.value?.uid ?? null, shared: data.familyRoute?.active.value != null, shopping: shoppingNow.value !== null }, Date.now());
      if (found.length === 0) return;
      setAdds((p) => AddPopup.stack(p, found));
      setWiggle((w) => w + 1);
      if (shoppingInSight.value) buzz();
    });
    return () => sub.close();
  }, [on, route, data, watch, me]);

  // A popup that came while the List was out of sight buzzes when it shows.
  const pending = adds !== null;
  useEffect(() => {
    if (pending && inSight) buzz();
  }, [inSight]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (uid: string): string | null => fam?.members.find((m) => m.uid === uid)?.name ?? null;
  const meNow = useStateFlow(me);
  const popup: PopupText | null = adds === null || adds.length === 0 ? null : { ...AddPopup.parts(adds, nameOf), text: AddPopup.text(adds, nameOf) };

  return {
    on,
    shared,
    start: () => {
      shoppingNow.value = Shopping.start(Date.now());
      setWiggle((w) => w + 1);
    },
    end: () => stop(null),
    popup: inSight ? popup : null,
    closePopup: () => setAdds(null),
    wiggle,
    addedBy: (by: string | null | undefined): string | null => addedByLine(by, { me: meNow?.uid ?? null, shared }, nameOf),
  };
}

/** The wiggle of Cook mode's ladle (CookInvite.tsx), each time [wiggle] goes up. */
function Wiggle({ wiggle, children }: { wiggle: number; children: ReactNode }) {
  const reduced = useReduceMotion();
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (wiggle === 0 || reduced) return;
    const a = wobble(turn, WOBBLES);
    a.start();
    return () => {
      a.stop();
      turn.setValue(0);
    };
  }, [wiggle, reduced, turn]);
  return <Animated.View style={{ transform: [{ rotate: wobbleRotate(turn) }] }}>{children}</Animated.View>;
}

/** The cart that starts Shopping mode: Cook mode's ladle on the List (a filled rounded square in the brand colour,
 * bottom right where a thumb reaches it, over the scan button as the recipe page's + sits over the ladle). The List's
 * header has no room left for it (its title already shrinks on a 360 dp phone). Hidden while shopping: the bar ends it. */
export function ShoppingCartButton({ bottom, onPress }: { bottom: number; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={ShoppingWords.start}
      accessibilityHint={ShoppingWords.startHint}
      style={({ pressed }) => [styles.cart, { bottom, backgroundColor: t.primary, opacity: pressed ? 0.9 : 1 }]}
      testID="shopping-cart"
    >
      <Icon name="shopping_cart_rounded" size={30} color={t.onPrimary} />
    </Pressable>
  );
}

/** "Shopping · End", pinned over the List while it is on; its cart wiggles as the ladle does when something is added. */
export function ShoppingBar({ wiggle, onEnd }: { wiggle: number; onEnd: () => void }) {
  const t = useTheme();
  return (
    <View style={[styles.bar, { backgroundColor: t.primaryContainer }]} testID="shopping-bar">
      <Wiggle wiggle={wiggle}>
        <Icon name="shopping_cart_rounded" size={28} color={t.onPrimaryContainer} />
      </Wiggle>
      <Text style={{ color: t.onPrimaryContainer, fontSize: 18, fontWeight: '800', flex: 1 }} accessibilityRole="header">
        {ShoppingWords.bar}
      </Text>
      <Pressable onPress={onEnd} accessibilityRole="button" accessibilityLabel={ShoppingWords.endLabel} hitSlop={8} style={({ pressed }) => [styles.end, { backgroundColor: t.primary, opacity: pressed ? 0.85 : 1 }]}>
        <Text style={{ color: t.onPrimary, fontSize: 17, fontWeight: '800' }}>{ShoppingWords.end}</Text>
      </Pressable>
    </View>
  );
}

/** The huge popup: "Sarah added eggs, milk and 2 more" and Got it. */
export function ShoppingPopup({ popup, onClose }: { popup: PopupText | null; onClose: () => void }) {
  const t = useTheme();
  const said = popup?.text ?? null;
  useEffect(() => {
    if (said !== null) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);
  if (popup === null) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]} accessibilityViewIsModal testID="shopping-popup">
          <View style={[styles.badge, { backgroundColor: t.primaryContainer }]}>
            <Icon name="add_shopping_cart_rounded" size={48} color={t.primary} />
          </View>
          <View accessible accessibilityLabel={popup.text} accessibilityLiveRegion="assertive" style={{ alignItems: 'center', gap: space.md }}>
            <Text style={{ color: t.onSurface, fontSize: 30, lineHeight: 38, fontWeight: '800', textAlign: 'center' }}>{popup.line}</Text>
            {popup.store !== null && (
              <View style={[styles.store, { backgroundColor: t.surfaceContainerHigh }]}>
                <Icon name="storefront_rounded" size={22} color={t.onSurfaceVariant} />
                <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} numberOfLines={1}>
                  {popup.store}
                </Text>
              </View>
            )}
          </View>
          <Pressable onPress={onClose} accessibilityRole="button" style={({ pressed }) => [styles.gotIt, { backgroundColor: t.primary, opacity: pressed ? 0.85 : 1 }]} testID="shopping-got-it">
            <Text style={{ color: t.onPrimary, fontSize: 20, fontWeight: '800' }}>{ShoppingWords.gotIt}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** The size of the List's scan button (the ladle's 20-on-72 corner at this size): the two stack as one column. */
export const CART_FAB = 56;
const styles = StyleSheet.create({
  cart: { position: 'absolute', right: space.lg, width: CART_FAB, height: CART_FAB, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingLeft: space.lg, paddingRight: space.md, minHeight: 56 },
  end: { minHeight: 44, minWidth: 76, paddingHorizontal: space.lg, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: space.lg },
  card: { borderRadius: 28, paddingHorizontal: space.xl, paddingTop: space.xl, paddingBottom: space.lg, alignItems: 'center', gap: space.lg, elevation: 12 },
  badge: { width: 88, height: 88, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  store: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, maxWidth: '100%' },
  gotIt: { alignSelf: 'stretch', minHeight: 64, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
});
