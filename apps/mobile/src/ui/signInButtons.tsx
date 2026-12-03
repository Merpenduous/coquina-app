// Sign in right where it is needed (bug hunt 2026-12-02: Settings > Family said "Sign in to share..." with no way to
// sign in there). The same buttons and messages as Account and settings: Sign in with Apple (iPhone) and Google.
import { AuthMessages, type AuthResult, type AuthService } from '@coquina/core';
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { AppleSignInButton } from './AppleSignInButton';
import { Button } from './components';
import { Text } from './typography';
import { space, useTheme } from './theme';

export function SignInButtons({ auth }: { auth: AuthService }) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const run = async (attempt: () => Promise<AuthResult>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await attempt();
      if (r.kind === 'Error' || r.kind === 'NotConfigured') setMessage(r.message);
    } catch {
      setMessage(AuthMessages.GENERIC);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: space.sm }}>
      {busy ? (
        <ActivityIndicator color={t.primary} />
      ) : (
        <>
          <AppleSignInButton auth={auth} onPress={() => void run(() => auth.signInWithApple(null))} />
          <Button label="Sign in with Google" onPress={() => void run(() => auth.signInWithGoogle(null))} />
        </>
      )}
      {message !== null && <Text style={{ color: t.error }}>{message}</Text>}
    </View>
  );
}
