// The Recipes tab (Flutter features/library): the recipe box, searched and filtered with the core's RecipeFinder and
// sorted as the settings say. Signed in with groups, a row of boxes switches between My box and each group's shared
// box (the group's copies open on the group recipe page).
import {
  GroupsRepository,
  LibrarySorts,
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
import { memo, useCallback, useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { display, Text, TextInput } from '../typography';
import { Chip, Empty, RecipeTile, TabBar } from '../components';
import { Checkbox, PickMenu, type PickOption } from '../faces';
import { useObserved, useStateFlow } from '../hooks';
import { Icon, type IconName } from '../icons';
import { BRAND, ON_BRAND, space, useTheme } from '../theme';
import { useGroupRecipes } from './GroupsScreens';

const ONLY_MY_BOX = new MutableStateFlow<readonly Box[]>([GroupsRepository.myBoxEntry]);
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
  signedInName,
  groups,
  onOpenGroupRecipe,
}: {
  data: DataContainer;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onAccount: () => void;
  onTidyUp: () => void;
  signedInName: string | null;
  /** Null without Firebase: only My box. */
  groups: GroupsRepository | null;
  onOpenGroupRecipe: (groupId: string, recipeId: string) => void;
}) {
  const t = useTheme();
  const own = useObserved<Recipe[] | null>((cb) => data.recipes.observe(cb), null, [data]);
  const boxes = useStateFlow(groups?.boxes ?? ONLY_MY_BOX);
  const [boxId, setBoxId] = useState<string>(MY_BOX);
  const box = boxes.find((b) => b.id === boxId) ?? boxes[0]!;
  const shared = useGroupRecipes(groups ?? NO_GROUPS, groups !== null && box.isGroup ? box.id : null);
  const recipes = useMemo((): Recipe[] | null => (box.isGroup ? shared.map((r) => r.recipe) : own), [box.isGroup, shared, own]);
  const sort = useStateFlow(data.settings.librarySort);
  const [query, setQuery] = useState<RecipeSearchQuery>(RecipeSearchQueries.empty);
  const finder = useMemo(() => new RecipeFinder(new RecipeSearchIndex()), []);
  const result = useMemo(() => finder.find(recipes, query), [finder, recipes, query]);
  const shown = useMemo(() => sortRecipes(result.visible, sort), [result.visible, sort]);

  const [width, setWidth] = useState(0);
  const cardWidth = (width - space.lg * 2 - GRID_GAP) / 2;
  const groupId = box.isGroup ? box.id : null;
  const open = useCallback((id: string) => (groupId !== null ? onOpenGroupRecipe(groupId, id) : onOpen(id)), [groupId, onOpenGroupRecipe, onOpen]);
  const renderItem = useCallback(({ item }: { item: Recipe }) => <RecipeCard recipe={item} width={cardWidth} onOpen={open} />, [cardWidth, open]);
  const nextSort = (): void => {
    const all = ['recent', 'alphabetical', 'stars', 'cookTime'] as const;
    data.settings.setLibrarySort(all[(all.indexOf(sort) + 1) % all.length]!);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Recipes"
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginRight: space.sm }}>
            <Pressable onPress={onAccount} accessibilityRole="button" accessibilityLabel="Settings" hitSlop={8} style={styles.barIcon}>
              <Icon name="settings_outlined" size={28} color={ON_BRAND} />
            </Pressable>
            <Pressable onPress={onAccount} accessibilityRole="button" accessibilityLabel="Account and settings" hitSlop={8} style={[styles.avatar, { backgroundColor: 'rgba(0,0,0,0.18)' }]}>
              {signedInName?.trim() ? (
                <Text style={{ color: ON_BRAND, fontWeight: '800', fontSize: 17 }}>{signedInName.trim()[0]!.toUpperCase()}</Text>
              ) : (
                <Icon name="person_rounded" size={26} color={ON_BRAND} />
              )}
            </Pressable>
          </View>
        }
      />
      {boxes.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
          {boxes.map((b) => (
            <Chip key={b.id} label={b.name} selected={b.id === box.id} onPress={() => setBoxId(b.id)} />
          ))}
        </ScrollView>
      )}
      <View style={styles.searchRow}>
        <View style={[styles.searchIcon]} pointerEvents="none">
          <Icon name="search_rounded" size={26} color={t.onSurfaceVariant} />
        </View>
        <TextInput
          value={query.text}
          onChangeText={(text) => setQuery({ ...query, text })}
          placeholder="Search recipes"
          placeholderTextColor={t.onSurfaceVariant}
          accessibilityLabel="Search recipes"
          style={[styles.search, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
          returnKeyType="search"
        />
      </View>
      <SearchControls result={result} query={query} setQuery={setQuery} shownCount={shown.length} />
      <View style={styles.sortRow}>
        <Pressable onPress={nextSort} accessibilityRole="button" style={{ flex: 1 }}>
          <Text style={{ color: t.onSurfaceVariant }}>
            {shown.length} {shown.length === 1 ? 'recipe' : 'recipes'} · {LibrarySorts.label(sort)}
          </Text>
        </Pressable>
        <Pressable onPress={onTidyUp} accessibilityRole="button" hitSlop={8}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Icon name="auto_fix_high_rounded" size={18} color={t.primary} />
            <Text style={{ color: t.primary, fontWeight: '700' }}>Tidy up</Text>
          </View>
        </Pressable>
      </View>
      {recipes !== null && recipes.length === 0 ? (
        box.isGroup ? (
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
    </View>
  );
}

const GRID_GAP = space.lg;
const MAX_INGREDIENT_CHIPS = 40;

/** Flutter's search panel (features/search/recipe_search_panel.dart): "Ingredients" and "Meal name" ticks under the
 * search box, then Filters, Favorites, and the Ease, Time and Protein dropdowns (Todd's change 1.0.39). The rest of
 * the filters (course, lifestyle, ingredient, tags) are in the Filters sheet. */
function SearchControls({ result, query, setQuery, shownCount }: { result: RecipeSearchResult; query: RecipeSearchQuery; setQuery: (q: RecipeSearchQuery) => void; shownCount: number }) {
  const t = useTheme();
  const [menu, setMenu] = useState<'Ease' | 'Time' | 'Protein' | null>(null);
  const [sheet, setSheet] = useState(false);
  const picked = <K extends RecipeFilter['kind']>(kind: K): Extract<RecipeFilter, { kind: K }> | null =>
    (query.filters.find((f) => f.kind === kind) as Extract<RecipeFilter, { kind: K }> | undefined) ?? null;
  const ease = picked('Ease');
  const time = picked('Time');
  // Several proteins can be on at once from the Filters sheet; the chip names one, or says how many.
  const pickedProteins = query.filters.flatMap((f) => (f.kind === 'Protein' ? [f.name] : []));
  const proteinLabel = pickedProteins.length === 0 ? null : pickedProteins.length === 1 ? pickedProteins[0] : `${pickedProteins.length} proteins`;
  const proteins = useMemo(() => {
    const present = new Set((result.all ?? []).map((r) => ProteinGuess.of(r)));
    return ProteinGuess.names.filter((n) => present.has(n));
  }, [result.all]);
  const favorites = RecipeSearchQueries.has(query, RecipeFilters.favorites);
  const count = RecipeSearchQueries.filterCount(query);
  const options: Record<'Ease' | 'Time' | 'Protein', PickOption<RecipeFilter>[]> = {
    Ease: [...EASE_LEVELS].reverse().map((l) => ({ value: RecipeFilters.ease(l), label: EaseLevels.label(l) })),
    Time: TIME_BUCKETS.map((b) => ({ value: RecipeFilters.time(b), label: `${TimeBuckets.label(b)} (${TimeBuckets.note(b).toLowerCase()})` })),
    Protein: proteins.map((n) => ({ value: RecipeFilters.protein(n), label: n })),
  };
  const drop = (kind: 'Ease' | 'Time' | 'Protein', label: string | null) =>
    label !== null ? (
      <OutlineChip key={kind} label={label} icon="close_rounded" selected onPress={() => setQuery(RecipeSearchQueries.setOne(query, kind, null))} a11y={`${kind}: ${label}. Tap to take it off.`} />
    ) : (
      <OutlineChip key={kind} label={kind} icon="arrow_drop_down_rounded" onPress={() => setMenu(kind)} a11y={`${kind} filter`} />
    );

  return (
    <>
      <View style={styles.ticks}>
        {SEARCH_FIELDS.map((f) => {
          const on = query.fields.includes(f);
          return (
            <Pressable key={f} onPress={() => setQuery(RecipeSearchQueries.toggleField(query, f))} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.tick}>
              <Checkbox checked={on} />
              <Text style={{ color: t.onSurface, fontSize: 18 }}>{searchFieldLabel(f)}</Text>
            </Pressable>
          );
        })}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={styles.chips}>
        <OutlineChip label={count === 0 ? 'Filters' : `Filters · ${count}`} icon="tune_rounded" selected={count > 0} onPress={() => setSheet(true)} a11y={count === 0 ? 'Filters' : `Filters, ${count} on`} />
        <OutlineChip label="Favorites" icon="favorite_rounded" selected={favorites} onPress={() => setQuery(RecipeSearchQueries.toggle(query, RecipeFilters.favorites))} />
        {drop('Ease', ease === null ? null : EaseLevels.label(ease.level))}
        {drop('Time', time === null ? null : TimeBuckets.label(time.bucket))}
        {(proteins.length > 0 || proteinLabel !== null) && drop('Protein', proteinLabel)}
      </ScrollView>
      <PickMenu
        visible={menu !== null}
        title={menu ?? ''}
        options={menu === null ? [] : options[menu]}
        onPick={(f) => menu !== null && setQuery(RecipeSearchQueries.setOne(query, menu, f))}
        onClose={() => setMenu(null)}
      />
      <FiltersSheet visible={sheet} result={result} query={query} setQuery={setQuery} shownCount={shownCount} proteins={proteins} onClose={() => setSheet(false)} />
    </>
  );
}

function OutlineChip({ label, icon, selected = false, onPress, a11y }: { label: string; icon?: IconName; selected?: boolean; onPress: () => void; a11y?: string }) {
  const t = useTheme();
  const color = selected ? t.onPrimaryContainer : t.onSurfaceVariant;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ selected }}
      style={[styles.outlineChip, { borderColor: selected ? t.primary : t.outline, backgroundColor: selected ? t.primaryContainer : 'transparent' }]}
    >
      {icon !== undefined && <Icon name={icon} size={22} color={color} />}
      <Text style={{ color, fontSize: 17, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

/** Flutter's filters_panel.dart: Course, Protein, Lifestyle, Ingredient (with its own search) and Tags, "Clear all",
 * and a button that says how many recipes match. Protein is Todd's ask (2026-11-30): the same choices as the main
 * row's Protein dropdown (the proteins this box has), but several at once, meaning any of them. */
function FiltersSheet({ visible, result, query, setQuery, shownCount, proteins, onClose }: { visible: boolean; result: RecipeSearchResult; query: RecipeSearchQuery; setQuery: (q: RecipeSearchQuery) => void; shownCount: number; proteins: readonly string[]; onClose: () => void }) {
  const t = useTheme();
  const [find, setFind] = useState('');
  const toggle = (f: RecipeFilter): void => setQuery(RecipeSearchQueries.toggle(query, f));
  const clearAll = (): void => setQuery({ ...query, filters: query.filters.filter((f) => f.kind === 'Favorites' || (RecipeFilters.sessionOnly(f) && f.kind !== 'Protein')) });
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
  const section = (title: string, chips: readonly FilterChipUi[], empty?: string) => (
    <View style={{ gap: space.sm, marginTop: space.lg }}>
      <Text style={[display.section, { color: t.onSurface }]}>{title.toUpperCase()}</Text>
      {chips.length === 0 && empty !== undefined ? (
        <Text style={{ color: t.onSurfaceVariant }}>{empty}</Text>
      ) : (
        <View style={styles.wrap}>
          {chips.map((c) => (
            <Chip key={`${c.filter.kind}:${c.label}`} label={c.label} selected={c.selected} onPress={() => toggle(c.filter)} />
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
          {section('Protein', proteinChips, 'No recipes in your box yet')}
          {section('Lifestyle', result.dietChips)}
          <View style={{ gap: space.sm, marginTop: space.lg }}>
            <Text style={[display.section, { color: t.onSurface }]}>INGREDIENT</Text>
            {result.ingredientChips.length === 0 ? (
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
const RecipeCard = memo(function RecipeCard({ recipe, width, onOpen }: { recipe: Recipe; width: number; onOpen: (id: string) => void }) {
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
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  barIcon: { padding: 4 },
  searchRow: { paddingHorizontal: space.lg, paddingTop: space.md, justifyContent: 'center' },
  searchIcon: { position: 'absolute', left: space.lg + space.lg, top: space.md, bottom: 0, justifyContent: 'center', zIndex: 1 },
  search: { borderRadius: 999, paddingLeft: 56, paddingRight: space.lg, paddingVertical: 14, fontSize: 18 },
  heart: { position: 'absolute', top: 10, right: 10, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  stars: { position: 'absolute', left: 10, bottom: 10, flexDirection: 'row', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  chips: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  ticks: { flexDirection: 'row', paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.xl },
  tick: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  outlineChip: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1.5, borderRadius: 12, paddingHorizontal: space.md + 2, height: 46 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: space.lg },
  sheetHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg },
  find: { borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 10, fontSize: 16 },
  showButton: { borderRadius: 999, height: 52, alignItems: 'center', justifyContent: 'center' },
  sortRow: { paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  rowText: { flex: 1, gap: 2 },
  title: { fontSize: 18, fontWeight: '800', lineHeight: 23, marginTop: space.sm },
});
