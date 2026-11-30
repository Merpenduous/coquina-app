// Flutter's face ratings (lib/design/components.dart FaceRating, lib/features/cooking/made_it.dart EaseRow), a small
// pick menu standing in for PopupMenuButton, and CoquinaCheckbox.
import { EASE_LEVELS, EaseLevels } from '@coquina/core';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Icon, type IconName } from './icons';
import { Text } from './typography';
import { radius, space, useTheme } from './theme';

const FACES: readonly IconName[] = ['sentiment_very_dissatisfied_rounded', 'sentiment_dissatisfied_rounded', 'sentiment_neutral_rounded', 'sentiment_satisfied_rounded', 'sentiment_very_satisfied_rounded'];
/** Red to green, one per face. */
const FACE_COLORS = ['#D32F2F', '#EF6C00', '#F9A825', '#7CB342', '#2E7D32'] as const;
const WORDS = ['did not like it', 'not great', 'it was OK', 'liked it', 'loved it'] as const;

/** What face i (1..5) means: "liked it". */
export const ratingWord = (i: number): string => WORDS[Math.min(5, Math.max(1, Math.round(i))) - 1]!;

/** Five faces: the given one in its colour, the others grey (all in colour until one is given). */
export function FaceRating({ rating, size = 22, onRate }: { rating: number | null; size?: number; onRate?: (i: number) => void }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
      {FACES.map((name, k) => {
        const i = k + 1;
        const given = rating === i;
        const color = rating === null || given ? FACE_COLORS[k]! : t.outlineVariant;
        const icon = <Icon name={name} size={size} color={color} />;
        if (onRate === undefined) return <View key={i}>{icon}</View>;
        return (
          <Pressable
            key={i}
            onPress={() => onRate(i)}
            accessibilityRole="button"
            accessibilityLabel={`${i} of 5, ${ratingWord(i)}`}
            accessibilityState={{ selected: given }}
            style={{ width: size + 14, height: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            {icon}
          </Pressable>
        );
      })}
    </View>
  );
}

const EASE_COLORS = ['#EF6C00', '#F9A825', '#2E7D32'] as const;

/** Takes effort / Medium / Easy as one, two or three smiling faces; a pick writes 1, 3 or 5. */
export function EaseRow({ ease, onPick }: { ease: number | null; onPick: (stored: number) => void }) {
  const t = useTheme();
  const picked = EaseLevels.of(ease);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap' }}>
      {EASE_LEVELS.map((l) => {
        const n = EaseLevels.faces(l);
        const on = picked === null || picked === l;
        return (
          <Pressable
            key={l}
            onPress={() => onPick(EaseLevels.stored(l))}
            accessibilityRole="button"
            accessibilityLabel={`How easy: ${EaseLevels.label(l)}`}
            accessibilityState={{ selected: picked === l }}
            style={{ alignItems: 'center', paddingHorizontal: space.xs, paddingVertical: space.xs }}
          >
            <View style={{ flexDirection: 'row' }}>
              {Array.from({ length: n }, (_, i) => (
                <Icon key={i} name="sentiment_very_satisfied_rounded" size={picked === l ? 30 : 26} color={on ? EASE_COLORS[n - 1]! : t.outlineVariant} />
              ))}
            </View>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 14 }}>{EaseLevels.label(l)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The tick box Flutter draws (no touch target of its own: the row it sits in toggles). */
export function Checkbox({ checked }: { checked: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.box, { borderColor: checked ? t.primary : t.onSurfaceVariant, backgroundColor: checked ? t.primary : 'transparent' }]}>
      {checked && <Icon name="check_rounded" size={18} color={t.onPrimary} />}
    </View>
  );
}

export interface PickOption<T> {
  readonly value: T;
  readonly label: string;
}

/** A list of choices over a scrim, the stand-in for Flutter's PopupMenuButton menus. */
export function PickMenu<T>({ visible, title, options, selected, onPick, onClose }: { visible: boolean; title: string; options: readonly PickOption<T>[]; selected?: T | null; onPick: (v: T) => void; onClose: () => void }) {
  const t = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close">
        <Pressable style={[styles.menu, { backgroundColor: t.surface }]} onPress={() => {}}>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 14, paddingHorizontal: space.lg, paddingVertical: space.sm }}>{title}</Text>
          <ScrollView style={{ maxHeight: 420, flexGrow: 0 }}>
            {options.map((o) => (
              <Pressable
                key={o.label}
                onPress={() => {
                  onPick(o.value);
                  onClose();
                }}
                accessibilityRole="menuitem"
                accessibilityState={{ selected: selected === o.value }}
                style={({ pressed }) => [styles.item, { backgroundColor: pressed || selected === o.value ? t.surfaceContainer : 'transparent' }]}
              >
                <Text style={{ color: t.onSurface, fontSize: 17 }}>{o.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  box: { width: 26, height: 26, borderRadius: 4, borderWidth: 2.5, alignItems: 'center', justifyContent: 'center' },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', alignItems: 'center', justifyContent: 'center', padding: space.xl },
  menu: { minWidth: 240, maxWidth: 360, borderRadius: radius.md, paddingVertical: space.sm, elevation: 8 },
  item: { paddingHorizontal: space.lg, paddingVertical: space.md },
});
