// Todd's change (2026-12-01): a short note from the team, shown once on this phone to a signed-in person who has no
// Advanced features pack (the sync gate's needsPack: never bought one and not unlimited through a family). It says the
// app is meant to be the best free one we can make, that advanced features cost us per use and the packs only pass that
// on, and points to Feedback when something isn't right. It never mentions ratings or reviews (store rules on steering
// ratings), never blocks anything, and stays away from people who turned advanced features off themselves or whose
// family turned them off (they can't turn them on, so there is nothing to offer them).
import { MutableStateFlow, type DataContainer } from '@coquina/core';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import type { Cloud } from '../services/cloud';
import { rateLater } from '../services/notifications';
import { openFeedback } from './feedback';
import { useStateFlow } from './hooks';
import { useSheetOpen } from './openSheets';
import { radius, space, useTheme } from './theme';

export const FreeNoteWords = {
  title: 'A note from the Coquina team',
  body: [
    "We've tried to make the best free recipe app we can, and we hope it earns a place in your kitchen.",
    "Advanced features are the AI helpers that clean up, simplify and organize your recipes. They're what make " +
      "Coquina wonderful, but every use costs us real money, so they come in packs. We're simply passing on that cost.",
    "If something isn't working the way it should, please tell us with the Feedback button. We're a small team, we " +
      'read every note, and we fix what we can.',
  ],
  dismiss: 'Got it',
  more: 'See advanced features',
  feedback: 'Send feedback',
} as const;

/** How long the app has to be open, with the conditions met, before the note shows: never at the moment of launch. */
const SETTLE_MS = 30_000;

export function FreeNotePrompt({ data, cloud, paused, onSeePacks }: { data: DataContainer; cloud: Cloud | null; paused: boolean; onSeePacks: () => void }) {
  const t = useTheme();
  const needsPack = useStateFlow(cloud?.gate.needsPack ?? NO);
  const advanced = useStateFlow(data.settings.advancedFeaturesEnabled);
  const shown = useStateFlow(data.settings.freeNoteShown);
  const [open, setOpen] = useState(false);
  const eligible = cloud !== null && needsPack && advanced && !shown;

  useEffect(() => {
    if (!eligible || paused || open) return;
    const timer = setTimeout(() => {
      if (rateLater.due() !== null) return; // the "How was it?" card goes first; the note waits for another day
      data.settings.setFreeNoteShown(true); // once, even if the app is closed with the note up
      setOpen(true);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [eligible, paused, open, data]);

  useSheetOpen(open);
  if (!open) return null;
  const close = (): void => setOpen(false);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <ScrollView contentContainerStyle={{ gap: space.md }}>
            <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
              {FreeNoteWords.title}
            </Text>
            {FreeNoteWords.body.map((p) => (
              <Text key={p} style={{ color: t.onSurfaceVariant, fontSize: 15, lineHeight: 21 }}>
                {p}
              </Text>
            ))}
          </ScrollView>
          <View style={styles.actions}>
            <Pressable
              onPress={() => {
                close();
                openFeedback('Note from the team');
              }}
              accessibilityRole="button"
              style={styles.action}
            >
              <Text style={{ color: t.primary, fontWeight: '700' }}>{FreeNoteWords.feedback}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                close();
                onSeePacks();
              }}
              accessibilityRole="button"
              style={styles.action}
            >
              <Text style={{ color: t.primary, fontWeight: '700' }}>{FreeNoteWords.more}</Text>
            </Pressable>
            <Pressable onPress={close} accessibilityRole="button" style={styles.action}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>{FreeNoteWords.dismiss}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const NO = new MutableStateFlow<boolean>(false).asStateFlow();

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.xl },
  card: { borderRadius: radius.lg, padding: space.xl, gap: space.md, maxHeight: '85%' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: space.md },
  action: { padding: space.sm },
});
