// Todd 2026-12-01 (item 6): the original and simplified steps side by side, so the cuts are easy to check. Opened from
// "Compare with original" on the recipe page's Simplify card; it only reads, and costs nothing.
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { Step } from '@coquina/core';
import { Text } from '../typography';
import { navBarInset, radius, space, useTheme } from '../theme';

export function SimplifyCompare({ visible, original, simplified, title, onClose }: {
  visible: boolean;
  original: readonly Step[];
  simplified: readonly Step[];
  /** "Ruthless · 4 steps, down from 11" or similar, under the heading. */
  title: string;
  onClose: () => void;
}) {
  const t = useTheme();
  const column = (head: string, steps: readonly Step[]) => (
    <View style={styles.column}>
      <Text style={{ color: t.primary, fontWeight: '700', fontSize: 13, marginBottom: space.sm }}>{head}</Text>
      {steps.map((s, i) => (
        <View key={i} style={styles.step}>
          {s.section !== null && s.section.trim() !== '' && s.section !== (steps[i - 1]?.section ?? null) && (
            <Text style={{ color: t.primary, fontWeight: '600', fontSize: 13 }}>{s.section}</Text>
          )}
          <Text style={{ color: t.onSurface, fontSize: 13, lineHeight: 18 }}>
            <Text style={{ color: t.primary, fontWeight: '700' }}>{i + 1}. </Text>
            {s.text}
          </Text>
        </View>
      ))}
    </View>
  );
  return (
    <Modal visible={visible} transparent statusBarTranslucent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 18 }}>Compare steps</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13, marginBottom: space.sm }}>{title}</Text>
        <ScrollView contentContainerStyle={styles.columns}>
          {column(`ORIGINAL · ${original.length}`, original)}
          <View style={[styles.rule, { backgroundColor: t.outlineVariant }]} />
          {column(`SIMPLIFIED · ${simplified.length}`, simplified)}
        </ScrollView>
        <Pressable onPress={onClose} accessibilityRole="button" style={styles.close}>
          <Text style={{ color: t.primary, fontWeight: '600' }}>Close</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.md, paddingBottom: space.md + navBarInset },
  columns: { flexDirection: 'row', gap: space.sm, paddingBottom: space.md },
  column: { flex: 1 },
  rule: { width: StyleSheet.hairlineWidth },
  step: { marginBottom: space.sm, gap: 2 },
  close: { alignSelf: 'flex-end', padding: space.md },
});
