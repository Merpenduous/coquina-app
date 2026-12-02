// The Start cooking invite (Todd, 2026-12-02: "wobble the cook mode ladle for start cooking"), on the recipe page that
// Open to the meal I'm about to cook opened (ui/mealtime.ts): the ladle button wiggles a few times, then is still, with
// a ring round it and a "Start cooking" label beside it until it is tapped. With the phone's Reduce motion on there is
// no wiggle: the ring and the label alone. A screen reader hears what was opened and why, once.
import { Mealtime, type MealSlot } from '@coquina/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { radius, space, useTheme } from './theme';

/** The wiggle: this many times, each a quick left-right-left, with a pause between. */
export const WOBBLES = 3;
const WOBBLE_DEG = 14;
const WOBBLE_STEP_MS = 90;
const WOBBLE_PAUSE_MS = 450;
/** The first wiggle waits for the page to settle. */
const WOBBLE_DELAY_MS = 500;

export interface CookInviteFor {
  readonly slot: MealSlot;
  readonly title: string;
}

/** True while the phone asks for less motion (Settings > Accessibility > Reduce motion / Remove animations). */
export function useReducedMotion(): boolean | null {
  const [reduced, setReduced] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((r) => live && setReduced(r))
      .catch(() => live && setReduced(false));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (r) => setReduced(r));
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/** Wraps the Cook mode button. [invite] null: the button as it always is. */
export function CookInvite({ invite, size, children }: { invite: CookInviteFor | null; size: number; children: ReactNode }) {
  const t = useTheme();
  const reduced = useReducedMotion();
  const turn = useRef(new Animated.Value(0)).current;
  const announced = useRef(false);
  const on = invite !== null;

  useEffect(() => {
    if (!on || reduced !== false) return;
    const one = Animated.sequence([
      Animated.timing(turn, { toValue: -1, duration: WOBBLE_STEP_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(turn, { toValue: 1, duration: WOBBLE_STEP_MS * 2, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(turn, { toValue: -0.6, duration: WOBBLE_STEP_MS * 2, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(turn, { toValue: 0, duration: WOBBLE_STEP_MS, easing: Easing.in(Easing.quad), useNativeDriver: true }),
    ]);
    const all = Animated.sequence([Animated.delay(WOBBLE_DELAY_MS), ...Array.from({ length: WOBBLES }, (_, i) => (i === 0 ? one : Animated.sequence([Animated.delay(WOBBLE_PAUSE_MS), one])))]);
    all.start();
    return () => {
      all.stop();
      turn.setValue(0);
    };
  }, [on, reduced, turn]);

  useEffect(() => {
    if (invite === null || announced.current) return;
    announced.current = true;
    AccessibilityInfo.announceForAccessibility(Mealtime.announcement(invite.slot, invite.title));
  }, [invite]);

  if (invite === null) return <>{children}</>;
  const rotate = turn.interpolate({ inputRange: [-1, 1], outputRange: [`-${WOBBLE_DEG}deg`, `${WOBBLE_DEG}deg`] });
  const ring = size + 12;
  return (
    <View style={styles.wrap} pointerEvents="box-none" testID="cook-invite">
      <View pointerEvents="none" style={[styles.label, { backgroundColor: t.primaryContainer, right: size + space.sm }]}>
        <Text style={{ color: t.onPrimaryContainer, fontWeight: '700', fontSize: 15 }} numberOfLines={1}>
          Start cooking
        </Text>
      </View>
      <View pointerEvents="none" style={[styles.ring, { width: ring, height: ring, borderRadius: 26, borderColor: t.primary, top: -6, left: -6 }]} />
      <Animated.View style={{ transform: [{ rotate }] }}>{children}</Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', borderWidth: 3, opacity: 0.55 },
  label: { position: 'absolute', paddingHorizontal: space.md, paddingVertical: space.xs + 2, borderRadius: radius.lg, elevation: 3 },
});
