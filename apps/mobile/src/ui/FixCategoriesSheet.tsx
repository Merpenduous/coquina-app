// "Fix categories" (Todd, 2026-12-01: "will tidy up put things in the right category?" - "do that"). Core
// proposedCategoryMoves finds the auto-placed items the improved guesser would put elsewhere; this sheet lists them, all
// ticked, and nothing moves until Move is tapped.
import { FixCategoriesWords, type CategoryMove } from '@coquina/core';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Checkbox } from './faces';
import { radius, space, useTheme } from './theme';
import { Text } from './typography';

export function FixCategoriesSheet({ moves, onMove, onClose }: { moves: readonly CategoryMove[]; onMove: (picked: readonly CategoryMove[]) => void; onClose: () => void }) {
  const t = useTheme();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const picked = moves.filter((m) => !off.has(m.item.id));
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            {moves.length === 0 ? FixCategoriesWords.menu : FixCategoriesWords.title(moves.length)}
          </Text>
          {moves.length === 0 ? (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{FixCategoriesWords.none}</Text>
          ) : (
            <ScrollView style={{ maxHeight: 360 }}>
              {moves.map((m) => {
                const on = !off.has(m.item.id);
                return (
                  <Pressable
                    key={m.item.id}
                    onPress={() => setOff((o) => (o.has(m.item.id) ? new Set([...o].filter((x) => x !== m.item.id)) : new Set([...o, m.item.id])))}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    style={styles.pick}
                  >
                    <Checkbox checked={on} />
                    <Text style={{ color: t.onSurface, fontSize: 16, flex: 1 }}>{FixCategoriesWords.line(m)}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
          <View style={styles.buttons}>
            <Pressable onPress={onClose} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>{moves.length === 0 ? 'Done' : FixCategoriesWords.cancel}</Text>
            </Pressable>
            {moves.length > 0 && (
              <Pressable
                onPress={() => onMove(picked)}
                disabled={picked.length === 0}
                accessibilityRole="button"
                style={[styles.go, { backgroundColor: t.primary, opacity: picked.length === 0 ? 0.4 : 1 }]}
              >
                <Text style={{ color: t.onPrimary, fontWeight: '700' }}>{FixCategoriesWords.move}</Text>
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
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
  pick: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.lg, marginTop: space.sm },
  go: { borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm },
});
