// The line at the bottom that says what just happened, with one action (Undo, Add to grocery list), for a few seconds:
// 3 s without an action, 8 s with one (5 s until bug hunt 2026-12-03), the countdown standing still while a finger is on
// the line (core misc/undoLine.ts). The Pantry's since 2026-12-01; the Plan tab's hold menu (Remove, Move) and a long
// press on a Recipes tile use it too (2026-12-02), and every Undo on the Plan since 2026-12-03 (one line, newest wins).
import { UndoLineClock, undoLineMs } from '@coquina/core';
import { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { space, useTheme } from './theme';

export interface Snack {
  readonly text: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
  /** A new number for every message, so the same words again start the time over. */
  readonly n: number;
}

/** Closes a line after its time ([shown]: a new value for each new line, null for none), held while touched: spread the
 * answer on the line's outer View. The List's own line (GroceryScreens SnackBar) uses it too. */
export function useUndoLineTimer(shown: object | null, hasAction: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  const clock = useRef<UndoLineClock | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const arm = (): void => {
    stop();
    const c = clock.current;
    if (c === null || c.held) return;
    timer.current = setTimeout(() => close.current(), c.remaining(Date.now()));
  };
  useEffect(() => {
    if (shown === null) return;
    clock.current = new UndoLineClock(undoLineMs(hasAction), Date.now());
    arm();
    return () => {
      stop();
      clock.current = null;
    };
    // arm and stop only touch refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, hasAction]);
  const release = (): void => {
    clock.current?.release(Date.now());
    arm();
  };
  return {
    onTouchStart: (): void => {
      clock.current?.hold(Date.now());
      stop();
    },
    onTouchEnd: release,
    onTouchCancel: release,
  };
}

export function SnackLine({ snack, onClose }: { snack: Snack | null; onClose: () => void }) {
  const t = useTheme();
  const touch = useUndoLineTimer(snack, snack !== null && snack.action !== null, onClose);
  if (snack === null) return null;
  return (
    <View style={[styles.snack, { backgroundColor: t.onSurface }]} accessibilityLiveRegion="polite" {...touch}>
      <Text style={{ color: t.surface, flex: 1 }}>{snack.text}</Text>
      {snack.action !== null && (
        <Pressable
          onPress={() => {
            // Closed first: whatever the action says next (a "Couldn't save" when it failed) shows instead of being
            // closed with it (bug hunt 2026-12-02: a Pantry Undo that did nothing said nothing either).
            const run = snack.action?.run;
            onClose();
            run?.();
          }}
          accessibilityRole="button"
          style={{ padding: space.sm }}
        >
          <Text style={{ color: t.primaryContainer, fontWeight: '700' }}>{snack.action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  snack: { position: 'absolute', left: space.lg, right: space.lg, bottom: 84, borderRadius: 12, flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg, paddingRight: space.sm, minHeight: 48, elevation: 4 },
});
