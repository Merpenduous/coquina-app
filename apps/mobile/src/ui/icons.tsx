// Icons in place of the emoji the first screens used: Material Design glyphs, the family the Flutter app draws with
// (Icons.* / Material Symbols), from @expo/vector-icons' MaterialCommunityIcons, which has the outlined and filled
// pairs the nav bar switches between.
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';

export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export function Icon({ name, size = 24, color, label }: { name: IconName; size?: number; color: string; label?: string }) {
  return (
    <MaterialCommunityIcons
      name={name}
      size={size}
      color={color}
      accessibilityLabel={label}
      accessibilityElementsHidden={label === undefined}
      importantForAccessibility={label === undefined ? 'no-hide-descendants' : 'auto'}
    />
  );
}
