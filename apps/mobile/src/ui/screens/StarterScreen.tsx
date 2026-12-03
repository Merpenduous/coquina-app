// The herb & spice starter (Flutter features/pantry starter_controller.dart, starter_screen.dart): three steps of
// pills (spice rack, pantry staples, fridge and fresh), "More options" per rack section, then the picks go into the
// pantry. Opened from Pantry and as a step of the first-run Welcome. Same words as Flutter.
// Todd's change (2026-11-30, "on first run, for stock your spice rack, also give the bar code scanner"): step 1 also
// offers the pantry barcode scanner (the same BarcodeScanScreen as Pantry's scan button, in a Modal so the picks
// here survive). Scanned items go straight into the pantry; any that match a pill show ticked on return.
import { kotlinLowercase, kotlinTrim, rackAllNames, rackExtras, SpiceStarter, type DataContainer, type RackSection } from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { AboveNavBar, BackBar, Button, Chip } from '../components';
import { space, useTheme } from '../theme';
import { BarcodeScanScreen } from './GroceryScreens';

interface Section {
  readonly key: string;
  readonly title: string | null;
  readonly names: readonly string[];
  readonly rack: RackSection | null;
}

const LAST_STEP = 3;
const norm = (s: string): string => kotlinLowercase(kotlinTrim(s));

export function StarterScreen({ data, onDone, onClose, onSkip }: { data: DataContainer; onDone: () => void; onClose: () => void; /** First run: "Skip for now" under the button (its back arrow goes to the step before, 2026-12-02). */ onSkip?: () => void }) {
  const t = useTheme();
  const steps = useMemo((): Record<number, Section[]> => {
    return {
      1: SpiceStarter.rackSections.map((r) => ({ key: r.key, title: r.title, names: r.common, rack: r })),
      2: [{ key: 'staples', title: null, names: SpiceStarter.staples, rack: null }],
      3: [{ key: 'fridge', title: null, names: SpiceStarter.fridge, rack: null }],
    };
  }, []);
  const all = useMemo(() => new Set(Object.values(steps).flatMap((l) => l.flatMap((s) => (s.rack !== null ? rackAllNames(s.rack) : [...s.names])))), [steps]);
  const defaults = useMemo(() => new Set([...SpiceStarter.preselected].filter((n) => all.has(n))), [all]);
  const [step, setStep] = useState(1);
  const [selected, setSelected] = useState<ReadonlySet<string>>(defaults);
  const [initial, setInitial] = useState<ReadonlySet<string>>(defaults);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  // Bumped when the scanner closes, so what it added to the pantry shows ticked.
  const [scans, setScans] = useState(0);

  // Items already in the pantry show ticked.
  useEffect(() => {
    const names = new Set(data.pantry.all().map((p) => norm(p.name)));
    if (names.size === 0) return;
    const owned = [...all].filter((n) => names.has(norm(n)));
    setSelected((s) => new Set([...s, ...owned]));
    setInitial((s) => new Set([...s, ...owned]));
  }, [data, all, scans]);

  const closeScanner = (): void => {
    setScanning(false);
    setScans((n) => n + 1);
  };

  const sections = steps[step] ?? [];
  const pickedHere = new Set(sections.flatMap((s) => (s.rack !== null ? rackAllNames(s.rack) : [...s.names])).filter((n) => selected.has(n))).size;
  const changed = selected.size !== initial.size || [...selected].some((n) => !initial.has(n));
  const title = step === 1 ? 'Stock your spice rack' : step === 2 ? 'Pantry staples' : 'Fridge and fresh';
  const intro = step === 1 ? "Tap what's in your kitchen. You can change it any time." : step === 2 ? 'The cupboard basics most recipes lean on.' : "What's usually in your fridge and fruit bowl.";
  const button = step === 1 ? `Next: pantry staples · ${pickedHere} picked` : step === 2 ? `Next: fridge · ${pickedHere} picked` : `Add ${selected.size} to my pantry`;

  const toggle = (n: string): void => {
    const next = new Set(selected);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    setSelected(next);
  };

  const next = (): void => {
    if (step < LAST_STEP) return setStep(step + 1);
    if (saving) return;
    setSaving(true);
    const have = new Set(data.pantry.all().map((p) => norm(p.name)));
    const fresh = [...selected].filter((n) => !have.has(norm(n)));
    if (fresh.length > 0) data.pantry.upsert(SpiceStarter.toPantryItems(fresh, data.clock()));
    data.settings.setStarterDone(true);
    onDone();
  };

  /** Back steps back; on step 1 it closes, after asking when something was picked. */
  const back = (): void => {
    if (step > 1) return setStep(step - 1);
    if (!changed) return onClose();
    Alert.alert('Discard your picks?', 'Nothing will be added to your pantry. You can open this list again from Pantry.', [
      { text: 'Keep picking', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  };

  const pills = (names: readonly string[]) => (
    <View style={styles.pills}>
      {names.map((n) => (
        <Chip key={n} label={n} selected={selected.has(n)} onPress={() => toggle(n)} />
      ))}
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={`${step} of ${LAST_STEP}`} onBack={back} />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={[styles.h1, { color: t.onSurface }]} accessibilityRole="header">
          {title}
        </Text>
        <Text style={{ color: t.onSurfaceVariant }}>{intro}</Text>
        {step === 1 && (
          <View style={{ gap: space.xs }}>
            <Button label="Scan barcodes" kind="outlined" onPress={() => setScanning(true)} />
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Jars and packets with a barcode go straight into your pantry.</Text>
          </View>
        )}
        {sections.map((s) => {
          const extras = s.rack !== null ? rackExtras(s.rack) : [];
          const extrasPicked = extras.filter((n) => selected.has(n)).length;
          const open = expanded.has(s.key) || extrasPicked > 0;
          const hasMore = s.rack !== null && (s.rack.more.length > 0 || s.rack.variants.length > 0);
          const label = (s.title ?? '').toLowerCase();
          return (
            <View key={s.key} style={{ gap: space.sm }}>
              {s.title !== null && <Text style={[styles.h2, { color: t.onSurface }]}>{s.title}</Text>}
              {pills(s.names)}
              {hasMore && (
                <Pressable
                  onPress={() => {
                    const e = new Set(expanded);
                    if (e.has(s.key)) e.delete(s.key);
                    else e.add(s.key);
                    setExpanded(e);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={open ? `Fewer ${label} options` : `More ${label} options`}
                  hitSlop={8}
                >
                  <Text style={{ color: t.primary }}>{open ? 'Fewer options' : 'More options'}</Text>
                </Pressable>
              )}
              {!open && extrasPicked > 0 && (
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  {extrasPicked} more {label} picked
                </Text>
              )}
              {open && s.rack !== null && (
                <View style={{ gap: space.sm }}>
                  {pills(s.rack.more.filter((n) => !s.names.includes(n)))}
                  {s.rack.variants.map((v) => (
                    <View key={v.base} style={{ gap: 4 }}>
                      <Text style={{ color: t.onSurface, fontWeight: '600' }}>{v.base}</Text>
                      {pills(v.options)}
                    </View>
                  ))}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>
      <View style={styles.footer}>
        <Button label={button} onPress={next} />
        {onSkip !== undefined && (
          <Pressable onPress={onSkip} accessibilityRole="button" style={styles.skip}>
            <Text style={{ color: t.primary }}>Skip for now</Text>
          </Pressable>
        )}
      </View>
      <Modal visible={scanning} animationType="slide" onRequestClose={closeScanner}>
        {scanning && <AboveNavBar><BarcodeScanScreen data={data} target="pantry" onBack={closeScanner} /></AboveNavBar>}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  footer: { padding: space.lg, gap: space.xs },
  skip: { alignSelf: 'center', padding: space.sm },
  h1: { fontSize: 24, fontWeight: '700' },
  h2: { fontSize: 16, fontWeight: '600' },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
});
