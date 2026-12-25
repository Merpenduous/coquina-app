// Cooking lab on the recipe page (Todd, 2026-12-01: "Keep detailed records of every time a recipe is prepared ... Each
// recipe becomes a living document"; build plan https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). Every "I made this"
// is an attempt; each can carry what worked, what failed, changes and substitutions, the time difference, and who it
// was cooked for (core cooking/cookLab.ts). "Add to my notes" copies the changes and time into the recipe's notes. Free;
// on this phone and in the backup zip. Hidden with Settings > Experience > Cooking lab.
import { copyRecipe, CookLabs, EMPTY_COOK_LAB, MakeTime, type CookLab, type CookLog, type DataContainer, type Recipe } from '@coquina/core';
import { minutesOf } from '../CookTimeSheet';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button } from '../components';
import { useObserved } from '../hooks';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Text, TextInput } from '../typography';

const dateText = (ms: number): string => new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

export function CookingLabSection({ data, recipe }: { data: DataContainer; recipe: Recipe }) {
  const t = useTheme();
  const cooks = useObserved<CookLog[]>((cb) => data.recipes.observeCooks(recipe.id, cb), [], [data, recipe.id]);
  const [editing, setEditing] = useState<CookLog | null>(null);
  const [told, setTold] = useState<string | null>(null);
  if (cooks.length === 0) return null;
  return (
    <View style={{ gap: space.sm, marginTop: space.lg }}>
      <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }} accessibilityRole="header">
        Cooking lab · {cooks.length} {cooks.length === 1 ? 'attempt' : 'attempts'}
      </Text>
      {cooks.map((c) => {
        const lab = c.lab ?? null;
        const line = lab === null ? null : CookLabs.noteLine(lab, c.cookedAt);
        return (
          <View key={c.id} style={[styles.attempt, { backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurface, fontWeight: '700' }}>
              {dateText(c.cookedAt)}
              {lab !== null && lab.occasion !== '' ? ` · ${lab.occasion}` : ''}
              {c.rating !== null ? ` · ${'★'.repeat(c.rating)}` : ''}
            </Text>
            {c.note !== null && c.note.trim() !== '' && <Text style={{ color: t.onSurface }}>{c.note}</Text>}
            {lab !== null && lab.worked !== '' && <Text style={{ color: t.onSurface }}>Worked: {lab.worked}</Text>}
            {lab !== null && lab.failed !== '' && <Text style={{ color: t.onSurface }}>Didn't work: {lab.failed}</Text>}
            {lab !== null && lab.changes !== '' && <Text style={{ color: t.onSurface }}>Changes: {lab.changes}</Text>}
            {lab !== null && lab.minutes !== null && <Text style={{ color: t.onSurface }}>Time: {CookLabs.minutesText(lab.minutes)}</Text>}
            {lab !== null && (lab.madeSeconds ?? 0) > 0 && <Text style={{ color: t.onSurface }}>Took {MakeTime.format(Number(minutesOf(lab.madeSeconds!)))}</Text>}
            <View style={styles.rowButtons}>
              <Pressable onPress={() => setEditing(c)} accessibilityRole="button" hitSlop={8}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>{CookLabs.hasNotes(lab) ? 'Edit notes' : (lab?.madeSeconds ?? null) !== null ? 'Add notes or time' : 'Add notes'}</Text>
              </Pressable>
              {line !== null && (
                <Pressable
                  onPress={() => {
                    data.recipes.update(recipe.id, (r) => copyRecipe(r, { notes: r.notes.trim() === '' ? line : `${r.notes.trim()}\n${line}` }));
                    setTold('Added to your notes.');
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Add these changes to the recipe's notes"
                  hitSlop={8}
                >
                  <Text style={{ color: t.primary, fontWeight: '700' }}>Add to my notes</Text>
                </Pressable>
              )}
            </View>
          </View>
        );
      })}
      {told !== null && <Text style={{ color: t.onSurfaceVariant }}>{told}</Text>}
      {editing !== null && (
        <LabEditor
          cook={editing}
          onCancel={() => setEditing(null)}
          onSave={(lab, minutes) => {
            data.recipes.setCookLab(editing.id, lab);
            // Todd (2026-12-06): a cook's time, fixed here, moves Your Avg with it.
            if (minutes !== undefined) data.recipes.setCookTime(editing.id, minutes === null ? null : minutes * 60);
            setEditing(null);
          }}
        />
      )}
    </View>
  );
}

function LabEditor({ cook, onCancel, onSave }: { cook: CookLog; onCancel: () => void; onSave: (lab: CookLab, minutes: number | null | undefined) => void }) {
  const t = useTheme();
  const was = cook.lab ?? EMPTY_COOK_LAB;
  const [worked, setWorked] = useState(was.worked);
  const [failed, setFailed] = useState(was.failed);
  const [changes, setChanges] = useState(was.changes);
  const [occasion, setOccasion] = useState(was.occasion);
  const [minutes, setMinutes] = useState(was.minutes === null ? '' : String(Math.abs(was.minutes)));
  const [longer, setLonger] = useState(was.minutes === null || was.minutes > 0);
  /** How long it took: only for a cook whose time is known (logged on this phone since 2026-12-06). */
  const timeKnown = (was.madeSeconds ?? null) !== null;
  const tookWas = minutesOf(was.madeSeconds ?? null);
  const [took, setTook] = useState(tookWas);
  const field = (label: string, value: string, set: (s: string) => void, multiline = true) => (
    <View style={{ gap: 4 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={set}
        multiline={multiline}
        accessibilityLabel={label}
        placeholderTextColor={t.onSurfaceVariant}
        style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
      />
    </View>
  );
  const save = (): void => {
    const n = Number.parseInt(minutes, 10);
    onSave(CookLabs.of({ worked, failed, changes, occasion, minutes: Number.isFinite(n) && n > 0 ? (longer ? n : -n) : null }), timeKnown && took !== tookWas ? MakeTime.parseMinutes(took) : undefined);
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.scrim}>
        <View style={[styles.sheet, { backgroundColor: t.surface }]}>
          <ScrollView contentContainerStyle={{ gap: space.md }} keyboardShouldPersistTaps="handled">
            <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
              {dateText(cook.cookedAt)}
            </Text>
            {timeKnown && (
              <View style={{ gap: 4 }}>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>How long it took (minutes; it counts in Your Avg)</Text>
                <TextInput
                  value={took}
                  onChangeText={(s) => setTook(s.replace(/[^0-9]/g, '').slice(0, 3))}
                  keyboardType="number-pad"
                  accessibilityLabel="How long it took, in minutes"
                  style={[styles.input, { width: 80, color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
                />
              </View>
            )}
            {field('What worked', worked, setWorked)}
            {field("What didn't", failed, setFailed)}
            {field('Changes and substitutions', changes, setChanges)}
            <View style={{ gap: 4 }}>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Time compared with the recipe (minutes)</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <TextInput
                  value={minutes}
                  onChangeText={(s) => setMinutes(s.replace(/[^0-9]/g, ''))}
                  keyboardType="number-pad"
                  accessibilityLabel="Minutes"
                  style={[styles.input, { width: 80, color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
                />
                {(['longer', 'shorter'] as const).map((k) => {
                  const on = (k === 'longer') === longer;
                  return (
                    <Pressable key={k} onPress={() => setLonger(k === 'longer')} accessibilityRole="radio" accessibilityState={{ checked: on }} style={[styles.pill, { borderColor: on ? t.primary : t.outlineVariant, backgroundColor: on ? t.primaryContainer : 'transparent' }]}>
                      <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface, fontWeight: '600' }}>{k}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            {field('Cooked for (an occasion or who was there)', occasion, setOccasion, false)}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
              <Button label="Cancel" kind="outlined" onPress={onCancel} />
              <Button label="Save" onPress={save} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  attempt: { borderRadius: radius.md, padding: space.md, gap: 4 },
  rowButtons: { flexDirection: 'row', gap: space.lg, marginTop: 4 },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, paddingBottom: space.lg + navBarInset, maxHeight: '90%' },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, fontSize: 16, minHeight: 44 },
  pill: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
});
