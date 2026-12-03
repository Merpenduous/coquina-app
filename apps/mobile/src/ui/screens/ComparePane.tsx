// Comparison lab, the fourth view of My collection (Todd, 2026-12-01: "Compare five versions of the same dish side by
// side ... AI could identify what makes each version different"; build plan
// https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). Free: versions are found on the phone by their titles and shown
// side by side (shared ingredients, the ones only some have, oven temperatures, times). "What makes each one
// different?" is an advanced feature (kind COMPARE, 1 action), shown only while Compare versions is on.
import { CompareLab, countNoun, type AiGateway, type CompareAnswer, type DishGroup, type Recipe } from '@coquina/core';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Empty } from '../components';
import { GetActionsButton } from '../getActions';
import { Icon } from '../icons';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';

const COLUMN = 220;

export function ComparePane({ recipes, ai, onOpen }: { recipes: readonly Recipe[]; ai: AiGateway | null; onOpen: (id: string) => void }) {
  const t = useTheme();
  const groups = useMemo(() => CompareLab.groups(recipes), [recipes]);
  const [open, setOpen] = useState<DishGroup | null>(null);
  if (open !== null) return <SideBySide group={open} ai={ai} onBack={() => setOpen(null)} onOpen={onOpen} />;
  if (groups.length === 0) return <Empty title="No versions to compare yet" body="When two or more recipes are the same dish (like three chocolate chip cookies), they show up here." />;
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text style={{ color: t.onSurfaceVariant }}>Recipes that look like versions of the same dish. Tap one to see them side by side.</Text>
      {groups.slice(0, 200).map((g) => (
        <Pressable key={g.recipes.map((r) => r.id).join('|')} onPress={() => setOpen(g)} accessibilityRole="button" accessibilityLabel={`${g.name}, ${g.recipes.length} versions`} style={[styles.group, { backgroundColor: t.surfaceContainerLow }]}>
          <Text style={{ color: t.onSurface, flex: 1, fontWeight: '600' }} numberOfLines={2}>
            {g.name}
          </Text>
          <Text style={{ color: t.onSurfaceVariant }}>{g.recipes.length} versions</Text>
          <Icon name="chevron_right_rounded" size={22} color={t.onSurfaceVariant} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

function SideBySide({ group, ai, onBack, onOpen }: { group: DishGroup; ai: AiGateway | null; onBack: () => void; onOpen: (id: string) => void }) {
  const t = useTheme();
  // Up to five; with more, the person picks which five.
  const [picked, setPicked] = useState<readonly string[]>(() => group.recipes.slice(0, 5).map((r) => r.id));
  const versions = useMemo(() => picked.map((id) => group.recipes.find((r) => r.id === id)).filter((r): r is Recipe => r !== undefined), [picked, group]);
  const { shared, columns } = useMemo(() => CompareLab.columns(versions), [versions]);
  const [answer, setAnswer] = useState<CompareAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [outOfActions, setOutOfActions] = useState(false);

  const explain = async (): Promise<void> => {
    if (ai === null || busy) return;
    setBusy(true);
    setMessage(null);
    setOutOfActions(false);
    try {
      const r = await ai.ask('COMPARE', CompareLab.payload(versions));
      if (r.kind === 'Ok') {
        const a = CompareLab.parse(r.text);
        if (a === null) setMessage("Comparing isn't switched on yet. Nothing was used.");
        else setAnswer(a);
      } else if (r.kind === 'LimitReached') {
        setMessage(r.message);
        setOutOfActions(r.outOfActions);
      } else setMessage(r.message);
    } catch {
      setMessage("That didn't work. Check your connection and try again. Nothing was used.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Pressable onPress={onBack} accessibilityRole="button" style={styles.back}>
        <Icon name="arrow_back_rounded" size={20} color={t.primary} />
        <Text style={{ color: t.primary, fontWeight: '700' }}>All dishes</Text>
      </Pressable>
      <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }} accessibilityRole="header">
        {group.name}
      </Text>
      {group.recipes.length > 5 && (
        <View style={styles.pickRow}>
          <Text style={{ color: t.onSurfaceVariant, width: '100%' }}>Pick up to five ({group.recipes.length} versions):</Text>
          {group.recipes.map((r) => {
            const on = picked.includes(r.id);
            return (
              <Pressable
                key={r.id}
                onPress={() => setPicked((p) => (on ? p.filter((x) => x !== r.id) : p.length >= 5 ? p : [...p, r.id]))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                style={[styles.pill, { borderColor: on ? t.primary : t.outlineVariant, backgroundColor: on ? t.primaryContainer : 'transparent' }]}
              >
                <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface }} numberOfLines={1}>
                  {r.title}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      <Text style={{ color: t.onSurfaceVariant }}>
        {shared.length > 0 ? `All of them use: ${shared.join(', ')}.` : 'They share no ingredients.'} Lines in bold are in only some versions.
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ gap: space.sm }}>
        {columns.map((c, i) => (
          <View key={c.recipe.id} style={[styles.column, { backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 12, fontWeight: '700' }}>VERSION {i + 1}</Text>
            <Pressable onPress={() => onOpen(c.recipe.id)} accessibilityRole="link">
              <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={3}>
                {c.recipe.title}
              </Text>
            </Pressable>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              {[c.minutes !== null ? `${c.minutes} min` : null, c.temperatures.length > 0 ? c.temperatures.join(', ') : null, countNoun(c.steps, 'step')].filter(Boolean).join(' · ')}
            </Text>
            {c.ingredients.map((ing, j) => (
              <Text key={j} style={{ color: t.onSurface, fontSize: 14, fontWeight: ing.sharedByAll ? '400' : '700' }}>
                {ing.line}
              </Text>
            ))}
          </View>
        ))}
      </ScrollView>
      {ai !== null && versions.length >= 2 && answer === null && (
        <View style={{ gap: space.xs }}>
          {busy ? <ActivityIndicator color={t.primary} /> : <Button label="What makes each one different?" onPress={() => void explain()} />}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>An advanced feature: 1 action.</Text>
        </View>
      )}
      {message !== null && <Text style={{ color: t.onSurface }}>{message}</Text>}
      {outOfActions && <GetActionsButton />}
      {answer !== null && (
        <View style={[styles.answer, { borderColor: t.outlineVariant }]}>
          <Text style={{ color: t.onSurface }}>{answer.summary}</Text>
          {answer.differences.map((d) => (
            <Text key={d.point} style={{ color: t.onSurface }}>
              <Text style={{ fontWeight: '700' }}>{d.point}: </Text>
              {d.detail}
            </Text>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: space.md, gap: space.sm, paddingBottom: space.xl * 2 },
  group: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.md, padding: space.md },
  back: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
  pickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, maxWidth: 260 },
  column: { width: COLUMN, borderRadius: radius.md, padding: space.md, gap: 4 },
  answer: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm },
});
