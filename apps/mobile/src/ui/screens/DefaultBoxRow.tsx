// Todd (2026-12-01): "make a settings option that can default to the family box, etc." Settings > Default recipe box:
// My box, the family box (while in a family) or one of the person's groups. The Recipes tab opens on it (and the
// import screen and the + button already follow the box the tab shows). Per phone; a box left behind reads as My box.
// 2026-12-02: Plan and Pantry open on the same place (one place switcher), and "Last used" (the default) opens where
// the person left off.
import { MY_BOX, MutableStateFlow, StartPlaces, type Box } from '@coquina/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { Cloud } from '../../services/cloud';
import { Text } from '../typography';
import { useStateFlow } from '../hooks';
import { space, useTheme } from '../theme';
import { Icon } from '../icons';
import { PickMenu } from '../faces';
import type { DataContainer } from '@coquina/core';

const ONLY_ME = new MutableStateFlow<readonly Box[]>([]);
const NOT_ACTIVE = new MutableStateFlow(false);

/** The setting's wire value for each choice: '' = My box, 'family', or a group id. */
export function DefaultBoxRow({ data, cloud }: { data: DataContainer; cloud: Cloud | null }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  // Not chosen: "Last used" (Todd 2026-12-02: Recipes, Plan and Pantry open where the person left off).
  const chosen = useStateFlow(data.settings.defaultBoxChosen);
  const value = chosen ?? StartPlaces.LAST;
  const groupBoxes = useStateFlow(cloud?.groups.boxes ?? ONLY_ME);
  const inFamily = useStateFlow(cloud?.familyBox.active ?? NOT_ACTIVE);
  const options = [
    { value: StartPlaces.LAST, label: StartPlaces.LAST_LABEL },
    { value: '', label: 'My box' },
    ...(inFamily ? [{ value: 'family', label: 'Family box' }] : []),
    ...groupBoxes.filter((b) => b.id !== MY_BOX).map((b) => ({ value: b.id, label: b.name })),
  ];
  const current = options.find((o) => o.value === value) ?? options[0]!;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" style={[styles.row, { borderBottomColor: t.outlineVariant }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.onSurface, fontSize: 16 }}>Recipe box on startup</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
            {current.value === StartPlaces.LAST
              ? 'Last used. Recipes, Plan and Pantry open where you left off.'
              : `${current.label}. Recipes, Plan and Pantry open on it each time Coquina starts.`}
          </Text>
        </View>
        <Icon name="chevron_right_rounded" size={24} color={t.onSurfaceVariant} />
      </Pressable>
      <PickMenu visible={open} title="Recipe box on startup" options={options} selected={current.value} onPick={(v) => data.settings.setDefaultBox(v === StartPlaces.LAST ? null : v)} onClose={() => setOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth },
});
