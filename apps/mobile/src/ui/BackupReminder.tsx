// Todd (2026-12-01, "do option 1"): a gentle reminder to back up, at most once a month, only when the box has grown
// past a handful of recipes and something changed since the last backup (CoquinaBackup.reminderDue). It never blocks
// anything: Not now closes it, and it waits a while after launch and behind the "How was it?" card.
import { CoquinaBackup, type DataContainer } from '@coquina/core';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { rateLater } from '../services/notifications';
import { useStateFlow } from './hooks';
import { useSheetOpen } from './openSheets';
import { radius, space, useTheme } from './theme';
import { ExportDialog, lastBackupLine } from './screens/ExportDialog';

export const BackupReminderWords = {
  title: 'Back up your recipes?',
  body: 'Save one zip with every recipe and photo to Google Drive, iCloud Drive, Dropbox or your files, so they are safe if anything happens to this phone.',
  go: 'Back up now',
  later: 'Not now',
} as const;

/** Never at the moment of launch. */
const SETTLE_MS = 45_000;

export function BackupReminder({ data, paused }: { data: DataContainer; paused: boolean }) {
  const t = useTheme();
  const lastBackupAt = useStateFlow(data.settings.lastBackupAt);
  const nudgedAt = useStateFlow(data.settings.backupNudgedAt);
  // The team's note (FreeNotePrompt) may come up on this launch: then this waits for another day.
  const freeNote = useStateFlow(data.settings.freeNoteShown);
  const [freeNoteAtLaunch] = useState(freeNote);
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (paused || open || exporting) return;
    const timer = setTimeout(() => {
      if (rateLater.due() !== null) return; // the "How was it?" card goes first
      if (freeNote && !freeNoteAtLaunch) return;
      const recipes = data.recipes.all();
      let lastChange = 0;
      for (const r of recipes) if (r.updatedAt > lastChange) lastChange = r.updatedAt;
      const now = Date.now();
      if (!CoquinaBackup.reminderDue({ now, lastBackupAt, nudgedAt, recipes: recipes.length, lastChange })) return;
      data.settings.setBackupNudgedAt(now); // once a month, even if the app is closed with it up
      setOpen(true);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [paused, open, exporting, lastBackupAt, nudgedAt, freeNote, freeNoteAtLaunch, data]);

  useSheetOpen(open || exporting);
  if (exporting) return <ExportDialog data={data} onClose={() => setExporting(false)} />;
  if (!open) return null;
  const close = (): void => setOpen(false);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            {BackupReminderWords.title}
          </Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 15, lineHeight: 21 }}>{BackupReminderWords.body}</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{lastBackupLine(lastBackupAt)}</Text>
          <View style={styles.actions}>
            <Pressable onPress={close} accessibilityRole="button" style={styles.action}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>{BackupReminderWords.later}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                close();
                setExporting(true);
              }}
              accessibilityRole="button"
              style={styles.action}
            >
              <Text style={{ color: t.primary, fontWeight: '700' }}>{BackupReminderWords.go}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.xl },
  card: { borderRadius: radius.lg, padding: space.xl, gap: space.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: space.md },
  action: { padding: space.sm },
});
