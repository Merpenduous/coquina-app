// Cook timers on time (launch audit S1; core cooking/exactAlarms.ts): the one-time explainer on the first timer started
// while Android's "Alarms & reminders" is off for Coquina. Open settings goes to that screen; Not now keeps the
// inexact alarm and the cooking screen's "may ring a little late" note. Either answer is remembered on this phone.
import { ExactAlarmExplainer as Words } from '@coquina/core';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { Icon } from './icons';
import { radius, space, useTheme } from './theme';

export function ExactAlarmExplainer({ visible, onOpenSettings, onNotNow }: { visible: boolean; onOpenSettings: () => void; onNotNow: () => void }) {
  const t = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onNotNow}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Icon name="alarm_on_rounded" size={32} color={t.primary} />
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            {Words.TITLE}
          </Text>
          <Text style={{ color: t.onSurface, fontSize: 16 }}>{Words.BODY}</Text>
          <Text style={{ color: t.onSurfaceVariant }}>{Words.DETAIL}</Text>
          <View style={styles.actions}>
            <Pressable onPress={onNotNow} accessibilityRole="button" style={styles.action}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>{Words.NOT_NOW}</Text>
            </Pressable>
            <Pressable onPress={onOpenSettings} accessibilityRole="button" style={[styles.action, styles.filled, { backgroundColor: t.primary }]}>
              <Text style={{ color: t.onPrimary, fontWeight: '700' }}>{Words.OPEN}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.xl },
  card: { borderRadius: radius.lg, padding: space.xl, gap: space.md },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.sm, marginTop: space.sm },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md },
  filled: { borderRadius: radius.pill, paddingHorizontal: space.lg },
});
