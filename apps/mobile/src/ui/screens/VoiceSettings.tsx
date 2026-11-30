// Settings > Hands-free (Flutter features/cooking/cook_voice_section.dart and voice_pack_section.dart): the reading
// voice (the phone's own, or a natural one while Advanced features allow it) and, on Android, the offline voice pack.
import {
  AdvancedFeatures,
  COOK_VOICE_NOTE,
  COOK_VOICE_TITLE,
  NATURAL_VOICES,
  VOICE_PACK_TITLE,
  VoicePack,
  isNaturalVoice,
  MutableStateFlow,
  voicePackLine,
  type DataContainer,
  type NaturalVoice,
  type VoicePackState,
} from '@coquina/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { voicePack } from '../../services/voice';
import { Button } from '../components';
import { useStateFlow } from '../hooks';
import { space, useTheme } from '../theme';

const NO_PACK = new MutableStateFlow<VoicePackState>({ kind: 'Missing' });

export function VoiceSettings({ data, natural }: { data: DataContainer; natural: NaturalVoice | null }) {
  const t = useTheme();
  const pack = voicePack();
  const packState = useStateFlow(pack?.state ?? NO_PACK);
  const advanced = useStateFlow(data.settings.advancedFeaturesEnabled);
  const off = AdvancedFeatures.parse(useStateFlow(data.settings.advancedOff));
  const [voice, setVoice] = useState<string | null>(() => {
    const v = data.settings.cookVoice();
    return isNaturalVoice(v) ? v : null;
  });
  const showVoice = natural !== null && advanced && !off.has('voice');
  if (!showVoice && pack === null) return null;
  const pick = (id: string | null): void => {
    setVoice(id);
    data.settings.setCookVoice(id);
  };
  const busy = packState.kind === 'Downloading' || packState.kind === 'Unpacking';
  return (
    <View style={{ gap: space.sm }}>
      <Text style={[styles.h2, { color: t.onSurface }]}>Hands-free</Text>
      {showVoice && (
        <View style={{ gap: space.xs }}>
          <Text style={{ color: t.onSurface, fontWeight: '600' }}>{COOK_VOICE_TITLE}</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{COOK_VOICE_NOTE}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {[{ id: null, label: 'Phone voice' }, ...NATURAL_VOICES].map((v) => {
              const on = voice === v.id;
              return (
                <Pressable
                  key={v.id ?? 'phone'}
                  onPress={() => pick(v.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={[styles.pill, { backgroundColor: on ? t.primary : 'transparent', borderColor: on ? t.primary : t.outline }]}
                >
                  <Text style={{ color: on ? t.onPrimary : t.onSurface }}>{v.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
      {pack !== null && (
        <View style={{ gap: space.xs }}>
          <Text style={{ color: t.onSurface, fontWeight: '600' }}>{VOICE_PACK_TITLE}</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{voicePackLine(packState)}</Text>
          {packState.kind === 'Ready' ? (
            <Button label="Remove voice pack" kind="outlined" onPress={() => void pack.remove()} />
          ) : (
            <Button
              label={packState.kind === 'Failed' ? 'Try again' : `Download (${VoicePack.SIZE_LABEL})`}
              kind="outlined"
              onPress={() => !busy && void pack.download()}
            />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  h2: { fontSize: 18, fontWeight: '700', marginTop: space.md },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 8 },
});
