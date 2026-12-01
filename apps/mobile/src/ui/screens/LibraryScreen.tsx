// The Recipes tab (Flutter features/library): the recipe box, searched and filtered with the core's RecipeFinder and
// sorted as the settings say. Signed in with groups, a row of boxes switches between My box and each group's shared
// box (the group's copies open on the group recipe page). In a family, a Family chip shows every other member's
// recipes (titles only, from their lists; core family/familyBox.ts); one opens on the family box page to pull it in.
import {
  box as makeBox,
  FamilyBoxLists,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyBoxMember,
  GroupsRepository,
  LIBRARY_SORTS,
  LibrarySorts,
  type LibrarySort,
  MutableStateFlow,
  MY_BOX,
  RecipeFinder,
  RecipeSearchIndex,
  RecipeSearchQueries,
  sortRecipes,
  EASE_LEVELS,
  EaseLevels,
  ProteinGuess,
  RecipeFilters,
  SEARCH_FIELDS,
  searchFieldLabel,
  TIME_BUCKETS,
  TimeBuckets,
  type Box,
  type DataContainer,
  type FilterChipUi,
  type Recipe,
  type RecipeFilter,
  type RecipeSearchQuery,
  type RecipeSearchResult,
} from '@coquina/core';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Animated, Easing, FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { display, Text, TextInput } from '../typography';
import { Chip, Empty, RecipeTile, TabBar } from '../components';
import { Checkbox, PickMenu } from '../faces';
import { useObserved, useStateFlow } from '../hooks';
import { Icon } from '../icons';
import { BRAND, navBarInset, ON_BRAND, space, useTheme } from '../theme';
import { useGroupRecipes } from './GroupsScreens';

const ONLY_MY_BOX = new MutableStateFlow<readonly Box[]>([GroupsRepository.myBoxEntry]);
const NO_FAMILY_ITEMS = new MutableStateFlow<readonly FamilyBoxItem[]>([]);
const NO_FAMILY_MEMBERS = new MutableStateFlow<readonly FamilyBoxMember[]>([]);
/** The Family chip's box id: not a group id and not a recipe box id. */
const FAMILY_BOX_ID = '__family_box__';
const FAMILY_BOX = makeBox(FAMILY_BOX_ID, 'Family', false);
/** Stands in for the hook's fixed call order when there is no Firebase; it is never asked for a group. */
const NO_GROUPS = { recipesNow: () => [], observeRecipes: () => ({ close: () => {} }) } as unknown as GroupsRepository;

const minutes = (r: Recipe): string | null => {
  const m = r.totalMinutes ?? (r.prepMinutes !== null || r.cookMinutes !== null ? (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) : null);
  return m === null || m <= 0 ? null : m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 > 0 ? ` ${m % 60} min` : ''}` : `${m} min`;
};

export function LibraryScreen({
  data,
  onOpen,
  onAdd,
  onAccount,
  onTidyUp,
  groups,
  onOpenGroupRecipe,
  familyBox = null,
  onOpenFamilyBoxRecipe,
}: {
  data: DataContainer;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onAccount: () => void;
  onTidyUp: () => void;
  /** Not shown any more (the name circle went, 2026-12-01). */
  signedInName?: string | null;
  /** Null without Firebase: only My box. */
  groups: GroupsRepository | null;
  onOpenGroupRecipe: (groupId: string, recipeId: string) => void;
  /** Null without Firebase. */
  familyBox?: FamilyBox | null;
  onOpenFamilyBoxRecipe?: (item: FamilyBoxItem) => void;
}) {
  const t = useTheme();
  const own = useObserved<Recipe[] | null>((cb) => data.recipes.observe(cb), null, [data]);
  const groupBoxes = useStateFlow(groups?.boxes ?? ONLY_MY_BOX);
  const familyMembers = useStateFlow(familyBox?.members ?? NO_FAMILY_MEMBERS);
  // The Family chip sits right after My box whenever there is someone else in the family.
  const boxes = useMemo((): readonly Box[] => (familyMembers.length === 0 ? groupBoxes : [groupBoxes[0]!, FAMILY_BOX, ...groupBoxes.slice(1)]), [groupBoxes, familyMembers.length]);
  const [boxId, setBoxId] = useState<string>(MY_BOX);
  const box = boxes.find((b) => b.id === boxId) ?? boxes[0]!;
  const isFamily = box.id === FAMILY_BOX_ID;
  const sharedBoxes = useMemo(() => boxes.filter((b) => b.id !== MY_BOX), [boxes]);
  const onShared = box.id !== MY_BOX;
  // The Me | Group button goes back to the shared box last looked at.
  const [lastShared, setLastShared] = useState<string | null>(null);
  useEffect(() => {
    if (onShared) setLastShared(box.id);
  }, [onShared, box.id]);
  const shared = useGroupRecipes(groups ?? NO_GROUPS, groups !== null && box.isGroup ? box.id : null);
  const familyItems = useStateFlow(isFamily && familyBox !== null ? familyBox.items : NO_FAMILY_ITEMS);
  const familyByKey = useMemo(() => new Map(familyItems.map((x) => [x.key, x])), [familyItems]);
  const familyRecipes = useMemo(() => familyItems.map(FamilyBoxLists.tileRecipe), [familyItems]);
  const recipes = useMemo((): Recipe[] | null => (isFamily ? familyRecipes : box.isGroup ? shared.map((r) => r.recipe) : own), [isFamily, familyRecipes, box.isGroup, shared, own]);
  const sort = useStateFlow(data.settings.librarySort);
  const [query, setQuery] = useState<RecipeSearchQuery>(RecipeSearchQueries.empty);
  const index = useMemo(() => new RecipeSearchIndex(), []);
  const finder = useMemo(() => new RecipeFinder(index), [index]);
  const result = useMemo(() => finder.find(recipes, query), [finder, recipes, query]);
  // The search text of every recipe (each step folded) is not needed to draw the list, and working it out for a big
  // box held the first draw up for half a second. It is made a few recipes at a time once the list is up, so the
  // first letter typed into the search box still answers at once. A search before it is finished makes the rest.
  useEffect(() => {
    if (recipes === null) return;
    let at = 0;
    let timer: ReturnType<typeof setTimeout>;
    const step = (): void => {
      at = index.warmFrom(recipes, at, WARM_PER_STEP);
      if (at < recipes.length) timer = setTimeout(step, WARM_GAP_MS);
    };
    timer = setTimeout(step, WARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, [index, recipes]);
  const shown = useMemo(() => sortRecipes(result.visible, sort), [result.visible, sort]);

  const [width, setWidth] = useState(0);
  const cardWidth = (width - space.lg * 2 - GRID_GAP) / 2;
  const groupId = box.isGroup ? box.id : null;
  const open = useCallback(
    (id: string) => {
      if (isFamily) {
        const item = familyByKey.get(id);
        // One of your own (the family box is yours): your own recipe page, not a copy.
        if (item !== undefined && data.recipes.get(item.entry.i) !== null) onOpen(item.entry.i);
        else if (item !== undefined) onOpenFamilyBoxRecipe?.(item);
      } else if (groupId !== null) onOpenGroupRecipe(groupId, id);
      else onOpen(id);
    },
    [isFamily, familyByKey, onOpenFamilyBoxRecipe, groupId, onOpenGroupRecipe, onOpen, data],
  );
  const renderItem = useCallback(
    ({ item }: { item: Recipe }) => <RecipeCard recipe={item} width={cardWidth} onOpen={open} byline={isFamily ? familyByKey.get(item.id)?.ownerName : undefined} />,
    [cardWidth, open, isFamily, familyByKey],
  );
  const [sortMenu, setSortMenu] = useState(false);

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Recipes"
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginRight: space.sm }}>
            <Pressable onPress={onAccount} accessibilityRole="button" accessibilityLabel="Settings" hitSlop={8} style={styles.barIcon}>
              <Icon name="settings_outlined" size={28} color={ON_BRAND} />
            </Pressable>
            {/* Todd (2026-12-01): the name circle went (it only opened Settings, like the gear); in its place one
                button switches between your own recipes (Me) and the shared ones (Group: the family box and each
                group's box, picked with the chips below). */}
            {sharedBoxes.length > 0 && (
              <Pressable
                onPress={() => setBoxId(onShared ? MY_BOX : (lastShared !== null && sharedBoxes.some((b) => b.id === lastShared) ? lastShared : sharedBoxes[0]!.id))}
                accessibilityRole="button"
                accessibilityLabel={onShared ? 'Showing group recipes. Tap to show your own.' : 'Showing your recipes. Tap to show group recipes.'}
                hitSlop={8}
                style={[styles.mePill, { backgroundColor: 'rgba(0,0,0,0.18)' }]}
              >
                <Icon name={onShared ? 'groups_rounded' : 'person_rounded'} size={22} color={ON_BRAND} />
                <Text style={{ color: ON_BRAND, fontWeight: '800', fontSize: 16 }}>{onShared ? 'Group' : 'Me'}</Text>
              </Pressable>
            )}
          </View>
        }
      />
      {onShared && sharedBoxes.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
          {sharedBoxes.map((b) => (
            <Chip key={b.id} label={b.name} selected={b.id === box.id} onPress={() => setBoxId(b.id)} />
          ))}
        </ScrollView>
      )}
      <SearchControls result={result} query={query} setQuery={setQuery} shownCount={shown.length} />
      <View style={styles.sortRow}>
        <Text style={{ color: t.onSurfaceVariant, flex: 1 }}>
          {shown.length} {shown.length === 1 ? 'recipe' : 'recipes'}
        </Text>
        {/* Todd's ask (2026-11-30): a real button for the sort, which opens the choices instead of cycling them. */}
        <Pressable onPress={() => setSortMenu(true)} accessibilityRole="button" accessibilityLabel={`Sort: ${LibrarySorts.label(sort)}. Tap to change.`} hitSlop={8} style={styles.sortButton}>
          <Icon name="swap_vert_rounded" size={18} color={t.primary} />
          <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>
            {SORT_SHORT[sort]}
          </Text>
        </Pressable>
        <Pressable onPress={onTidyUp} accessibilityRole="button" hitSlop={8}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Icon name="auto_fix_high_rounded" size={18} color={t.primary} />
            <Text style={{ color: t.primary, fontWeight: '700' }}>Tidy up</Text>
          </View>
        </Pressable>
      </View>
      {isFamily && <FamilyBoxNote members={familyMembers} />}
      {recipes !== null && recipes.length === 0 ? (
        isFamily ? (
          <Empty title="Nothing in the family box yet" body="Each person's recipes show up here once Coquina has been opened on their phone with cloud backup on." />
        ) : box.isGroup ? (
          <Empty title={`Nothing in ${box.name} yet`} body="No recipes shared yet. Open the group in Groups and tap Share recipes to add some of yours." />
        ) : (
          <Empty title="Your recipe box is empty" body="Recipes you add or import show up here." />
        )
      ) : (
        <FlatList
          data={shown as Recipe[]}
          keyExtractor={(r) => r.id}
          numColumns={2}
          columnWrapperStyle={{ gap: GRID_GAP, paddingHorizontal: space.lg }}
          contentContainerStyle={{ paddingBottom: 96, gap: space.lg }}
          // Hidden under another screen it lays out at width 0: keep the last real width, or every card re-renders.
          onLayout={(e) => {
            const w = e.nativeEvent.layout.width;
            if (w > 0) setWidth(w);
          }}
          renderItem={renderItem}
          initialNumToRender={8}
          maxToRenderPerBatch={6}
          windowSize={7}
          removeClippedSubviews
        />
      )}
      <Pressable onPress={onAdd} accessibilityRole="button" accessibilityLabel="Add a recipe" style={[styles.fab, { backgroundColor: t.primary }]}>
        <Icon name="add_rounded" size={34} color={t.onPrimary} />
      </Pressable>
      <PickMenu
        visible={sortMenu}
        title="Sort by"
        options={LIBRARY_SORTS.map((s) => ({ value: s, label: LibrarySorts.label(s) }))}
        selected={sort}
        onPick={(s) => data.settings.setLibrarySort(s)}
        onClose={() => setSortMenu(false)}
      />
    </View>
  );
}

/** The sort button's own words; the menu uses LibrarySorts.label in full. */
const SORT_SHORT: Record<LibrarySort, string> = { recent: 'Recent', alphabetical: 'A–Z', stars: 'Rating', cookTime: 'Cook time' };

const GRID_GAP = space.lg;
/** Warming the search index: a short wait for the first draw, then a few recipes between frames. */
const WARM_AFTER_MS = 400;
const WARM_PER_STEP = 12;
const WARM_GAP_MS = 24;
const MAX_INGREDIENT_CHIPS = 40;

/** Todd's ask (2026-11-30, second pass): the Filters button and the Favorites heart sit either side of the search box,
 * and the "Ingredients" / "Meal name" ticks stay out of the way until someone taps into search. They slide down under
 * the box then, and stay while the box has text. The hint says which field a lone tick limits the search to. Every
 * other filter is in the Filters sheet; the sort is the button on the count line below. */
function SearchControls({ result, query, setQuery, shownCount }: { result: RecipeSearchResult; query: RecipeSearchQuery; setQuery: (q: RecipeSearchQuery) => void; shownCount: number }) {
  const t = useTheme();
  const [sheet, setSheet] = useState(false);
  const [focused, setFocused] = useState(false);
  // Guessing every recipe's protein reads all their ingredients: only while the Filters sheet is open, not again for
  // every recipe saved or synced while the list is merely on screen (or kept alive under another screen).
  const proteins = useMemo(() => {
    if (!sheet) return [];
    const present = new Set((result.all ?? []).map((r) => ProteinGuess.of(r)));
    return ProteinGuess.names.filter((n) => present.has(n));
  }, [sheet, result.all]);
  const favorites = RecipeSearchQueries.has(query, RecipeFilters.favorites);
  const count = RecipeSearchQueries.filterCount(query);
  const hint = query.fields.length === 1 ? (query.fields[0] === 'INGREDIENTS' ? 'Search by ingredient' : 'Search by meal name') : 'Search recipes';

  const showTicks = focused || query.text !== '';
  const [reveal] = useState(() => new Animated.Value(showTicks ? 1 : 0));
  useEffect(() => {
    // Height can't use the native driver; at 180 ms over one short row it stays smooth and the list glides, not jumps.
    Animated.timing(reveal, { toValue: showTicks ? 1 : 0, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
  }, [showTicks, reveal]);

  return (
    <>
      <View style={styles.searchRow}>
        <Pressable
          onPress={() => setSheet(true)}
          accessibilityRole="button"
          accessibilityLabel={count === 0 ? 'Filters' : `Filters, ${count} on`}
          style={[styles.squareButton, { borderColor: count > 0 ? t.primary : t.outline, backgroundColor: count > 0 ? t.primaryContainer : 'transparent' }]}
        >
          <Icon name="tune_rounded" size={24} color={count > 0 ? t.onPrimaryContainer : t.onSurfaceVariant} />
          {count > 0 && (
            <View style={[styles.badge, { backgroundColor: t.primary }]}>
              <Text style={{ color: t.onPrimary, fontSize: 11, fontWeight: '800' }}>{count}</Text>
            </View>
          )}
        </Pressable>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <View style={styles.searchIcon} pointerEvents="none">
            <Icon name="search_rounded" size={22} color={t.onSurfaceVariant} />
          </View>
          <TextInput
            value={query.text}
            onChangeText={(text) => setQuery({ ...query, text })}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={hint}
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel={hint}
            style={[styles.search, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
            returnKeyType="search"
          />
        </View>
        <Pressable
          onPress={() => setQuery(RecipeSearchQueries.toggle(query, RecipeFilters.favorites))}
          accessibilityRole="button"
          accessibilityLabel={favorites ? 'Showing favorites only. Tap to show all.' : 'Show favorites only'}
          accessibilityState={{ selected: favorites }}
          hitSlop={6}
          style={styles.heartButton}
        >
          <Icon name={favorites ? 'favorite_rounded' : 'favorite_border_rounded'} size={28} color={favorites ? BRAND : t.onSurfaceVariant} />
        </Pressable>
      </View>
      <Animated.View
        style={{ height: reveal.interpolate({ inputRange: [0, 1], outputRange: [0, TICKS_HEIGHT] }), opacity: reveal, overflow: 'hidden' }}
        pointerEvents={showTicks ? 'auto' : 'none'}
        accessibilityElementsHidden={!showTicks}
        importantForAccessibility={showTicks ? 'auto' : 'no-hide-descendants'}
      >
        <View style={styles.ticks}>
          {SEARCH_FIELDS.map((f) => {
            const on = query.fields.includes(f);
            return (
              <Pressable key={f} onPress={() => setQuery(RecipeSearchQueries.toggleField(query, f))} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.tick}>
                <Checkbox checked={on} />
                <Text style={{ color: t.onSurface, fontSize: 16 }} numberOfLines={1}>
                  {searchFieldLabel(f)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Animated.View>
      <FiltersSheet visible={sheet} result={result} query={query} setQuery={setQuery} shownCount={shownCount} proteins={proteins} onClose={() => setSheet(false)} />
    </>
  );
}

const TICKS_HEIGHT = 48;

/** Flutter's filters_panel.dart, in Todd's order (2026-11-30): Course, Ease, Time, Protein, Lifestyle, Ingredient
 * (with its own search) and Tags, the last two folded shut until tapped. "Clear all" keeps only Favorites (the heart
 * on the main row), and the button says how many recipes match. Ease and Time hold one choice each (tap again to take
 * it off); Protein can be several at once, meaning any of them. */
function FiltersSheet({ visible, result, query, setQuery, shownCount, proteins, onClose }: { visible: boolean; result: RecipeSearchResult; query: RecipeSearchQuery; setQuery: (q: RecipeSearchQuery) => void; shownCount: number; proteins: readonly string[]; onClose: () => void }) {
  const t = useTheme();
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({ Ingredient: false, Tags: false });
  const isOpen = (title: string): boolean => open[title] ?? true;
  const toggle = (f: RecipeFilter): void => setQuery(RecipeSearchQueries.toggle(query, f));
  const clearAll = (): void => setQuery({ ...query, filters: query.filters.filter((f) => f.kind === 'Favorites') });
  const one = (f: RecipeFilter): FilterChipUi => ({ filter: f, label: '', selected: RecipeSearchQueries.has(query, f) });
  const easeChips: FilterChipUi[] = [...EASE_LEVELS].reverse().map((l) => ({ ...one(RecipeFilters.ease(l)), label: EaseLevels.label(l) }));
  const timeChips: FilterChipUi[] = TIME_BUCKETS.map((b) => ({ ...one(RecipeFilters.time(b)), label: `${TimeBuckets.label(b)} (${TimeBuckets.note(b).toLowerCase()})` }));
  const pickOne = (c: FilterChipUi): void => setQuery(RecipeSearchQueries.setOne(query, c.filter.kind, c.selected ? null : c.filter));
  const pickedProteins = query.filters.flatMap((f) => (f.kind === 'Protein' ? [f.name] : []));
  const proteinChips: FilterChipUi[] = [...proteins, ...pickedProteins.filter((n) => !proteins.includes(n))].map((n) => ({
    filter: RecipeFilters.protein(n),
    label: n,
    selected: pickedProteins.includes(n),
  }));
  const needle = find.trim().toLowerCase();
  const ingredients = result.ingredientChips.filter((c) => c.selected || needle === '' || c.label.toLowerCase().includes(needle));
  const shownIngredients = [...ingredients.filter((c) => c.selected), ...ingredients.filter((c) => !c.selected)].slice(0, MAX_INGREDIENT_CHIPS);
  const tags = result.chips.filter((c) => c.filter.kind !== 'Favorites');
  /** A section's heading folds it open or shut; shut, it still says how many of its choices are on. */
  const heading = (title: string, on: number) => {
    const shown = isOpen(title);
    return (
      <Pressable
        onPress={() => setOpen({ ...open, [title]: !shown })}
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }}
        accessibilityLabel={`${title}${on > 0 ? `, ${on} on` : ''}`}
        style={styles.sectionHead}
      >
        <Text style={[display.section, { color: t.onSurface, flex: 1 }]}>
          {title.toUpperCase()}
          {on > 0 ? ` · ${on}` : ''}
        </Text>
        <Icon name={shown ? 'expand_less_rounded' : 'expand_more_rounded'} size={26} color={t.onSurfaceVariant} />
      </Pressable>
    );
  };
  const section = (title: string, chips: readonly FilterChipUi[], empty?: string, onPick: (c: FilterChipUi) => void = (c) => toggle(c.filter)) => (
    <View style={{ gap: space.sm, marginTop: space.lg }}>
      {heading(title, chips.filter((c) => c.selected).length)}
      {!isOpen(title) ? null : chips.length === 0 && empty !== undefined ? (
        <Text style={{ color: t.onSurfaceVariant }}>{empty}</Text>
      ) : (
        <View style={styles.wrap}>
          {chips.map((c) => (
            <Chip key={`${c.filter.kind}:${c.label}`} label={c.label} selected={c.selected} onPress={() => onPick(c)} />
          ))}
        </View>
      )}
    </View>
  );
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>
        <View style={styles.sheetHead}>
          <Text style={[display.sheetTitle, { color: t.onSurface, flex: 1 }]}>FILTERS</Text>
          <Pressable onPress={clearAll} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary, fontWeight: '700', fontSize: 16 }}>Clear all</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
          {section('Course', result.courseChips)}
          {section('Ease', easeChips, undefined, pickOne)}
          {section('Time', timeChips, undefined, pickOne)}
          {section('Protein', proteinChips, 'No recipes in your box yet')}
          {section('Lifestyle', result.dietChips)}
          <View style={{ gap: space.sm, marginTop: space.lg }}>
            {heading('Ingredient', result.ingredientChips.filter((c) => c.selected).length)}
            {!isOpen('Ingredient') ? null : result.ingredientChips.length === 0 ? (
              <Text style={{ color: t.onSurfaceVariant }}>No ingredients in your recipes yet</Text>
            ) : (
              <>
                <TextInput value={find} onChangeText={setFind} placeholder="Find an ingredient" placeholderTextColor={t.onSurfaceVariant} accessibilityLabel="Find an ingredient" style={[styles.find, { backgroundColor: t.surfaceContainer, color: t.onSurface }]} />
                {shownIngredients.length === 0 ? (
                  <Text style={{ color: t.onSurfaceVariant }}>None of your recipes use that</Text>
                ) : (
                  <View style={styles.wrap}>
                    {shownIngredients.map((c) => (
                      <Chip key={c.label} label={c.label} selected={c.selected} onPress={() => toggle(c.filter)} />
                    ))}
                  </View>
                )}
              </>
            )}
          </View>
          {section('Tags', tags)}
        </ScrollView>
        <View style={{ padding: space.lg }}>
          <Pressable onPress={onClose} accessibilityRole="button" style={[styles.showButton, { backgroundColor: t.primary }]}>
            <Text style={{ color: t.onPrimary, fontWeight: '800', fontSize: 17 }}>{shownCount === 0 ? 'No recipes match' : `Show ${shownCount} ${shownCount === 1 ? 'recipe' : 'recipes'}`}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** Flutter's library card (lib/features/library): the photo (or letter tile) square with 14 pt corners, the stars on
 * a white pill over its bottom-left corner, then the title in extra-bold and "55 min · Serves 4" under a clock. */
/** Under the Family chip: whose recipes are in the box, and who keeps theirs on their phone (no list from them). */
function FamilyBoxNote({ members }: { members: readonly FamilyBoxMember[] }) {
  const t = useTheme();
  const listed = members.filter((m) => m.count !== null);
  const away = members.filter((m) => m.count === null);
  const parts: string[] = [];
  if (listed.length > 0) parts.push(`From ${listed.map((m) => `${m.name} (${m.count})`).join(', ')}.`);
  if (away.length > 0) parts.push(`${away.map((m) => m.name).join(', ')}: recipes not shared yet (they need cloud backup on).`);
  parts.push('Tap a recipe to look, then pull a copy into your box.');
  return <Text style={{ color: t.onSurfaceVariant, paddingHorizontal: space.lg, paddingBottom: space.sm }}>{parts.join(' ')}</Text>;
}

const RecipeCard = memo(function RecipeCard({ recipe, width, onOpen, byline }: { recipe: Recipe; width: number; onOpen: (id: string) => void; byline?: string | undefined }) {
  const onPress = (): void => onOpen(recipe.id);
  const t = useTheme();
  const time = minutes(recipe);
  const meta = [time, recipe.servings !== null && recipe.servings > 0 ? `Serves ${recipe.servings}` : null].filter((x) => x !== null).join(' · ');
  if (width <= 0) return <View style={{ flex: 1 }} />;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={recipe.title} style={({ pressed }) => ({ width, opacity: pressed ? 0.85 : 1 })}>
      <View>
        <RecipeTile recipe={recipe} size={width} />
        {recipe.favorite && (
          <View style={[styles.heart, { backgroundColor: 'rgba(255,255,255,0.92)' }]}>
            <Icon name="favorite_rounded" size={18} color={BRAND} />
          </View>
        )}
        {recipe.rating !== null && recipe.rating > 0 && (
          <View style={[styles.stars, { backgroundColor: 'rgba(255,255,255,0.92)' }]} accessibilityLabel={`${recipe.rating} stars`}>
            {Array.from({ length: recipe.rating }, (_, i) => (
              <Icon key={i} name="star_rounded" size={17} color={BRAND} />
            ))}
          </View>
        )}
      </View>
      <Text style={[styles.title, { color: t.onSurface }]} numberOfLines={2}>
        {recipe.title}
      </Text>
      {byline !== undefined && (
        <Text style={{ color: t.primary, fontSize: 14, fontWeight: '700' }} numberOfLines={1}>
          {byline}
        </Text>
      )}
      {meta !== '' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {time !== null && <Icon name="schedule_rounded" size={16} color={t.onSurfaceVariant} />}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }} numberOfLines={1}>
            {meta}
          </Text>
        </View>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  fab: { position: 'absolute', right: space.lg, bottom: space.lg, width: 64, height: 64, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 4 },
  mePill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 14, borderRadius: 20 },
  barIcon: { padding: 4 },
  searchRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm, gap: space.sm },
  searchIcon: { position: 'absolute', left: space.md + 2, top: 0, bottom: 0, justifyContent: 'center', zIndex: 1 },
  search: { borderRadius: 999, paddingLeft: 44, paddingRight: space.md, height: 46, paddingVertical: 0, fontSize: 17 },
  heart: { position: 'absolute', top: 10, right: 10, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  stars: { position: 'absolute', left: 10, bottom: 10, flexDirection: 'row', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  chips: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  ticks: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', height: TICKS_HEIGHT, paddingHorizontal: space.lg, gap: space.xl },
  tick: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, flexShrink: 1 },
  squareButton: { width: 46, height: 46, borderWidth: 1.5, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -6, right: -6, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  heartButton: { width: 40, height: 46, alignItems: 'center', justifyContent: 'center' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: space.lg, paddingBottom: navBarInset },
  sheetHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg },
  find: { borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 10, fontSize: 16 },
  showButton: { borderRadius: 999, height: 52, alignItems: 'center', justifyContent: 'center' },
  sortRow: { paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center', gap: space.lg },
  sortButton: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  rowText: { flex: 1, gap: 2 },
  title: { fontSize: 18, fontWeight: '800', lineHeight: 23, marginTop: space.sm },
});
