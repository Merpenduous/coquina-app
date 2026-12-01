// The family bits on other screens (Flutter features/family/family_screen.dart FamilySwitcher, FamilyWishesStrip,
// SoundsGoodButton, the family recipe page): the Me | family toggle on Plan and List (Todd's 1.0.43 change), the
// "Sounds good" wishes to put on a day, "Sounds good" on a recipe of your own, and a family recipe you don't have.
import {
  AdvancedFeatures,
  copyRecipe,
  displayFull,
  FamilyBoxLists,
  FamilyException,
  FamilyRecipes,
  IngredientFormatter,
  LocalDate,
  MealWishes,
  wishVotes,
  type DataContainer,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type MealWish,
  type Recipe,
  type RecipeAi,
  type Step,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { BackBar, Button, Chip, Empty, useRecipePhoto } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { planDayLabel } from './AddToDay';
import { passFor, SimplifyMenu, strengthOf } from './SimplifyMenu';

import { Icon } from '../icons';

/** Me | family: one tap moves between your own plan and list and the family's (several families: pick which). */
export function FamilyToggle({ family }: { family: FamilyService }) {
  const t = useTheme();
  const choices = useStateFlow(family.choices);
  const current = useStateFlow(family.family);
  const [busy, setBusy] = useState(false);
  if (choices.length === 0) return null;
  const shown = current !== null ? (choices.find((c) => c.id === current.id) ?? { id: current.id, name: current.name }) : (choices.find((c) => c.id === family.lastFamilyId) ?? choices[0]!);
  const pick = async (id: string | null): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await family.switchTo(id);
    } catch (e) {
      Alert.alert('Family', e instanceof FamilyException ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const onFamily = (): void => {
    if (choices.length <= 1) return void pick(shown.id);
    Alert.alert('Which family?', undefined, [...choices.slice(0, 3).map((c) => ({ text: c.name, onPress: () => void pick(c.id) })), { text: 'Cancel', style: 'cancel' as const }]);
  };
  const segment = (label: string, selected: boolean, onPress: () => void) => (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }} style={[styles.segment, { backgroundColor: selected ? t.primary : 'transparent' }]}>
      <Text style={{ color: selected ? t.onPrimary : t.primary, fontWeight: '600' }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
  return (
    <View style={[styles.toggle, { borderColor: t.primary }]}>
      {segment('Me', current === null, () => void pick(null))}
      {segment(choices.length > 1 ? `${shown.name} ▾` : shown.name, current !== null, onFamily)}
    </View>
  );
}

/** The family's "Sounds good" wishes not on a day yet: one row per recipe with its votes (Todd, 2026-12-01: "consider
 * people to have voted on it"), most votes first, each to put on a day (Dinner) or drop. */
export function FamilyWishes({ family }: { family: FamilyService }) {
  const t = useTheme();
  const routed = useStateFlow(family.routed);
  const votes = wishVotes(useStateFlow(family.wishes));
  const [planning, setPlanning] = useState<string | null>(null);
  if (routed === null || votes.length === 0) return null;
  const today = LocalDate.now().toEpochDay();
  const label = (day: number): string => planDayLabel(day, today).split(',')[0]!;
  return (
    <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
      <Text style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>Sounds good</Text>
      {votes.map((v) => (
        <View key={v.recipeId} style={{ gap: space.xs }}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface }}>{v.title}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                {v.voters.length === 1 ? '1 vote' : `${v.voters.length} votes`} · {v.voters.join(', ')}
              </Text>
            </View>
            <Pressable onPress={() => setPlanning(planning === v.recipeId ? null : v.recipeId)} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.primary, fontWeight: '600' }}>Add to a day</Text>
            </Pressable>
            <Pressable onPress={() => void Promise.all(v.wishes.map((w) => family.dropWish(w)))} accessibilityRole="button" accessibilityLabel="Not this time" hitSlop={8}>
              <Icon name="close_rounded" size={20} color={t.onSurfaceVariant} />
            </Pressable>
          </View>
          {planning === v.recipeId && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.row}>
              {Array.from({ length: 7 }, (_, i) => today + i).map((day) => (
                <Chip
                  key={day}
                  label={label(day)}
                  onPress={() => {
                    setPlanning(null);
                    void family.planWishes(v.wishes, day, 'DINNER');
                  }}
                />
              ))}
            </ScrollView>
          )}
        </View>
      ))}
    </View>
  );
}

/** "Sounds good" on a recipe of your own, from the recipe page's add-to pop-up (Todd 2026-11-30; it replaced the
 * button at the bottom of the page): it goes on the family's wishes. Returns what to tell the person. Any family the
 * person is in takes it, whichever side of the Me | family toggle is showing. */
export async function soundsGood(family: FamilyService, recipe: Recipe): Promise<string> {
  if (family.family.value === null) return 'Sounds good shares a recipe with your family. Join or start a family in Groups to use it.';
  try {
    return (await family.wish(recipe)) === null ? "That didn't work. Try again." : 'Added to Sounds good.';
  } catch {
    return "That didn't work. Try again.";
  }
}

/** A recipe on the family's plan that is someone else's: read from the family's snapshot, with Save a copy to My box. */
export function FamilyRecipeScreen({ data, family, recipeId, onBack, onOpenOwn }: { data: DataContainer; family: FamilyService; recipeId: string; onBack: () => void; onOpenOwn: (id: string) => void }) {
  const t = useTheme();
  const units = useStateFlow(data.settings.unitSystem);
  const snapshots = useStateFlow(family.snapshots);
  const s = snapshots.get(recipeId);
  if (s === undefined) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Family recipe" onBack={onBack} />
        <Empty title="This recipe is not available." body="" />
      </View>
    );
  }
  const r = FamilyRecipes.toRecipe(s);
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Family recipe" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={{ color: t.onSurface, fontSize: 24, fontWeight: '700' }}>{r.title}</Text>
        <Text style={[styles.h2, { color: t.onSurface }]}>Ingredients</Text>
        {r.ingredients.map((ing, i) => (
          <Text key={i} style={{ color: t.onSurface, fontSize: 16 }}>
            • {displayFull(IngredientFormatter.display(ing, 1, units))}
          </Text>
        ))}
        <Text style={[styles.h2, { color: t.onSurface }]}>Steps</Text>
        {r.steps.map((x, i) => (
          <Text key={i} style={{ color: t.onSurface, fontSize: 16 }}>
            {i + 1}. {x.text}
          </Text>
        ))}
        <Button
          label="Save a copy to My box"
          onPress={() => {
            const saved = family.saveToMyBox(recipeId);
            if (saved !== null) onOpenOwn(saved.id);
          }}
        />
      </ScrollView>
    </View>
  );
}

/** Todd's change (2026-12-01): "Add to family recipes" for one recipe, from its + menu. Returns what to tell the person. */
export async function addOneToFamily(familyBox: FamilyBox, recipe: Recipe): Promise<string> {
  try {
    const s = await familyBox.add([recipe.id]);
    if (s.added > 0) return 'Added to family recipes.';
    if (s.updated > 0) return "Updated the family's copy.";
    if (s.pending > 0) return "Sent to the family's owner for approval.";
    if (s.duplicates.length > 0) return 'The family box already has this recipe from someone else.';
    return "That didn't work. Try again.";
  } catch (e) {
    return e instanceof Error ? e.message : "That didn't work. Try again.";
  }
}

/** Todd's change (2026-12-01): a recipe in the family's own box. Only this one recipe is fetched (the server checks you
 * are in the family), shown to look at; "Pull into my box" saves your own copy, photo included, an independent recipe.
 * The person who added it, or the family's owner, can remove it from the family box. */
export function FamilyBoxRecipeScreen({ data, familyBox, family, item, myUid, isOwner, onBack, onOpenOwn, onEdit, ai = null }: { data: DataContainer; familyBox: FamilyBox; family?: FamilyService; item: FamilyBoxItem; myUid: string | null; isOwner: boolean; onBack: () => void; onOpenOwn: (id: string) => void; /** Edit it in place (the adder or the owner): opens the editor on this recipe. */ onEdit?: (r: Recipe) => void; /** Simplify, as on your own recipe (null = Advanced features off or signed out). */ ai?: RecipeAi | null }) {
  const t = useTheme();
  // Todd (2026-12-01, "tidy up doesn't seem to work in family/group"): Simplify on a family recipe, the same strengths
  // and the same advanced features use as your own. The owner's simplified steps are saved to the family copy; the
  // person who added it sends them for the owner's approval; anyone else sees them on this screen only.
  const remembered = strengthOf(useStateFlow(data.settings.simplifyStrength));
  const simplifyOff = AdvancedFeatures.parse(useStateFlow(data.settings.advancedOff)).has('simplify');
  const [menu, setMenu] = useState(false);
  const [simplifying, setSimplifying] = useState(false);
  const [simpler, setSimpler] = useState<readonly Step[] | null>(null);
  const [showSimpler, setShowSimpler] = useState(false);
  // Todd (2026-12-01): a family recipe works like your own: Sounds good (a vote) and Add to a day.
  const [flash, setFlash] = useState<string | null>(null);
  const [dayPick, setDayPick] = useState(false);
  const today = LocalDate.now().toEpochDay();
  // The same photo as its tile in the list (FamilyPhotos: already in the cache once the list showed it).
  const photo = useRecipePhoto(FamilyBoxLists.tileRecipe(item));
  const canRemove = isOwner || (myUid !== null && item.entry.by === myUid);
  const remove = (): void =>
    Alert.alert('Remove from family recipes?', "It leaves the family box for everyone. Copies people already pulled into their own boxes stay.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () =>
          familyBox.remove(item).then(onBack, (e: unknown) => Alert.alert("Couldn't remove it", e instanceof Error ? e.message : "That didn't work. Try again.")),
      },
    ]);
  const units = useStateFlow(data.settings.unitSystem);
  const [r, setR] = useState<Recipe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  useEffect(() => {
    let live = true;
    setR(null);
    setError(null);
    familyBox.open(item).then(
      (x) => live && setR(x),
      (e: unknown) => live && setError(e instanceof Error ? e.message : "That didn't work. Try again."),
    );
    return () => {
      live = false;
    };
  }, [familyBox, item]);
  // A recipe with the same name already in your box (pulled before, or your own): said, not stopped.
  // Read once per recipe opened, not on every render.
  const same = useMemo(() => data.recipes.all().some((x) => x.title.trim().toLowerCase() === item.entry.t.trim().toLowerCase()), [data, item]);
  const pull = (): void => {
    if (pulling) return;
    setPulling(true);
    familyBox.pull(item).then(
      (saved) => onOpenOwn(saved.id),
      (e: unknown) => {
        setPulling(false);
        Alert.alert("Couldn't pull it", e instanceof Error ? e.message : "That didn't work. Try again.");
      },
    );
  };
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Family recipe" onBack={onBack} />
      {error !== null ? (
        <Empty title="This recipe is not available." body={error} />
      ) : r === null ? (
        <View style={{ padding: space.xl, alignItems: 'center' }}>
          <ActivityIndicator color={t.primary} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          {photo !== null && <Image source={photo} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: radius.md }} resizeMode="cover" accessibilityIgnoresInvertColors />}
          <Text style={{ color: t.onSurface, fontSize: 24, fontWeight: '700' }}>{r.title}</Text>
          {r.description.trim() !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{r.description}</Text>}
          <Button label={pulling ? 'Pulling…' : 'Pull into my box'} onPress={pull} />
          {family !== undefined && (
            <View style={styles.row}>
              <Button label="Sounds good" kind="outlined" onPress={() => void soundsGood(family, r).then(setFlash)} />
              <Button label="Add to a day" kind="outlined" onPress={() => setDayPick(!dayPick)} />
            </View>
          )}
          {family !== undefined && dayPick && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.row}>
              {Array.from({ length: 7 }, (_, i) => today + i).map((day) => (
                <Chip
                  key={day}
                  label={planDayLabel(day, today).split(',')[0]!}
                  onPress={() => {
                    setDayPick(false);
                    void family.planRecipe(r, day, 'DINNER').then((e) => setFlash(e === null ? 'Join a family to plan with it.' : `On the family's plan for ${planDayLabel(day, today)}.`));
                  }}
                />
              ))}
            </ScrollView>
          )}
          {flash !== null && <Text style={{ color: t.primary, fontWeight: '600' }}>{flash}</Text>}
          {same && <Text style={{ color: t.onSurfaceVariant }}>You already have a recipe called this. Pulling adds another copy.</Text>}
          <Text style={{ color: t.onSurfaceVariant }}>Added by {item.addedByName}.{item.entry.ph ? ' Its photo comes along.' : ''}</Text>
          {canRemove && onEdit !== undefined && (
            <Button label={isOwner ? 'Edit' : 'Edit (the owner approves the change)'} kind="outlined" onPress={() => onEdit(r)} />
          )}
          {canRemove && <Button label="Remove from family recipes" kind="outlined" onPress={remove} />}
          <Text style={[styles.h2, { color: t.onSurface }]}>Ingredients</Text>
          {r.ingredients.map((ing, i) => (
            <Text key={i} style={{ color: t.onSurface, fontSize: 16 }}>
              • {displayFull(IngredientFormatter.display(ing, 1, units))}
            </Text>
          ))}
          <Text style={[styles.h2, { color: t.onSurface }]}>Steps</Text>
          {ai !== null && !simplifyOff && r.steps.length >= 2 && (
            <View style={styles.row}>
              <Button
                label={simplifying ? 'Simplifying…' : showSimpler ? 'Show original steps' : (simpler ?? r.simplifiedSteps) !== null ? 'Show simplified steps' : 'Simplify'}
                kind="outlined"
                onPress={() => {
                  if (simplifying) return;
                  if (showSimpler) return setShowSimpler(false);
                  if ((simpler ?? r.simplifiedSteps) !== null) return setShowSimpler(true);
                  setMenu(true);
                }}
              />
              {!simplifying && <Button label="Strength…" kind="outlined" onPress={() => setMenu(true)} />}
            </View>
          )}
          {ai !== null && (
            <SimplifyMenu
              visible={menu}
              remembered={remembered}
              onShowSaved={(simpler ?? r.simplifiedSteps) !== null ? () => { setMenu(false); setShowSimpler(true); } : null}
              onClose={() => setMenu(false)}
              onPick={(strength, remember) => {
                setMenu(false);
                data.settings.setSimplifyStrength(remember ? strength : '');
                if (simplifying) return;
                setSimplifying(true);
                const pass = passFor(strength);
                (pass === null ? ai.simplify(r) : ai.simplifyFurther(r, r.steps, pass))
                  .then(async (st) => {
                    if (st === null) return setFlash("Couldn't simplify this recipe right now. No AI help was used.");
                    setSimpler(st);
                    setShowSimpler(true);
                    if (!canRemove) return;
                    const saved = await familyBox.update(item, copyRecipe(r, { simplifiedSteps: st })).catch(() => null);
                    setFlash(saved === 'updated' ? 'Simplified steps saved to the family box.' : saved === 'pending' ? "Simplified steps sent to the family's owner for approval." : 'Simplified here, but they couldn\'t be saved to the family box.');
                  })
                  .catch(() => setFlash("Couldn't simplify this recipe right now. No AI help was used."))
                  .finally(() => setSimplifying(false));
              }}
            />
          )}
          {(showSimpler ? (simpler ?? r.simplifiedSteps ?? r.steps) : r.steps).map((x, i) => (
            <Text key={i} style={{ color: t.onSurface, fontSize: 16 }}>
              {i + 1}. {x.text}
            </Text>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  h2: { fontSize: 17, fontWeight: '700', marginTop: space.sm },
  toggle: { flexDirection: 'row', borderWidth: 1, borderRadius: radius.pill, padding: 2, marginHorizontal: space.lg, marginVertical: space.xs },
  segment: { flex: 1, minHeight: 40, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.sm },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm, marginHorizontal: space.lg, marginVertical: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
