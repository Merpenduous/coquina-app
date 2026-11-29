// Cook mode (Flutter features/cooking): one step at a time in big type, each amount written into the step at the
// servings chosen (InlineAmounts), the step's timers one tap away (TimerDetector), and "I made this" at the end.
// Timers run while the app is open and buzz when done; alarms in the background come with the notifications work.
import { InlineAmounts, TimerDetector, type DataContainer, type Recipe } from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, Vibration, View } from 'react-native';
import { BackBar, Button } from '../components';
import { useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

/** Cook Together's hooks into Cook mode (Flutter CookTogetherHooks); absent = ordinary cooking. */
export interface CookTogetherHooks {
  /** A line under the top bar: who is hosting, or that the session ended. */
  readonly banner: string | null;
  /** This session's recipe is already in my box. */
  readonly saved: boolean;
  readonly onSave: () => void;
  /** Page changed: step pages 0..n-1. */
  readonly onPage: (step: number, total: number) => void;
  /** "I made this": done for the host. */
  readonly onMadeIt: (total: number) => void;
  /** Keep the recipe? answer(true) = save it. */
  readonly askKeep: (title: string, answer: (save: boolean) => void) => void;
}

interface RunningTimer {
  readonly id: string;
  readonly label: string;
  readonly endsAt: number;
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

export function CookScreen({ data, recipe, factor, onDone, together }: { data: DataContainer; recipe: Recipe; factor: number; onDone: (made: boolean) => void; together?: CookTogetherHooks }) {
  const t = useTheme();
  const units = useStateFlow(data.settings.unitSystem);
  const textPercent = useStateFlow(data.settings.readingTextPercent);
  const steps = recipe.simplifiedSteps ?? recipe.steps;
  const [index, setIndex] = useState(0);
  const [timers, setTimers] = useState<RunningTimer[]>([]);
  const [now, setNow] = useState(Date.now());
  const [started] = useState(Date.now());
  const step = steps[index];

  const inline = useMemo(
    () => (step === undefined ? null : InlineAmounts.build(step.text, recipe.ingredients, factor, units, step.section)),
    [step, recipe.ingredients, factor, units],
  );
  const found = useMemo(() => (step === undefined ? [] : TimerDetector.find(step.text)), [step]);

  // Cook Together: report the step for the host's progress view.
  const onPage = together?.onPage;
  useEffect(() => {
    onPage?.(index, steps.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, steps.length]);

  useEffect(() => {
    if (timers.length === 0) return;
    const id = setInterval(() => {
      const n = Date.now();
      setNow(n);
      const done = timers.filter((x) => x.endsAt <= n);
      if (done.length > 0) {
        Vibration.vibrate([0, 600, 300, 600, 300, 600]);
        setTimers((all) => all.filter((x) => x.endsAt > n));
      }
    }, 250);
    return () => clearInterval(id);
  }, [timers]);

  const startTimer = (label: string, seconds: number): void =>
    setTimers((all) => [...all, { id: `${Date.now()}-${all.length}`, label, endsAt: Date.now() + seconds * 1000 }]);

  const finish = (): void => {
    const seconds = Math.round((Date.now() - started) / 1000);
    data.recipes.logCook({ id: '', recipeId: recipe.id, cookedAt: data.clock(), rating: null, note: null, photo: null }, { makeSeconds: seconds >= 60 ? seconds : null });
    data.pantry.drawDown(recipe, factor);
    if (together !== undefined) {
      together.onMadeIt(steps.length);
      if (!together.saved) {
        together.askKeep(recipe.title, (save) => {
          if (save) together.onSave();
          onDone(true);
        });
        return;
      }
    }
    onDone(true);
  };

  const size = Math.round((24 * textPercent) / 100);
  const parts: { text: string; bold: boolean }[] = [];
  if (inline !== null) {
    let at = 0;
    for (const a of [...inline.amounts].sort((x, y) => x.start - y.start)) {
      if (a.start > at) parts.push({ text: inline.text.substring(at, a.start), bold: false });
      parts.push({ text: inline.text.substring(a.start, a.end), bold: true });
      at = a.end;
    }
    parts.push({ text: inline.text.substring(at), bold: false });
  }

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={recipe.title} onBack={() => onDone(false)} />
      {together?.banner != null && (
        <View style={[styles.banner, { backgroundColor: t.surfaceContainerHigh }]}>
          <Text style={{ color: t.onSurface }}>👥 {together.banner}</Text>
        </View>
      )}
      <Text style={[styles.progress, { color: t.onSurfaceVariant }]} accessibilityLiveRegion="polite">
        {steps.length === 0 ? 'No steps' : `Step ${index + 1} of ${steps.length}`}
      </Text>
      <ScrollView contentContainerStyle={styles.body}>
        {step?.section != null && <Text style={{ color: t.primary, fontWeight: '700' }}>{step.section}</Text>}
        <Text style={{ color: t.onSurface, fontSize: size, lineHeight: Math.round(size * 1.4) }}>
          {parts.map((p, i) => (
            <Text key={i} style={p.bold ? { fontWeight: '700', color: t.primary } : undefined}>
              {p.text}
            </Text>
          ))}
        </Text>
        {step?.detail != null && <Text style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{step.detail}</Text>}
        {found.map((f, i) => (
          <Pressable key={i} onPress={() => startTimer(f.label, f.seconds)} accessibilityRole="button" style={[styles.timerChip, { borderColor: t.primary }]}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>
              ⏱ Start {clock(f.seconds * 1000)} {f.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      {timers.length > 0 && (
        <View style={[styles.timers, { backgroundColor: t.surfaceContainerHigh }]}>
          {timers.map((x) => (
            <Pressable key={x.id} onLongPress={() => setTimers((all) => all.filter((y) => y.id !== x.id))} accessibilityHint="Long press to stop">
              <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '600' }}>
                {x.label}: {clock(x.endsAt - now)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {together !== undefined && index === steps.length - 1 && (
        <View style={{ paddingHorizontal: space.lg }}>
          <Button label={together.saved ? 'Saved to your recipes' : 'Save to my recipes'} kind="outlined" onPress={() => !together.saved && together.onSave()} />
        </View>
      )}
      <View style={styles.nav}>
        <View style={{ flex: 1 }}>{index > 0 && <Button label="Back" kind="outlined" onPress={() => setIndex(index - 1)} />}</View>
        <View style={{ flex: 1 }}>
          {index < steps.length - 1 ? <Button label="Next" onPress={() => setIndex(index + 1)} /> : <Button label="I made this" onPress={finish} />}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  progress: { paddingHorizontal: space.lg, paddingTop: space.md, fontSize: 14 },
  body: { padding: space.lg, gap: space.lg },
  timerChip: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm, alignSelf: 'flex-start' },
  timers: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs },
  nav: { flexDirection: 'row', gap: space.md, padding: space.lg, paddingBottom: space.xl },
  banner: { marginHorizontal: space.lg, marginTop: space.sm, borderRadius: radius.md, padding: space.md },
});
