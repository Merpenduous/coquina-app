// Phase 7 (iPhone): "Continue with Apple" (Flutter features/common/apple_sign_in_button.dart). App Review guideline
// 4.8: an app that offers Google sign-in on iOS must offer Sign in with Apple at least as prominently, so it goes
// first. Apple's own button (black on light, white on dark), at the app's 48 pt pill height. Shown only where the auth
// service offers it (iOS builds with Firebase), so Android layouts are untouched.
import type { AuthService } from '@coquina/core';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useColorScheme } from 'react-native';

export function AppleSignInButton({ auth, onPress }: { auth: AuthService; onPress: () => void }) {
  const dark = useColorScheme() === 'dark';
  if (!auth.appleSignInAvailable) return null;
  return (
    <AppleAuthentication.AppleAuthenticationButton
      buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
      buttonStyle={dark ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
      cornerRadius={24}
      style={{ height: 48, alignSelf: 'stretch' }}
      onPress={onPress}
    />
  );
}
