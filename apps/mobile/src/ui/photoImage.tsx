// Recipe photos drawn by expo-image (2026-12-02, store build 1013; Todd approved "faster photo loading").
//
// NEEDS A STORE BUILD: expo-image is a native module. It is looked up lazily, and anything that goes wrong (a binary
// without it, the module failing to load, the view throwing while it renders) falls back to React Native's Image with
// the same props as before, so this JS never crashes a build that cannot draw with it.
//
// What expo-image adds over React Native's Image:
//   - a memory cache of decoded photos, so a tile scrolled back into view, or the recipe page opened from its tile,
//     shows at once instead of decoding the file again;
//   - a disk cache for website photos (https), which before relied on the platform's HTTP cache. Photos the app keeps
//     itself (its own, the backed-up copies CloudPhotos downloads, family box photos, the bundled samples) are already
//     files on this phone (core photo/cloudPhotos.ts and family/familyPhotos.ts keep the 384 / 768 px thumbnails and
//     originals in the cache folder), so they are cached in memory only, never copied a second time to disk;
//   - photos decoded at the size they are shown (Android's resizeMethod="resize" did this before; iPhone now too);
//   - recyclingKey: a tile handed a different recipe drops the old photo at once instead of showing it until the new
//     one loads; priority: the photo the person is looking at (the recipe page, Rate's card) loads first;
//   - a short fade in over a tinted panel instead of popping in on a blank one.
// Which photo is shown (the size, the thumbnail's fallback to the original, offline, the letter tile) is decided before
// this, exactly as before; this only draws it.
//
// Faster recipe pages (2026-12-02, Todd approved; JS only): a screen may hand a `placeholder`, a smaller copy of the same
// photo that is already on this phone (the 384 px thumbnail the lists showed; components.tsx useSmallerPhoto, which
// never downloads anything for it). It shows at once, and the larger photo fades in over it when it has loaded:
// expo-image's own placeholder (fitted as the photo is, so nothing jumps), or with React Native's Image (a build without
// expo-image) the small one underneath and the large one fading in on top.
import { Component, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Animated, Image as RNImage, Platform, StyleSheet, View, type ImageSourcePropType, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import type { ImageProps as ExpoImageProps } from 'expo-image';

type ExpoImageComponent = ComponentType<ExpoImageProps>;

/** expo-image's Image, or null to use React Native's (undefined: not looked up yet). */
let expoImage: ExpoImageComponent | null | undefined;

/** The expo-image component when this binary has its native module; null otherwise. Never throws. */
export function expoImageComponent(): ExpoImageComponent | null {
  if (expoImage !== undefined) return expoImage;
  expoImage = null;
  // Only the phone apps (the website is a separate codebase; the app's web preview keeps React Native's Image).
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return expoImage;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireOptionalNativeModule } = require('expo') as { requireOptionalNativeModule(name: string): unknown };
    // A binary from before build 1013 has no ExpoImage module: expo-image's own import would throw.
    if (requireOptionalNativeModule('ExpoImage') == null) return expoImage;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-image') as { Image?: ExpoImageComponent };
    expoImage = mod.Image ?? null;
  } catch {
    expoImage = null;
  }
  return expoImage;
}

/** For tests and the web preview: force React Native's Image (null) or a stand-in component. */
export function setExpoImageForTests(c: ExpoImageComponent | null | undefined): void {
  expoImage = c;
}

/** What a source shows, as a string (its uri, or the bundled asset's number): screens build a new source object on
 * every render, so sources are compared by this. */
export function sourceKey(source: ImageSourcePropType): string {
  if (typeof source === 'number') return `asset:${source}`;
  const uri = typeof source === 'object' && source !== null && !Array.isArray(source) ? (source as { uri?: unknown }).uri : undefined;
  return typeof uri === 'string' ? uri : '';
}

/** Website photos are cached on disk too; files already on this phone (and bundled samples) in memory only. */
export function cachePolicyFor(source: ImageSourcePropType): 'memory' | 'memory-disk' {
  return /^https?:\/\//i.test(sourceKey(source)) ? 'memory-disk' : 'memory';
}

const FADE_MS = 150;

export interface PhotoImageProps {
  source: ImageSourcePropType;
  style: StyleProp<ImageStyle>;
  /** How the photo fills its box: 'cover' (cropped to it, as React Native's default) unless said. */
  fit?: 'cover' | 'contain';
  /** The recipe (or other item) a recycled list cell is showing: a new key clears the old photo at once. */
  recyclingKey?: string | undefined;
  /** 'high' for the photo the person is looking at (the recipe page, Rate's card); lists keep 'normal'. */
  priority?: 'low' | 'normal' | 'high' | undefined;
  /** A smaller copy of the same photo already on this phone, shown until [source] has loaded (null/absent: none). */
  placeholder?: ImageSourcePropType | null | undefined;
  /** The panel's colour while the photo loads (a tint, as the letter tile's). */
  placeholderColor?: string | undefined;
  /** React Native's Image only (the fallback): Android's decode at the box's size, as before. */
  resizeMethod?: 'auto' | 'resize' | 'scale' | undefined;
  accessibilityLabel?: string | undefined;
  accessibilityIgnoresInvertColors?: boolean | undefined;
}

/** The placeholder, when there is one that is not the photo itself. */
function placeholderOf(p: PhotoImageProps): ImageSourcePropType | null {
  if (p.placeholder == null) return null;
  const k = sourceKey(p.placeholder);
  return k === '' || k === sourceKey(p.source) ? null : p.placeholder;
}

/** React Native's Image with exactly the props the screens gave it before expo-image (and, with a placeholder, the
 * small photo underneath while the large one loads). */
function Plain(p: PhotoImageProps) {
  // Mounted for any placeholder (even the photo itself, as a screen shows the small one until the large one is here),
  // so the small one stays put underneath when the large one arrives and fades in over it.
  if (p.placeholder != null && sourceKey(p.placeholder) !== '') return <Layered {...p} under={p.placeholder} />;
  return (
    <RNImage
      source={p.source}
      style={p.style}
      resizeMode={p.fit ?? 'cover'}
      {...(p.resizeMethod !== undefined ? { resizeMethod: p.resizeMethod } : {})}
      {...(p.accessibilityLabel !== undefined ? { accessibilityLabel: p.accessibilityLabel } : {})}
      {...(p.accessibilityIgnoresInvertColors !== undefined ? { accessibilityIgnoresInvertColors: p.accessibilityIgnoresInvertColors } : {})}
    />
  );
}

/** React Native's Image: [under] (the small copy) at once, [source] fading in over it when it has loaded. A large one
 * that never loads leaves the small one showing. */
function Layered(p: PhotoImageProps & { under: ImageSourcePropType }) {
  const fit = p.fit ?? 'cover';
  return (
    <View style={[p.style as StyleProp<ViewStyle>, styles.clip]} {...(p.accessibilityLabel !== undefined ? { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: p.accessibilityLabel } : {})}>
      <RNImage
        source={p.under}
        style={styles.fill}
        resizeMode={fit}
        {...(p.resizeMethod !== undefined ? { resizeMethod: p.resizeMethod } : {})}
        {...(p.accessibilityIgnoresInvertColors !== undefined ? { accessibilityIgnoresInvertColors: p.accessibilityIgnoresInvertColors } : {})}
      />
      {/* Keyed by the photo: a new one starts transparent again and fades in when it has loaded. */}
      <FadeIn key={sourceKey(p.source)} {...p} fit={fit} />
    </View>
  );
}

function FadeIn(p: PhotoImageProps) {
  const opacity = useRef(new Animated.Value(0)).current;
  return (
    <Animated.Image
      source={p.source}
      style={[styles.fill, { opacity }]}
      resizeMode={p.fit ?? 'cover'}
      onLoad={() => Animated.timing(opacity, { toValue: 1, duration: FADE_MS, useNativeDriver: Platform.OS !== 'web' }).start()}
      {...(p.resizeMethod !== undefined ? { resizeMethod: p.resizeMethod } : {})}
      {...(p.accessibilityIgnoresInvertColors !== undefined ? { accessibilityIgnoresInvertColors: p.accessibilityIgnoresInvertColors } : {})}
    />
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  fill: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
});

/** If expo-image throws while rendering, this photo (and every one after it) is drawn by React Native's Image. */
class FallBack extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(): void {
    expoImage = null;
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** A recipe photo: expo-image when this build has it, else React Native's Image as before. */
export function PhotoImage(p: PhotoImageProps) {
  // A photo expo-image could not draw (a file it cannot decode) gets one more try with React Native's Image, which
  // shows what it showed before (usually nothing, as before).
  const [failed, setFailed] = useState<string | null>(null);
  const ExpoImage = expoImageComponent();
  const key = sourceKey(p.source);
  if (ExpoImage === null || failed === key) return <Plain {...p} />;
  const style: StyleProp<ImageStyle> = p.placeholderColor === undefined ? p.style : [{ backgroundColor: p.placeholderColor }, p.style];
  // The small copy already on this phone (in expo-image's memory cache when a list just showed it): drawn at once, fitted
  // as the photo will be, and cross-faded (transition) to the photo when it has loaded.
  const small = placeholderOf(p);
  return (
    <FallBack fallback={<Plain {...p} />}>
      <ExpoImage
        source={p.source as ExpoImageProps['source']}
        style={style as ExpoImageProps['style']}
        contentFit={p.fit ?? 'cover'}
        cachePolicy={cachePolicyFor(p.source)}
        transition={FADE_MS}
        recyclingKey={p.recyclingKey ?? null}
        priority={p.priority ?? 'normal'}
        onError={() => setFailed(key)}
        {...(small !== null ? { placeholder: small as ExpoImageProps['placeholder'], placeholderContentFit: p.fit ?? 'cover' } : {})}
        {...(p.accessibilityLabel !== undefined ? { accessibilityLabel: p.accessibilityLabel } : {})}
        {...(p.accessibilityIgnoresInvertColors !== undefined ? { accessibilityIgnoresInvertColors: p.accessibilityIgnoresInvertColors } : {})}
      />
    </FallBack>
  );
}
