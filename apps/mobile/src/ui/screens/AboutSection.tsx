// Settings > About (launch audit S2; the Flutter app's Settings > About): the version line, then Privacy policy, Terms
// of Use, Delete my account and Contact support (core misc/aboutLinks.ts). Web pages open in the phone's browser, as
// the Packs screen's Privacy and Terms links do; Contact support opens the mail app.
import { aboutLinks, NO_MAIL_APP, type AboutLink } from '@coquina/core';
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { Icon } from '../icons';
import { space, useTheme } from '../theme';

export function AboutSection({ version, signedIn, onVersionTap, onDeleteInApp }: {
  /** The version line Settings has always shown ("Coquina 2.0.0 (1013) · built in"). */
  version: string;
  signedIn: boolean;
  /** The reviewer gesture: five taps on the version line, signed out, show Reviewer sign-in. */
  onVersionTap: () => void;
  /** Delete my account, signed in: go to Settings' own Delete account. */
  onDeleteInApp: () => void;
}) {
  const t = useTheme();
  const [note, setNote] = useState<string | null>(null);
  const open = (l: AboutLink): void => {
    setNote(null);
    if (l.inApp) return onDeleteInApp();
    void Linking.openURL(l.href).catch(() => setNote(l.id === 'support' ? NO_MAIL_APP : `Couldn't open the page. It is at ${l.href}`));
  };
  return (
    <View style={{ gap: 0 }}>
      <Text style={[styles.h2, { color: t.onSurface }]} accessibilityRole="header">About</Text>
      {/* Not a button for screen readers: the reviewer gesture stays out of sight (the review notes describe it). */}
      <Pressable onPress={onVersionTap} accessible={false} style={{ paddingVertical: space.sm }}>
        <Text style={{ color: t.onSurfaceVariant }}>{version}</Text>
      </Pressable>
      {aboutLinks({ version, signedIn }).map((l) => (
        <Pressable
          key={l.id}
          onPress={() => open(l)}
          accessibilityRole={l.inApp ? 'button' : 'link'}
          accessibilityHint={l.inApp ? undefined : l.id === 'support' ? 'Opens your email app' : 'Opens in your browser'}
          style={[styles.row, { borderBottomColor: t.outlineVariant }]}
        >
          <View style={{ flex: 1 }}>
            <Text style={{ color: l.id === 'delete' ? t.error : t.primary, fontSize: 16, fontWeight: '600' }}>{l.label}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{l.detail}</Text>
          </View>
          {l.inApp && <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />}
        </Pressable>
      ))}
      {note !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13, marginTop: space.sm }}>{note}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  h2: { fontSize: 20, fontWeight: '700', marginTop: space.md },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, gap: space.md },
});
