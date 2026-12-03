// Plan quick add (Todd, 2026-12-02): double-tap a day on the Plan tab and a search box opens. Typing searches recipe
// names; the first row is always `Add "<typed text>" to <day>` (a meal with no recipe, just its name); Breakfast /
// Lunch / Dinner / Snack pick the meal (Dinner unless a meal was tapped; Snack since bug hunt 2026-12-03, as Add to a
// day has it). Picking a recipe puts it on that day. The plan is the
// one showing (the place switcher): your own plan searches My box; the family's searches the family box and My box.
// The rows and entries are the core's (plan/quickAdd.ts); the website has the same (double-click a day, or its + Add).
import {
  MealSlots,
  MutableStateFlow,
  QUICK_ADD_SLOTS,
  QuickAdd,
  type DataContainer,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type MealSlot,
  type PlanEntry,
  type QuickAddRecipe,
  type Recipe,
} from '@coquina/core';
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { Chip } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { useSheetOpen } from '../openSheets';
import { radius, space, useTheme } from '../theme';

const NO_ITEMS = new MutableStateFlow<readonly FamilyBoxItem[]>([]);
const NO_ROUTE = new MutableStateFlow<string | null>(null);

export interface QuickAddDay {
  readonly epochDay: number;
  /** "Tuesday, Dec 2". */
  readonly label: string;
  /** The meal tapped, if any. */
  readonly slot?: MealSlot | null;
}

export function PlanQuickAdd({
  day,
  data,
  family,
  familyBox,
  onAdded,
  onClose,
}: {
  day: QuickAddDay;
  data: DataContainer;
  family: FamilyService | null;
  familyBox: FamilyBox | null;
  onAdded: (entry: PlanEntry) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  useSheetOpen(true);
  const [text, setText] = useState('');
  const [slot, setSlot] = useState<MealSlot>(QuickAdd.slotFor(day.slot));
  const own = useObserved<Recipe[] | null>((cb) => data.recipes.observe(cb), null, [data]);
  // The family's plan showing: the family box's recipes too.
  const routed = useStateFlow(family?.routed ?? NO_ROUTE);
  const items = useStateFlow(routed !== null && familyBox !== null ? familyBox.items : NO_ITEMS);
  const byKey = useMemo(() => new Map(items.map((it) => [it.key, it])), [items]);
  const recipes = useMemo(
    (): QuickAddRecipe[] => [
      ...(own ?? []).map((r): QuickAddRecipe => ({ id: r.id, title: r.title, from: 'mine' })),
      ...items.map((it): QuickAddRecipe => ({ id: it.key, title: it.entry.t, from: 'family' })),
    ],
    [own, items],
  );
  const rows = useMemo(() => QuickAdd.rows(text, recipes), [text, recipes]);
  const dayName = day.label.split(',')[0]!;

  const addName = (title: string): void => {
    const e = QuickAdd.nameEntry(day.epochDay, title, slot);
    data.plan.upsert(e);
    onAdded(e);
    onClose();
  };
  const addRecipe = (r: QuickAddRecipe): void => {
    const item = r.from === 'family' ? byKey.get(r.id) : undefined;
    // A family-box recipe on the family's plan goes up as the family's snapshot too, so every member (and older apps)
    // can open it (FamilyService.planRecipe). Offline or not readable now: the entry names it by its box id.
    if (item !== undefined && family !== null && familyBox !== null && routed !== null) {
      onClose();
      void familyBox
        .open(item)
        .then((full) => family.planRecipe(full, day.epochDay, slot))
        .catch(() => null)
        .then((planned) => {
          if (planned != null) return onAdded(planned);
          const e = QuickAdd.recipeEntry(day.epochDay, r, slot);
          data.plan.upsert(e);
          onAdded(e);
        });
      return;
    }
    const e = QuickAdd.recipeEntry(day.epochDay, r, slot);
    data.plan.upsert(e);
    onAdded(e);
    onClose();
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.scrim}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">{`Add to ${day.label}`}</Text>
          <TextInput
            autoFocus
            value={text}
            onChangeText={setText}
            placeholder="Search recipes, or type a meal"
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel="Search recipes, or type a meal"
            returnKeyType="done"
            onSubmitEditing={() => text.trim() !== '' && addName(text)}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
          />
          <View style={styles.slots} accessibilityRole="radiogroup" accessibilityLabel="Meal">
            {QUICK_ADD_SLOTS.map((s) => (
              <Chip key={s} label={MealSlots.label(s)} selected={s === slot} onPress={() => setSlot(s)} />
            ))}
          </View>
          <ScrollView style={{ maxHeight: 360, flexGrow: 0 }} keyboardShouldPersistTaps="handled">
            {rows.length === 0 && <Text style={{ color: t.onSurfaceVariant, paddingVertical: space.md }}>Type a meal, or the name of a recipe.</Text>}
            {rows.map((row) =>
              row.kind === 'name' ? (
                <Pressable key="name" onPress={() => addName(row.title)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
                  <Text style={{ color: t.primary, fontSize: 16, fontWeight: '700' }} numberOfLines={2}>
                    {QuickAdd.addLabel(row.title, dayName)}
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  key={`${row.recipe.from}:${row.recipe.id}`}
                  onPress={() => addRecipe(row.recipe)}
                  accessibilityRole="button"
                  accessibilityLabel={`${row.recipe.title}${row.recipe.from === 'family' ? ', family box' : ''}`}
                  style={[styles.row, { borderBottomColor: t.outlineVariant }]}
                >
                  <Text style={{ color: t.onSurface, fontSize: 16, flex: 1 }} numberOfLines={2}>
                    {row.recipe.title}
                  </Text>
                  {row.recipe.from === 'family' && <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Family</Text>}
                </Pressable>
              ),
            )}
          </ScrollView>
          <Pressable onPress={onClose} accessibilityRole="button" style={{ alignSelf: 'flex-end', padding: space.sm }}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: 'center', padding: space.lg, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { borderRadius: 24, padding: space.xl, gap: space.md },
  input: { borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 17 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
});
