// Nested collections, the third view of My collection (Todd, 2026-12-01: "collections within collections ... Italian
// -> Pasta -> Fresh pasta -> Ravioli ... By cookbook, chef, website, or author"; build plan
// https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). A collection is a tag written as a path ("Italian/Pasta"), so it
// syncs, searches and shows on the website like any tag (core library/collections.ts). Free.
// Browse into collections; add recipes to one; rename or move one (everything inside moves with it); take one away
// (the recipes stay). At the top, smart collections by website and by source, worked out from each recipe's source.
import { Collections, countNoun, type AiGateway, type DataContainer, type Recipe, type SmartGroup } from '@coquina/core';
import { FileForMe } from './FileForMe';
import { useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Chip, Empty, RecipeTile } from '../components';
import { Checkbox } from '../faces';
import { Icon } from '../icons';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Text, TextInput } from '../typography';

type Picking = { readonly path: string } | null;

/** ai: offered only while advanced features and Organize are on (File these for me); null hides it. */
export function CollectionsPane({ data, recipes, onOpen, ai = null }: { data: DataContainer; recipes: readonly Recipe[]; onOpen: (id: string) => void; ai?: AiGateway | null }) {
  const t = useTheme();
  const [path, setPath] = useState('');
  const [smart, setSmart] = useState<SmartGroup | null>(null);
  const [naming, setNaming] = useState<{ kind: 'new' | 'rename'; value: string } | null>(null);
  const [picking, setPicking] = useState<Picking>(null);
  const [filing, setFiling] = useState(false);
  const tree = useMemo(() => Collections.tree(recipes), [recipes]);
  const smartGroups = useMemo(() => Collections.smart(recipes), [recipes]);
  const node = Collections.find(tree, path) ?? tree;
  const here = node.path;
  const inHere = useMemo(() => (here === '' ? [] : Collections.recipesIn(recipes, here)), [recipes, here]);
  const crumbs = here === '' ? [] : here.split('/');

  if (smart !== null) {
    return (
      <View style={{ flex: 1 }}>
        <Pressable onPress={() => setSmart(null)} accessibilityRole="button" style={styles.crumbRow}>
          <Icon name="arrow_back_rounded" size={20} color={t.primary} />
          <Text style={{ color: t.primary, fontWeight: '700' }}>Collections</Text>
        </Pressable>
        <Text style={[styles.head, { color: t.onSurface }]}>{smart.name} · {smart.recipes.length}</Text>
        <RecipeList recipes={smart.recipes} onOpen={onOpen} />
      </View>
    );
  }

  const rename = (to: string): void => {
    const changes = Collections.renamed(recipes, here, to);
    for (const c of changes) data.recipes.update(c.id, (r) => ({ ...r, tags: c.tags }));
    const target = Collections.normalize(to);
    if (target !== null) setPath(target);
  };
  const removeHere = (): void => {
    Alert.alert(`Take away "${node.name}"?`, `The ${inHere.length} ${inHere.length === 1 ? 'recipe stays' : 'recipes stay'} in your box; only the collection${node.children.length > 0 ? ' and the ones inside it' : ''} goes.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Take it away',
        style: 'destructive',
        onPress: () => {
          for (const r of inHere) data.recipes.update(r.id, (x) => ({ ...x, tags: Collections.withoutPath(x.tags, here) }));
          setPath(crumbs.slice(0, -1).join('/'));
        },
      },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <View style={styles.crumbs}>
        <Chip label="All collections" selected={here === ''} onPress={() => setPath('')} />
        {crumbs.map((c, i) => (
          <Chip key={`${i}-${c}`} label={c} selected={i === crumbs.length - 1} onPress={() => setPath(crumbs.slice(0, i + 1).join('/'))} />
        ))}
      </View>
      {node.children.map((c) => (
        <Pressable key={c.path} onPress={() => setPath(c.path)} accessibilityRole="button" accessibilityLabel={`${c.name}, ${countNoun(c.count, 'recipe')}`} style={[styles.folder, { backgroundColor: t.surfaceContainerLow }]}>
          <Icon name="folder_rounded" size={24} color={t.primary} />
          <Text style={{ color: t.onSurface, flex: 1, fontWeight: '600' }} numberOfLines={1}>
            {c.name}
          </Text>
          <Text style={{ color: t.onSurfaceVariant }}>{c.count}</Text>
          <Icon name="chevron_right_rounded" size={22} color={t.onSurfaceVariant} />
        </Pressable>
      ))}
      {here === '' && node.children.length === 0 && (
        <Text style={{ color: t.onSurfaceVariant }}>
          No collections yet. Make one here, or give a recipe a tag with slashes, like Italian/Pasta/Ravioli: each part becomes a collection inside the one before.
        </Text>
      )}
      <View style={styles.actions}>
        <Button label={here === '' ? 'New collection' : 'New collection inside'} kind="outlined" onPress={() => setNaming({ kind: 'new', value: '' })} />
        {here === '' && ai !== null && <Button label="File recipes for me" kind="outlined" onPress={() => setFiling(true)} />}
        {here !== '' && <Button label="Add recipes here" kind="outlined" onPress={() => setPicking({ path: here })} />}
        {here !== '' && <Button label="Rename or move" kind="outlined" onPress={() => setNaming({ kind: 'rename', value: here })} />}
        {here !== '' && (
          <Pressable onPress={removeHere} accessibilityRole="button" hitSlop={8} style={{ paddingVertical: space.sm }}>
            <Text style={{ color: t.error }}>Take this collection away</Text>
          </Pressable>
        )}
      </View>
      {here !== '' && (
        <>
          <Text style={[styles.head, { color: t.onSurface }]}>
            {Collections.label(here)} · {inHere.length}
          </Text>
          {inHere.map((r) => (
            <RecipeRow key={r.id} recipe={r} onOpen={onOpen} />
          ))}
        </>
      )}
      {here === '' && (smartGroups.websites.length > 0 || smartGroups.sources.length > 0) && (
        <>
          <Text style={[styles.head, { color: t.onSurface }]}>Smart collections</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Filled in for you from where each recipe came from.</Text>
          {[...smartGroups.sources.slice(0, 15).map((g) => ({ g, kind: 'Source' })), ...smartGroups.websites.slice(0, 15).map((g) => ({ g, kind: 'Website' }))].map(({ g, kind }) => (
            <Pressable key={`${kind}-${g.name}`} onPress={() => setSmart(g)} accessibilityRole="button" style={[styles.folder, { backgroundColor: t.surfaceContainerLow }]}>
              <Icon name="auto_awesome_rounded" size={22} color={t.primary} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }} numberOfLines={1}>
                  {g.name}
                </Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{kind}</Text>
              </View>
              <Text style={{ color: t.onSurfaceVariant }}>{g.recipes.length}</Text>
            </Pressable>
          ))}
        </>
      )}
      {naming !== null && (
        <NameDialog
          title={naming.kind === 'new' ? (here === '' ? 'New collection' : `New collection inside ${node.name}`) : 'Rename or move'}
          hint={naming.kind === 'rename' ? 'Use slashes to move it: Italian/Pasta moves it inside Italian.' : 'Then pick the recipes that go in it.'}
          initial={naming.value}
          onCancel={() => setNaming(null)}
          onDone={(name) => {
            const kind = naming.kind;
            setNaming(null);
            if (kind === 'rename') rename(name);
            else {
              const p = Collections.normalize(here === '' ? name : `${here}/${name}`);
              if (p !== null) setPicking({ path: p });
            }
          }}
        />
      )}
      {filing && ai !== null && <FileForMe data={data} ai={ai} recipes={recipes} onClose={() => setFiling(false)} />}
      {picking !== null && (
        <RecipePicker
          recipes={recipes}
          path={picking.path}
          onCancel={() => setPicking(null)}
          onDone={(ids) => {
            for (const id of ids) data.recipes.update(id, (r) => ({ ...r, tags: Collections.withPath(r.tags, picking.path) }));
            if (ids.length > 0) setPath(Collections.normalize(picking.path) ?? '');
            setPicking(null);
          }}
        />
      )}
    </ScrollView>
  );
}

function RecipeRow({ recipe, onOpen }: { recipe: Recipe; onOpen: (id: string) => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onOpen(recipe.id)} accessibilityRole="button" style={styles.row}>
      <RecipeTile recipe={recipe} size={44} />
      <Text style={{ color: t.onSurface, flex: 1 }} numberOfLines={2}>
        {recipe.title}
      </Text>
    </Pressable>
  );
}

function RecipeList({ recipes, onOpen }: { recipes: readonly Recipe[]; onOpen: (id: string) => void }) {
  return recipes.length === 0 ? (
    <Empty title="Nothing here" body="No recipes match." />
  ) : (
    <FlatList data={recipes} keyExtractor={(r) => r.id} renderItem={({ item }) => <RecipeRow recipe={item} onOpen={onOpen} />} contentContainerStyle={{ paddingBottom: space.lg }} />
  );
}

function NameDialog({ title, hint, initial, onCancel, onDone }: { title: string; hint: string; initial: string; onCancel: () => void; onDone: (name: string) => void }) {
  const t = useTheme();
  const [value, setValue] = useState(initial);
  const ok = Collections.normalize(value) !== null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
            {title}
          </Text>
          <TextInput value={value} onChangeText={setValue} autoFocus accessibilityLabel="Name" style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant }]} />
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{hint}</Text>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
            <Button label="Cancel" kind="outlined" onPress={onCancel} />
            <Button label="OK" onPress={() => ok && onDone(value)} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function RecipePicker({ recipes, path, onCancel, onDone }: { recipes: readonly Recipe[]; path: string; onCancel: () => void; onDone: (ids: string[]) => void }) {
  const t = useTheme();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const list = useMemo(() => {
    const w = q.trim().toLowerCase();
    return [...recipes].filter((r) => !r.tags.some((x) => Collections.parts(x) !== null && Collections.isIn(x, path)) && (w === '' || r.title.toLowerCase().includes(w))).sort((a, b) => a.title.localeCompare(b.title));
  }, [recipes, q, path]);
  return (
    <Modal visible animationType="slide" onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: t.surface, paddingTop: space.xl }}>
        <View style={{ paddingHorizontal: space.md, gap: space.sm }}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
            Add to {Collections.label(Collections.normalize(path) ?? path)}
          </Text>
          <TextInput value={q} onChangeText={setQ} placeholder="Search your recipes" placeholderTextColor={t.onSurfaceVariant} accessibilityLabel="Search your recipes" style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant }]} />
        </View>
        <FlatList
          data={list}
          keyExtractor={(r) => r.id}
          initialNumToRender={20}
          renderItem={({ item }) => {
            const on = picked.has(item.id);
            return (
              <Pressable
                onPress={() => setPicked((p) => (p.has(item.id) ? new Set([...p].filter((x) => x !== item.id)) : new Set([...p, item.id])))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                style={styles.row}
              >
                <Checkbox checked={on} />
                <Text style={{ color: t.onSurface, flex: 1 }} numberOfLines={2}>
                  {item.title}
                </Text>
              </Pressable>
            );
          }}
        />
        <View style={[styles.pickerBar, { borderTopColor: t.outlineVariant }]}>
          <Button label="Cancel" kind="outlined" onPress={onCancel} />
          <Button label={picked.size === 0 ? 'Add' : `Add ${picked.size}`} onPress={() => onDone([...picked])} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  body: { padding: space.md, gap: space.sm, paddingBottom: space.xl * 2 },
  crumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  crumbRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  folder: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.md, padding: space.md },
  actions: { gap: space.sm, marginTop: space.sm },
  head: { fontWeight: '700', fontSize: 17, marginTop: space.md, marginHorizontal: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: space.sm },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.lg },
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, fontSize: 16 },
  pickerBar: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.md, padding: space.md, paddingBottom: space.md + navBarInset, borderTopWidth: StyleSheet.hairlineWidth },
});
