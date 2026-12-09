// Add a recipe to a day (Flutter features/plan meal_day_picker.dart AddToDaySheet and library/quick_actions.dart
// _addToDay): the next two weeks with what each meal slot holds, the recipe's default slot first, a taken slot replaced,
// and "Also add to grocery list" remembered in settings.
//
// The same day and meal picker moves a planned meal (Todd, 2026-12-02: the Plan tab's hold menu, Move to another day):
// MoveToDay keeps the entry as it is (recipe, servings, note) and only changes its day and meal; nothing already
// on that meal is replaced. AddToDaySheet is the slide-up sheet both sit in: the recipe page's + menu, a long press on a
// recipe tile on the Recipes tab or on the recipe page's photo and title, and the Plan tab's hold menu.
import { LocalDate, MEAL_SLOTS, MealSlots, newId, PlanCourses, PlanEntryMenu, planEntry, planListSource, WeekToList, type DataContainer, type MealSlot, type PlanEntry, type PlanPickMode, type Recipe } from '@coquina/core';
import { useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { Switch } from '../brandSwitch';
import { Text } from '../typography';
import { Button, Chip } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { useSheetOpen } from '../openSheets';
import { navBarInset, radius, space, useTheme } from '../theme';

/** Add to a day for a recipe that isn't in your box (FamilyService.planRecipe): answers the entry it put on the plan
 * (null: none), so "Also add to grocery list" can tag the list lines with that meal. */
export type PlanOnDay = (recipe: Recipe, day: number, slot: MealSlot) => Promise<PlanEntry | null> | PlanEntry | null;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** How many days the picker offers, from today. */
const PICK_DAYS = 14;

/** "Today", "Tomorrow", or "Tue, Dec 2". */
export function planDayLabel(day: number, today: number): string {
  if (day === today) return 'Today';
  if (day === today + 1) return 'Tomorrow';
  const d = LocalDate.ofEpochDay(day);
  return `${DAYS[(((day + 4) % 7) + 7) % 7]}, ${MONTHS[d.month - 1]} ${d.dayOfMonth}`;
}

export function AddToDay({
  data,
  recipe,
  factor,
  onDone,
  plan,
  loading = false,
}: {
  data: DataContainer;
  recipe: Recipe;
  factor: number;
  onDone: (message: string | null) => void;
  /** A family box recipe: puts it on the plan and shares it (FamilyService.planRecipe), answering the entry it made
   * (null: none), so "Also add to grocery list" can tag the list with that meal. */
  plan?: PlanOnDay;
  /** The whole recipe is still on its way (a family box tile held on the Recipes tab): Add waits for it. */
  loading?: boolean;
}) {
  const t = useTheme();
  const today = LocalDate.now().toEpochDay();
  const entries = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(today, today + PICK_DAYS - 1, cb), [], [data, today]);
  const alsoListSaved = useStateFlow(data.settings.addToDayAlsoList);
  const [alsoList, setAlsoList] = useState(alsoListSaved);
  const [day, setDay] = useState(today);
  const [slot, setSlot] = useState<MealSlot>(PlanCourses.defaultSlot(recipe));
  const taken = entries.filter((e) => e.epochDay === day && (e.course ?? 'DINNER') === slot);

  // One Add per opening (a double tap on Add adds once).
  const adding = useRef(false);
  const add = async (): Promise<void> => {
    if (loading || adding.current) return;
    adding.current = true;
    if (alsoList !== alsoListSaved) data.settings.setAddToDayAlsoList(alsoList);
    // The recipe already on that meal stays as it is (its list lines are already its own); anything else there goes.
    const same = taken.find((e) => e.recipeId === recipe.id) ?? null;
    for (const old of taken) if (old !== same) data.plan.delete(old.id);
    let entry: PlanEntry | null = same;
    if (entry === null) {
      if (plan !== undefined) entry = (await Promise.resolve(plan(recipe, day, slot)).catch(() => null)) ?? null;
      else {
        entry = planEntry(newId(), day, 'RECIPE', recipe.title, { recipeId: recipe.id, course: slot });
        data.plan.upsert(entry);
      }
    }
    let message = `Added to ${MealSlots.label(slot).toLowerCase()} on ${planDayLabel(day, today)}`;
    if (alsoList && recipe.ingredients.length > 0) {
      // Bug hunt 2026-12-03: the list lines are this meal's (plan:<entry id>), not the recipe's, so the same recipe on
      // another day or week adds its groceries again; this meal again adds nothing (core plan/weekToList.ts).
      const meal = entry ?? planEntry(newId(), day, 'RECIPE', recipe.title, { recipeId: recipe.id, course: slot });
      const [from, to] = WeekToList.aroundDays(today, day, day);
      const onList = WeekToList.onList(data.grocery.all(), meal, data.plan.range(from, to));
      const added = !onList && data.grocery.addRecipeOnce(recipe, factor, planListSource(meal.id));
      message += added ? ', and to your grocery list.' : '. Its ingredients are already on your list.';
    }
    onDone(message);
  };

  return (
    <DaySlotPicker
      title="Add to a day"
      entries={entries}
      today={today}
      day={day}
      slot={slot}
      onDay={setDay}
      onSlot={setSlot}
      note={taken.length > 0 ? `Replaces ${taken.map((e) => e.title).join(', ')}` : null}
      confirm={loading ? 'Loading…' : 'Add'}
      onConfirm={() => void add()}
      onCancel={() => onDone(null)}
    >
      <View style={styles.row}>
        <Text style={{ color: t.onSurface, flex: 1 }}>Also add to grocery list</Text>
        <Switch value={alsoList} onValueChange={setAlsoList} accessibilityLabel="Also add to grocery list" />
      </View>
    </DaySlotPicker>
  );
}

/** Move to another day (the Plan tab's hold menu): the same entry, another day and meal. onDone gets the day and meal
 * picked, or null for Cancel; the caller moves it (PlanRepository.move) so it can offer Undo.
 * The same picker plans a made meal again (mode 'again', Add to another day) and plans a meal's leftovers (mode
 * 'leftovers'; Todd, 2026-12-08): they open on the day after the meal, and the caller adds the new meal
 * (PlanRepository.planAgain / planLeftovers). */
export function MoveToDay({
  data,
  entry,
  mode = 'move',
  onDone,
}: {
  data: DataContainer;
  entry: PlanEntry;
  mode?: PlanPickMode;
  onDone: (to: { day: number; slot: MealSlot } | null) => void;
}) {
  const today = LocalDate.now().toEpochDay();
  // Bug hunt 2026-12-03: open on the meal's own day (selected and scrolled into view) and meal, not on Today; a meal
  // before today or more than two weeks ahead stretches the strip (core PlanEntryMenu.moveStart / pickStart).
  const [start] = useState(() => PlanEntryMenu.pickStart(mode, entry, today, PICK_DAYS));
  const entries = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(start.first, start.first + start.count - 1, cb), [], [data, start]);
  const [day, setDay] = useState(start.day);
  const [slot, setSlot] = useState<MealSlot>(start.slot);
  const there = entries.filter((e) => e.id !== entry.id && e.epochDay === day && (e.course ?? 'DINNER') === slot);
  const ok = PlanEntryMenu.pickOk(entry, day, slot);
  const note = mode !== 'move' && !ok ? 'That is this meal. Pick another day or meal.' : there.length > 0 ? `Also on that meal: ${there.map((e) => e.title).join(', ')}` : null;
  return (
    <DaySlotPicker
      title={PlanEntryMenu.pickTitle(mode)}
      subtitle={mode === 'leftovers' ? PlanEntryMenu.leftoversTitle(entry) : entry.title}
      entries={entries}
      today={today}
      first={start.first}
      count={start.count}
      day={day}
      slot={slot}
      onDay={setDay}
      onSlot={setSlot}
      note={note}
      confirm={PlanEntryMenu.pickConfirm(mode)}
      // Move onto its own day and meal changes nothing and just closes; Add there stays open with the note.
      onConfirm={() => {
        if (ok) onDone({ day, slot });
        else if (mode === 'move') onDone(null);
      }}
      onCancel={() => onDone(null)}
    />
  );
}

/** The two weeks of days (each with the first letter of every meal it holds), the meal chips, a note, and the buttons.
 * The day picked starts in view. */
function DaySlotPicker({
  title,
  subtitle,
  entries,
  today,
  first = today,
  count = PICK_DAYS,
  day,
  slot,
  onDay,
  onSlot,
  note,
  confirm,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  subtitle?: string;
  entries: readonly PlanEntry[];
  today: number;
  /** The strip's first day and how many it shows (Add to a day: today and the 13 after). */
  first?: number;
  count?: number;
  day: number;
  slot: MealSlot;
  onDay: (d: number) => void;
  onSlot: (s: MealSlot) => void;
  note: string | null;
  confirm: string;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const t = useTheme();
  // Scrolled once so the day picked at the start shows (a little of the day before it too), whatever its width.
  const strip = useRef<ScrollViewInstance>(null);
  const scrolled = useRef(false);
  const [startDay] = useState(day);
  return (
    <View style={[styles.panel, { backgroundColor: t.surfaceContainerLow }]}>
      <View style={{ gap: 2 }}>
        <Text style={[styles.title, { color: t.onSurface }]} accessibilityRole="header">{title}</Text>
        {subtitle !== undefined && <Text style={{ color: t.onSurfaceVariant }} numberOfLines={2}>{subtitle}</Text>}
      </View>
      <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: space.xs }}>
        {Array.from({ length: count }, (_, i) => first + i).map((d) => {
          const selected = d === day;
          const letters = MEAL_SLOTS.filter((s) => entries.some((e) => e.epochDay === d && (e.course ?? 'DINNER') === s))
            .map((s) => s[0])
            .join('');
          return (
            <Pressable
              key={d}
              onPress={() => onDay(d)}
              accessibilityRole="button"
              accessibilityLabel={planDayLabel(d, today)}
              accessibilityState={{ selected }}
              onLayout={
                d === startDay
                  ? (e) => {
                      if (scrolled.current) return;
                      scrolled.current = true;
                      strip.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - space.xl), animated: false });
                    }
                  : undefined
              }
              style={[styles.day, { backgroundColor: selected ? t.primary : t.surface, borderColor: t.outlineVariant }]}
            >
              <Text style={{ color: selected ? t.onPrimary : t.onSurface, fontWeight: '600' }}>{planDayLabel(d, today).split(',')[0]}</Text>
              <Text style={{ color: selected ? t.onPrimary : t.onSurfaceVariant, fontSize: 12 }}>{LocalDate.ofEpochDay(d).dayOfMonth}</Text>
              <Text style={{ color: selected ? t.onPrimary : t.primary, fontSize: 11, minHeight: 14 }}>{letters}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={styles.chips}>
        {MEAL_SLOTS.map((s) => (
          <Chip key={s} label={MealSlots.label(s)} selected={s === slot} onPress={() => onSlot(s)} />
        ))}
      </View>
      {note !== null && <Text style={{ color: t.onSurfaceVariant }}>{note}</Text>}
      {children}
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Button label="Cancel" kind="outlined" onPress={onCancel} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label={confirm} onPress={onConfirm} />
        </View>
      </View>
    </View>
  );
}

/** The slide-up sheet Add to a day and Move to another day sit in (a tap on the dimmed part closes it). */
export function AddToDaySheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const t = useTheme();
  useSheetOpen(visible);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>{visible && children}</View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  panel: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
  title: { fontSize: 18, fontWeight: '700' },
  day: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, alignItems: 'center', minWidth: 64 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.md, paddingBottom: space.xl + navBarInset },
});
