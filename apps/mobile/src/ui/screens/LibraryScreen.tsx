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
import { useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Chip, Empty, RecipeTile, TabBar } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { space, useTheme } from '../theme';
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

  const nextSort = (): void => {
    const all = ['recent', 'alphabetical', 'stars', 'cookTime'] as const;
    data.settings.setLibrarySort(all[(all.indexOf(sort) + 1) % all.length]!);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Recipes"
        right={
          <Pressable onPress={onAccount} accessibilityRole="button" accessibilityLabel="Account and settings" hitSlop={10} style={[styles.avatar, { backgroundColor: 'rgba(255,255,255,0.25)' }]}>
            <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>{(signedInName?.trim()[0] ?? '☰').toUpperCase()}</Text>
          </Pressable>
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
          <Text style={{ color: t.primary, fontWeight: '600' }}>✨ Tidy up</Text>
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
          contentContainerStyle={{ paddingBottom: space.xl }}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => (box.isGroup ? onOpenGroupRecipe(box.id, item.id) : onOpen(item.id))}
              accessibilityRole="button"
              accessibilityLabel={item.title}
              style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surfaceContainerLow : 'transparent' }]}
            >
              <RecipeTile recipe={item} size={64} />
              <View style={styles.rowText}>
                <Text style={[styles.title, { color: t.onSurface }]} numberOfLines={2}>
                  {item.favorite ? '♥ ' : ''}
                  {item.title}
                </Text>
                <Text style={{ color: t.onSurfaceVariant }} numberOfLines={1}>
                  {[minutes(item), item.rating !== null ? '★'.repeat(item.rating) : null, item.tags.slice(0, 2).join(', ') || null]
                    .filter((x) => x !== null)
                    .join(' · ')}
                </Text>
              </View>
            </Pressable>
          )}
        />
      )}
      <Pressable onPress={onAdd} accessibilityRole="button" accessibilityLabel="Add a recipe" style={[styles.fab, { backgroundColor: t.primary }]}>
        <Text style={{ color: t.onPrimary, fontSize: 30, lineHeight: 32 }}>+</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  fab: { position: 'absolute', right: space.lg, bottom: space.lg, width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  avatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  searchRow: { paddingHorizontal: space.lg, paddingTop: space.md },
  search: { borderRadius: 24, paddingHorizontal: space.lg, paddingVertical: 10, fontSize: 16 },
  chips: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  sortRow: { paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  rowText: { flex: 1, gap: 2 },
  title: { fontSize: 17, fontWeight: '600' },
});
