// Clean up pantry (Todd 2026-12-02: "can you clean up my pantry and split out brand into the field"), which grew out of
// "Fix categories" (2026-12-01: "will tidy up put things in the right category?"). Core pantry/pantryCleanUp.ts plans
// it: brands and sizes out of names, the right shelf, the same thing listed twice merged into one item with containers.
// This sheet is the preview: every change listed and ticked; untick any; nothing is written until the button is tapped.
// An unticked rename can drop a merge it made, so the plan is worked out again on every tick.
import {
  pantryCleanUpCount,
  pantryCleanUpEditKey,
  pantryCleanUpMergeKey,
  PantryCleanUpWords,
  planPantryCleanUp,
  type PantryCleanUpPlan,
  type PantryItem,
} from '@coquina/core';
import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Checkbox } from './faces';
import { radius, space, useTheme } from './theme';
import { Text } from './typography';

export function PantryCleanUpSheet({
  pantry,
  note,
  onApply,
  onClose,
}: {
  pantry: readonly PantryItem[];
  /** A line above the list (the plan was stale and is shown again). */
  note?: string;
  onApply: (plan: PantryCleanUpPlan, off: ReadonlySet<string>) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const plan = useMemo(() => planPantryCleanUp(pantry, off), [pantry, off]);
  const total = plan.edits.length + plan.merges.length;
  const n = pantryCleanUpCount(plan, off);
  const toggle = (key: string): void => setOff((o) => (o.has(key) ? new Set([...o].filter((x) => x !== key)) : new Set([...o, key])));
  const row = (key: string, title: string, detail: string) => {
    const on = !off.has(key);
    return (
      <Pressable key={key} onPress={() => toggle(key)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.pick}>
        <Checkbox checked={on} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: t.onSurface, fontSize: 16 }}>{title}</Text>
          {detail !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{detail}</Text>}
        </View>
      </Pressable>
    );
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            {PantryCleanUpWords.title(total)}
          </Text>
          {note !== undefined && <Text style={{ color: t.error, fontSize: 14 }}>{note}</Text>}
          {total === 0 ? (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{PantryCleanUpWords.none}</Text>
          ) : (
            <>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 14 }}>{PantryCleanUpWords.intro}</Text>
              <ScrollView style={{ maxHeight: 420 }}>
                {plan.edits.length > 0 && <Text style={[styles.heading, { color: t.onSurfaceVariant }]}>{PantryCleanUpWords.editsHeading}</Text>}
                {plan.edits.map((e) => row(pantryCleanUpEditKey(e), PantryCleanUpWords.editLine(e), PantryCleanUpWords.editDetail(e)))}
                {plan.merges.length > 0 && <Text style={[styles.heading, { color: t.onSurfaceVariant }]}>{PantryCleanUpWords.mergesHeading}</Text>}
                {plan.merges.map((m) => row(pantryCleanUpMergeKey(m), PantryCleanUpWords.mergeLine(m), ''))}
              </ScrollView>
            </>
          )}
          <View style={styles.buttons}>
            <Pressable onPress={onClose} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>{total === 0 ? PantryCleanUpWords.done : PantryCleanUpWords.cancel}</Text>
            </Pressable>
            {total > 0 && (
              <Pressable
                onPress={() => onApply(plan, off)}
                disabled={n === 0}
                accessibilityRole="button"
                style={[styles.go, { backgroundColor: t.primary, opacity: n === 0 ? 0.4 : 1 }]}
              >
                <Text style={{ color: t.onPrimary, fontWeight: '700' }}>{PantryCleanUpWords.apply(n)}</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.lg },
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.md, maxHeight: '90%' },
  heading: { fontSize: 13, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space.sm },
  pick: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.lg, marginTop: space.sm },
  go: { borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm },
});
