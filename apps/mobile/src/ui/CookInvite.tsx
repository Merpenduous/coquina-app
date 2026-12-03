// The Start cooking invite (Todd, 2026-12-02: "wobble the cook mode ladle for start cooking"), on the recipe page that
// Open to the meal I'm about to cook opened (ui/mealtime.ts): the ladle button wiggles a few times, then is still, with
// a ring round it and a "Start cooking" label beside it until it is tapped. With the phone's Reduce motion on there is
// no wiggle: the ring and the label alone. A screen reader hears what was opened and why, once.
import { Mealtime, type MealSlot } from '@coquina/core';
import { useEffect, useRef, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { useReduceMotion } from './listControls';
import { radius, space, useTheme } from './theme';

/** The wiggle: this many times, each a quick left-right-left, with a pause between. */
export const WOBBLES = 3;
const WOBBLE_DEG = 14;
const WOBBLE_STEP_MS = 90;
const WOBBLE_PAUSE_MS = 450;
/** The first wiggle waits for the page to settle. */
const WOBBLE_DELAY_MS = 500;
/** "Start cooking" at 15 pt with its padding, and a little room for larger text (it shrinks to fit past that). */
const LABEL_WIDTH = 150;

/** The ladle's wiggle on [turn] (-1..1, drawn as ±WOBBLE_DEG): [times] quick left-right-lefts after [delayMs]. The
 * List's Shopping mode cart wiggles the same way (shoppingMode.tsx). */
export function wobble(turn: Animated.Value, times: number, delayMs = 0): Animated.CompositeAnimation {
  const one = Animated.sequence([
    Animated.timing(turn, { toValue: -1, duration: WOBBLE_STEP_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    Animated.timing(turn, { toValue: 1, duration: WOBBLE_STEP_MS * 2, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    Animated.timing(turn, { toValue: -0.6, duration: WOBBLE_STEP_MS * 2, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    Animated.timing(turn, { toValue: 0, duration: WOBBLE_STEP_MS, easing: Easing.in(Easing.quad), useNativeDriver: true }),
  ]);
  return Animated.sequence([Animated.delay(delayMs), ...Array.from({ length: times }, (_, i) => (i === 0 ? one : Animated.sequence([Animated.delay(WOBBLE_PAUSE_MS), one])))]);
}

/** The wiggle's turn as a rotation. */
export const wobbleRotate = (turn: Animated.Value): Animated.AnimatedInterpolation<string> =>
  turn.interpolate({ inputRange: [-1, 1], outputRange: [`-${WOBBLE_DEG}deg`, `${WOBBLE_DEG}deg`] });

export interface CookInviteFor {
  readonly slot: MealSlot;
  readonly title: string;
}

/** Wraps the Cook mode button. [invite] null: the button as it always is. */
export function CookInvite({ invite, size, children }: { invite: CookInviteFor | null; size: number; children: ReactNode }) {
  const t = useTheme();
  const reduced = useReduceMotion();
  const turn = useRef(new Animated.Value(0)).current;
  const announced = useRef(false);
  const on = invite !== null;

  useEffect(() => {
    if (!on || reduced) return;
    const all = wobble(turn, WOBBLES, WOBBLE_DELAY_MS);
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
  const rotate = wobbleRotate(turn);
  const ring = size + 12;
  return (
    <View style={styles.wrap} pointerEvents="box-none" testID="cook-invite">
      <View pointerEvents="none" style={[styles.label, { backgroundColor: t.primaryContainer, right: size + space.sm }]}>
        <Text style={{ color: t.onPrimaryContainer, fontWeight: '700', fontSize: 15, textAlign: 'center' }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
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
  // A width of its own: placed by its right edge only, it took the button's width and read "Start…" (bug hunt
  // 2026-12-02).
  label: { position: 'absolute', width: LABEL_WIDTH, paddingHorizontal: space.md, paddingVertical: space.xs + 2, borderRadius: radius.lg, elevation: 3 },
});
