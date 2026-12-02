// Plan my meals, was Fill my week (Flutter features/plan fill_week_sheet.dart): the dates to fill (Todd, 2026-11-30:
// "make fill my week 'Plan my meals' and then in the pop up give dates you want it to fill"; default today to the end
// of the week in view, quick picks This week / Next week / 2 weeks, at most 31 days), the slider from all new to all
// favorites, the slots it fills and "Mixed", both remembered; a preview of the picks with Swap and Remove each; Add
// saves only into slots still empty (PlanRepository.addWhereFree) and Undo takes back the ones not changed since.
// Over a range longer than a week a recipe is still never used twice. The website's planner does the same.
//
// Todd (2026-12-02): "When you do 'plan my week/month' give an option for including sounds goods." The switch
// "Include Sounds good recipes" (remembered on this phone, on by default): the Sounds good recipes still to try go in
// first (core plan/soundsGood.ts: your Rate thumbs up on My box recipes, and the family's Sounds good: everyone's on the
// family's plan, your own on yours), still kept to the meals, the dates, Mixed and never twice; the slider splits the
// rest. Off, the planner picks exactly as before. Planning one doesn't take it off the Sounds good list (it is a
// general list); it just isn't preferred again once it has been planned or cooked since its Sounds good.
import {
  FOOD_COURT_MEMORY_DAYS,
  LocalDate,
  MEAL_SLOTS,
  MealSlots,
  MutableStateFlow,
  newId,
  planEntry,
  SoundsGood,
  WeekDrafts,
  WeekFill,
  weekPickKey,
  type CourtDay,
  type DataContainer,
  type FamilyService,
  type FoodCourt,
  type MealSlot,
  type MealWish,
  type PlanEntry,
  type Recipe,
  type WeekDraft,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { Text } from '../typography';
import { Button, Chip } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { Icon } from '../icons';
import { radius, space, useTheme } from '../theme';
import { planDayLabel } from './AddToDay';

const STEPS = [0, 25, 50, 75, 100];
const MAX_RANGE_DAYS = 31;
const mondayOf = (epochDay: number): number => epochDay - ((((epochDay + 3) % 7) + 7) % 7);
const NO_DAYS = new MutableStateFlow<readonly CourtDay[]>([]);
const NO_WISHES = new MutableStateFlow<readonly MealWish[]>([]);
const NO_ROUTE = new MutableStateFlow<string | null>(null);
/** How far ahead a plan entry counts as "planned since its Sounds good". */
const AHEAD_DAYS = 366;

export function FillWeek({
  data,
  weekStart,
  onDone,
  court = null,
  family = null,
  myUid = null,
}: {
  data: DataContainer;
  weekStart: number;
  onDone: (added: PlanEntry[] | null) => void;
  /** Rate's answers (your thumbs up are on the Sounds good list); null when signed out or without the cloud. */
  court?: FoodCourt | null;
  /** The family's Sounds good, and its recipe snapshots. */
  family?: FamilyService | null;
  myUid?: string | null;
}) {
  const t = useTheme();
  const percent = useStateFlow(data.settings.fillFavoritePercent);
  const slots = useStateFlow(data.settings.fillSlots);
  const mixed = useStateFlow(data.settings.fillMixed);
  const includeSoundsGood = useStateFlow(data.settings.fillSoundsGood);
  const today = LocalDate.now().toEpochDay();
  // Rate's answers are listened to only while something has them open (as Rate itself does).
  useEffect(() => {
    if (court === null) return;
    const h = court.open();
    return () => h.close();
  }, [court]);
  const courtDays = useStateFlow(court?.days ?? NO_DAYS);
  const wishes = useStateFlow(family?.wishes ?? NO_WISHES);
  const routed = useStateFlow(family?.routed ?? NO_ROUTE);
  const history = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(today - FOOD_COURT_MEMORY_DAYS, today + AHEAD_DAYS, cb), [], [data, today]);
  const [range, setRangeState] = useState(() => ({ from: today, to: Math.max(today, weekStart + 6) }));
  const setRange = (from: number, to: number): void => {
    const f = Math.max(today, from);
    setRangeState({ from: f, to: Math.min(Math.max(f, to), f + MAX_RANGE_DAYS - 1) });
  };
  const entries = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(range.from, range.to, cb), [], [data, range.from, range.to]);
  const week = mondayOf(today);
  const picks: readonly [string, number, number][] = [
    ['This week', today, week + 6],
    ['Next week', week + 7, week + 13],
    ['2 weeks', today, week + 13],
  ];
  const recipes = useMemo(() => data.recipes.all(), [data]);
  const cooked = useMemo(() => data.recipes.lastCooked(), [data]);
  /** The Sounds good recipes still to try, best first: the family's (most votes first), then your Rate thumbs up. */
  const soundsGood = useMemo((): Recipe[] => {
    const marks = SoundsGood.merge(SoundsGood.fromWishes(wishes, routed === null ? (myUid ?? '') : null), SoundsGood.fromRate(courtDays));
    const resolve = (id: string): Recipe | null => data.recipes.get(id) ?? family?.recipeFor(id) ?? null;
    return SoundsGood.recipes(SoundsGood.stillToTry(marks, cooked, history), resolve);
  }, [wishes, routed, myUid, courtDays, cooked, history, data, family]);
  const soundsGoodIds = useMemo(() => new Set(soundsGood.map((r) => r.id)), [soundsGood]);
  const fresh = useMemo((): WeekDraft => {
    const openBySlot = new Map<MealSlot, number[]>(slots.map((s) => [s, WeekFill.openDays(range.from, today, entries, s, range.to)]));
    const o = { mixed, soundsGood: includeSoundsGood ? soundsGood : [] };
    return slots.length === 1 && slots[0] === 'DINNER'
      ? WeekFill.draftMix(percent, openBySlot.get('DINNER') ?? [], recipes, entries, cooked, data.clock(), o)
      : WeekFill.draftMixSlots(percent, openBySlot, recipes, entries, cooked, data.clock(), o);
  }, [percent, slots, mixed, includeSoundsGood, soundsGood, range, today, entries, recipes, cooked, data]);
  const [edited, setEdited] = useState<{ from: WeekDraft; draft: WeekDraft } | null>(null);
  const draft = edited !== null && edited.from === fresh ? edited.draft : fresh;
  const change = (d: WeekDraft): void => setEdited({ from: fresh, draft: d });

  const toggleSlot = (s: MealSlot): void => {
    const next = slots.includes(s) ? slots.filter((x) => x !== s) : [...slots, s];
    data.settings.setFillSlots(next.length === 0 ? ['DINNER'] : next);
  };

  const add = (): void => {
    const wanted = draft.picks.map((p) => planEntry(newId(), p.epochDay, 'RECIPE', p.recipe.title, { recipeId: p.recipe.id, course: p.slot }));
    onDone(data.plan.addWhereFree(wanted, range.from, range.to));
  };

  return (
    <View style={[styles.panel, { backgroundColor: t.surfaceContainerLow }]}>
      <Text style={[styles.title, { color: t.onSurface }]}>Plan my meals</Text>
      <DateStepper label="From" day={range.from} today={today} canBack={range.from > today} onStep={(d) => setRange(range.from + d, Math.max(range.to, range.from + d))} />
      <DateStepper label="To" day={range.to} today={today} canBack={range.to > range.from} onStep={(d) => setRange(range.from, range.to + d)} />
      <View style={styles.chips}>
        {picks.map(([label, from, to]) => (
          <Chip key={label} label={label} selected={range.from === from && range.to === to} onPress={() => setRange(from, to)} />
        ))}
      </View>
      <Text style={{ color: t.onSurfaceVariant }}>{WeekFill.mixLabel(draft.openNights, percent, draft.soundsGood ?? 0)}</Text>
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
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.onSurface }}>Include Sounds good recipes</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
            {soundsGood.length === 0
              ? 'Nothing on your Sounds good list to try yet. Give recipes a thumbs up in Rate (Recipes tab).'
              : includeSoundsGood
                ? `${soundsGood.length} to try. They go in first.`
                : `${soundsGood.length} to try. Off: they're picked like any other recipe.`}
          </Text>
        </View>
        <Switch value={includeSoundsGood} onValueChange={(on) => data.settings.setFillSoundsGood(on)} accessibilityLabel="Include Sounds good recipes" />
      </View>
      {draft.picks.length === 0 ? (
        <Text style={{ color: t.onSurfaceVariant }}>{draft.openNights === 0 ? 'Every meal on those dates is planned already.' : 'No recipes fit those meals yet.'}</Text>
      ) : (
        draft.picks.map((p) => (
          <View key={weekPickKey(p)} style={[styles.pick, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                {planDayLabel(p.epochDay, today)} · {MealSlots.label(p.slot)}
                {includeSoundsGood && soundsGoodIds.has(p.recipe.id) ? ' · Sounds good' : ''}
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

/** "From  ‹ Mon, Nov 30 ›": a day at a time (no date picker module, so this ships over the air). */
function DateStepper({ label, day, today, canBack, onStep }: { label: string; day: number; today: number; canBack: boolean; onStep: (delta: number) => void }) {
  const t = useTheme();
  return (
    <View style={styles.row}>
      <Text style={{ color: t.onSurfaceVariant, width: 44 }}>{label}</Text>
      <Pressable onPress={() => canBack && onStep(-1)} accessibilityRole="button" accessibilityLabel={`${label}: a day earlier`} accessibilityState={{ disabled: !canBack }} hitSlop={8}>
        <Icon name="chevron_left_rounded" size={28} color={canBack ? t.primary : t.outlineVariant} />
      </Pressable>
      <Text style={{ color: t.onSurface, fontSize: 16, flex: 1, textAlign: 'center' }}>{planDayLabel(day, today)}</Text>
      <Pressable onPress={() => onStep(1)} accessibilityRole="button" accessibilityLabel={`${label}: a day later`} hitSlop={8}>
        <Icon name="chevron_right_rounded" size={28} color={t.primary} />
      </Pressable>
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
