// Add a recipe to a day (Flutter features/plan meal_day_picker.dart AddToDaySheet and library/quick_actions.dart
// _addToDay): the next two weeks with what each meal slot holds, the recipe's default slot first, a taken slot replaced,
// and "Also add to grocery list" remembered in settings.
import { LocalDate, MEAL_SLOTS, MealSlots, newId, PlanCourses, planEntry, type DataContainer, type MealSlot, type PlanEntry, type Recipe } from '@coquina/core';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text } from '../typography';
import { Button, Chip } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today", "Tomorrow", or "Tue, Dec 2". */
export function planDayLabel(day: number, today: number): string {
  if (day === today) return 'Today';
  if (day === today + 1) return 'Tomorrow';
  const d = LocalDate.ofEpochDay(day);
  return `${DAYS[(((day + 4) % 7) + 7) % 7]}, ${MONTHS[d.month - 1]} ${d.dayOfMonth}`;
}

export function AddToDay({ data, recipe, factor, onDone, plan }: { data: DataContainer; recipe: Recipe; factor: number; onDone: (message: string | null) => void; /** A family box recipe: puts it on the plan and shares it (FamilyService.planRecipe). */ plan?: (recipe: Recipe, day: number, slot: MealSlot) => void }) {
  const t = useTheme();
  const today = LocalDate.now().toEpochDay();
  const entries = useObserved<PlanEntry[]>((cb) => data.plan.observeRange(today, today + 13, cb), [], [data, today]);
  const alsoListSaved = useStateFlow(data.settings.addToDayAlsoList);
  const [alsoList, setAlsoList] = useState(alsoListSaved);
  const [day, setDay] = useState(today);
  const [slot, setSlot] = useState<MealSlot>(PlanCourses.defaultSlot(recipe));
  const taken = entries.filter((e) => e.epochDay === day && (e.course ?? 'DINNER') === slot);

  const add = (): void => {
    if (alsoList !== alsoListSaved) data.settings.setAddToDayAlsoList(alsoList);
    for (const old of taken) data.plan.delete(old.id);
    if (plan !== undefined) plan(recipe, day, slot);
    else data.plan.upsert(planEntry(newId(), day, 'RECIPE', recipe.title, { recipeId: recipe.id, course: slot }));
    let message = `Added to ${MealSlots.label(slot).toLowerCase()} on ${planDayLabel(day, today)}`;
    if (alsoList) {
      const added = data.grocery.addRecipeOnce(recipe, factor, `recipe:${recipe.id}`);
      message += added ? ', and to your grocery list.' : '. Its ingredients are already on your list.';
    }
    onDone(message);
  };

  return (
    <View style={[styles.panel, { backgroundColor: t.surfaceContainerLow }]}>
      <Text style={[styles.title, { color: t.onSurface }]}>Add to a day</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: space.xs }}>
        {Array.from({ length: 14 }, (_, i) => today + i).map((d) => {
          const selected = d === day;
          const letters = MEAL_SLOTS.filter((s) => entries.some((e) => e.epochDay === d && (e.course ?? 'DINNER') === s))
            .map((s) => s[0])
            .join('');
          return (
            <Pressable
              key={d}
              onPress={() => setDay(d)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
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
          <Chip key={s} label={MealSlots.label(s)} selected={s === slot} onPress={() => setSlot(s)} />
        ))}
      </View>
      {taken.length > 0 && <Text style={{ color: t.onSurfaceVariant }}>Replaces {taken.map((e) => e.title).join(', ')}</Text>}
      <View style={styles.row}>
        <Text style={{ color: t.onSurface, flex: 1 }}>Also add to grocery list</Text>
        <Switch value={alsoList} onValueChange={setAlsoList} />
      </View>
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Button label="Cancel" kind="outlined" onPress={() => onDone(null)} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Add" onPress={add} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
  title: { fontSize: 18, fontWeight: '700' },
  day: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, alignItems: 'center', minWidth: 64 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
