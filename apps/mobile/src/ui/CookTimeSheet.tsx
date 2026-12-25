// Editing cook times (Todd, 2026-12-06: "edit the part where it tells how long"; "I hit Finish by accident"; "I already
// know how long it takes me"), and the prompt after a cook ("make something that prompts you to edit the recipe when
// you click Finish or I made it").
//
// AfterCookSheet: after Save or Finish in Cook mode, and after "I made this". It says the cook was logged, lets you fix
// how long it took (it goes into Your Avg, core MakeTime.change; on a family or group recipe, your own marks), and offers Edit recipe. Not now
// closes it.
// AverageSheet: tapping Your Avg (or "Set your time") sets the time by hand (core MakeTime.setAverage): it keeps as many
// cooks behind it as before, so later cooks blend in at the same weight. Clear takes it off the recipe.
import { MakeTime } from '@coquina/core';
import { useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Button } from './components';
import { navBarInset, radius, space, useTheme } from './theme';
import { Text, TextInput } from './typography';

/** The minutes a cook's seconds show as (blank for no time). */
export const minutesOf = (seconds: number | null): string => (seconds === null || seconds <= 0 ? '' : String(Math.max(1, Math.round(seconds / 60))));

function MinutesField({ label, value, onChange }: { label: string; value: string; onChange: (s: string) => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <TextInput
          value={value}
          onChangeText={(s) => onChange(s.replace(/[^0-9]/g, '').slice(0, 3))}
          keyboardType="number-pad"
          accessibilityLabel={`${label}, in minutes`}
          placeholder="—"
          placeholderTextColor={t.onSurfaceVariant}
          style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
        />
        <Text style={{ color: t.onSurface }}>min</Text>
        {value !== '' && MakeTime.parseMinutes(value) !== null && MakeTime.parseMinutes(value)! >= 60 && (
          <Text style={{ color: t.onSurfaceVariant }}>({MakeTime.format(MakeTime.parseMinutes(value)!)})</Text>
        )}
      </View>
    </View>
  );
}

function Sheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close">
        <Pressable style={[styles.sheet, { backgroundColor: t.surface }]} onPress={() => {}}>
          {children}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export interface AfterCook {
  /** "Logged. Enjoy!" and the like; null when nothing was logged (Finish without saving). */
  readonly message: string | null;
  /** The cook just logged, when its time can be fixed (your own recipe, or your time on a family or group recipe); null otherwise. */
  readonly cookId: string | null;
  /** Its seconds as logged (0 or null: no time). */
  readonly seconds: number | null;
}

/** After a cook: fix how long it took, and Edit recipe. `onClose` gets the minutes typed (null = blank) only when they
 * changed, else undefined. */
export function AfterCookSheet({ after, canEdit, onEdit, onClose }: { after: AfterCook; canEdit: boolean; onEdit: () => void; onClose: (minutes: number | null | undefined) => void }) {
  const t = useTheme();
  const was = minutesOf(after.seconds);
  const [minutes, setMinutes] = useState(was);
  const typed = (): number | null | undefined => (after.cookId === null || minutes === was ? undefined : MakeTime.parseMinutes(minutes));
  return (
    <Sheet onClose={() => onClose(typed())}>
      <View style={{ gap: space.md }}>
        <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
          {after.message ?? 'Done cooking'}
        </Text>
        {after.cookId !== null && <MinutesField label="How long it took" value={minutes} onChange={setMinutes} />}
        {canEdit && <Text style={{ color: t.onSurfaceVariant }}>Anything to change in the recipe for next time?</Text>}
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md, flexWrap: 'wrap' }}>
          <Button label={canEdit ? 'Not now' : 'Done'} kind="outlined" onPress={() => onClose(typed())} />
          {canEdit && (
            <Button
              label="Edit recipe"
              onPress={() => {
                onClose(typed());
                onEdit();
              }}
            />
          )}
        </View>
      </View>
    </Sheet>
  );
}

/** Your time to make it, by hand. `onSave(null)` clears it. */
export function AverageSheet({ minutes, onSave, onCancel }: { minutes: number | null; onSave: (minutes: number | null) => void; onCancel: () => void }) {
  const t = useTheme();
  const [value, setValue] = useState(minutes === null ? '' : String(minutes));
  return (
    <Sheet onClose={onCancel}>
      <View style={{ gap: space.md }}>
        <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
          Your time to make it
        </Text>
        <MinutesField label="Your time" value={value} onChange={setValue} />
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Cooks you time in Cook mode still count toward it.</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md, flexWrap: 'wrap' }}>
          {minutes !== null && <Button label="Clear" kind="outlined" onPress={() => onSave(null)} />}
          <Button label="Cancel" kind="outlined" onPress={onCancel} />
          <Button label="Save" onPress={() => onSave(MakeTime.parseMinutes(value))} />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, paddingBottom: space.lg + navBarInset },
  input: { width: 80, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, fontSize: 18, minHeight: 44 },
});
