// The Flutter app's type (lib/design/type.dart): Nunito Sans for everything, Anton (always upper case) for screen and
// section titles. Every screen imports Text and TextInput from here instead of react-native, so the font is set in one
// place; a style that names its own fontFamily still wins. Sizes are the mockup's times Flutter's textScale (1.12).
import type { ComponentProps } from 'react';
import { Text as RNText, TextInput as RNTextInput, type TextStyle } from 'react-native';

export const BODY_FONT = 'NunitoSans';
export const DISPLAY_FONT = 'Anton';

/** Flutter scaledSize: base x 1.12, rounded to the nearest 0.5. */
export const scaled = (base: number): number => Math.round(base * 1.12 * 2) / 2;

const body: TextStyle = { fontFamily: BODY_FONT };

export function Text(props: ComponentProps<typeof RNText>) {
  return <RNText {...props} style={[body, props.style]} />;
}

export function TextInput(props: ComponentProps<typeof RNTextInput>) {
  return <RNTextInput {...props} style={[body, props.style]} />;
}

/** Flutter's Anton slots: headlineLarge (tab title 26), headlineMedium (recipe title 27), headlineSmall (sub-screen
 * title 21), titleLarge (sheet 19), titleMedium (section 18). Anton has one weight: never pair it with fontWeight. */
export const display = {
  tabTitle: { fontFamily: DISPLAY_FONT, fontSize: scaled(26), lineHeight: scaled(26) * 1.1, letterSpacing: 0.35 },
  recipeTitle: { fontFamily: DISPLAY_FONT, fontSize: scaled(27), lineHeight: scaled(27) * 1.05, letterSpacing: 0.35 },
  screenTitle: { fontFamily: DISPLAY_FONT, fontSize: scaled(21), lineHeight: scaled(21) * 1.1, letterSpacing: 0.3 },
  sheetTitle: { fontFamily: DISPLAY_FONT, fontSize: scaled(19), lineHeight: scaled(19) * 1.1, letterSpacing: 0.25 },
  section: { fontFamily: DISPLAY_FONT, fontSize: scaled(18), lineHeight: scaled(18) * 1.1, letterSpacing: 0.25 },
} satisfies Record<string, TextStyle>;
