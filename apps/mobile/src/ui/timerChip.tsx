// The running Cook timer, small, outside Cook mode (ui/cookingNow.ts): "Pasta 2:31 · Back to cooking". On the recipe
// page it started from, and above the tab bar anywhere else.
import { KitchenTimers, timerClock, type KitchenTimer } from '@coquina/core';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { timers as timerManager } from '../services/notifications';
import { useStateFlow } from './hooks';
import { Icon } from './icons';
import { Text } from './typography';
import { radius, space, useTheme } from './theme';

/** The timer to show: the next to ring, else one that has rung and waits to be dismissed. */
function shownTimer(list: readonly KitchenTimer[], now: number): KitchenTimer | null {
  const running = list.filter((x) => !KitchenTimers.isFinished(x, now)).sort((a, b) => a.endsAtMillis - b.endsAtMillis);
  return running[0] ?? list[0] ?? null;
}

export function TimerChip({ onPress, title = null }: { onPress: () => void; /** The recipe's name, away from its page. */ title?: string | null }) {
  const t = useTheme();
  const list = useStateFlow(timerManager.timers);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (list.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [list.length]);
  const timer = shownTimer(list, now);
  if (timer === null) return null;
  const done = KitchenTimers.isFinished(timer, now);
  const time = done ? 'done' : timerClock(KitchenTimers.remainingSeconds(timer, now));
  const more = list.length > 1 ? ` +${list.length - 1}` : '';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${timer.label} timer ${done ? 'is done' : `${time} left`}${title !== null ? `, ${title}` : ''}`}
      accessibilityHint="Goes back to Cook mode"
      style={({ pressed }) => [styles.chip, { backgroundColor: done ? t.tertiaryContainer : t.primaryContainer, opacity: pressed ? 0.85 : 1 }]}
      testID="timer-chip"
    >
      <Icon name="timer_rounded" size={20} color={t.onPrimaryContainer} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} style={{ color: t.onPrimaryContainer, fontWeight: '700' }}>
          {timer.label} {time}
          {more}
        </Text>
        {title !== null && (
          <Text numberOfLines={1} style={{ color: t.onPrimaryContainer, fontSize: 12 }}>
            {title}
          </Text>
        )}
      </View>
      <Text style={{ color: t.primary, fontWeight: '700', marginLeft: 'auto' }}>Back to cooking</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 44 },
});
