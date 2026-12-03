// The app's on/off switch: React Native's, in the brand's colours (bug hunt 2026-12-02: Android's default teal was off
// brand on Add to a day, Settings and the scanner). On: the brand red track with a white thumb; off: a grey thumb on a
// pale track, as Material 3 draws it. Read out as a switch; every use names itself with accessibilityLabel (bug hunt
// 2026-12-03: Metric units and Advanced features for me were read as an unnamed switch).
import type { ComponentProps } from 'react';
import { Switch as RNSwitch } from 'react-native';
import { useTheme } from './theme';

export function Switch(props: ComponentProps<typeof RNSwitch>) {
  const t = useTheme();
  const on = props.value === true;
  return (
    <RNSwitch
      accessibilityRole="switch"
      trackColor={{ false: t.surfaceContainerHigh, true: t.primary }}
      thumbColor={props.disabled ? t.outlineVariant : on ? t.onPrimary : t.outline}
      ios_backgroundColor={t.surfaceContainerHigh}
      {...props}
    />
  );
}
