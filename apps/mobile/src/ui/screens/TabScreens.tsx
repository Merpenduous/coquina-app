// The Plan and Groups tabs (Flutter features/plan, groups), on the core repositories. The List tab is
// GroceryScreens.tsx and the Pantry tab PantryScreens.tsx.
import {
  LocalDate,
  MadeMeals,
  MutableStateFlow,
  PlanEntryMenu,
  PlanUndo,
  planBoxItemFor,
  planListSource,
  WeekToList,
  type DataContainer,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type FoodCourt,
  type GroupsRepository,
  type MealSlot,
  type PlanEntry,
  type PlanEntryAction,
  type PlanPickMode,
  type PlanUndoScope,
  type StateFlow,
} from '@coquina/core';
import type { FriendGroupsService } from '../../services/friendGroups';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { Button, Empty, TabBar } from '../components';
import { useObserved, useScreenVisible, useStateFlow } from '../hooks';
import { MenuSheet } from './GroceryScreens';
import { AddToDaySheet, MoveToDay } from './AddToDay';
import { SnackLine, type Snack } from '../snackLine';
import { FillWeek } from './FillWeek';
import { FamilyWishes } from './FamilyParts';
import { SOUNDS_GOOD_ON } from '../features';
import { PlaceButton, PlaceNote, usePlaces } from '../PlaceSwitcher';
import { PlanQuickAdd, type QuickAddDay } from './PlanQuickAdd';
import { planToday } from '../mealtime';
import { radius, space, useTheme } from '../theme';

import { Icon } from '../icons';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SLOT_LABEL: Record<string, string> = { BREAKFAST: 'Breakfast', LUNCH: 'Lunch', DINNER: 'Dinner', SNACK: 'Snack' };
const titleCase = (wire: string): string => wire.charAt(0) + wire.slice(1).toLowerCase().replace(/_/g, ' ');

/** Monday of the week holding epochDay (1970-01-01 was a Thursday). */
const mondayOf = (epochDay: number): number => epochDay - (((epochDay + 3) % 7) + 7) % 7;

// ---------------------------------------------------------------------------------------------- Plan

export function PlanScreen({
  data,
  onOpen,
  family,
  court = null,
  myUid = null,
  familyBox = null,
  friendGroups = null,
  groups = null,
  onOpenBoxRecipe,
  readyOffline = null,
}: {
  data: DataContainer;
  onOpen: (id: string) => void;
  family?: FamilyService | null;
  /** Rate's answers, for Plan my meals' "Include Sounds good recipes" (Todd, 2026-12-02). */
  court?: FoodCourt | null;
  myUid?: string | null;
  /** The boxes a planned recipe can be in (Todd, 2026-12-02: "plan entries moved to family box should point at family
   * box"): an entry naming a recipe of the family's box or a Friend Group's opens it there, as it stands. */
  familyBox?: FamilyBox | null;
  friendGroups?: FriendGroupsService | null;
  /** Cooking Class groups, to name the place picked on another tab (they have no shared plan). */
  groups?: GroupsRepository | null;
  onOpenBoxRecipe?: (item: FamilyBoxItem, box: FamilyBox) => void;
  /** Get today's meals ready (Todd, 2026-12-03; ui/mealPrefetch.ts): the planned family and group box recipes whose
   * copy is on this phone, marked "Ready offline" on today's meals. Your own recipes are always on the phone: no mark. */
  readyOffline?: StateFlow<ReadonlySet<string>> | null;
}) {
  const t = useTheme();
  // The place switcher (Todd, 2026-12-02): the same header button as Recipes and Pantry, one choice for the three.
  // Only the family has a shared plan; the tables follow the choice (FamilyService.planSide, set in services/cloud.ts).
  const placed = usePlaces('plan', { data, familyBox, family, friendGroups, groups });
  const [weekStart, setWeekStart] = useState(() => mondayOf(LocalDate.now().toEpochDay()));
  // Open to the meal I'm about to cook, for a meal planned by name: the Plan opens on this week (ui/mealtime.ts).
  useEffect(() => {
    let first = true;
    const sub = planToday.subscribe(() => {
      if (first) return void (first = false);
      setWeekStart(mondayOf(LocalDate.now().toEpochDay()));
    });
    return () => sub.close();
  }, []);
  const entries = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(weekStart, weekStart + 6, cb), [], [data, weekStart]);
  // Todd (2026-12-08): a meal you made ("I made this" on its day) stays on its day (core plan/madeMeals.ts).
  const made = useObserved<ReadonlySet<string>>((cb) => data.plan.observeMade(weekStart, weekStart + 6, cb), NO_MADE, [data, weekStart]);
  const today = LocalDate.now().toEpochDay();
  const ready = useStateFlow(readyOffline ?? NO_READY);
  const [filling, setFilling] = useState(false);
  // Todd (2026-12-02): double-tap a day to add a meal (PlanQuickAdd.tsx). Two taps on the same day within DOUBLE_TAP_MS.
  const [quickAdd, setQuickAdd] = useState<QuickAddDay | null>(null);
  const lastTap = useRef<{ day: number; at: number } | null>(null);
  const tapDay = (d: number): void => {
    const now = Date.now();
    const before = lastTap.current;
    if (before !== null && before.day === d && now - before.at < DOUBLE_TAP_MS) {
      lastTap.current = null;
      setQuickAdd({ epochDay: d, label: label(d) });
      return;
    }
    lastTap.current = { day: d, at: now };
  };
  const label = (d: number): string => {
    const date = LocalDate.ofEpochDay(d);
    return `${DAY_NAMES[d - weekStart]}, ${MONTHS[date.month - 1]} ${date.dayOfMonth}`;
  };
  // The family's box first, then each Friend Group's (plan/planFollow.ts planBoxItemFor).
  const boxItemFor = (id: string): { box: FamilyBox; item: FamilyBoxItem } | null =>
    planBoxItemFor(id, [
      ...(familyBox != null ? [{ box: familyBox, items: familyBox.items.value }] : []),
      ...(friendGroups?.groups.value ?? []).map((g) => ({ box: g.box, items: g.box.items.value })),
    ]);
  const open = (id: string): void => {
    // A recipe of the person's own, or (moved into a box: its entries name its id there) the box's, as it stands.
    const inBox = data.recipes.get(id) === null && onOpenBoxRecipe !== undefined ? boxItemFor(id) : null;
    if (inBox !== null) onOpenBoxRecipe!(inBox.item, inBox.box);
    else onOpen(id);
  };
  // Todd (2026-12-02, "put all in"): a long press on a meal used to delete it at once. Now it opens a small menu: Open
  // recipe (not for a meal planned by name only), Move to another day (Add to a day's picker, moving the entry), Remove
  // ("Removed Tuesday dinner · Undo" for 8 s; Undo puts back the very same entry, synced like any edit, the family's
  // shared plan too). Anyone who can change the plan showing can do these, as before (the family's plan: every member).
  const [held, setHeld] = useState<PlanEntry | null>(null);
  // The day and meal picker: Move to another day, Add to another day (a made meal) or Leftovers on another day.
  const [moving, setMoving] = useState<{ readonly entry: PlanEntry; readonly mode: PlanPickMode } | null>(null);
  // Bug hunt 2026-12-03 (#15): every Undo on the Plan is this one line at the bottom, the newest in place of the one
  // before (Plan my meals' and the quick add's "Added 1. Undo" sat at the top for good, beside the Remove line). It
  // goes when the tab is left, the week or place changes, or a meal it would take back is gone (core PlanUndo.keep).
  const [snack, setSnack] = useState<(Snack & { readonly scope: PlanUndoScope }) | null>(null);
  const serial = useRef(0);
  const routed = useStateFlow(family?.routed ?? NO_ROUTE);
  const say = (text: string, undo: (() => void) | null, takesBack: readonly PlanEntry[] = []): void =>
    setSnack({
      text,
      action: undo === null ? null : { label: 'Undo', run: undo },
      n: ++serial.current,
      scope: { weekStart, place: routed, entryIds: takesBack.map((e) => e.id) },
    });
  const sayAdded = (added: readonly PlanEntry[]): void => {
    if (added.length > 0) say(PlanUndo.addedText(added.length), () => data.plan.removeIfUnchanged(added), added);
  };
  const visible = useScreenVisible();
  useEffect(() => {
    if (snack === null) return;
    // The plan as stored now (an entry just added is there before the observed week catches up).
    const ids = new Set(data.plan.range(weekStart, weekStart + 6).map((e) => e.id));
    if (!PlanUndo.keep(snack.scope, { visible, weekStart, place: routed, entryIds: ids })) setSnack(null);
  }, [snack, visible, weekStart, routed, entries, data]);
  // Another plan on show (the place switcher, or another family): the menus close too.
  useEffect(() => {
    setHeld(null);
    setMoving(null);
  }, [routed]);
  const act = (e: PlanEntry, action: PlanEntryAction): void => {
    if (action === 'open') {
      if (e.recipeId !== null) open(e.recipeId);
    } else if (action === 'move' || action === 'again' || action === 'leftovers') setMoving({ entry: e, mode: action });
    else {
      const gone = data.plan.remove(e.id);
      if (gone !== null) say(PlanEntryMenu.removedText(e), () => data.plan.restore(gone));
    }
  };
  const picked = (e: PlanEntry, mode: PlanPickMode, to: { day: number; slot: MealSlot }): void => {
    if (mode === 'move') {
      // Null: gone, or made since the menu opened (a made meal stays on its day).
      const before = data.plan.move(e.id, to.day, to.slot);
      if (before !== null) say(PlanEntryMenu.movedText(to.day, to.slot), () => data.plan.restore(before));
      return;
    }
    const added = mode === 'again' ? data.plan.planAgain(e.id, to.day, to.slot) : data.plan.planLeftovers(e.id, to.day, to.slot);
    if (added === null) return;
    const text = mode === 'again' ? PlanEntryMenu.addedText(to.day, to.slot) : PlanEntryMenu.leftoversText(to.day, to.slot);
    // The line goes when a meal it takes back is gone from the week on show (PlanUndo.keep), so a meal added to another
    // week isn't watched; its Undo still takes back only that meal, unchanged (removeIfUnchanged).
    const inWeek = added.epochDay >= weekStart && added.epochDay <= weekStart + 6;
    say(text, () => data.plan.removeIfUnchanged([added]), inWeek ? [added] : []);
  };
  // Each planned meal goes on the list once, a recipe added with "Also add to grocery list" included, and the line says
  // what happened (core plan/weekToList.ts; bug hunt 2026-12-02). Once per meal, not per recipe (2026-12-03): the same
  // recipe in another week adds its groceries again. The plan around today places an older list's recipe tags.
  const addAll = async (): Promise<void> => {
    const before = data.grocery.all();
    const [from, to] = WeekToList.aroundDays(today, weekStart, weekStart + 6);
    for (const e of WeekToList.toAdd(before, entries, data.plan.range(from, to))) {
      if (e.recipeId === null) continue;
      // A family member's Sounds good planned here is the family's snapshot, not a recipe in My box; a recipe moved
      // into a box is read from there.
      let r = data.recipes.get(e.recipeId) ?? family?.recipeFor(e.recipeId) ?? null;
      if (r === null) {
        const inBox = boxItemFor(e.recipeId);
        if (inBox !== null) r = await inBox.box.open(inBox.item).catch(() => null);
      }
      if (r !== null) data.grocery.addRecipeOnce(r, e.servings !== null && r.servings ? e.servings / r.servings : 1, planListSource(e.id));
    }
    const said = WeekToList.message(entries.filter((e) => e.recipeId !== null).length, WeekToList.changedLines(before, data.grocery.all()));
    if (said !== null) say(said, null);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar title="Plan" right={<View style={{ marginRight: space.sm }}><PlaceButton tab="plan" placed={placed} /></View>} />
      <PlaceNote note={placed.shown.note} />
      {SOUNDS_GOOD_ON && family != null && <FamilyWishes family={family} />}
      <View style={styles.weekRow}>
        <Pressable onPress={() => setWeekStart(weekStart - 7)} accessibilityLabel="Previous week" hitSlop={10}>
          <View style={styles.arrow}><Icon name="chevron_left_rounded" size={32} color={t.primary} /></View>
        </Pressable>
        <Text style={[styles.weekTitle, { color: t.onSurface }]}>
          {weekStart === mondayOf(today) ? 'This week' : `Week of ${label(weekStart).split(', ')[1]}`}
        </Text>
        <Pressable onPress={() => setWeekStart(weekStart + 7)} accessibilityLabel="Next week" hitSlop={10}>
          <View style={styles.arrow}><Icon name="chevron_right_rounded" size={32} color={t.primary} /></View>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: space.xl }}>
        {filling ? (
          <FillWeek
            data={data}
            court={court}
            family={family ?? null}
            myUid={myUid}
            weekStart={weekStart}
            onDone={(added) => {
              setFilling(false);
              if (added !== null) sayAdded(added);
            }}
          />
        ) : (
          <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm }}>
            <Button label="Plan my meals" kind="outlined" onPress={() => setFilling(true)} />
          </View>
        )}
        {Array.from({ length: 7 }, (_, i) => weekStart + i).map((d) => {
          const day = entries.filter((e) => e.epochDay === d);
          return (
            <Pressable
              key={d}
              onPress={() => tapDay(d)}
              accessibilityRole="button"
              accessibilityLabel={`${label(d)}. ${day.length === 0 ? 'Nothing planned' : `${day.length} planned`}`}
              accessibilityHint="Double-tap to add a meal"
              accessibilityActions={[{ name: 'activate', label: 'Add a meal' }]}
              onAccessibilityAction={(e) => e.nativeEvent.actionName === 'activate' && setQuickAdd({ epochDay: d, label: label(d) })}
              style={[styles.day, { borderBottomColor: t.outlineVariant }]}
            >
              <Text style={[styles.dayName, { color: d === today ? t.primary : t.onSurface }]}>{label(d)}</Text>
              {day.length === 0 ? (
                <Text style={{ color: t.onSurfaceVariant }}>Nothing planned</Text>
              ) : (
                day.map((e) => (
                  <Pressable
                    key={e.id}
                    onPress={() => e.recipeId !== null && open(e.recipeId)}
                    onLongPress={() => setHeld(e)}
                    accessibilityRole="button"
                    accessibilityHint={
                      made.has(e.id)
                        ? 'Made. Long press for Add to another day, Leftovers and Remove'
                        : 'Long press for Move to another day, Leftovers and Remove'
                    }
                    accessibilityActions={[{ name: 'longpress', label: 'More choices' }]}
                    onAccessibilityAction={(ev) => ev.nativeEvent.actionName === 'longpress' && setHeld(e)}
                  >
                    {/* Made, and its day is past: lighter (Todd, 2026-12-08; core MadeMeals.isFaded). */}
                    <View style={[styles.mealRow, MadeMeals.isFaded(e, made, today) && styles.faded]}>
                      <Text style={{ color: t.onSurface, fontSize: 16, flexShrink: 1 }}>
                        <Text style={{ color: t.onSurfaceVariant }}>{SLOT_LABEL[e.course ?? 'DINNER']}: </Text>
                        {e.title}
                        {e.makesExtra ? ' (makes extra)' : ''}
                      </Text>
                      {made.has(e.id) && (
                        <View style={styles.ready}>
                          <Icon name="check_circle_rounded" size={14} color={t.primary} />
                          <Text style={{ color: t.primary, fontSize: 12, fontWeight: '600' }}>Made</Text>
                        </View>
                      )}
                      {e.kind === 'LEFTOVERS' && !e.title.toLowerCase().startsWith('leftover') && (
                        <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Leftovers</Text>
                      )}
                      {d === today && e.recipeId !== null && ready.has(e.recipeId) && (
                        <View style={styles.ready}>
                          <Icon name="check_circle_rounded" size={14} color={t.onSurfaceVariant} />
                          <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Ready offline</Text>
                        </View>
                      )}
                    </View>
                  </Pressable>
                ))
              )}
            </Pressable>
          );
        })}
        <Text style={{ color: t.onSurfaceVariant, fontSize: 12, paddingHorizontal: space.lg, paddingTop: space.sm }}>Double-tap a day to add a meal.</Text>
        {entries.some((e) => e.recipeId !== null) && (
          <View style={{ padding: space.lg }}>
            <Button label="Add this week to the list" onPress={() => void addAll()} />
          </View>
        )}
      </ScrollView>
      {held !== null && (
        <MenuSheet
          title={PlanEntryMenu.title(held)}
          subtitle={PlanEntryMenu.madeNote(held, made.has(held.id))}
          options={PlanEntryMenu.choices(held, made.has(held.id)).map((c) => ({ label: c.label, onPick: () => act(held, c.action) }))}
          onClose={() => setHeld(null)}
        />
      )}
      <AddToDaySheet visible={moving !== null} onClose={() => setMoving(null)}>
        {moving !== null && (
          <MoveToDay
            data={data}
            entry={moving.entry}
            mode={moving.mode}
            onDone={(to) => {
              const { entry: e, mode } = moving;
              setMoving(null);
              if (to !== null) picked(e, mode, to);
            }}
          />
        )}
      </AddToDaySheet>
      <SnackLine snack={snack} onClose={() => setSnack(null)} />
      {quickAdd !== null && (
        <PlanQuickAdd
          day={quickAdd}
          data={data}
          family={family ?? null}
          familyBox={familyBox}
          onAdded={(e) => sayAdded([e])}
          onClose={() => setQuickAdd(null)}
        />
      )}
    </View>
  );
}

const NO_ROUTE = new MutableStateFlow<string | null>(null);
const NO_READY = new MutableStateFlow<ReadonlySet<string>>(new Set());
const NO_MADE: ReadonlySet<string> = new Set();

/** Two taps on one day within this are a double-tap (Android's own double-tap timeout is 300 ms). */
const DOUBLE_TAP_MS = 350;

// ---------------------------------------------------------------------------------------------- Groups

export function GroupsScreen({ footer }: { footer?: ReactNode } = {}) {
  const t = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar title="Groups" />
      <Empty title="Share recipes with family and friends" body="Groups come with sign-in in the next update of this new app." />
      {footer !== undefined && <View style={{ paddingHorizontal: space.lg }}>{footer}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  starterCard: { margin: 16, borderWidth: 1, borderRadius: 16, padding: 24, gap: 12 },
  fill: { flex: 1 },
  weekRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingVertical: space.sm },
  arrow: { fontSize: 32, paddingHorizontal: space.sm },
  weekTitle: { fontSize: 17, fontWeight: '600' },
  day: { paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, gap: 4 },
  dayName: { fontSize: 15, fontWeight: '700' },
  mealRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: space.sm },
  ready: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  faded: { opacity: 0.5 },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg },
  input: { flex: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  section: { paddingHorizontal: space.lg, paddingVertical: space.xs, fontSize: 13, fontWeight: '700' },
  pantryRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  gauge: { flexDirection: 'row', gap: 3 },
  bar: { width: 14, height: 10, borderRadius: 2 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  box: { width: 24, height: 24, borderWidth: 2, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
});
