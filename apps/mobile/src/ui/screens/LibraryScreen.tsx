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
  type Box,
  type DataContainer,
  type Recipe,
  type RecipeSearchQuery,
} from '@coquina/core';
import { memo, useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { Chip, Empty, RecipeTile, TabBar } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { Icon } from '../icons';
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
              <Icon name="cog-outline" size={28} color={ON_BRAND} />
            </Pressable>
            <Pressable onPress={onAccount} accessibilityRole="button" accessibilityLabel="Account and settings" hitSlop={8} style={[styles.avatar, { backgroundColor: 'rgba(0,0,0,0.18)' }]}>
              {signedInName?.trim() ? (
                <Text style={{ color: ON_BRAND, fontWeight: '800', fontSize: 17 }}>{signedInName.trim()[0]!.toUpperCase()}</Text>
              ) : (
                <Icon name="account" size={26} color={ON_BRAND} />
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
          <Icon name="magnify" size={26} color={t.onSurfaceVariant} />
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
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
        {[...result.chips, ...result.courseChips].map((c) => (
          <Chip key={c.label} label={c.label} selected={c.selected} onPress={() => setQuery(RecipeSearchQueries.toggle(query, c.filter))} />
        ))}
      </ScrollView>
      <View style={styles.sortRow}>
        <Pressable onPress={nextSort} accessibilityRole="button" style={{ flex: 1 }}>
          <Text style={{ color: t.onSurfaceVariant }}>
            {shown.length} {shown.length === 1 ? 'recipe' : 'recipes'} · {LibrarySorts.label(sort)}
          </Text>
        </Pressable>
        <Pressable onPress={onTidyUp} accessibilityRole="button" hitSlop={8}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Icon name="auto-fix" size={18} color={t.primary} />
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
        <Icon name="plus" size={34} color={t.onPrimary} />
      </Pressable>
    </View>
  );
}

const GRID_GAP = space.lg;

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
            <Icon name="heart" size={18} color={BRAND} />
          </View>
        )}
        {recipe.rating !== null && recipe.rating > 0 && (
          <View style={[styles.stars, { backgroundColor: 'rgba(255,255,255,0.92)' }]} accessibilityLabel={`${recipe.rating} stars`}>
            {Array.from({ length: recipe.rating }, (_, i) => (
              <Icon key={i} name="star" size={17} color={BRAND} />
            ))}
          </View>
        )}
      </View>
      <Text style={[styles.title, { color: t.onSurface }]} numberOfLines={2}>
        {recipe.title}
      </Text>
      {meta !== '' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {time !== null && <Icon name="clock-outline" size={16} color={t.onSurfaceVariant} />}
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
  chips: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  sortRow: { paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  rowText: { flex: 1, gap: 2 },
  title: { fontSize: 18, fontWeight: '800', lineHeight: 23, marginTop: space.sm },
});
