// Fill my week (Flutter features/plan fill_week_sheet.dart): the slider from all new to all favorites, the slots it
// fills and "Mixed", both remembered; a preview of the picks with Swap and Remove each; Add saves only into slots still
// empty (PlanRepository.addWhereFree) and Undo takes back the ones not changed since.
import {
  LocalDate,
  MEAL_SLOTS,
  MealSlots,
  newId,
  planEntry,
  WeekDrafts,
  WeekFill,
  weekPickKey,
  type DataContainer,
  type MealSlot,
  type PlanEntry,
  type WeekDraft,
} from '@coquina/core';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { Text } from '../typography';
import { Button, Chip } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { planDayLabel } from './AddToDay';

const STEPS = [0, 25, 50, 75, 100];

export function FillWeek({ data, weekStart, entries, onDone }: { data: DataContainer; weekStart: number; entries: readonly PlanEntry[]; onDone: (added: PlanEntry[] | null) => void }) {
  const t = useTheme();
  const percent = useStateFlow(data.settings.fillFavoritePercent);
  const slots = useStateFlow(data.settings.fillSlots);
  const mixed = useStateFlow(data.settings.fillMixed);
  const today = LocalDate.now().toEpochDay();
  const recipes = useMemo(() => data.recipes.all(), [data]);
  const cooked = useMemo(() => data.recipes.lastCooked(), [data]);
  const fresh = useMemo((): WeekDraft => {
    const openBySlot = new Map<MealSlot, number[]>(slots.map((s) => [s, WeekFill.openDays(weekStart, today, entries, s)]));
    return slots.length === 1 && slots[0] === 'DINNER'
      ? WeekFill.draftMix(percent, openBySlot.get('DINNER') ?? [], recipes, entries, cooked, data.clock(), { mixed })
      : WeekFill.draftMixSlots(percent, openBySlot, recipes, entries, cooked, data.clock(), { mixed });
  }, [percent, slots, mixed, weekStart, today, entries, recipes, cooked, data]);
  const [edited, setEdited] = useState<{ from: WeekDraft; draft: WeekDraft } | null>(null);
  const draft = edited !== null && edited.from === fresh ? edited.draft : fresh;
  const change = (d: WeekDraft): void => setEdited({ from: fresh, draft: d });

  const toggleSlot = (s: MealSlot): void => {
    const next = slots.includes(s) ? slots.filter((x) => x !== s) : [...slots, s];
    data.settings.setFillSlots(next.length === 0 ? ['DINNER'] : next);
  };

  const add = (): void => {
    const wanted = draft.picks.map((p) => planEntry(newId(), p.epochDay, 'RECIPE', p.recipe.title, { recipeId: p.recipe.id, course: p.slot }));
    onDone(data.plan.addWhereFree(wanted, weekStart));
  };

  return (
    <View style={[styles.panel, { backgroundColor: t.surfaceContainerLow }]}>
      <Text style={[styles.title, { color: t.onSurface }]}>Fill my week</Text>
      <Text style={{ color: t.onSurfaceVariant }}>{WeekFill.mixLabel(draft.openNights, percent)}</Text>
      <View style={styles.chips}>
        {STEPS.map((p) => (
          <Chip key={p} label={p === 0 ? 'All new' : p === 100 ? 'All favorites' : `${p}%`} selected={percent === p} onPress={() => data.settings.setFillFavoritePercent(p)} />
        ))}
      </View>
      <View style={styles.chips}>
        {MEAL_SLOTS.map((s) => (
          <Chip key={s} label={MealSlots.label(s)} selected={slots.includes(s)} onPress={() => toggleSlot(s)} />
        ))}
      </View>
      <View style={styles.row}>
        <Text style={{ color: t.onSurface, flex: 1 }}>Mixed (spread cuisines and proteins)</Text>
        <Switch value={mixed} onValueChange={(on) => data.settings.setFillMixed(on)} />
      </View>
      {draft.picks.length === 0 ? (
        <Text style={{ color: t.onSurfaceVariant }}>{draft.openNights === 0 ? 'Every meal this week is planned already.' : 'No recipes fit those meals yet.'}</Text>
      ) : (
        draft.picks.map((p) => (
          <View key={weekPickKey(p)} style={[styles.pick, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                {planDayLabel(p.epochDay, today)} · {MealSlots.label(p.slot)}
              </Text>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{p.recipe.title}</Text>
            </View>
            {WeekDrafts.canSwap(draft) && (
              <Pressable onPress={() => change(WeekDrafts.swap(draft, weekPickKey(p)))} accessibilityRole="button" hitSlop={8}>
                <Text style={{ color: t.primary }}>Swap</Text>
              </Pressable>
            )}
            <Pressable onPress={() => change(WeekDrafts.remove(draft, weekPickKey(p)))} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.onSurfaceVariant, marginLeft: space.md }}>Remove</Text>
            </Pressable>
          </View>
        ))
      )}
      {draft.short > 0 && draft.picks.length > 0 && <Text style={{ color: t.onSurfaceVariant }}>Not enough recipes for {draft.short} more.</Text>}
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Button label="Cancel" kind="outlined" onPress={() => onDone(null)} />
        </View>
        <View style={{ flex: 1 }}>{draft.picks.length > 0 && <Button label={`Add ${draft.picks.length}`} onPress={add} />}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { borderRadius: radius.lg, padding: space.lg, gap: space.md, margin: space.lg },
  title: { fontSize: 18, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  pick: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
});
