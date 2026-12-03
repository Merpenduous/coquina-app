// Todd's ratings (2026-11-30): "liked it" as up to five stars, "ease of making it" as five faces from sad to happy,
// and a double tap on either row takes it back to no rating. Also a small pick menu standing in for PopupMenuButton, and
// CoquinaCheckbox.
import { useRef } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Icon, type IconName } from './icons';
import { Text } from './typography';
import { radius, space, useTheme } from './theme';
import { useSheetOpen } from './openSheets';

const clamp5 = (i: number): number => Math.min(5, Math.max(1, Math.round(i)));

/** Two taps on a rating row this close together clear it. */
const DOUBLE_TAP_MS = 350;

/** Todd's change (2026-11-30, "to clear the faces and stars just double tap"): a tap picks i; a second tap anywhere
 * on the row within DOUBLE_TAP_MS clears it (null). */
function useDoubleTapClear(set: (i: number | null) => void): (i: number) => void {
  const last = useRef(0);
  return (i) => {
    const now = Date.now();
    if (now - last.current < DOUBLE_TAP_MS) {
      last.current = 0;
      set(null);
    } else {
      last.current = now;
      set(i);
    }
  };
}

/** Screen readers use a double tap to press, so they get a Clear action instead. */
const clearAction = [{ name: 'clear', label: 'Clear rating' }] as const;

const RATING_WORDS = ['did not like it', 'not great', 'it was OK', 'liked it', 'loved it'] as const;
/** What star i (1..5) means: "liked it". */
export const ratingWord = (i: number): string => RATING_WORDS[clamp5(i) - 1]!;

const STAR_GOLD = '#F5A623';

/** Up to five stars: 1..rating gold, the rest grey. A double tap on the row takes the rating away (null). */
export function StarRating({ rating, size = 22, onRate }: { rating: number | null; size?: number; onRate?: (i: number | null) => void }) {
  const t = useTheme();
  const tap = useDoubleTapClear((i) => onRate?.(i));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }} accessibilityLabel={onRate === undefined ? (rating === null ? 'Not rated' : `${rating} of 5 stars`) : undefined}>
      {[1, 2, 3, 4, 5].map((i) => {
        const lit = rating !== null && i <= rating;
        const icon = <Icon name="star_rounded" size={size} color={lit ? STAR_GOLD : t.outlineVariant} />;
        if (onRate === undefined) return <View key={i}>{icon}</View>;
        return (
          <Pressable
            key={i}
            onPress={() => tap(i)}
            accessibilityRole="button"
            accessibilityLabel={`${i} of 5 stars, ${ratingWord(i)}`}
            accessibilityActions={clearAction}
            onAccessibilityAction={() => onRate(null)}
            accessibilityState={{ selected: rating === i }}
            style={{ width: size + 10, height: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            {icon}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Saddest (1, hard to make) to happiest (5, easy). easeRating has always been 1..5, so older picks (1, 3, 5) land
 * on their own face and the Library's Ease filter (1-2 Takes effort, 3 Medium, 4-5 Easy) reads both. */
const EASE_FACES: readonly IconName[] = ['sentiment_very_dissatisfied_rounded', 'sentiment_dissatisfied_rounded', 'sentiment_neutral_rounded', 'sentiment_satisfied_rounded', 'sentiment_very_satisfied_rounded'];
/** Red to green, one per face. */
const EASE_COLORS = ['#D32F2F', '#EF6C00', '#F9A825', '#7CB342', '#2E7D32'] as const;
const EASE_WORDS = ['Very hard', 'Hard', 'OK', 'Easy', 'Very easy'] as const;
/** What ease face i (1..5) means: "Easy". */
export const easeWord = (i: number): string => EASE_WORDS[clamp5(i) - 1]!;

/** One person's face, read only (everyone else's marks on a shared recipe). */
export function EaseFace({ ease, size = 22 }: { ease: number; size?: number }) {
  const k = clamp5(ease) - 1;
  return <Icon name={EASE_FACES[k]!} size={size} color={EASE_COLORS[k]!} label={`How easy: ${easeWord(ease)}`} />;
}

/** Five faces from sad (hard to make) to happy (easy): the picked one in its colour and larger, the others grey. Not
 * rated yet: all five muted (bug hunt 2026-12-03, #21: all five in full colour looked rated). A double tap on the row
 * takes the rating away (null). */
export function EaseRow({ ease, size = 30, onPick }: { ease: number | null; size?: number; onPick: (stored: number | null) => void }) {
  const t = useTheme();
  const picked = ease === null ? null : clamp5(ease);
  const tap = useDoubleTapClear(onPick);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {EASE_FACES.map((name, k) => {
        const i = k + 1;
        const on = picked === i;
        return (
          <Pressable
            key={i}
            onPress={() => tap(i)}
            accessibilityRole="button"
            accessibilityLabel={`How easy: ${easeWord(i)}`}
            accessibilityActions={clearAction}
            onAccessibilityAction={() => onPick(null)}
            accessibilityState={{ selected: picked === i }}
            style={{ width: size + 10, height: 48, alignItems: 'center', justifyContent: 'center' }}
          >
            <Icon name={name} size={on ? size + 4 : size} color={on ? EASE_COLORS[k]! : picked === null ? t.outline : t.outlineVariant} />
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
  useSheetOpen(visible);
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
