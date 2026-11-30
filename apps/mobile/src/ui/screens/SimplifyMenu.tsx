// Todd (2026-11-30): tapping "Simplify and standardize" no longer runs anything by itself. It opens this menu of three
// strengths, and the recipe only changes once one is picked; tapping outside, Back or Cancel changes nothing. Each pick
// is one AI call (one use): Simplify is the server's ordinary pass, Aggressive and Ruthless send the original steps
// as the server's existing "pass" 2 and 3 (functions/lib/aiKinds.js), so no server change was needed.
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { radius, space, useTheme } from '../theme';

export type SimplifyStrength = 'simplify' | 'aggressive' | 'ruthless';

export const SIMPLIFY_STRENGTHS: readonly { readonly strength: SimplifyStrength; readonly label: string; readonly note: string }[] = [
  { strength: 'simplify', label: 'Simplify', note: 'About half as many steps, in plainer words. Every amount, time and temperature stays.' },
  { strength: 'aggressive', label: 'Aggressive Simplify', note: 'Cuts harder: merges more steps and drops anything repeated or obvious.' },
  { strength: 'ruthless', label: 'Ruthless Simplify', note: 'Only the actions, for a cook who knows the basics: no how-tos, pan sizes or tips.' },
];

/** The server's "pass" for a strength: null for the ordinary Simplify. */
export const passFor = (s: SimplifyStrength): 2 | 3 | null => (s === 'aggressive' ? 2 : s === 'ruthless' ? 3 : null);

export function SimplifyMenu({ visible, onPick, onShowSaved, onClose }: {
  visible: boolean;
  onPick: (s: SimplifyStrength) => void;
  /** "Show the last simplified steps" (free, no AI), offered when a usable one is saved; null = not offered. */
  onShowSaved: (() => void) | null;
  onClose: () => void;
}) {
  const t = useTheme();
  return (
    <Modal visible={visible} transparent statusBarTranslucent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Cancel" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 18, paddingHorizontal: space.md }}>Simplify and standardize</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13, paddingHorizontal: space.md, marginBottom: space.sm }}>
          Pick how hard to cut. Each uses 1 AI help. Your original steps are kept.
        </Text>
        {onShowSaved !== null && <Row label="Show the last simplified steps" note="No AI help used." onPress={onShowSaved} />}
        {SIMPLIFY_STRENGTHS.map((s) => (
          <Row key={s.strength} label={s.label} note={s.note} onPress={() => onPick(s.strength)} />
        ))}
        <Pressable onPress={onClose} accessibilityRole="button" style={{ alignSelf: 'flex-end', padding: space.md }}>
          <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

function Row({ label, note, onPress }: { label: string; note: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="menuitem" accessibilityHint={note} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surfaceContainer : 'transparent' }]}>
      <Text style={{ color: t.onSurface, fontSize: 16, fontWeight: '600' }}>{label}</Text>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{note}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingTop: space.lg, paddingHorizontal: space.sm, paddingBottom: space.xl },
  row: { paddingHorizontal: space.md, paddingVertical: space.md, gap: 2, borderRadius: radius.md },
});
