// Settings > Experience (Todd, 2026-12-01: "a button that lets you select your experience ... it would just snap to a
// reasonable set of options and hide everything that doesn't apply. The goal is the simplest interface the user could
// have"; build plan https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). One question, four presets; under it, every
// switch they set. Changing one switch makes it Custom. Hiding never deletes anything. Rules in core
// settings/experience.ts. The same preset list is the first-start question (WelcomeScreen).
import { AdvancedFeatures, Experience, EXPERIENCE_FEATURES, EXPERIENCE_PRESETS, PartnerLinkWords, type DataContainer, type ExperienceFeature, type ExperiencePreset } from '@coquina/core';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Switch } from '../brandSwitch';
import { BackBar } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';
import { RATE_ON } from '../features';

export const EXPERIENCE_TITLE = 'Experience';
export const EXPERIENCE_QUESTION = 'How do you use Coquina?';

/** The free features this phone hides (settings.experienceHidden; never chosen hides nothing). */
export function useHidden(data: DataContainer): ReadonlySet<ExperienceFeature> {
  const stored = useStateFlow(data.settings.experienceHidden);
  return useMemo(() => Experience.parseHidden(stored), [stored]);
}

/** Choosing a preset: the hidden list, the main advanced switch and the one-by-one switches, all at once. */
export function choosePreset(data: DataContainer, id: ExperiencePreset): void {
  const w = Experience.apply(id, data.settings.advancedOff.value);
  data.settings.setExperienceHidden(w.hidden);
  data.settings.setAdvancedOff(w.advancedOff);
  data.settings.setAdvancedFeaturesEnabled(w.advanced);
}

/** preview: only mark the pick (first start applies it on Next); otherwise a tap applies the preset at once. */
export function PresetList({ data, picked, onPicked, preview = false }: { data: DataContainer; picked: ExperiencePreset | null; onPicked?: (id: ExperiencePreset) => void; preview?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ gap: space.sm }} accessibilityRole="radiogroup">
      {EXPERIENCE_PRESETS.map((p) => {
        const on = picked === p.id;
        return (
          <Pressable
            key={p.id}
            onPress={() => {
              if (!preview) choosePreset(data, p.id);
              onPicked?.(p.id);
            }}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={`${p.label}. ${p.blurb} ${p.ai}.`}
            style={[styles.preset, { borderColor: on ? t.primary : t.outlineVariant, backgroundColor: on ? t.primaryContainer : t.surface }]}
          >
            <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface, fontSize: 17, fontWeight: '700' }}>{p.label}</Text>
            <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface }}>{p.blurb}</Text>
            <Text style={{ color: on ? t.onPrimaryContainer : t.onSurfaceVariant, fontSize: 13 }}>{p.ai}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ExperienceScreen({ data, onBack }: { data: DataContainer; onBack: () => void }) {
  const t = useTheme();
  const hidden = useHidden(data);
  const advanced = useStateFlow(data.settings.advancedFeaturesChosen);
  const familyBlock = useStateFlow(data.settings.familyBlock);
  const offStored = useStateFlow(data.settings.advancedOff);
  const off = useMemo(() => AdvancedFeatures.parse(offStored), [offStored]);
  const preset = Experience.presetOf({ hidden, advanced, advancedOff: off });
  const partnerLinks = useStateFlow(data.settings.partnerLinksOn);
  const toggleFree = (f: ExperienceFeature, show: boolean): void => {
    const next = new Set(hidden);
    if (show) next.delete(f);
    else next.add(f);
    data.settings.setExperienceHidden(Experience.encodeHidden(next));
  };
  return (
    <View style={{ flex: 1, backgroundColor: t.surface }}>
      <BackBar title={EXPERIENCE_TITLE} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={[styles.h2, { color: t.onSurface }]} accessibilityRole="header">
          {EXPERIENCE_QUESTION}
        </Text>
        <Text style={{ color: t.onSurfaceVariant }}>Pick one and the app shows only what fits. Hiding something never deletes it, and you can change this any time.</Text>
        <PresetList data={data} picked={preset} />
        {preset === null && <Text style={{ color: t.onSurfaceVariant, fontWeight: '600' }}>Custom: your own mix below.</Text>}

        <Text style={[styles.h2, { color: t.onSurface }]} accessibilityRole="header">
          Show on screen
        </Text>
        {EXPERIENCE_FEATURES.filter((f) => RATE_ON || f.name !== 'rate').map((f) => (
          <View key={f.name} style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{f.label}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{f.note}</Text>
            </View>
            <Switch value={!hidden.has(f.name)} onValueChange={(on) => toggleFree(f.name, on)} accessibilityLabel={`Show ${f.label}`} />
          </View>
        ))}

        <Text style={[styles.h2, { color: t.onSurface }]} accessibilityRole="header">
          Advanced features
        </Text>
        <Text style={{ color: t.onSurfaceVariant }}>
          These cost us money each time they run, so they use actions from packs. Off means hidden, and nothing is sent.
        </Text>
        <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>Advanced features for me</Text>
            {familyBlock && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Your family has turned these off for you (Settings &gt; Family).</Text>}
          </View>
          <Switch value={advanced && !familyBlock} disabled={familyBlock} onValueChange={(on) => data.settings.setAdvancedFeaturesEnabled(on)} accessibilityLabel="Advanced features for me" />
        </View>
        {advanced &&
          !familyBlock &&
          Experience.advancedList.map((f) => (
            <View key={f.name} style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.onSurface, fontSize: 16 }}>{f.label}</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{f.note}</Text>
              </View>
              <Switch
                value={!off.has(f.name)}
                onValueChange={(on) => {
                  const next = new Set(off);
                  if (on) next.delete(f.name);
                  else next.add(f.name);
                  data.settings.setAdvancedOff(AdvancedFeatures.encode(next));
                }}
                accessibilityLabel={f.label}
              />
            </View>
          ))}
        {/* Todd (2026-12-03): "another 'Advanced Features' option that turns all the affiliate stuff off. For people that
            want their privacy". Not an AI feature: always shown, whatever the switches above say, and no preset changes it.
            Every store link goes through core shop/partnerLinks.ts, which honors it. */}
        <View style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{PartnerLinkWords.label}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{PartnerLinkWords.note}</Text>
          </View>
          <Switch value={partnerLinks} onValueChange={(on) => data.settings.setPartnerLinksOn(on)} accessibilityLabel={PartnerLinkWords.label} />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  h2: { fontSize: 20, fontWeight: '700', marginTop: space.md },
  preset: { borderWidth: 2, borderRadius: radius.lg, padding: space.md, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, gap: space.md },
});
