// The Plan, Pantry, List and Groups tabs (Flutter features/plan, pantry, grocery, groups), on the core repositories.
import {
  AisleCategorizer,
  AISLE_CATEGORIES,
  GroceryMerger,
  AISLE_LABELS,
  IngredientFormatter,
  ingredient,
  LocalDate,
  nextPantryLevel,
  type DataContainer,
  type FamilyService,
  type GroceryItem,
  type PantryItem,
  type PantryLevel,
  type PlanEntry,
} from '@coquina/core';
import { useMemo, useState, type ReactNode } from 'react';
import { FlatList, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Empty, TabBar } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { FillWeek } from './FillWeek';
import { FamilyToggle, FamilyWishes } from './FamilyParts';
import { radius, space, useTheme } from '../theme';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SLOT_LABEL: Record<string, string> = { BREAKFAST: 'Breakfast', LUNCH: 'Lunch', DINNER: 'Dinner', SNACK: 'Snack' };
const titleCase = (wire: string): string => wire.charAt(0) + wire.slice(1).toLowerCase().replace(/_/g, ' ');

/** Monday of the week holding epochDay (1970-01-01 was a Thursday). */
const mondayOf = (epochDay: number): number => epochDay - (((epochDay + 3) % 7) + 7) % 7;

// ---------------------------------------------------------------------------------------------- Plan

export function PlanScreen({ data, onOpen, family }: { data: DataContainer; onOpen: (id: string) => void; family?: FamilyService | null }) {
  const t = useTheme();
  const [weekStart, setWeekStart] = useState(() => mondayOf(LocalDate.now().toEpochDay()));
  const entries = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(weekStart, weekStart + 6, cb), [], [data, weekStart]);
  const today = LocalDate.now().toEpochDay();
  const [filling, setFilling] = useState(false);
  const [lastFill, setLastFill] = useState<PlanEntry[] | null>(null);
  const label = (d: number): string => {
    const date = LocalDate.ofEpochDay(d);
    return `${DAY_NAMES[d - weekStart]}, ${MONTHS[date.month - 1]} ${date.dayOfMonth}`;
  };
  const addAll = (): void => {
    for (const e of entries) {
      if (e.recipeId === null) continue;
      const r = data.recipes.get(e.recipeId);
      if (r !== null) data.grocery.addRecipeOnce(r, e.servings !== null && r.servings ? e.servings / r.servings : 1, `plan:${e.id}`);
    }
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar title="Plan" />
      {family != null && <FamilyToggle family={family} />}
      {family != null && <FamilyWishes family={family} />}
      <View style={styles.weekRow}>
        <Pressable onPress={() => setWeekStart(weekStart - 7)} accessibilityLabel="Previous week" hitSlop={10}>
          <Text style={[styles.arrow, { color: t.primary }]}>‹</Text>
        </Pressable>
        <Text style={[styles.weekTitle, { color: t.onSurface }]}>
          {weekStart === mondayOf(today) ? 'This week' : `Week of ${label(weekStart).split(', ')[1]}`}
        </Text>
        <Pressable onPress={() => setWeekStart(weekStart + 7)} accessibilityLabel="Next week" hitSlop={10}>
          <Text style={[styles.arrow, { color: t.primary }]}>›</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: space.xl }}>
        {filling ? (
          <FillWeek
            data={data}
            weekStart={weekStart}
            entries={entries}
            onDone={(added) => {
              setFilling(false);
              setLastFill(added !== null && added.length > 0 ? added : null);
            }}
          />
        ) : (
          <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm }}>
            {weekStart + 6 >= today && <Button label="Fill my week" kind="outlined" onPress={() => setFilling(true)} />}
            {lastFill !== null && (
              <Pressable
                onPress={() => {
                  data.plan.removeIfUnchanged(lastFill);
                  setLastFill(null);
                }}
                accessibilityRole="button"
              >
                <Text style={{ color: t.primary }}>Added {lastFill.length}. Undo</Text>
              </Pressable>
            )}
          </View>
        )}
        {Array.from({ length: 7 }, (_, i) => weekStart + i).map((d) => {
          const day = entries.filter((e) => e.epochDay === d);
          return (
            <View key={d} style={[styles.day, { borderBottomColor: t.outlineVariant }]}>
              <Text style={[styles.dayName, { color: d === today ? t.primary : t.onSurface }]}>{label(d)}</Text>
              {day.length === 0 ? (
                <Text style={{ color: t.onSurfaceVariant }}>Nothing planned</Text>
              ) : (
                day.map((e) => (
                  <Pressable key={e.id} onPress={() => e.recipeId !== null && onOpen(e.recipeId)} onLongPress={() => data.plan.delete(e.id)} accessibilityRole="button">
                    <Text style={{ color: t.onSurface, fontSize: 16 }}>
                      <Text style={{ color: t.onSurfaceVariant }}>{SLOT_LABEL[e.course ?? 'DINNER']}: </Text>
                      {e.title}
                      {e.makesExtra ? ' (makes extra)' : ''}
                    </Text>
                  </Pressable>
                ))
              )}
            </View>
          );
        })}
        {entries.some((e) => e.recipeId !== null) && (
          <View style={{ padding: space.lg }}>
            <Button label="Add this week to the list" onPress={addAll} />
          </View>
        )}
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------- Pantry

const LEVEL_BARS: Record<PantryLevel, number> = { FULL: 3, HALF: 2, LOW: 1, OUT: 0 };

export function PantryScreen({ data, onOpenStarter }: { data: DataContainer; onOpenStarter: () => void }) {
  const t = useTheme();
  const items = useObserved<PantryItem[]>((cb) => data.pantry.observe(cb), [], [data]);
  const starterDone = useStateFlow(data.settings.starterDone);
  const [name, setName] = useState('');
  const sections = useMemo(() => {
    const by = new Map<string, PantryItem[]>();
    for (const it of items) by.set(it.category, [...(by.get(it.category) ?? []), it]);
    return [...by].map(([title, list]) => ({ title: titleCase(title), data: list }));
  }, [items]);

  const add = (): void => {
    const n = name.trim();
    if (n === '') return;
    data.pantry.upsert([{ id: '', name: n, category: 'OTHER', level: 'FULL', note: null, usesSinceRestock: 0, updatedAt: 0, fraction: 1.0 }]);
    setName('');
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar title="Pantry" />
      <View style={styles.addRow}>
        <TextInput
          value={name}
          onChangeText={setName}
          onSubmitEditing={add}
          placeholder="Add to pantry"
          placeholderTextColor={t.onSurfaceVariant}
          style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
        />
        <Button label="Add" onPress={add} />
      </View>
      {items.length === 0 && !starterDone ? (
        <View style={[styles.starterCard, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800', textAlign: 'center' }} accessibilityRole="header">
            STOCK YOUR SPICE RACK IN A MINUTE
          </Text>
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>
            Tap what's already in your kitchen from a ready-made list. Recipes can then tell you what you have.
          </Text>
          <Button label="Start" onPress={onOpenStarter} />
          <Pressable onPress={() => data.settings.setStarterDone(true)} accessibilityRole="button" style={{ alignSelf: 'center', padding: 8 }}>
            <Text style={{ color: t.primary }}>Add things myself</Text>
          </Pressable>
        </View>
      ) : items.length === 0 ? (
        <Empty title="Your pantry is empty" body="Add what you keep on hand, and recipes show what you already have." />
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(it) => it.id}
          renderSectionHeader={({ section }) => <Text style={[styles.section, { color: t.onSurfaceVariant, backgroundColor: t.background }]}>{section.title}</Text>}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => data.pantry.tap(item)}
              onLongPress={() => data.pantry.delete(item.id)}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, ${titleCase(item.level)}. Tap for ${titleCase(nextPantryLevel(item.level))}.`}
              style={styles.pantryRow}
            >
              <Text style={{ color: t.onSurface, fontSize: 16, flex: 1 }}>{item.name}</Text>
              <View style={styles.gauge}>
                {[0, 1, 2].map((b) => (
                  <View key={b} style={[styles.bar, { backgroundColor: b < LEVEL_BARS[item.level] ? t.primary : t.outlineVariant }]} />
                ))}
              </View>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------- List

const amountOf = (g: GroceryItem): string =>
  g.amount === null ? '' : IngredientFormatter.display(ingredient(g.name, { amount: g.amount, unit: g.unit, unitText: g.unitText, name: g.name })).amountText;

export function ListScreen({ data, family }: { data: DataContainer; family?: FamilyService | null }) {
  const t = useTheme();
  const items = useObserved<GroceryItem[]>((cb) => data.grocery.observe(cb), [], [data]);
  const [name, setName] = useState('');
  const add = (): void => {
    const n = name.trim();
    if (n === '') return;
    data.grocery.addItems([
      { id: `manual-${data.clock()}`, key: GroceryMerger.keyOf(n), name: n, amount: null, unit: null, unitText: null, category: AisleCategorizer.categorize(n), fromRecipes: [], checked: false, manual: true, pantryNote: null, sources: [], store: null },
    ]);
    setName('');
  };
  const checked = items.filter((i) => i.checked).length;

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar title="List" />
      {family != null && <FamilyToggle family={family} />}
      <View style={styles.addRow}>
        <TextInput
          value={name}
          onChangeText={setName}
          onSubmitEditing={add}
          placeholder="Add an item"
          placeholderTextColor={t.onSurfaceVariant}
          style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
        />
        <Button label="Add" onPress={add} />
      </View>
      {items.length === 0 ? (
        <Empty title="Your list is empty" body="Add a recipe's ingredients from its page, or type an item above." />
      ) : (
        <SectionList
          sections={AISLE_CATEGORIES.map((c) => ({ title: AISLE_LABELS[c], data: items.filter((i) => !i.checked && i.category === c) }))
            .filter((sec) => sec.data.length > 0)
            .concat(checked > 0 ? [{ title: 'In the cart', data: items.filter((i) => i.checked) }] : [])}
          keyExtractor={(g) => g.id}
          renderSectionHeader={({ section }) => <Text style={[styles.section, { color: t.onSurfaceVariant, backgroundColor: t.background }]}>{section.title}</Text>}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => data.grocery.setChecked(item.id, !item.checked)}
              onLongPress={() => data.grocery.remove(item.id)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: item.checked }}
              style={styles.listRow}
            >
              <View style={[styles.box, { borderColor: t.primary, backgroundColor: item.checked ? t.primary : 'transparent' }]}>
                {item.checked && <Text style={{ color: t.onPrimary, fontSize: 14 }}>✓</Text>}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: item.checked ? t.onSurfaceVariant : t.onSurface, fontSize: 16, textDecorationLine: item.checked ? 'line-through' : 'none' }}>
                  {amountOf(item) !== '' ? `${amountOf(item)} ` : ''}
                  {item.name}
                </Text>
                {item.fromRecipes.length > 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{item.fromRecipes.join(', ')}</Text>}
              </View>
            </Pressable>
          )}
          ListFooterComponent={
            checked > 0 ? (
              <View style={{ padding: space.lg }}>
                <Button label={`Clear ${checked} checked`} kind="outlined" onPress={() => data.grocery.clearChecked()} />
              </View>
            ) : undefined
          }
        />
      )}
    </View>
  );
}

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
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg },
  input: { flex: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  section: { paddingHorizontal: space.lg, paddingVertical: space.xs, fontSize: 13, fontWeight: '700' },
  pantryRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  gauge: { flexDirection: 'row', gap: 3 },
  bar: { width: 14, height: 10, borderRadius: 2 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  box: { width: 24, height: 24, borderWidth: 2, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
});
