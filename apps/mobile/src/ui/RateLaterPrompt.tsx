// Todd's change (Flutter 1.0.5, rate_later_prompt.dart): the "How was it?" prompt that comes half an hour after a
// cook. Draws nothing until a meal is due; it looks when the app shell appears, when the app comes back to the front
// (a tap on the notification) and when the next meal's time comes while the app stays open.
import { MakeTime, type DataContainer, type Recipe } from '@coquina/core';
import { useEffect, useRef, useState } from 'react';
import { AppState, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { rateLater } from '../services/notifications';
import { useStateFlow } from './hooks';
import { radius, space, useTheme } from './theme';

export function RateLaterPrompt({ data }: { data: DataContainer }) {
  const t = useTheme();
  const changes = useStateFlow(rateLater.changes);
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [stars, setStars] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const showing = useRef(false);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && setTick((n) => n + 1));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (showing.current) return;
    let wake: ReturnType<typeof setTimeout> | null = null;
    for (;;) {
      const due = rateLater.due();
      if (due === null) {
        const next = rateLater.next();
        if (next !== null) wake = setTimeout(() => setTick((n) => n + 1), Math.max(0, next - Date.now()) + 500);
        break;
      }
      const r = data.recipes.get(due.recipeId);
      if (r === null) {
        rateLater.done(due.recipeId); // the recipe is gone: never asked
        continue;
      }
      showing.current = true;
      setStars(r.rating);
      setRecipe(r);
      break;
    }
    return () => {
      if (wake !== null) clearTimeout(wake);
    };
  }, [changes, tick, data]);

  if (recipe === null) return null;
  const close = (save: boolean): void => {
    if (save && stars !== null) data.recipes.setRating(recipe.id, stars);
    showing.current = false;
    setRecipe(null);
    rateLater.done(recipe.id); // bumps `changes`, so another waiting meal is looked for
  };
  const made = MakeTime.summary(recipe);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => close(false)}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            How was {recipe.title}?
          </Text>
          <Text style={{ color: t.onSurfaceVariant }}>How did you like the meal itself?</Text>
          <View style={styles.stars}>
            {[1, 2, 3, 4, 5].map((n) => (
              <Pressable key={n} onPress={() => setStars(n)} accessibilityRole="button" accessibilityLabel={`${n} ${n === 1 ? 'star' : 'stars'}`} accessibilityState={{ selected: stars === n }} hitSlop={6}>
                <Text style={{ fontSize: 36, color: (stars ?? 0) >= n ? t.tertiary : t.outlineVariant }}>★</Text>
              </Pressable>
            ))}
          </View>
          {made !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{made}</Text>}
          <View style={styles.actions}>
            <Pressable onPress={() => close(false)} accessibilityRole="button" style={styles.action}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>Not now</Text>
            </Pressable>
            <Pressable onPress={() => close(true)} disabled={stars === null} accessibilityRole="button" accessibilityState={{ disabled: stars === null }} style={[styles.action, { opacity: stars === null ? 0.4 : 1 }]}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>Save</Text>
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
  stars: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.lg },
  action: { padding: space.sm },
});
