// Account > "Account and data": "Delete account" (signed in) or "Delete data on this phone" (signed out), as Flutter's
// DeleteSettingsSection. The delete itself runs in services/accountDeletion.ts; this watches it.
import { DeleteWords, type AuthService, type DataContainer, type DeleteOutcome } from '@coquina/core';
import { useEffect, useState } from 'react';
import { Alert, BackHandler, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { deletionRunner, startDelete } from '../../services/accountDeletion';
import type { Cloud } from '../../services/cloud';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { Icon } from '../icons';

export function DeleteSection({ data, auth, cloud, signedIn }: { data: DataContainer; auth: AuthService; cloud: Cloud | null; signedIn: boolean }) {
  const t = useTheme();
  const state = useStateFlow(deletionRunner.state);
  const working = state.kind === 'Working';
  const [problem, setProblem] = useState<Extract<DeleteOutcome, { kind: 'Problem' }> | null>(null);
  const [still, setStill] = useState(false);

  // A delete that could not finish is shown here, even if it ended while this screen was away. A finished one is acted
  // on by the app's shell (App.tsx), which is always there: this screen can be left mid-delete by its back arrow.
  useEffect(() => {
    if (state.kind !== 'Finished' || state.outcome.kind === 'Done') return;
    deletionRunner.consume();
    setProblem(state.outcome);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => {
    if (!working) return setStill(false);
    const id = setTimeout(() => setStill(true), DeleteWords.stillWorkingAfterMs);
    // Back is off for the whole delete (it keeps going regardless, but leaving mid-way hides the result).
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => {
      clearTimeout(id);
      sub.remove();
    };
  }, [working]);

  const confirm = (): void => {
    setProblem(null);
    Alert.alert(signedIn ? DeleteWords.accountTitle : DeleteWords.localTitle, signedIn ? DeleteWords.accountBody('sign-in') : DeleteWords.localBody, [
      { text: signedIn ? 'Keep my account' : 'Keep my data', style: 'cancel' },
      { text: signedIn ? 'Delete account' : 'Delete data', style: 'destructive', onPress: () => void startDelete(data, auth, cloud, signedIn) },
    ]);
  };

  return (
    <View style={{ gap: space.sm, paddingVertical: space.lg }}>
      <Text style={{ color: t.onSurfaceVariant, fontWeight: '700', letterSpacing: 0.5 }} accessibilityRole="header">
        ACCOUNT AND DATA
      </Text>
      <Pressable onPress={confirm} disabled={working} accessibilityRole="button" accessibilityState={{ disabled: working }} style={[styles.button, { borderColor: t.error, opacity: working ? 0.5 : 1 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="delete_forever_rounded" size={20} color={t.error} /><Text style={{ color: t.error, fontWeight: '700' }}>{working ? 'Deleting…' : signedIn ? 'Delete account' : 'Delete data on this phone'}</Text></View>
      </Pressable>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
        {working && still ? DeleteWords.stillWorking : signedIn ? 'Removes your account, your cloud data and everything on this phone.' : "You're signed out, so this removes only what is on this phone."}
      </Text>
      {problem !== null && (
        <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
          <Text style={{ color: t.onSurface, fontWeight: '700' }}>{problem.offline ? "You're offline." : 'Not deleted.'}</Text>
          <Text style={{ color: t.onSurface }}>{problem.message}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  button: { borderWidth: 1, borderRadius: radius.pill, minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  note: { borderRadius: radius.md, padding: space.md, gap: 2 },
});
