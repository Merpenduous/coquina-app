// My collection (Todd, 2026-12-01, build plan https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1): the collection
// dashboard and the recipe time machine, two views of My box. Free: everything is counted on the phone from the recipe
// box and the cook log (core library/collectionStats.ts); nothing is sent. Opened from the chart button on the Recipes
// tab. A recipe tapped here opens on its own page, and Back comes here again.
import { AdvancedFeatures, CollectionScope, CollectionStatsOf, countNoun, TimeMachine, type AiGateway, type DataContainer, type NameCount, type Recipe, type StateFlow, type TimeMachineView } from '@coquina/core';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import { FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { BackBar, Chip, Empty, RecipeTile } from '../components';
import { CollectionsPane } from './CollectionsPane';
import { ComparePane } from './ComparePane';
import { useStateFlow } from '../hooks';
import { useObserved } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';

export const COLLECTION_TITLE = 'My collection';
const n = (x: number): string => x.toLocaleString('en-US');
const pct = (share: number): string => `${Math.round(share * 100)}%`;

/** A box the person shares in (the family box, a friend group's), for the line that says how many it holds. */
export interface SharedBoxCount {
  readonly name: string;
  readonly items: StateFlow<readonly unknown[]>;
}

/** How many recipes each shared box holds now (updated as the boxes change). */
function useSharedCounts(boxes: readonly SharedBoxCount[]): readonly NameCount[] {
  const read = (): NameCount[] => boxes.map((b) => ({ name: b.name, count: b.items.value.length }));
  const [counts, setCounts] = useState<readonly NameCount[]>(read);
  const now = useRef(boxes);
  now.current = boxes;
  const key = boxes.map((b) => b.name).join('\n');
  useEffect(() => {
    const update = (): void => {
      const next = now.current.map((b) => ({ name: b.name, count: b.items.value.length }));
      setCounts((prev) => (prev.length === next.length && prev.every((p, i) => p.name === next[i]!.name && p.count === next[i]!.count) ? prev : next));
    };
    const subs = now.current.map((b) => b.items.subscribe(update));
    update();
    return () => subs.forEach((x) => x.close());
  }, [key]);
  return counts;
}

export function CollectionScreen({
  data,
  onBack,
  onOpen,
  onSortUnsorted,
  ai = null,
  shared = [],
}: {
  /** Bug hunt p4 (2026-12-03): the boxes the person shares in, named with their counts above the numbers, which are My
   * box's ("Me: 1" while 953 of the account's recipes were in the family box read as if the collection were 1 recipe). */
  shared?: readonly SharedBoxCount[];
  /** The advanced features gateway (consent, actions, server); null signed out or without Firebase. */
  ai?: AiGateway | null;
  data: DataContainer;
  onBack: () => void;
  onOpen: (id: string) => void;
  /** Advanced features on: opens Tidy up, where Organize fills in cuisines. Null hides the link. */
  onSortUnsorted: (() => void) | null;
}) {
  const t = useTheme();
  const recipes = useObserved<Recipe[] | null>((cb) => data.recipes.observe(cb), null, [data]);
  const [view, setView] = useState<'dashboard' | 'time' | 'folders' | 'compare'>('dashboard');
  // The AI parts show only while advanced features are on and their own switch is (File these for me: Organize).
  const advancedOn = useStateFlow(data.settings.advancedFeaturesEnabled);
  const offStored = useStateFlow(data.settings.advancedOff);
  const off = AdvancedFeatures.parse(offStored);
  const fileAi = ai !== null && advancedOn && !off.has('organize') ? ai : null;
  const compareAi = ai !== null && advancedOn && !off.has('compare') ? ai : null;
  // The log is read when the screen opens (and again when the recipes change), like Export my recipes does.
  const cooks = useMemo(() => (recipes === null ? [] : data.recipes.allCooks()), [data, recipes]);
  const sharedCounts = useSharedCounts(shared);
  const scope = recipes === null ? null : CollectionScope.line(recipes.length, sharedCounts);
  return (
    <View style={{ flex: 1, backgroundColor: t.surface }}>
      <BackBar title={COLLECTION_TITLE} onBack={onBack} />
      <View style={styles.switcher}>
        <Chip label="Dashboard" selected={view === 'dashboard'} onPress={() => setView('dashboard')} />
        <Chip label="Time machine" selected={view === 'time'} onPress={() => setView('time')} />
        <Chip label="Collections" selected={view === 'folders'} onPress={() => setView('folders')} />
        <Chip label="Compare" selected={view === 'compare'} onPress={() => setView('compare')} />
      </View>
      {scope !== null && (
        <View style={styles.scope} accessible accessibilityLabel={`${scope}. ${CollectionScope.note}`}>
          <Text style={{ color: t.onSurface, fontWeight: '600' }}>{scope}</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{CollectionScope.note}</Text>
        </View>
      )}
      {recipes === null ? null : recipes.length === 0 ? (
        <Empty title="Nothing to count yet" body="Recipes you add or import show up here." />
      ) : view === 'dashboard' ? (
        <Dashboard recipes={recipes} cooks={cooks} onSortUnsorted={onSortUnsorted} />
      ) : view === 'folders' ? (
        <CollectionsPane data={data} recipes={recipes} onOpen={onOpen} ai={fileAi} />
      ) : view === 'compare' ? (
        <ComparePane recipes={recipes} ai={compareAi} onOpen={onOpen} />
      ) : (
        <TimeMachinePane recipes={recipes} cooks={cooks} onOpen={onOpen} />
      )}
    </View>
  );
}

function Dashboard({ recipes, cooks, onSortUnsorted }: { recipes: readonly Recipe[]; cooks: readonly { recipeId: string; cookedAt: number }[]; onSortUnsorted: (() => void) | null }) {
  const t = useTheme();
  const s = useMemo(() => {
    const last = new Map<string, number>();
    for (const c of cooks) last.set(c.recipeId, Math.max(last.get(c.recipeId) ?? 0, c.cookedAt));
    return CollectionStatsOf.of(recipes, last, Date.now());
  }, [recipes, cooks]);
  const bars = CollectionStatsOf.bars(s);
  const cards: readonly (readonly [string, string])[] = [
    [n(s.total), 'Total recipes'],
    [n(s.cooked), 'Cooked'],
    [n(s.favorites), 'Favorites'],
    [n(s.tags), 'Tags'],
  ];
  const insights = [
    s.notCooked === 0 ? 'You have cooked every recipe in your box.' : `${n(s.notCooked)} ${s.notCooked === 1 ? "recipe hasn't" : "recipes haven't"} been cooked yet.`,
    s.addedThisYear > 0 ? `${n(s.addedThisYear)} added this year.` : null,
    s.sameTitleGroups > 0 ? `${n(s.sameTitleGroups)} ${s.sameTitleGroups === 1 ? 'title appears' : 'titles appear'} more than once (Tidy up > Find duplicates looks closer).` : null,
    s.noSource > 0 ? `${n(s.noSource)} ${s.noSource === 1 ? 'recipe has' : 'recipes have'} no source.` : null,
    s.topIngredient !== null ? `Your most collected ingredient is ${s.topIngredient.name} (${countNoun(s.topIngredient.count, 'recipe')}).` : null,
  ].filter((x): x is string => x !== null);
  // Share as image (Todd, 2026-12-01, build plan phase 4): a picture of the dashboard for the share sheet, with the app's
  // name on it. Needs react-native-view-shot (native), so it comes with a store build.
  const shot = useRef<ComponentRef<typeof View>>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const share = async (): Promise<void> => {
    try {
      setSharing('Making the picture…');
      const uri = await captureRef(shot, { format: 'png', quality: 0.95, result: 'tmpfile' });
      setSharing(null);
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'Share my collection' });
    } catch {
      setSharing("Couldn't make the picture. Try again.");
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <View ref={shot} collapsable={false} style={{ gap: space.sm, backgroundColor: t.surface, paddingBottom: space.sm }}>
      <View style={styles.grid}>
        {cards.map(([value, label]) => (
          <View key={label} style={[styles.card, { backgroundColor: t.surfaceContainerLow }]} accessible accessibilityLabel={`${label}: ${value}`}>
            <Text style={{ color: t.onSurface, fontSize: 26, fontWeight: '700' }}>{value}</Text>
            <Text style={{ color: t.onSurfaceVariant }}>{label}</Text>
          </View>
        ))}
      </View>
      <Text style={[styles.head, { color: t.onSurface }]} accessibilityRole="header">
        Cuisines
      </Text>
      {bars.map((b) => (
        <View key={b.name} accessible accessibilityLabel={`${b.name}: ${countNoun(b.count, 'recipe')}, ${pct(b.share)}`}>
          <View style={styles.barLabel}>
            <Text style={{ color: t.onSurface, flex: 1 }}>{b.name}</Text>
            <Text style={{ color: t.onSurfaceVariant }}>
              {n(b.count)} · {pct(b.share)}
            </Text>
          </View>
          <View style={[styles.track, { backgroundColor: t.surfaceContainerLow }]}>
            <View style={[styles.fill, { width: `${Math.max(1, Math.round(b.share * 100))}%`, backgroundColor: b.name === 'Not sorted yet' ? t.outlineVariant : t.primary }]} />
          </View>
        </View>
      ))}
      {s.noCuisine > 0 && (
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
          Cuisines come from your tags. {onSortUnsorted !== null ? '' : 'Organize (an advanced feature) can fill in the rest.'}
        </Text>
      )}
      {s.noCuisine > 0 && onSortUnsorted !== null && (
        <Pressable onPress={onSortUnsorted} accessibilityRole="button" hitSlop={8}>
          <Text style={{ color: t.primary, fontWeight: '700' }}>Sort the rest with Organize (Tidy up)</Text>
        </Pressable>
      )}
      <Text style={[styles.head, { color: t.onSurface }]} accessibilityRole="header">
        Insights
      </Text>
      {insights.map((line) => (
        <Text key={line} style={{ color: t.onSurface }}>
          • {line}
        </Text>
      ))}
      <Text style={{ color: t.onSurfaceVariant, fontSize: 12, marginTop: space.sm }}>My recipe collection in Coquina</Text>
      </View>
      <Pressable onPress={() => void share()} accessibilityRole="button" style={[styles.shareButton, { borderColor: t.primary }]}>
        <Text style={{ color: t.primary, fontWeight: '700' }}>Share as image</Text>
      </Pressable>
      {sharing !== null && <Text style={{ color: t.onSurfaceVariant }}>{sharing}</Text>}
    </ScrollView>
  );
}

function TimeMachinePane({ recipes, cooks, onOpen }: { recipes: readonly Recipe[]; cooks: readonly { recipeId: string; cookedAt: number }[]; onOpen: (id: string) => void }) {
  const t = useTheme();
  const years = useMemo(() => TimeMachine.years(recipes, cooks), [recipes, cooks]);
  const [kind, setKind] = useState<'added' | 'cooked' | 'mostCooked' | 'notMade'>('added');
  const [year, setYear] = useState<number | null>(null);
  const shownYear = year !== null && years.includes(year) ? year : (years[0] ?? new Date().getFullYear());
  const view: TimeMachineView = kind === 'notMade' ? { kind, years: 5 } : { kind, year: shownYear };
  const rows = useMemo(() => TimeMachine.rows(view, recipes, cooks, Date.now()), [view.kind, shownYear, recipes, cooks]); // eslint-disable-line react-hooks/exhaustive-deps
  const kinds: readonly (readonly [typeof kind, string])[] = [
    ['added', 'Saved'],
    ['cooked', 'Cooked'],
    ['mostCooked', 'Most cooked'],
    ['notMade', 'Not made in 5 years'],
  ];
  return (
    <View style={{ flex: 1 }}>
      {/* Bug hunt 2026-12-02: two horizontal ScrollViews in this column took a share of its height each (a ScrollView
          grows by default), so the chips stretched into ovals about 400 px tall and "Not made in 5 years" ran off the
          edge. The four kinds wrap; the years scroll sideways at their own height. */}
      <View style={styles.wrapChips}>
        {kinds.map(([k, label]) => (
          <Chip key={k} label={label} selected={kind === k} onPress={() => setKind(k)} />
        ))}
      </View>
      {kind !== 'notMade' && years.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll} contentContainerStyle={styles.chips}>
          {years.map((y) => (
            <Chip key={y} label={String(y)} selected={y === shownYear} onPress={() => setYear(y)} />
          ))}
        </ScrollView>
      )}
      <Text style={[styles.head, { color: t.onSurface, marginHorizontal: space.md }]} accessibilityRole="header">
        {TimeMachine.label(view)} · {n(rows.length)}
      </Text>
      {rows.length === 0 ? (
        <Empty
          title="Nothing here"
          body={kind === 'added' ? 'No recipes were saved that year.' : kind === 'notMade' ? 'Everything you have cooked was made in the last five years.' : 'Cooks you log with "I made this" show up here.'}
        />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.recipe.id}
          contentContainerStyle={{ paddingBottom: space.lg }}
          renderItem={({ item }) => (
            <Pressable onPress={() => onOpen(item.recipe.id)} accessibilityRole="button" accessibilityLabel={`${item.recipe.title}, ${item.note}`} style={styles.row}>
              <RecipeTile recipe={item.recipe} size={48} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }} numberOfLines={2}>
                  {item.recipe.title}
                </Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{item.note}</Text>
              </View>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  scope: { paddingHorizontal: space.md, paddingBottom: space.xs, gap: 2 },
  switcher: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm },
  body: { padding: space.md, gap: space.sm, paddingBottom: space.lg * 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  card: { flexGrow: 1, flexBasis: '45%', borderRadius: radius.lg, padding: space.md, gap: 2 },
  head: { fontWeight: '700', fontSize: 17, marginTop: space.md },
  barLabel: { flexDirection: 'row', alignItems: 'center', marginTop: space.xs },
  track: { height: 8, borderRadius: 4, overflow: 'hidden', marginTop: 4 },
  fill: { height: 8, borderRadius: 4 },
  chips: { gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.xs, alignItems: 'center' },
  chipScroll: { flexGrow: 0, flexShrink: 0 },
  wrapChips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: space.sm },
  shareButton: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm, marginTop: space.md },
});
