// Todd's changes (2026-11-30): one chef's hat button at the top of the recipe page, beside Feedback, that pops up
// everything you do with a recipe besides cooking it: Add to a day (the plan's own AddToDay sheet), Add to grocery
// list (grocery.addRecipeOnce), Sounds good (the family's wishes, the thumb Flutter's SoundsGoodButton used), the
// favourite heart, Share, and Adapt to my preferences (moved here from under Simplify, Todd 2026-11-30). It began as a + by Start cooking; the hat replaced it, and the heart and share icons
// that sat in the header went into its menu. What happened shows for a few seconds just above Start cooking.
// The hat is the one on the app's own icon, as line art (assets/chef-hat.png: its outline and heart traced from
// icon.png, white lines tinted at render), in the app's red on a white round button. Todd (2026-11-30) first asked
// for white on red, then: "make the chef hat white background and red lines".
import { type DataContainer, type Recipe } from '@coquina/core';
import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, View, type HostInstance } from 'react-native';
import { Icon, type IconName } from '../icons';
import { Text } from '../typography';
import { radius, space, useTheme } from '../theme';
import { AddToDay } from './AddToDay';

const FLASH_MS = 3500;
const CHEF_HAT = require('../../../assets/chef-hat.png') as number;

/** Sounds good: a promise of what to tell the person, or null when the app has no cloud (signed out). */
export type SoundsGood = ((r: Recipe) => Promise<string>) | null;

/**
 * The chef's hat. `look` = "hero": the white round button on the photo, like Back; "bar": a plain icon in a top bar.
 * onMessage gets what happened ("Added to your grocery list.", ...).
 */
export function RecipeActions({
  data,
  recipe,
  factor,
  soundsGood,
  share,
  onMessage,
  look,
  adapt = null,
}: {
  data: DataContainer;
  recipe: Recipe;
  factor: number;
  soundsGood: SoundsGood;
  share: () => void;
  onMessage: (m: string) => void;
  look: 'hero' | 'bar';
  /** "Adapt to my preferences" (only while Advanced features has it on); null = not in the menu. */
  adapt?: (() => void) | null;
}) {
  const t = useTheme();
  const anchor = useRef<HostInstance>(null);
  const [menuTop, setMenuTop] = useState<number | null>(null);
  const [day, setDay] = useState(false);

  const open = (): void => {
    const v = anchor.current;
    if (v === null) return setMenuTop(space.xl * 3);
    v.measureInWindow((_x, y, _w, h) => setMenuTop(y + h + space.xs));
  };
  const close = (): void => setMenuTop(null);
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

  const hero = look === 'hero';
  return (
    <>
      <Pressable
        ref={anchor}
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel="Recipe actions: add to a day, grocery list, Sounds good, favorite, share"
        hitSlop={hero ? 0 : 8}
        style={({ pressed }) => [styles.button, hero ? styles.heroSize : styles.barSize, { backgroundColor: '#FFFFFF', opacity: pressed ? 0.85 : 1 }]}
      >
        <Image source={CHEF_HAT} style={[hero ? styles.heroHat : styles.barHat, { tintColor: t.primary }]} accessibilityIgnoresInvertColors />
      </Pressable>

      <Modal visible={menuTop !== null} transparent statusBarTranslucent animationType="fade" onRequestClose={close}>
        <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close" />
        <View style={[styles.menu, { top: menuTop ?? 0, backgroundColor: t.surface }]}>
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
  // A white round button: the same as Back on the photo, smaller in a top bar.
  button: { alignItems: 'center', justifyContent: 'center', elevation: 2 },
  heroSize: { width: 56, height: 56, borderRadius: 28 },
  barSize: { width: 40, height: 40, borderRadius: 20, marginHorizontal: space.xs },
  heroHat: { width: 38, height: 38 },
  barHat: { width: 28, height: 28 },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
  menu: { position: 'absolute', right: space.sm, minWidth: 260, borderRadius: radius.md, paddingVertical: space.sm, elevation: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.lg, paddingVertical: space.md },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.md, paddingBottom: space.xl },
  flash: { position: 'absolute', right: space.lg, left: space.lg, bottom: space.lg + 64 + space.sm, alignItems: 'center', borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md, elevation: 8 },
});
