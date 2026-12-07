// Todd's changes (2026-11-30): one + button at the bottom right of the recipe page, just above Start cooking, that
// pops up everything you do with a recipe besides cooking it: Add to a day (the plan's own AddToDay sheet), Sounds
// good (the family's wishes, the thumb Flutter's SoundsGoodButton used), the favourite heart, Share, Add tags (RecipeTags), and Adapt to my
// preferences (from under Simplify). No Add to grocery list: Todd (2026-11-30), "in a recipe, you shouldn't add to
// grocery list - that happens from meal plan". It went through a chef's hat (beside
// Feedback, then white with red lines) before Todd settled on "a plus sign (red background, white plus)" "above the
// ladle". What happened shows for a few seconds just above the buttons.
import { type DataContainer, type Recipe } from '@coquina/core';
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View, type HostInstance } from 'react-native';
import { Icon, type IconName } from '../icons';
import { SOUNDS_GOOD_ON } from '../features';
import { Text } from '../typography';
import { navBarInset, radius, shortScreen, space, useTheme } from '../theme';
import { AddToDay, AddToDaySheet, type PlanOnDay } from './AddToDay';
import { RecipeTags } from './RecipeTags';
import { PickMenu } from '../faces';
import type { CopyTo } from './CopyTo';

const FLASH_MS = 3500;
/** The + and Start cooking at the bottom right: a little larger than the old 64. */
export const FAB_SIZE = shortScreen ? 56 : 72;
/** The icons inside the two round buttons, kept in proportion on a short phone. */
export const fabIcon = (full: number): number => (shortScreen ? Math.round(full * 0.78) : full);

/** Sounds good: a promise of what to tell the person, or null when the app has no cloud (signed out). */
export type SoundsGood = ((r: Recipe) => Promise<string>) | null;

/** One more row in the + menu (a family recipe's Remove, approvals). */
export interface MenuItem {
  readonly icon: IconName;
  readonly label: string;
  readonly run: () => void;
}

/** The + at the bottom right, above Start cooking. onMessage gets what happened ("Added to favorites.", ...). */
export function RecipeActions({
  data,
  recipe,
  factor,
  soundsGood,
  share,
  onMessage,
  adapt = null,
  copyTo = null,
  shared = null,
  onSignIn = null,
}: {
  /** Opens Account and settings to sign in (Sounds good asks for it when signed out); null = not offered. */
  onSignIn?: (() => void) | null;
  /** A family box or group recipe (Todd 2026-12-01): Add to a day goes through plan when given (it shares the recipe
   * so it opens from the plan); the heart is your own mark on it (toggleFavorite); Add tags is left out (tags change
   * with Edit); menu rows are added. */
  shared?: { plan?: PlanOnDay; menu: readonly MenuItem[]; toggleFavorite: () => void } | null;
  data: DataContainer;
  recipe: Recipe;
  factor: number;
  soundsGood: SoundsGood;
  share: () => void;
  onMessage: (m: string) => void;
  /** "Adapt to my preferences" (only while Advanced features has it on); null = not in the menu. */
  adapt?: (() => void) | null;
  /** Todd (2026-12-01): "Copy to…" (was Pull into my box / Add to family recipes): picks a box, answers with what to
   * tell the person. Null or no destinations = not in the menu. */
  copyTo?: CopyTo | null;
}) {
  const t = useTheme();
  const anchor = useRef<HostInstance>(null);
  // The button's top in the window; the menu opens just above it, measured from the bottom of the full-screen modal.
  const [anchorY, setAnchorY] = useState<number | null>(null);
  const [modalH, setModalH] = useState<number | null>(null);
  const [day, setDay] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);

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
  const wish = (): void => {
    // Signed out (bug hunt 2026-12-02: the tap did nothing you could see): say what it needs, with the way there.
    if (data.auth.signedInUser.value === null && onSignIn !== null) {
      Alert.alert('Sounds good', 'Sign in to use Sounds good with your family.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Sign in', onPress: onSignIn },
      ]);
      return;
    }
    if (soundsGood === null) {
      onMessage('Sounds good shares a recipe with your family. Sign in and join a family to use it.');
      return;
    }
    void soundsGood(recipe).then(onMessage);
  };
  const favorite = (): void => {
    if (shared !== null) shared.toggleFavorite();
    else data.recipes.toggleFavorite(recipe.id);
    onMessage(recipe.favorite ? 'Removed from favorites.' : 'Added to favorites.');
  };

  return (
    <>
      <Pressable
        ref={anchor}
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={SOUNDS_GOOD_ON ? 'Recipe actions: add to a day, Sounds good, favorite, share, tags' : 'Recipe actions: add to a day, favorite, share, tags'}
        style={({ pressed }) => [styles.button, { backgroundColor: t.primary, opacity: pressed ? 0.85 : 1 }]}
      >
        <Icon name="add_rounded" size={fabIcon(48)} color={t.onPrimary} />
      </Pressable>

      <Modal visible={anchorY !== null} transparent statusBarTranslucent animationType="fade" onRequestClose={close}>
        <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close" onLayout={(e) => setModalH(e.nativeEvent.layout.height)} />
        <View style={[styles.menu, { bottom: modalH !== null && anchorY !== null ? modalH - anchorY + space.sm : space.lg + FAB_SIZE + space.sm, backgroundColor: t.surface }]}>
          <MenuRow icon="calendar_month_rounded" label="Add to a day" onPress={pick(() => setDay(true))} />
          {SOUNDS_GOOD_ON && <MenuRow icon="thumb_up_alt_outlined" label="Sounds good" onPress={pick(wish)} />}
          <MenuRow icon={recipe.favorite ? 'favorite_rounded' : 'favorite_border_rounded'} label={recipe.favorite ? 'Remove from favorites' : 'Add to favorites'} onPress={pick(favorite)} />
          <MenuRow icon="ios_share_rounded" label="Share" onPress={pick(share)} />
          {shared === null && <MenuRow icon="sell_outlined" label="Add tags" onPress={pick(() => setTagging(true))} />}
          {shared?.menu.map((m) => <MenuRow key={m.label} icon={m.icon} label={m.label} onPress={pick(m.run)} />)}
          {copyTo !== null && copyTo.options.length > 0 && <MenuRow icon="menu_book_rounded" label={copyBusy ? 'Copying…' : 'Copy to…'} onPress={pick(() => !copyBusy && setCopying(true))} />}
          {adapt !== null && <MenuRow icon="tune_rounded" label="Adapt to my preferences" onPress={pick(adapt)} />}
        </View>
      </Modal>

      {copyTo !== null && (
        <PickMenu
          visible={copying}
          title="Copy to"
          options={copyTo.options}
          onPick={(key) => {
            setCopyBusy(true);
            void copyTo
              .run(key)
              .then(onMessage)
              .finally(() => setCopyBusy(false));
          }}
          onClose={() => setCopying(false)}
        />
      )}

      <Modal visible={tagging} transparent animationType="slide" onRequestClose={() => setTagging(false)}>
        <Pressable style={styles.scrim} onPress={() => setTagging(false)} accessibilityLabel="Close" />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheetWrap} pointerEvents="box-none">
          <View style={[styles.tagSheet, { backgroundColor: t.surface }]}>{tagging && <RecipeTags data={data} recipe={recipe} onDone={() => setTagging(false)} />}</View>
        </KeyboardAvoidingView>
      </Modal>

      <AddToDaySheet visible={day} onClose={() => setDay(false)}>
        <AddToDay
          data={data}
          recipe={recipe}
          factor={factor}
          plan={shared?.plan}
          onDone={(m) => {
            setDay(false);
            if (m !== null) onMessage(m);
          }}
        />
      </AddToDaySheet>
    </>
  );
}

/** What a + choice did, for a few seconds. Sits just above Start cooking, where the person is looking. */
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
  // Red with a white +, the same shape as Start cooking under it.
  button: { width: FAB_SIZE, height: FAB_SIZE, borderRadius: 20, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
  menu: { position: 'absolute', right: space.sm, minWidth: 260, borderRadius: radius.md, paddingVertical: space.sm, elevation: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.lg, paddingVertical: space.md },
  sheetWrap: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' },
  tagSheet: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, paddingBottom: space.xl + navBarInset },
  flash: { position: 'absolute', right: space.lg, left: space.lg, bottom: space.lg + 2 * FAB_SIZE + space.md + space.sm, alignItems: 'center', borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md, elevation: 8 },
});
