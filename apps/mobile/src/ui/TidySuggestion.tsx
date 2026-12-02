// The tidy-up suggestion (Todd, 2026-12-01: "after every 30 interactions suggest features to hide? evaluate that"; the
// plan's answer, https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1): by time and non-use, rarely. The phone counts, for
// each feature, the days it was on screen and how often it was opened; nothing is sent. Rules (when, how often, which
// features) in core settings/experience.ts FeatureUsage. Never at launch, and behind the "How was it?" card.
import { Experience, EXPERIENCE_FEATURES, FeatureUsage, type DataContainer, type ExperienceFeature } from '@coquina/core';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { rateLater } from '../services/notifications';
import { Checkbox } from './faces';
import { useStateFlow } from './hooks';
import { useSheetOpen } from './openSheets';
import { radius, space, useTheme } from './theme';
import { Text } from './typography';

const SETTLE_MS = 60_000;

/** Counts a feature as opened (its tab picked, its button pressed). Never throws. */
export function countOpen(data: DataContainer, f: ExperienceFeature): void {
  try {
    data.settings.setFeatureUsage(FeatureUsage.encode(FeatureUsage.opened(FeatureUsage.parse(data.settings.featureUsage()), f, Date.now())));
  } catch {
    // counting never stops anything
  }
}

/** Counts today's use with these features on screen (once a day counts once). */
export function countShown(data: DataContainer, visible: readonly ExperienceFeature[]): void {
  try {
    data.settings.setFeatureUsage(FeatureUsage.encode(FeatureUsage.shown(FeatureUsage.parse(data.settings.featureUsage()), visible, Date.now())));
  } catch {
    // counting never stops anything
  }
}

export function TidySuggestion({ data, paused }: { data: DataContainer; paused: boolean }) {
  const t = useTheme();
  const hiddenStored = useStateFlow(data.settings.experienceHidden);
  const [offer, setOffer] = useState<readonly ExperienceFeature[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<ExperienceFeature>>(new Set());

  useEffect(() => {
    if (paused || offer !== null) return;
    const timer = setTimeout(() => {
      if (rateLater.due() !== null) return;
      const usage = FeatureUsage.parse(data.settings.featureUsage());
      const now = Date.now();
      const due = FeatureUsage.due(usage, Experience.parseHidden(hiddenStored), now);
      if (due.length === 0) return;
      data.settings.setFeatureUsage(FeatureUsage.encode(FeatureUsage.asked(usage, now))); // counted even if the app closes now
      setPicked(new Set(due));
      setOffer(due);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [paused, offer, hiddenStored, data]);

  useSheetOpen(offer !== null && offer.length > 0);
  if (offer === null) return null;
  const close = (): void => setOffer([]);
  const labelOf = (f: ExperienceFeature): string => EXPERIENCE_FEATURES.find((x) => x.name === f)?.label ?? f;
  return (
    <Modal visible={offer.length > 0} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">
            Hide what you don't use?
          </Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 15, lineHeight: 21 }}>
            You haven't opened these in the last few weeks. Hiding them keeps the app simpler, and nothing is deleted. Bring them back any time in Settings &gt; Experience.
          </Text>
          {offer.map((f) => {
            const on = picked.has(f);
            return (
              <Pressable
                key={f}
                onPress={() => setPicked((p) => (p.has(f) ? new Set([...p].filter((x) => x !== f)) : new Set([...p, f])))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                style={styles.pick}
              >
                <Checkbox checked={on} />
                <Text style={{ color: t.onSurface, fontSize: 16 }}>{labelOf(f)}</Text>
              </Pressable>
            );
          })}
          <View style={styles.buttons}>
            <Pressable onPress={close} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>Not now</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (picked.size > 0) {
                  const next = new Set([...Experience.parseHidden(data.settings.experienceHidden.value), ...picked]);
                  data.settings.setExperienceHidden(Experience.encodeHidden(next));
                }
                close();
              }}
              accessibilityRole="button"
              style={[styles.go, { backgroundColor: t.primary }]}
            >
              <Text style={{ color: t.onPrimary, fontWeight: '700' }}>{picked.size > 0 ? `Hide ${picked.size}` : 'Done'}</Text>
            </Pressable>
          </View>
          <Pressable
            onPress={() => {
              data.settings.setFeatureUsage(FeatureUsage.encode({ ...FeatureUsage.parse(data.settings.featureUsage()), never: true }));
              close();
            }}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text style={{ color: t.onSurfaceVariant, textDecorationLine: 'underline', fontSize: 13 }}>Don't suggest this again</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.lg },
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.md },
  pick: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.xs },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: space.lg, marginTop: space.sm },
  go: { borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm },
});
