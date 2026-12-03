// Shared pieces: the tab screens' red top bar, a recipe's photo (or its letter tile), chips and buttons.
import { FamilyBoxLists, FetchTicket, photoSizeForPixels, RecipePhotos, SamplePhotos, type CloudPhotos, type FamilyPhotos, type PhotoSize, type Recipe } from '@coquina/core';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Dimensions, PixelRatio, Platform, Pressable, StatusBar, StyleSheet, View, type ImageSourcePropType } from 'react-native';
import { Icon } from './icons';
import { PhotoImage } from './photoImage';
import { display, Text } from './typography';
import { FeedbackButton } from './feedback';
import { BRAND, navBarInset, ON_BRAND, radius, space, useTheme } from './theme';
import { useScreenVisible } from './hooks';
import { useBackStep } from './shellBar';

const SAMPLE_ASSETS: Record<string, ImageSourcePropType> = {
  sample_tomato_soup: require('../../assets/samples/sample_tomato_soup.webp'),
  sample_shakshuka: require('../../assets/samples/sample_shakshuka.webp'),
  sample_banana_bread: require('../../assets/samples/sample_banana_bread.webp'),
};

/** What an image loads for a photo: the bundled asset for a sample, a file or web uri, or null (the letter tile). */
export function photoSource(photo: string | null): ImageSourcePropType | null {
  const sample = SamplePhotos.nameOf(photo);
  if (sample !== null) return SAMPLE_ASSETS[sample] ?? null;
  const usable = RecipePhotos.usable(photo);
  if (usable === null) return null;
  const p = usable.trim();
  return { uri: p.startsWith('/') ? `file://${p}` : p };
}

/** Backed-up photos that are not on this phone (set once the cloud exists; null = only local photos). */
let cloudPhotos: CloudPhotos | null = null;
export function setCloudPhotos(c: CloudPhotos | null): void {
  cloudPhotos = c;
}

/** Family box photos (set once the cloud exists): fetched once through the server, kept in the cache. */
let familyPhotos: FamilyPhotos | null = null;
export function setFamilyPhotos(f: FamilyPhotos | null): void {
  familyPhotos = f;
}

/** The box whose photos a recipe page shows (2026-12-03): the family box's or a Friend Group's id, set by the box
 * recipe page (FamilyParts.tsx FamilyBoxRecipeScreen) for the hero, its early smaller copy and any tile on it. Without
 * it (null: the Recipes tab, Rate) a family photo is the box showing's. A Friend Group recipe opened from the Plan tab or
 * by mealtime open, while the Recipes tab last showed the family box, used to look in the family box and show a letter
 * tile. */
export const FamilyPhotoBox = createContext<string | null>(null);

/** A family box photo as an image source: a cached file, or a website photo's address. */
const familySource = (p: string | null): ImageSourcePropType | null => (p === null ? null : { uri: /^https:\/\//i.test(p) ? p : `file://${p}` });

/** A family box recipe's photo (FAMILY_PHOTO_REF) at [size]: from the cache, else fetched while shown. */
function useFamilyPhoto(id: string | null, size: PhotoSize): ImageSourcePropType | null {
  const box = useContext(FamilyPhotoBox) ?? undefined;
  const [got, setGot] = useState<string | null>(() => (id === null || familyPhotos === null ? null : familyPhotos.cached(id, size, box)));
  useEffect(() => {
    if (id === null || familyPhotos === null) return setGot(null);
    const here = familyPhotos.cached(id, size, box);
    if (here !== null) return setGot(here);
    setGot(null);
    let live = true;
    void familyPhotos.fetch(id, size, box).then((p) => live && setGot(p));
    return () => {
      live = false;
    };
  }, [id, size, box]);
  return familySource(got);
}

/** The local file of a backed-up photo for the backup zip: this phone's cached copy, else downloaded once (and kept in
 * the cache, so the screens and the next backup reuse it). null when signed out, offline or gone. */
export function backedUpPhotoFile(ref: string): Promise<string | null> {
  if (cloudPhotos === null) return Promise.resolve(null);
  const here = cloudPhotos.cached(ref);
  return here !== null ? Promise.resolve(here) : cloudPhotos.fetch(ref);
}

/** A recipe's photo: its own (file, web, sample), else the backed-up copy of a photo another phone took
 * (CloudPhotos: downloaded while shown, kept in the cache), else null for the letter tile.
 * size (2026-12-02, photos ready for scale; core photoSizes.ts): which copy a downloaded photo comes as. Tiles and
 * grids ask 'small' (RecipeTile: by its size on screen), the recipe page and Rate 'medium'; the server's thumbnails are about a
 * tenth and a third of the original's bytes. A photo on this phone (or a website's) is shown as it is. */
export function useRecipePhoto(recipe: Pick<Recipe, 'photo' | 'photoRef'>, size: PhotoSize = 'original'): ImageSourcePropType | null {
  const own = photoSource(recipe.photo);
  const familyId = own === null ? FamilyBoxLists.photoIdOf(recipe.photoRef) : null;
  const family = useFamilyPhoto(familyId, size);
  const ref = own === null && familyId === null ? recipe.photoRef : null;
  const [fetched, setFetched] = useState<string | null>(() => (ref === null || cloudPhotos === null ? null : cloudPhotos.cached(ref, size)));
  useEffect(() => {
    if (ref === null || cloudPhotos === null) return setFetched(null);
    const here = cloudPhotos.cached(ref, size);
    if (here !== null) return setFetched(here);
    setFetched(null);
    const ticket = new FetchTicket();
    let live = true;
    void cloudPhotos.fetch(ref, ticket, size).then((f) => live && setFetched(f));
    return () => {
      live = false;
      ticket.cancel();
    };
  }, [ref, size]);
  if (own !== null) return own;
  if (familyId !== null) return family;
  return fetched === null ? null : { uri: `file://${fetched}` };
}

/** A smaller copy of a recipe's photo than [size] that is already on this phone (the 384 px thumbnail a list showed, for
 * the recipe page's and Rate's 768 px one), to show at once while [size] loads; null when there is none. It never
 * downloads anything and makes no server call: only backed-up and family box photos have smaller copies (a photo of the
 * phone's own, a website's or a sample is shown as it is, so has none). Faster recipe pages, 2026-12-02. */
export function useSmallerPhoto(recipe: Pick<Recipe, 'photo' | 'photoRef'>, size: PhotoSize): ImageSourcePropType | null {
  const own = photoSource(recipe.photo) !== null;
  const ref = recipe.photoRef;
  const box = useContext(FamilyPhotoBox) ?? undefined;
  // Looked up once per photo and size (the page re-renders often; each look is a file check).
  return useMemo(() => {
    if (own || size === 'small') return null;
    const familyId = FamilyBoxLists.photoIdOf(ref);
    if (familyId !== null) return familySource(familyPhotos?.cachedSmaller(familyId, size, box) ?? null);
    const f = ref === null ? null : (cloudPhotos?.cachedSmaller(ref, size) ?? null);
    return f === null ? null : { uri: `file://${f}` };
  }, [own, ref, size, box]);
}

/** iPhones with a Home button (SE, 6 to 8 and their Plus models, all under 800 points tall) have a 20-point status bar,
 * not the notch's 44 to 59, so 48 left an empty red band over every bar there. Every iPhone with a notch or Dynamic
 * Island is 812 points or taller and keeps 48, as before. */
const IOS_STATUS_BAR = Dimensions.get('screen').height < 800 ? 20 : 48;
export const topInset = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : IOS_STATUS_BAR;

/** A full-screen Modal's screen, kept above Android's navigation bar. A Modal is a window of its own, edge to edge like
 * the app, so the room App leaves at the bottom does not reach into it. No change on iPhone (navBarInset is 0). */
export function AboveNavBar({ children }: { children: ReactNode }) {
  const t = useTheme();
  if (navBarInset === 0) return <>{children}</>;
  return <View style={{ flex: 1, paddingBottom: navBarInset, backgroundColor: t.background }}>{children}</View>;
}

export function TabBar({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <View style={[styles.bar, { paddingTop: topInset + space.sm }]}>
      {/* A narrow phone or large text: the title shrinks to fit beside the bar's buttons (PANTRY showed as "PAN..."
          at 360 dp with large text); where it fits, nothing changes. */}
      <Text style={styles.barTitle} accessibilityRole="header" accessibilityLabel={title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
        {title.toUpperCase()}
      </Text>
      {right}
      <FeedbackButton screen={title} color={ON_BRAND} />
    </View>
  );
}

/** The bar over a screen, with its back arrow. Android's Back does what the arrow does (core misc/shellBack.ts), unless
 * [onSystemBack] says otherwise (the in-app browser goes back in its history first). Not while the screen is a tab
 * kept alive out of sight. */
export function BackBar({ title, onBack, right, onSystemBack }: { title: string; onBack: () => void; right?: ReactNode; onSystemBack?: () => void }) {
  const t = useTheme();
  const visible = useScreenVisible();
  useBackStep(visible ? (onSystemBack ?? onBack) : null);
  return (
    <View style={[styles.backBar, { paddingTop: topInset + space.sm, backgroundColor: t.surface, borderBottomColor: t.outlineVariant }]}>
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" hitSlop={12} style={styles.backButton}>
        <Icon name="arrow_back_rounded" size={26} color={t.onSurface} />
      </Pressable>
      <Text style={[styles.backTitle, { color: t.onSurface }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} accessibilityRole="header" accessibilityLabel={title}>
        {title.toUpperCase()}
      </Text>
      {right}
      <FeedbackButton screen={title} color={t.onSurface} />
    </View>
  );
}

export function RecipeTile({ recipe, size }: { recipe: Recipe; size: number }) {
  const t = useTheme();
  // The smallest thumbnail that fills the tile on this screen: small for rows and the grid, medium for a big one.
  const src = useRecipePhoto(recipe, photoSizeForPixels(size * PixelRatio.get()));
  // Drawn by expo-image (store build 1013; photoImage.tsx): decoded at the tile's size, kept in memory for scrolling
  // back, and keyed by the recipe so a reused list cell never shows the previous recipe's photo. The tint while it
  // loads is the letter tile's. resize: React Native's Image (a build without expo-image) decodes at the tile's size on
  // Android, as before.
  if (src !== null)
    return (
      <PhotoImage
        source={src}
        resizeMethod="resize"
        style={{ width: size, height: size, borderRadius: 14 }}
        recyclingKey={recipe.id}
        placeholderColor={t.primaryContainer}
        accessibilityIgnoresInvertColors
      />
    );
  const letter = (recipe.title.trim()[0] ?? '?').toUpperCase();
  return (
    <View style={[styles.tile, { width: size, height: size, backgroundColor: t.primaryContainer }]}>
      <Text style={{ color: t.onPrimaryContainer, fontSize: size * 0.42, fontWeight: '700' }}>{letter}</Text>
    </View>
  );
}

export function Chip({ label, selected, onPress }: { label: string; selected?: boolean; onPress?: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: selected ?? false }}
      style={[styles.chip, { borderColor: selected ? t.primary : t.outlineVariant, backgroundColor: selected ? t.primaryContainer : t.surface }]}
    >
      <Text style={{ color: selected ? t.onPrimaryContainer : t.onSurface, fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
}

export function Button({ label, onPress, kind = 'filled' }: { label: string; onPress: () => void; kind?: 'filled' | 'outlined' }) {
  const t = useTheme();
  const filled = kind === 'filled';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: filled ? t.primary : 'transparent', borderColor: t.primary, opacity: pressed ? 0.8 : 1 },
      ]}
    >
      <Text style={{ color: filled ? t.onPrimary : t.primary, fontWeight: '600', fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

export function Empty({ title, body }: { title: string; body: string }) {
  const t = useTheme();
  return (
    <View style={styles.empty}>
      <Text style={[styles.emptyTitle, { color: t.onSurface }]}>{title}</Text>
      <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', fontSize: 15 }}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { backgroundColor: BRAND, paddingLeft: space.lg, paddingRight: 6, minHeight: 56, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center' },
  barTitle: { color: ON_BRAND, ...display.tabTitle, flex: 1 },
  backBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.sm, paddingBottom: space.sm, minHeight: 56 },
  backButton: { paddingHorizontal: space.sm },
  backArrow: { fontSize: 34, lineHeight: 34 },
  backTitle: { flex: 1, ...display.screenTitle, marginLeft: space.xs },
  tile: { borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  chip: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, marginRight: space.sm },
  button: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: 10, alignItems: 'center' },
  empty: { padding: space.xl, alignItems: 'center', gap: space.sm },
  emptyTitle: { fontSize: 18, fontWeight: '600' },
});
