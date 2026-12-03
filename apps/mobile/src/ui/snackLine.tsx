// The line at the bottom that says what just happened, with one action (Undo, Add to grocery list), for a few seconds:
// 3 s without an action, 5 s with one. The Pantry's since 2026-12-01; the Plan tab's hold menu (Remove, Move) and a
// long press on a Recipes tile use it too (2026-12-02).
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

export function SnackLine({ snack, onClose }: { snack: Snack | null; onClose: () => void }) {
  const t = useTheme();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (snack === null) return;
    const h = setTimeout(() => close.current(), snack.action === null ? 3000 : 5000);
    return () => clearTimeout(h);
  }, [snack]);
  if (snack === null) return null;
  return (
    <View style={[styles.snack, { backgroundColor: t.onSurface }]} accessibilityLiveRegion="polite">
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
