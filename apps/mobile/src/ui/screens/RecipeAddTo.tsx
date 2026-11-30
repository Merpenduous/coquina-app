// Todd's change (2026-11-30): a round button left of "Start cooking" that pops up three ways to keep a recipe for
// later: Add to a day (the plan's own AddToDay sheet), Add to grocery list (the same addRecipeOnce as the button on the
// page), and Sounds good (the family's wishes, the icon Flutter's SoundsGoodButton used). What happened shows for a few
// seconds just above the buttons, since the page's own note line is far down the scroll.
import { type DataContainer, type Recipe } from '@coquina/core';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Icon, type IconName } from '../icons';
import { Text } from '../typography';
import { radius, space, useTheme } from '../theme';
import { AddToDay } from './AddToDay';

const FAB = 64;
const FLASH_MS = 3500;

/** Sounds good: a promise of what to tell the person, or null when the app has no cloud (signed out). */
export type SoundsGood = ((r: Recipe) => Promise<string>) | null;

export function RecipeAddTo({ data, recipe, factor, soundsGood }: { data: DataContainer; recipe: Recipe; factor: number; soundsGood: SoundsGood }) {
  const t = useTheme();
  const [menu, setMenu] = useState(false);
  const [day, setDay] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  const pick = (run: () => void) => () => {
    setMenu(false);
    run();
  };
  const addToList = (): void => {
    const added = data.grocery.addRecipeOnce(recipe, factor, `recipe:${recipe.id}`);
    setFlash(added ? 'Added to your grocery list.' : 'Already on your grocery list.');
  };
  const wish = (): void => {
    if (soundsGood === null) {
      setFlash('Sounds good shares a recipe with your family. Sign in and join a family to use it.');
      return;
    }
    void soundsGood(recipe).then(setFlash);
  };

  return (
    <>
      {flash !== null && (
        <View pointerEvents="none" style={[styles.flash, { backgroundColor: t.onSurface }]}>
          <Text style={{ color: t.surface, fontSize: 15 }}>{flash}</Text>
        </View>
      )}
      <Pressable
        onPress={() => setMenu(true)}
        accessibilityRole="button"
        accessibilityLabel="Add to a day, grocery list or Sounds good"
        style={({ pressed }) => [styles.fab, { backgroundColor: t.surface, opacity: pressed ? 0.9 : 1 }]}
      >
        <Icon name="add_rounded" size={34} color={t.primary} />
      </Pressable>

      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.scrim} onPress={() => setMenu(false)} accessibilityLabel="Close" />
        <View style={[styles.menu, { backgroundColor: t.surface }]}>
          <MenuRow icon="calendar_month_rounded" label="Add to a day" onPress={pick(() => setDay(true))} />
          <MenuRow icon="shopping_cart_rounded" label="Add to grocery list" onPress={pick(addToList)} />
          <MenuRow icon="thumb_up_alt_outlined" label="Sounds good" onPress={pick(wish)} />
        </View>
      </Modal>

      <Modal visible={day} transparent animationType="slide" onRequestClose={() => setDay(false)}>
        <Pressable style={styles.scrim} onPress={() => setDay(false)} accessibilityLabel="Close" />
        <View style={[styles.sheet, { backgroundColor: t.surface }]}>
          {day && (
            <AddToDay
              data={data}
              recipe={recipe}
              factor={factor}
              onDone={(m) => {
                setDay(false);
                if (m !== null) setFlash(m);
              }}
            />
          )}
        </View>
      </Modal>
    </>
  );
}

function MenuRow({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="menuitem" style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surfaceContainer : 'transparent' }]}>
      <Icon name={icon} size={26} color={t.primary} />
      <Text style={{ color: t.onSurface, fontSize: 17 }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fab: { width: FAB, height: FAB, borderRadius: 18, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
  // Just above the buttons at the bottom right, where the finger already is.
  menu: { position: 'absolute', right: space.lg, bottom: space.lg + FAB + space.sm, minWidth: 240, borderRadius: radius.md, paddingVertical: space.sm, elevation: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.lg, paddingVertical: space.md },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.md, paddingBottom: space.xl },
  flash: { position: 'absolute', right: 0, bottom: FAB + space.sm, maxWidth: 320, borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md, elevation: 8 },
});
