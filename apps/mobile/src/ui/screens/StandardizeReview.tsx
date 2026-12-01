// Todd 2026-12-01 (item 8): the review after "Standardize" on the recipe page. The new ingredient list, each changed
// line with what it was underneath, and what the AI says it changed. Nothing is saved until Save; Cancel keeps the
// recipe as it was (the use is already spent: the sheet says so).
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { StandardizedLine } from '@coquina/core';
import { Text } from '../typography';
import { navBarInset, radius, space, useTheme } from '../theme';

export function StandardizeReview({ lines, changes, onSave, onCancel }: {
  /** Null = closed. */
  lines: readonly StandardizedLine[] | null;
  changes: readonly string[];
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = useTheme();
  const moved = lines !== null && lines.some((l, at) => l.from !== at);
  return (
    <Modal visible={lines !== null} transparent statusBarTranslucent animationType="slide" onRequestClose={onCancel}>
      <Pressable style={styles.scrim} onPress={onCancel} accessibilityLabel="Cancel" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 18 }}>Standardized ingredients</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13, marginBottom: space.sm }}>
          {moved ? 'In the house style, in the order the steps use them.' : 'In the house style.'} Save to use this list; the steps stay as they are.
        </Text>
        <ScrollView contentContainerStyle={{ paddingBottom: space.md }}>
          {(lines ?? []).map((l, i) => (
            <View key={i} style={styles.line}>
              <Text style={{ color: t.onSurface, fontSize: 15 }}>{l.after}</Text>
              {l.after !== l.before && <Text style={{ color: t.onSurfaceVariant, fontSize: 12, textDecorationLine: 'line-through' }}>{l.before}</Text>}
            </View>
          ))}
          {changes.length > 0 && (
            <View style={{ marginTop: space.sm, gap: 2 }}>
              {changes.map((c, i) => (
                <Text key={i} style={{ color: t.onSurfaceVariant, fontSize: 13 }}>• {c}</Text>
              ))}
            </View>
          )}
        </ScrollView>
        <View style={styles.foot}>
          <Pressable onPress={onCancel} accessibilityRole="button" style={styles.button}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>Keep the old list</Text>
          </Pressable>
          <Pressable onPress={onSave} accessibilityRole="button" style={[styles.button, { backgroundColor: t.primary, borderRadius: radius.pill }]}>
            <Text style={{ color: t.onPrimary, fontWeight: '700' }}>Save</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.md, paddingBottom: space.md + navBarInset },
  line: { paddingVertical: space.xs, gap: 2 },
  foot: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.sm },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg },
});
