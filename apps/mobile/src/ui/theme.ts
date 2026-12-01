// Colour, spacing and type tokens, from coquina_flutter lib/design (colors.dart copied Color.kt, which copied the
// approved mockup). Screens go through useTheme(), so light and dark stay in step.
import { Dimensions, Platform, useColorScheme } from 'react-native';

/** Tomato red: top bars on tab screens and big fills. Same in both themes; text on it is white. */
export const BRAND = '#F0493E';
export const ON_BRAND = '#FFFFFF';

export interface Palette {
  readonly primary: string;
  readonly onPrimary: string;
  readonly primaryContainer: string;
  readonly onPrimaryContainer: string;
  readonly tertiary: string;
  readonly tertiaryContainer: string;
  readonly background: string;
  readonly onBackground: string;
  readonly surface: string;
  readonly onSurface: string;
  readonly onSurfaceVariant: string;
  readonly surfaceContainerLow: string;
  readonly surfaceContainer: string;
  readonly surfaceContainerHigh: string;
  readonly outline: string;
  readonly outlineVariant: string;
  readonly error: string;
}

const light: Palette = {
  primary: '#D7382D',
  onPrimary: '#FFFFFF',
  primaryContainer: '#FDE4E1',
  onPrimaryContainer: '#7E1D15',
  tertiary: '#8A5A00',
  tertiaryContainer: '#F7E9CC',
  background: '#FFFFFF',
  onBackground: '#1E1E1E',
  surface: '#FFFFFF',
  onSurface: '#1E1E1E',
  onSurfaceVariant: '#575757',
  surfaceContainerLow: '#F8F6F4',
  surfaceContainer: '#F2EFEC',
  surfaceContainerHigh: '#EEEAE6',
  outline: '#86817C',
  outlineVariant: '#E3DED9',
  error: '#A23B2E',
};

const dark: Palette = {
  primary: '#FF8A7F',
  onPrimary: '#3A0905',
  primaryContainer: '#4A2420',
  onPrimaryContainer: '#FFD9D4',
  tertiary: '#E8C27A',
  tertiaryContainer: '#3A2C10',
  background: '#141211',
  onBackground: '#ECE7E3',
  surface: '#141211',
  onSurface: '#ECE7E3',
  onSurfaceVariant: '#C4BDB7',
  surfaceContainerLow: '#1C1A18',
  surfaceContainer: '#211E1C',
  surfaceContainerHigh: '#2B2826',
  outline: '#958F8A',
  outlineVariant: '#3A3633',
  error: '#FFB4A8',
};

export function useTheme(): Palette {
  return useColorScheme() === 'dark' ? dark : light;
}

/** A short phone (under 720 dp tall: 16:9 Androids, iPhone SE / 6 to 8). Its tab bar and big round buttons are a little
 * smaller so they don't cover a third of the screen; every taller phone, which is every current one, keeps the full
 * sizes. Read once at start (the app is portrait only). */
export const shortScreen = Dimensions.get('window').height < 720;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;

/** The height of Android's navigation bar on this phone, read once at start from react-native-safe-area-context
 * (build 1010 and up). 48 dp, the 3-button bar's standard height, if it cannot be read. */
function androidNavBarHeight(): number {
  try {
    // Required here, never imported at the top: the library is linked on Android only (package.json excludes it from
    // iPhone autolinking so the iPhone's runtime fingerprint, and its over-the-air updates, stay as they were).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lib = require('react-native-safe-area-context') as { initialWindowMetrics: { insets: { bottom: number } } | null };
    const bottom = lib.initialWindowMetrics?.insets.bottom;
    if (typeof bottom === 'number' && bottom >= 0) return bottom;
  } catch {
    // fall through
  }
  return 48;
}

/** Room kept clear at the bottom of the screen for Android's navigation bar (the back / home / recent buttons, or the
 * gesture handle). Android 15 and up draw every app edge to edge, so without it the tab bar and every bottom button
 * sit under that bar (a tester's Galaxy S25 FE, 2.0.0 (1009)). It is this phone's real bar height (0 when the
 * phone hides it), read when the app starts, so switching between buttons and gestures takes effect on the next
 * start. iPhone: 0, so its layout is unchanged. */
export const navBarInset = Platform.OS === 'android' ? androidNavBarHeight() : 0;
