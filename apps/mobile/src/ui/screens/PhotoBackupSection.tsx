// Settings > Photo backup (Flutter features/account/photo_backup_section.dart): one progress line and two switches, and
// the once-per-phone question before the first upload ever. Flutter's words, except that the line about deleted photos
// leaving the backup after 30 days is left out: this app does not run that clean-up (see core photoUpload.ts).
import type { DataContainer, PhotoBackupStatus, PhotoUpload } from '@coquina/core';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { Switch } from '../brandSwitch';
import { Text } from '../typography';
import { Button } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

const PHOTOS_ON_THIS_PHONE = "Photos you add are stored on this phone only and aren't backed up yet.";
const PHOTO_BACKUP_WHAT =
  'Smaller copies of your own photos are kept in your private account storage (Google Firebase, United States), with ' +
  "location data removed. Only you can see them: groups can't. Website photos and the sample photos are never uploaded. " +
  'Switching this off keeps what is already backed up.';

/** Kotlin `PhotoBackupStatus.lines(anyNetwork)`. */
export function photoBackupLines(s: PhotoBackupStatus, anyNetwork: boolean): string[] {
  const out: string[] = [];
  const n = `${s.done} of ${s.total} photo${s.total === 1 ? '' : 's'} backed up`;
  switch (s.state) {
    case 'SIGNED_OUT':
      out.push(PHOTOS_ON_THIS_PHONE, 'Sign in to back up your own photos.');
      break;
    case 'NOT_AVAILABLE':
      out.push("Photo backup isn't switched on yet.", s.done === 0 ? PHOTOS_ON_THIS_PHONE : `${n}.`);
      break;
    case 'OFF':
      out.push(s.done === 0 ? 'Photo backup is off. Photos you add are stored on this phone only.' : `Photo backup is off. ${n}; new photos stay on this phone only.`);
      break;
    case 'RUNNING':
      out.push(`${n}.`);
      break;
    case 'WAITING':
      out.push(`${n}. ${anyNetwork ? "The rest go when you're online." : 'The rest wait for Wi-Fi.'}`);
      break;
    case 'DONE':
      out.push(s.total === 0 ? 'No photos to back up yet.' : `${n}.`);
      break;
  }
  if (s.unreadable > 0 && s.state !== 'SIGNED_OUT') out.push(s.unreadable === 1 ? "1 photo can't be read, so it isn't backed up." : `${s.unreadable} photos can't be read, so they aren't backed up.`);
  return out;
}

export function PhotoBackupSection({ data, photos }: { data: DataContainer; photos: PhotoUpload }) {
  const t = useTheme();
  const status = useStateFlow(photos.status);
  const on = useStateFlow(data.settings.photoBackupOn);
  const any = useStateFlow(data.settings.photoBackupAnyNetwork);
  useEffect(() => {
    photos.refresh();
  }, [photos]);
  return (
    <View style={{ gap: space.sm }}>
      <Text style={[styles.h2, { color: t.onSurface }]}>Photo backup</Text>
      {status.ask && (
        <View style={[styles.card, { backgroundColor: t.tertiaryContainer }]}>
          <Text style={{ color: t.onSurface, fontWeight: '700' }}>Back up your photos?</Text>
          <Text style={{ color: t.onSurface }}>{PHOTO_BACKUP_WHAT}</Text>
          <Button label="Back up my photos" onPress={() => photos.setOn(true)} />
          <Button label="Not now" kind="outlined" onPress={() => photos.setOn(false)} />
        </View>
      )}
      {photoBackupLines(status, any).map((line) => (
        <Text key={line} style={{ color: t.onSurfaceVariant }}>
          {line}
        </Text>
      ))}
      {status.state !== 'SIGNED_OUT' && status.state !== 'NOT_AVAILABLE' && (
        <>
          <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <Text style={{ color: t.onSurface, fontSize: 16, flex: 1 }}>Back up my photos</Text>
            <Switch value={on} onValueChange={(v) => photos.setOn(v)} accessibilityLabel="Back up my photos" />
          </View>
          <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <Text style={{ color: t.onSurface, fontSize: 16, flex: 1 }}>Also use mobile data</Text>
            <Switch value={any} disabled={!on} onValueChange={(v) => photos.setAnyNetwork(v)} accessibilityLabel="Also use mobile data" />
          </View>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{PHOTO_BACKUP_WHAT}</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  h2: { fontSize: 17, fontWeight: '700', marginTop: space.md },
  card: { borderRadius: radius.md, padding: space.md, gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
});
