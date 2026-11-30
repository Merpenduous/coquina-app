// Todd's changes (2026-11-30): one chef's hat button at the bottom right of the recipe page, beside Start cooking,
// that pops up everything you do with a recipe besides cooking it: Add to a day (the plan's own AddToDay sheet), Add
// to grocery list (grocery.addRecipeOnce), Sounds good (the family's wishes, the thumb Flutter's SoundsGoodButton
// used), the favourite heart, Share, and Adapt to my preferences (from under Simplify). It began as a + there, moved
// up beside Feedback (taking the header's heart and share icons into its menu), and came back down. What happened
// shows for a few seconds just above the buttons.
// The hat is the one on the app's own icon, as line art (assets/chef-hat.png: its outline and heart traced from
// icon.png, white lines tinted at render), in the app's red on a white button: "white background and red lines".
import { type DataContainer, type Recipe } from '@coquina/core';
import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, View, type HostInstance } from 'react-native';
import { Icon, type IconName } from '../icons';
import { Text } from '../typography';
import { radius, space, useTheme } from '../theme';
import { AddToDay } from './AddToDay';

const FLASH_MS = 3500;
/** The chef's hat and Start cooking at the bottom right: a little larger than the old 64. */
export const FAB_SIZE = 72;
const CHEF_HAT = require('../../../assets/chef-hat.png') as number;

/** Sounds good: a promise of what to tell the person, or null when the app has no cloud (signed out). */
export type SoundsGood = ((r: Recipe) => Promise<string>) | null;

/** The chef's hat at the bottom right, beside Start cooking. onMessage gets what happened ("Added to your grocery list.", ...). */
export function RecipeActions({
  data,
  recipe,
  factor,
  soundsGood,
  share,
  onMessage,
  adapt = null,
}: {
  data: DataContainer;
  recipe: Recipe;
  factor: number;
  soundsGood: SoundsGood;
  share: () => void;
  onMessage: (m: string) => void;
  /** "Adapt to my preferences" (only while Advanced features has it on); null = not in the menu. */
  adapt?: (() => void) | null;
}) {
  const t = useTheme();
  const anchor = useRef<HostInstance>(null);
  // The button's top in the window; the menu opens just above it, measured from the bottom of the full-screen modal.
  const [anchorY, setAnchorY] = useState<number | null>(null);
  const [modalH, setModalH] = useState<number | null>(null);
  const [day, setDay] = useState(false);

  const open = (): void => {
    const v = anchor.current;
    if (v === null) return;
    v.measureInWindow((_x, y) => setAnchorY(y));
  };
  const close = (): void => setAnchorY(null);
  const pick = (run: () => void) => () => {
    close();
    run();
  };
  const addToList = (): void => {
    const added = data.grocery.addRecipeOnce(recipe, factor, `recipe:${recipe.id}`);
    onMessage(added ? 'Added to your grocery list.' : 'Already on your grocery list.');
  };
  const wish = (): void => {
    if (soundsGood === null) {
      onMessage('Sounds good shares a recipe with your family. Sign in and join a family to use it.');
      return;
    }
    void soundsGood(recipe).then(onMessage);
  };
  const favorite = (): void => {
    data.recipes.toggleFavorite(recipe.id);
    onMessage(recipe.favorite ? 'Removed from favorites.' : 'Added to favorites.');
  };

  return (
    <>
      <Pressable
        ref={anchor}
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel="Recipe actions: add to a day, grocery list, Sounds good, favorite, share"
        style={({ pressed }) => [styles.button, { backgroundColor: '#FFFFFF', opacity: pressed ? 0.85 : 1 }]}
      >
        <Image source={CHEF_HAT} style={[styles.hat, { tintColor: t.primary }]} accessibilityIgnoresInvertColors />
      </Pressable>

      <Modal visible={anchorY !== null} transparent statusBarTranslucent animationType="fade" onRequestClose={close}>
        <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close" onLayout={(e) => setModalH(e.nativeEvent.layout.height)} />
        <View style={[styles.menu, { bottom: modalH !== null && anchorY !== null ? modalH - anchorY + space.sm : space.lg + FAB_SIZE + space.sm, backgroundColor: t.surface }]}>
          <MenuRow icon="calendar_month_rounded" label="Add to a day" onPress={pick(() => setDay(true))} />
          <MenuRow icon="shopping_cart_rounded" label="Add to grocery list" onPress={pick(addToList)} />
          <MenuRow icon="thumb_up_alt_outlined" label="Sounds good" onPress={pick(wish)} />
          <MenuRow icon={recipe.favorite ? 'favorite_rounded' : 'favorite_border_rounded'} label={recipe.favorite ? 'Remove from favorites' : 'Add to favorites'} onPress={pick(favorite)} />
          <MenuRow icon="ios_share_rounded" label="Share" onPress={pick(share)} />
          {adapt !== null && <MenuRow icon="tune_rounded" label="Adapt to my preferences" onPress={pick(adapt)} />}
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
                if (m !== null) onMessage(m);
              }}
            />
          )}
        </View>
      </Modal>
    </>
  );
}

/** What a chef's hat choice did, for a few seconds. Sits just above Start cooking, where the person is looking. */
export function RecipeFlash({ message, setMessage }: { message: string | null; /** A state setter, so it stays the same. */ setMessage: (m: null) => void }) {
  const t = useTheme();
  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(() => setMessage(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [message, setMessage]);
  if (message === null) return null;
  return (
    <View pointerEvents="none" style={[styles.flash, { backgroundColor: t.onSurface }]}>
      <Text style={{ color: t.surface, fontSize: 15 }}>{message}</Text>
    </View>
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
  // White, the same shape as Start cooking beside it.
  button: { width: FAB_SIZE, height: FAB_SIZE, borderRadius: 20, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  hat: { width: 48, height: 48 },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
  menu: { position: 'absolute', right: space.sm, minWidth: 260, borderRadius: radius.md, paddingVertical: space.sm, elevation: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.lg, paddingVertical: space.md },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.md, paddingBottom: space.xl },
  flash: { position: 'absolute', right: space.lg, left: space.lg, bottom: space.lg + FAB_SIZE + space.sm, alignItems: 'center', borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md, elevation: 8 },
});
