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
import { Component, useState, type ComponentType, type ReactNode } from 'react';
import { Image as RNImage, Platform, type ImageSourcePropType, type ImageStyle, type StyleProp } from 'react-native';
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
  /** The panel's colour while the photo loads (a tint, as the letter tile's). */
  placeholderColor?: string | undefined;
  /** React Native's Image only (the fallback): Android's decode at the box's size, as before. */
  resizeMethod?: 'auto' | 'resize' | 'scale' | undefined;
  accessibilityLabel?: string | undefined;
  accessibilityIgnoresInvertColors?: boolean | undefined;
}

/** React Native's Image with exactly the props the screens gave it before expo-image. */
function Plain(p: PhotoImageProps) {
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
        {...(p.accessibilityLabel !== undefined ? { accessibilityLabel: p.accessibilityLabel } : {})}
        {...(p.accessibilityIgnoresInvertColors !== undefined ? { accessibilityIgnoresInvertColors: p.accessibilityIgnoresInvertColors } : {})}
      />
    </FallBack>
  );
}
