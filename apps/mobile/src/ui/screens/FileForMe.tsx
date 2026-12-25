// "File these for me" (Todd, 2026-12-01, collector build plan https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1): the
// AI suggests a nested collection for recipes that aren't in one yet (kind FILE_COLLECTIONS, 3 actions per 20 recipes,
// at most 100 recipes a run). Nothing is filed until the person approves; each suggestion can be unticked. An advanced
// feature, under Organize's switch. Opened from My collection > Collections.
import { ActionCosts, Collections, FILE_BATCH, FILE_RUN_MAX, FileCollections, type AiGateway, type AiQuota, type DataContainer, type FileSuggestion, type Recipe } from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Button } from '../components';
import { Checkbox } from '../faces';
import { GetActionsButton } from '../getActions';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Text } from '../typography';

export function FileForMe({ data, ai, recipes, onClose }: { data: DataContainer; ai: AiGateway; recipes: readonly Recipe[]; onClose: () => void }) {
  const t = useTheme();
  const unfiled = useMemo(() => FileCollections.unfiled(recipes), [recipes]);
  const run = unfiled.slice(0, FILE_RUN_MAX);
  const [busy, setBusy] = useState<number | null>(null);
  const [suggestions, setSuggestions] = useState<readonly FileSuggestion[] | null>(null);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [outOfActions, setOutOfActions] = useState(false);
  const titleOf = useMemo(() => new Map(recipes.map((r) => [r.id, r.title])), [recipes]);
  // Todd 2026-12-02: the server's price (getQuota `costs.filecollections`, 3 actions per 20 recipes until it answers).
  const [quota, setQuota] = useState<AiQuota | null>(null);
  useEffect(() => {
    let live = true;
    ai.remaining().then((q) => live && q !== null && setQuota(q)).catch(() => {});
    return () => {
      live = false;
    };
  }, [ai]);
  const perGroup = ActionCosts.of(quota, 'filecollections');

  const suggest = async (): Promise<void> => {
    setMessage(null);
    setOutOfActions(false);
    const existing = FileCollections.existing(recipes);
    const out: FileSuggestion[] = [];
    try {
      for (let i = 0; i < run.length; i += FILE_BATCH) {
        setBusy(i);
        const batch = run.slice(i, i + FILE_BATCH);
        const r = await ai.ask('FILE_COLLECTIONS', FileCollections.payload(batch, [...existing, ...new Set(out.map((s) => s.path))]));
        if (r.kind === 'Ok') {
          const got = FileCollections.parse(r.text, batch);
          if (got === null) {
            setMessage("Filing isn't switched on yet. Nothing was used.");
            break;
          }
          out.push(...got);
        } else {
          setMessage(r.message);
          if (r.kind === 'LimitReached') setOutOfActions(r.outOfActions);
          break;
        }
      }
    } catch {
      setMessage("That didn't work. Check your connection and try again.");
    } finally {
      setBusy(null);
      setSuggestions(out);
    }
  };

  const file = (): void => {
    for (const s of suggestions ?? []) {
      if (unticked.has(s.id)) continue;
      data.recipes.update(s.id, (r) => ({ ...r, tags: Collections.withPath(r.tags, s.path) }));
    }
    onClose();
  };
  const chosen = (suggestions ?? []).filter((s) => !unticked.has(s.id)).length;

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: t.surface, paddingTop: space.xl }}>
        <View style={{ paddingHorizontal: space.md, gap: space.sm }}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
            File recipes for me
          </Text>
          {suggestions === null && (
            <>
              <Text style={{ color: t.onSurface }}>
                {unfiled.length === 0
                  ? 'Every recipe is already in a collection.'
                  : `${unfiled.length} ${unfiled.length === 1 ? 'recipe is' : 'recipes are'} not in a collection yet. Coquina suggests one for ${run.length === unfiled.length ? (run.length === 1 ? 'it' : 'each') : `the first ${run.length}`}, using your collections where they fit. You approve before anything moves.`}
              </Text>
              {run.length > 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{`An advanced feature: about ${ActionCosts.words(FileCollections.cost(run.length, perGroup))} (${perGroup} for every 20 recipes).`}</Text>}
              {busy !== null ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                  <ActivityIndicator color={t.primary} />
                  <Text style={{ color: t.onSurfaceVariant }}>Filing {Math.min(busy + FILE_BATCH, run.length)} of {run.length}…</Text>
                </View>
              ) : (
                run.length > 0 && <Button label="Suggest collections" onPress={() => void suggest()} />
              )}
            </>
          )}
          {message !== null && <Text style={{ color: t.onSurface }}>{message}</Text>}
          {outOfActions && <GetActionsButton />}
          {suggestions !== null && <Text style={{ color: t.onSurfaceVariant }}>{suggestions.length === 0 ? 'No suggestions this time.' : 'Untick any you don’t want.'}</Text>}
        </View>
        {suggestions !== null && (
          <FlatList
            data={suggestions}
            keyExtractor={(s) => s.id}
            renderItem={({ item }) => {
              const on = !unticked.has(item.id);
              return (
                <Pressable
                  onPress={() => setUnticked((u) => (u.has(item.id) ? new Set([...u].filter((x) => x !== item.id)) : new Set([...u, item.id])))}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  style={styles.row}
                >
                  <Checkbox checked={on} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.onSurface }} numberOfLines={2}>
                      {titleOf.get(item.id) ?? ''}
                    </Text>
                    <Text style={{ color: t.primary, fontSize: 13 }}>{Collections.label(item.path)}</Text>
                  </View>
                </Pressable>
              );
            }}
          />
        )}
        <View style={[styles.bar, { borderTopColor: t.outlineVariant, marginTop: suggestions === null ? 'auto' : 0 }]}>
          <Button label={suggestions === null ? 'Close' : 'Cancel'} kind="outlined" onPress={onClose} />
          {suggestions !== null && chosen > 0 && <Button label={`File ${chosen}`} onPress={file} />}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md },
  bar: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.md, padding: space.md, paddingBottom: space.md + navBarInset, borderTopWidth: StyleSheet.hairlineWidth },
});
