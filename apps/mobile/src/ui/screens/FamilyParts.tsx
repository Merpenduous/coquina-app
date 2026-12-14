// The family bits on other screens (Flutter features/family/family_screen.dart FamilySwitcher, FamilyWishesStrip,
// SoundsGoodButton, the family recipe page): the Me | family toggle on Plan and List (Todd's 1.0.43 change), the
// "Sounds good" wishes to put on a day, "Sounds good" on a recipe of your own, and a family recipe you don't have.
import {
  copyRecipe,
  displayFull,
  FamilyBoxLists,
  FamilyException,
  familyRecipeGone,
  MealPrefetch,
  FamilyRecipes,
  IngredientFormatter,
  LocalDate,
  MealWishes,
  MutableStateFlow,
  NO_MARKS,
  SharedMarkKeys,
  type SharedMarks,
  wishVotes,
  type DataContainer,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type GroupsRepository,
  type MealWish,
  type PendingFamilyRecipe,
  type Recipe,
  type TidyRecord,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { BackBar, Button, Chip, Empty, FamilyPhotoBox } from '../components';
import { useStateFlow } from '../hooks';
import { copyRecipeTo, useCopyOptions } from './CopyTo';
import { radius, space, useTheme } from '../theme';
import { planDayLabel } from './AddToDay';
import { FamilyPendingSheet } from './LibraryScreen';
import type { MenuItem } from './RecipeActions';
import type { OthersMarks, SharedRecipeHost } from './RecipeScreen';
import { othersBoxMarks, publishBoxMarks } from '../../services/boxMarksRemote';
import { showBox } from '../boxChoice';
import { addNetworkStateListener, getNetworkStateAsync, NetworkStateType } from 'expo-network';

import { Icon } from '../icons';

/** Me | family on the List tab: one tap moves between your own list and the family's (several families: pick which).
 * The phone holds one plan and list at a time, so this is the place switcher's choice (PlaceSwitcher.tsx, Todd
 * 2026-12-02: Recipes, Plan and Pantry show the same place): Me shows your own plan and list while you stay in the
 * family; picking another family makes it the account's current one (as Settings > Family does). */
export function FamilyToggle({ family, data }: { family: FamilyService; data: DataContainer }) {
  const t = useTheme();
  const choices = useStateFlow(family.choices);
  const current = useStateFlow(family.family);
  const routed = useStateFlow(family.routed);
  const [busy, setBusy] = useState(false);
  if (choices.length === 0) return null;
  const shown = current !== null ? (choices.find((c) => c.id === current.id) ?? { id: current.id, name: current.name }) : (choices.find((c) => c.id === family.lastFamilyId) ?? choices[0]!);
  const pick = async (id: string | null): Promise<void> => {
    if (busy) return;
    if (id === null) return showBox('', data.settings);
    setBusy(true);
    try {
      if (id !== (current?.id ?? null)) await family.switchTo(id);
      showBox('family', data.settings);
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
      {segment('Me', routed === null, () => void pick(null))}
      {segment(choices.length > 1 ? `${shown.name} ▾` : shown.name, routed !== null, onFamily)}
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

/** What a family box recipe page shows: the recipe, its Tidy up flags, whether only the tile is known yet (loading), and
 * a revision that goes up when a newer copy replaces the one shown. */
interface BoxShown {
  readonly key: string;
  readonly recipe: Recipe;
  readonly tidy: TidyRecord | null;
  readonly loading: boolean;
  readonly revision: number;
}

/** Faster recipe pages (Todd, 2026-12-02: "it's taking a long time to load stuff"): what the page shows the moment it
 * opens, from this phone alone. The copy kept from the last open (FamilyRecipeCache), else the tile itself (its title,
 * time, servings and photo; the ingredient names the tile carries for search are not the recipe's lines, so none show). */
function shownAtOnce(familyBox: FamilyBox, item: FamilyBoxItem): BoxShown {
  const kept = familyBox.cachedRecipe(item);
  if (kept !== null) return { key: item.key, recipe: kept.recipe, tidy: kept.tidy, loading: false, revision: 0 };
  return { key: item.key, recipe: copyRecipe(FamilyBoxLists.tileRecipe(item), { ingredients: [] }), tidy: null, loading: true, revision: 0 };
}

/** The same recipe, flags and all (a fresh copy that changed nothing keeps the page as it is). */
const sameShown = (a: BoxShown, recipe: Recipe, tidy: TidyRecord | null): boolean =>
  !a.loading && JSON.stringify(a.recipe) === JSON.stringify(recipe) && JSON.stringify(a.tidy) === JSON.stringify(tidy);

/** Todd's change (2026-12-01): a recipe in the family's own box. Only this one recipe is fetched (the server checks you
 * are in the family), then shown on the same recipe page as your own (RecipeScreen with a FamilyRecipeHost).
 * Faster recipe pages (2026-12-02): the page no longer waits on a spinner for that call. It shows at once what the phone
 * has (the copy kept from the last open, else the tile with its photo), and the call, one per open as before, fills in
 * the rest or brings a kept copy up to date. Offline, a kept copy stays on show. */
export function FamilyBoxRecipeScreen({ data, groups, familyBox, family, item, myUid, isOwner, onBack, onOpenOwn, onEdit, page, sharedMarks, groupName = null, homeBox = null }: {
  /** On a friend group's recipe: the family's own box (Copy to's Family box). */
  homeBox?: FamilyBox | null;
  data: DataContainer;
  /** Copy to… lists your groups too. */
  groups: GroupsRepository | null;
  familyBox: FamilyBox;
  /** A friend group's box (2026-12-01): its name, for the words on the page. Null = the family box. */
  groupName?: string | null;
  /** Your own stars, face, heart and notes on it. */
  sharedMarks: SharedMarks;
  family?: FamilyService;
  item: FamilyBoxItem;
  myUid: string | null;
  isOwner: boolean;
  onBack: () => void;
  onOpenOwn: (id: string) => void;
  /** Edit it in place (the adder or the owner): opens the editor on this recipe. */
  onEdit?: (r: Recipe) => void;
  /** Todd (2026-12-01): "Family recipe needs to be identical to the me box version": the recipe page itself
   * (RecipeScreen with this host), not a page of its own. */
  page: (host: SharedRecipeHost) => ReactNode;
}) {
  const t = useTheme();
  const boxName = groupName === null ? 'the family box' : groupName;
  const removeFrom = groupName === null ? 'family recipes' : groupName;
  const canChange = isOwner || (myUid !== null && item.entry.by === myUid);
  // The recipe and its Tidy up flags (2026-12-02: a copy to another box or a plan snapshot carries them).
  const [got, setGot] = useState<BoxShown>(() => shownAtOnce(familyBox, item));
  const gotNow = useRef(got);
  gotNow.current = got;
  const [error, setError] = useState<string | null>(null);
  // Bug hunt p4 (2026-12-03): offline (or the server out of reach) with nothing but the tile. The page stays, with its
  // title, photo and time, says why, and asks again on Try again or once the phone is back online. attempt asks again.
  const [unreached, setUnreached] = useState<'offline' | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [approvals, setApprovals] = useState(false);
  const pending = useStateFlow(familyBox.pending ?? NO_PENDING_LIST);
  const allMarks = useStateFlow(sharedMarks.marks);
  const copyOptions = useCopyOptions(groupName === null ? 'family' : { friends: familyBox.familyId ?? '' }, groupName === null ? familyBox : homeBox, groups);
  // Todd (2026-12-01): everyone else's stars, faces and hearts at the bottom of the recipe.
  const fidNow = familyBox.familyId ?? '';
  const [others, setOthers] = useState<readonly OthersMarks[] | null>(null);
  useEffect(() => {
    let live = true;
    setOthers(null);
    if (fidNow !== '') void othersBoxMarks('family', fidNow, item.key).then((o) => live && setOthers(o));
    return () => {
      live = false;
    };
  }, [fidNow, item.key]);
  useEffect(() => {
    let live = true;
    // Another recipe in the same page (it is not keyed): start over from what the phone has for that one.
    if (gotNow.current.key !== item.key) setGot(shownAtOnce(familyBox, item));
    setError(null);
    setUnreached(null);
    // Get today's meals ready (2026-12-03, plan/mealPrefetch.ts): a copy fetched moments ago (ahead of the meal, or by
    // an open) is shown as it is, without asking the server again.
    if (MealPrefetch.freshForOpen(familyBox.keptAt(item), Date.now()) && familyBox.cachedRecipe(item) !== null) return;
    familyBox.openWithTidy(item).then(
      (x) => {
        if (!live) return;
        setGot((g) => (g.key === item.key && sameShown(g, x.recipe, x.tidy) ? g : { key: item.key, recipe: x.recipe, tidy: x.tidy, loading: false, revision: g.revision + 1 }));
      },
      (e: unknown) => {
        if (!live) return;
        const gone = familyRecipeGone(e);
        if (gone) familyBox.forget(item);
        // Gone from the box (the server says so): not available. Offline with a copy kept from before: that copy stays
        // on show. Nothing but the tile: the tile stays, with why and Try again (bug hunt p4).
        if (gone) setError(e instanceof Error ? e.message : "That didn't work. Try again.");
        else if (gotNow.current.loading) void phoneOffline().then((off) => live && setUnreached(off ? 'offline' : 'failed'));
      },
    );
    return () => {
      live = false;
    };
  }, [familyBox, item, attempt]);
  // Back online: ask again by itself (offline only: a server out of reach waits for Try again, so nothing loops).
  useEffect(() => {
    if (unreached !== 'offline') return;
    const sub = addNetworkStateListener((n) => {
      if (n.isConnected === true && n.isInternetReachable !== false) setAttempt((a) => a + 1);
    });
    return () => sub.remove();
  }, [unreached]);
  const r = got.recipe;
  const tidy = got.tidy;
  // Changes saved from this page (Simplify, an ingredient switch) build on each other: every save sends the whole
  // recipe, and one built from the copy fetched when the page opened undid the save before it for everyone.
  const edits = useRef<{ from: typeof r; recipe: typeof r } | null>(null);
  const editedCopy = (patch: Parameters<typeof copyRecipe>[1]): typeof r => {
    const base = edits.current !== null && edits.current.from === r ? edits.current.recipe : r;
    const next = copyRecipe(base, patch);
    edits.current = { from: r, recipe: next };
    return next;
  };
  // The family box photo, the same one its tile shows (FamilyPhotos), unless the recipe has a web photo of its own. One
  // object per copy shown, so the page takes up a newer copy only when there is one (RecipeScreen, host.revision).
  const shown = useMemo(() => {
    const tile = FamilyBoxLists.tileRecipe(item);
    return copyRecipe(r, { photoRef: tile.photoRef, photo: r.photo !== null && /^https?:\/\//.test(r.photo) ? r.photo : null });
  }, [r, item]);
  if (error !== null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Family recipe" onBack={onBack} />
        <Empty title="This recipe is not available." body={error} />
      </View>
    );
  }
  const remove = (): void =>
    Alert.alert(`Remove from ${removeFrom}?`, `It leaves ${boxName} for everyone. Copies people already made in their own boxes stay.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => familyBox.remove(item).then(onBack, (e: unknown) => Alert.alert("Couldn't remove it", e instanceof Error ? e.message : "That didn't work. Try again.")),
      },
    ]);
  // Todd (2026-12-01): "add remove and owner approval to the plus sign".
  const menu: MenuItem[] = [];
  if (canChange) menu.push({ icon: 'delete_outline_rounded', label: `Remove from ${removeFrom}`, run: remove });
  if (isOwner) menu.push({ icon: 'check_circle_rounded', label: pending.length === 0 ? 'Waiting for approval (none)' : `Waiting for approval (${pending.length})`, run: () => setApprovals(true) });
  const markKey = SharedMarkKeys.family(familyBox.familyId ?? '', item.key);
  const host: SharedRecipeHost = {
    recipe: shown,
    loading: got.loading,
    revision: got.revision,
    loadFailed:
      unreached === null || !got.loading
        ? null
        : { ...(unreached === 'offline' ? UNREACHED_WORDS.offline : UNREACHED_WORDS.failed), retry: () => setAttempt((a) => a + 1) },
    reopen: { item, box: familyBox },
    byline: `In ${boxName}, added by ${item.addedByName}.`,
    ratingNote: null,
    marks: allMarks.get(markKey) ?? NO_MARKS,
    setMarks: (patch) => {
      const next = { ...(allMarks.get(markKey) ?? NO_MARKS), ...patch };
      void sharedMarks.set(markKey, patch).catch(() => {});
      if ('rating' in patch || 'easeRating' in patch || 'favorite' in patch) publishBoxMarks('family', fidNow, item.key, next);
    },
    others,
    canChange,
    canRemove: canChange,
    removeLabel: `Remove from ${removeFrom}`,
    saveSimplified: (st) =>
      familyBox.update(item, editedCopy({ simplifiedSteps: st })).then(
        (o) => (o === 'updated' ? `Simplified steps saved to ${boxName}.` : "Simplified steps sent to the family's owner for approval."),
        () => `Simplified here, but they couldn't be saved to ${boxName}.`,
      ),
    saveIngredients: (ingredients) =>
      familyBox.update(item, editedCopy({ ingredients })).then(
        (o) => (o === 'updated' ? null : "Sent to the family's owner for approval."),
        () => `Switched here, but it couldn't be saved to ${boxName}.`,
      ),
    plan: (recipe, day, slot) => (family !== undefined ? family.planRecipe(recipe, day, slot, tidy) : null),
    edit: () => onEdit?.(r),
    remove,
    menu,
    // Todd (2026-12-01): "Pull into my box" became Copy to… (My box, your groups); a My box copy brings the photo.
    // Todd (2026-12-02): as it stands, with its Tidy up flags; a My box copy keeps your own marks on it (as a group's).
    copyTo: { options: copyOptions, run: (key) => copyRecipeTo(key, { data, familyBox: groupName === null ? familyBox : homeBox, groups, recipe: r, own: false, tidy, from: familyBox.familyId === null ? undefined : { familyId: familyBox.familyId, id: item.key }, toMine: () => familyBox.pull(item, allMarks.get(markKey) ?? null), onOpenOwn }) },
    overlay: isOwner ? <FamilyPendingSheet visible={approvals} familyBox={familyBox} pending={pending} onClose={() => setApprovals(false)} /> : null,
  };
  // Its photos are this box's, whichever box the Recipes tab showed last (a Friend Group recipe opened from the Plan tab
  // or by mealtime open showed a letter tile while the family box was on show).
  return <FamilyPhotoBox.Provider value={familyBox.familyId}>{page(host)}</FamilyPhotoBox.Provider>;
}

const NO_PENDING_LIST = new MutableStateFlow<readonly PendingFamilyRecipe[]>([]);

/** What a box recipe's page says when only its tile could be shown (bug hunt p4: "This recipe is not available" read as
 * if it were gone). "Not available" stays for a recipe the server says is gone. */
export const UNREACHED_WORDS = {
  offline: { title: "You're offline.", body: "This recipe hasn't been saved to this phone yet. It opens once you're back online." },
  failed: { title: "Couldn't load the rest of this recipe.", body: "Can't reach Coquina right now. Check the connection and try again." },
} as const;

/** The phone has no network at all (expo-network, in every build); anything else (or no answer) is not offline. */
async function phoneOffline(): Promise<boolean> {
  try {
    const n = await getNetworkStateAsync();
    return n.isConnected === false || n.isInternetReachable === false || n.type === NetworkStateType.NONE;
  } catch {
    return false;
  }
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
