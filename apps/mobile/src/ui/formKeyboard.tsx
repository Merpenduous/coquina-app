// A form screen's body: room for the keyboard, a way to close it, and a place for the button that must stay in reach
// while typing. The rule and the tester's report behind it are core misc/formKeyboard.ts.
import { FormKeyboard } from '@coquina/core';
import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View, type ScrollViewProps } from 'react-native';
import { Text } from './typography';
import { space, useTheme } from './theme';

/** True while the on-screen keyboard is up. */
export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const on = FormKeyboard.events(Platform.OS);
    const show = Keyboard.addListener(on.show, () => setUp(true));
    const hide = Keyboard.addListener(on.hide, () => setUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return up;
}

/**
 * Everything under a form screen's bar. The body ends where the keyboard starts; under it, always in sight, sit a
 * "Hide keyboard" button (while the keyboard is up) and [footer]: the button for the next step, on a screen where the
 * person must reach it while typing.
 */
export function FormBody({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const t = useTheme();
  const hide = FormKeyboard.hideButton({ keyboardUp: useKeyboardUp() });
  return (
    <KeyboardAvoidingView behavior={FormKeyboard.avoiding()} style={styles.fill}>
      {children}
      {(hide || footer !== undefined) && (
        <View style={[styles.footer, { backgroundColor: t.surface, borderTopColor: t.outlineVariant }]}>
          {hide && (
            <Pressable onPress={() => Keyboard.dismiss()} accessibilityRole="button" hitSlop={8} style={styles.hide}>
              <Text style={{ color: t.primary, fontWeight: '600', fontSize: 15 }}>Hide keyboard</Text>
            </Pressable>
          )}
          {footer}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

/** A form's scrolling part, inside a FormBody: a tap on a button works with the keyboard up, and on an iPhone a drag
 * down pushes the keyboard away. */
export function FormScroll(props: ScrollViewProps) {
  return <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode={FormKeyboard.dismissMode(Platform.OS)} {...props} style={[styles.fill, props.style]} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  hide: { alignSelf: 'flex-end', paddingVertical: space.xs, paddingHorizontal: space.sm },
});
