// Todd's change (2026-11-30): "Add Tags" in the recipe page's + menu. The recipe's tags (tap one to take it off),
// the other tags already in the box (tap to add), and a box to type a new one. Each tap saves straight away, through
// the same recipes.update the editor's Save uses, and with the editor's rule: no two tags that differ only in case.
import { type DataContainer, type Recipe } from '@coquina/core';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '../typography';
import { Button, Chip } from '../components';
import { radius, space, useTheme } from '../theme';

export function RecipeTags({ data, recipe, onDone }: { data: DataContainer; recipe: Recipe; onDone: () => void }) {
  const t = useTheme();
  const [tag, setTag] = useState('');
  // The box's tags, read once when the sheet opens (never a full read on every render).
  const [boxTags] = useState<string[]>(() => {
    const seen = new Map<string, string>();
    for (const r of data.recipes.all()) for (const x of r.tags) if (!seen.has(x.toLowerCase())) seen.set(x.toLowerCase(), x);
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  });
  const tags = recipe.tags;
  const has = (x: string): boolean => tags.some((y) => y.toLowerCase() === x.toLowerCase());
  const setTags = (next: readonly string[]): void => {
    data.recipes.update(recipe.id, (r) => ({ ...r, tags: [...next] }));
  };
  const add = (raw: string): void => {
    const n = raw.trim();
    if (n !== '' && !has(n)) setTags([...tags, n]);
  };
  const others = boxTags.filter((x) => !has(x));

  return (
    <View style={{ gap: space.md }}>
      <Text style={[styles.title, { color: t.onSurface }]}>Tags</Text>
      {/* Nested collections (2026-12-01): a tag with slashes is a collection inside a collection. */}
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Use slashes for collections inside collections, like Italian/Pasta/Ravioli (My collection &gt; Collections).</Text>
      {tags.length === 0 ? (
        <Text style={{ color: t.onSurfaceVariant }}>No tags yet.</Text>
      ) : (
        <View style={styles.chips}>
          {tags.map((x) => (
            <Chip key={x} label={`${x} ✕`} selected onPress={() => setTags(tags.filter((y) => y !== x))} />
          ))}
        </View>
      )}
      <View style={styles.row}>
        <TextInput
          value={tag}
          onChangeText={setTag}
          onSubmitEditing={() => {
            add(tag);
            setTag('');
          }}
          placeholder="Add a tag"
          placeholderTextColor={t.onSurfaceVariant}
          accessibilityLabel="Add a tag"
          returnKeyType="done"
          style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
        />
        <Pressable
          onPress={() => {
            add(tag);
            setTag('');
          }}
          accessibilityRole="button"
          hitSlop={8}
        >
          <Text style={{ color: t.primary, fontWeight: '700', fontSize: 16 }}>Add</Text>
        </Pressable>
      </View>
      {others.length > 0 && (
        <>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Your other tags</Text>
          <ScrollView style={{ maxHeight: 180, flexGrow: 0 }}>
            <View style={styles.chips}>
              {others.map((x) => (
                <Chip key={x} label={x} onPress={() => add(x)} />
              ))}
            </View>
          </ScrollView>
        </>
      )}
      <Button label="Done" onPress={onDone} />
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 18, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  input: { flex: 1, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, fontSize: 16 },
});
