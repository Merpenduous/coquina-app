// Cook mode (Flutter features/cooking): one step at a time in big type, each amount written into the step at the
// servings chosen (InlineAmounts), the step's timers one tap away (TimerDetector), and "I made this" at the end.
// Timers are the app's one TimerManager (services/notifications.ts, Flutter TimerManager.instance): they keep running
// when cook mode is left and ring from the phone's alarms while the app is closed. Each detected timer of the step
// sits above Back / Next with -1 / +1 / +5 min and Start; started ones are cards with a Stop / Dismiss menu.
// Todd (2026-12-29): the first page is "Gather your ingredients", and it counts as Step 1 (core cooking/cookPages.ts).
import { CookClock, type CookClockState, type PageFacts, CookPages, ExactAlarmExplainer as ExactAlarmWords, InlineAmounts, KitchenTimers, OptionalIngredients, kotlinLowercase, MakeTime, newId, TimerDetector, timerClock, timerDuration, type DataContainer, type DetectedTimer, type KitchenTimer, type Recipe } from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { toast } from '../toast';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Text, TextInput } from '../typography';
import { dropPickedPhoto, pickCookPhoto } from '../../data/recipePhotoFiles';
import { canOpenExactAlarmSettings, notificationPermission, rateLater, timers as timerManager } from '../../services/notifications';
import { ExactAlarmExplainer } from '../ExactAlarmExplainer';
import { naturalVoiceNow } from '../../services/cloud';
import { BackBar, Button, Chip } from '../components';
import { HandsFreeButton, useHandsFree } from '../handsFree';
import { useStateFlow } from '../hooks';
import { useImmersive } from '../shellBar';
import { cookingNow, type CookingBoxRecipe } from '../cookingNow';
import { radius, space, useTheme } from '../theme';
import { Icon } from '../icons';
import { Checkbox, EaseRow, easeWord } from '../faces';

/** Cook Together's hooks into Cook mode (Flutter CookTogetherHooks); absent = ordinary cooking. */
export interface CookTogetherHooks {
  /** A line under the top bar: who is hosting, or that the session ended. */
  readonly banner: string | null;
  /** This session's recipe is already in my box. */
  readonly saved: boolean;
  readonly onSave: () => void;
  /** Page changed: [step] of [total] as the progress record takes them (core CookPages.together: the gather page
   * counts, so they match the cook's own "Step 2 of 10"). */
  readonly onPage: (step: number, total: number) => void;
  /** "I made this": done for the host. */
  readonly onMadeIt: (total: number) => void;
  /** Keep the recipe? answer(true) = save it. */
  readonly askKeep: (title: string, answer: (save: boolean) => void) => void;
}

/** Cook mode's own keep-awake hold, apart from the busy-sync (awakeWhileBusy.ts) and shopping (shoppingMode.tsx) ones. */
const KEEP_AWAKE_TAG = 'coquina-cook';

export function CookScreen({ data, recipe, factor, onDone, together, original = false, startAt = null, box = null }: { data: DataContainer; recipe: Recipe; factor: number; onDone: (made: boolean, cook?: { readonly id: string; readonly seconds: number | null }, finished?: boolean) => void; together?: CookTogetherHooks; /** Todd (2026-12-01): cook the original steps (the recipe page showed them), not the simplified ones. */ original?: boolean; /** Back to a cook under way: the recipe step (0-based) its running timer was started on (ui/cookingNow.ts). Null = a new cook, which opens on the gather page. */ startAt?: number | null; /** A family box or friend group recipe: where the timer chip opens it again (ui/cookingNow.ts). */ box?: CookingBoxRecipe | null }) {
  const t = useTheme();
  // Full screen: the shell's tab bar steps aside (Cook together's cooking along is this screen too).
  useImmersive(together !== undefined ? 'cookTogether' : 'cook');
  const units = useStateFlow(data.settings.unitSystem);
  const textPercent = useStateFlow(data.settings.readingTextPercent);
  const steps = original ? recipe.steps : recipe.simplifiedSteps ?? recipe.steps;
  // The gather page's list: every ingredient at the servings and units chosen, under the recipe's own sections.
  const gatherList = useMemo(() => CookPages.gatherList(recipe.ingredients, factor, units), [recipe.ingredients, factor, units]);
  const gatherCount = CookPages.count(gatherList);
  // The pages: "Gather your ingredients" (when the recipe has any), the steps, then "You made it!" (page === pages).
  // Fixed for this cook by the list it opened with, so a page number never shifts under the cook.
  const [pages] = useState(() => CookPages.of(steps.length, gatherCount));
  const [page, setPage] = useState(() => CookPages.start(pages, startAt));
  const onGather = CookPages.isGather(pages, page);
  /** The recipe step on screen (0-based); the gather page and "You made it!" have none. */
  const index = CookPages.stepOf(pages, page);
  /** Ingredients ticked off while gathering (by their place in the recipe's list); kept while Cook mode is open. */
  const [gathered, setGathered] = useState<ReadonlySet<number>>(() => new Set());
  const tick = (i: number): void =>
    setGathered((was) => {
      const next = new Set(was);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  const [ease, setEase] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const cookId = useRef(newId()).current;
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const addPhoto = async (): Promise<void> => {
    if (photoBusy || saving) return;
    setPhotoBusy(true);
    const uri = await pickCookPhoto(cookId);
    if (uri !== null) {
      dropPickedPhoto(photo);
      setPhoto(uri);
    }
    setPhotoBusy(false);
  };
  /** Leaving without a saved cook: a picked photo's file goes with it. */
  const leave = (finished = false): void => {
    dropPickedPhoto(photo);
    // finished: "Finish without saving" (the recipe page then offers Edit recipe), not Back.
    onDone(false, undefined, finished);
  };
  const timers = useStateFlow(timerManager.timers);
  const pending = useStateFlow(timerManager.pending);
  const [now, setNow] = useState(Date.now());
  const asked = useRef(false);
  const [, redraw] = useState(0);
  const [exactWarning, setExactWarning] = useState<'none' | 'shown' | 'gone'>('none');
  /** The one-time "allow Alarms & reminders" explainer (launch audit S1, core cooking/exactAlarms.ts). */
  const [explainExact, setExplainExact] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [started] = useState(Date.now());
  // Todd (2026-12-29): each page is timed on its own (core cooking/cookClock.ts), so a last step left open while
  // dinner was plated and eaten can count as what it should have taken. Wall-clock stamps: nothing ticks, so the
  // phone sleeping or the app in the background loses nothing.
  const clock = useRef<CookClockState>(CookClock.start(page, started));
  /** The stopped clock, once "You made it!" first shows. */
  const [timed, setTimed] = useState<CookClockState | null>(null);
  /** Timers started here in this cook: the recipe step each was started on, and its longest length (time added). */
  const myTimers = useRef(new Map<string, { step: number; seconds: number }>());
  /** The answer to "Count it as": minutes picked or typed; null keeps the best guess. */
  const [countAs, setCountAs] = useState<number | null>(null);
  const [countTyped, setCountTyped] = useState('');
  useEffect(() => {
    for (const it of timers) {
      const mine = myTimers.current.get(it.id);
      if (mine !== undefined && it.totalSeconds > mine.seconds) myTimers.current.set(it.id, { ...mine, seconds: it.totalSeconds });
    }
  }, [timers]);
  useEffect(() => {
    if (clock.current.at === null) return;
    const at = Date.now();
    if (CookPages.isMadeIt(pages, page)) {
      clock.current = CookClock.stop(clock.current, at);
      setTimed(clock.current);
    } else clock.current = CookClock.move(clock.current, page, at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);
  const estimate = useMemo(() => {
    if (timed === null) return null;
    const at = Date.now();
    const facts: PageFacts[] = [];
    for (let p = 0; p < pages.pages; p++) {
      const i = CookPages.stepOf(pages, p);
      if (i === null) {
        facts.push({ page: p, writtenSeconds: 0, timerSeconds: 0, timerRunning: false, allowanceSeconds: CookClock.gatherAllowance(gatherCount) });
        continue;
      }
      const text = steps[i]?.text ?? '';
      const mine = [...myTimers.current].filter(([, v]) => v.step === i);
      facts.push({
        page: p,
        writtenSeconds: TimerDetector.find(text).reduce((n, f) => n + f.seconds, 0),
        timerSeconds: mine.reduce((n, [, v]) => n + v.seconds, 0),
        timerRunning: mine.some(([id]) => timerManager.timers.value.some((it) => it.id === id && !KitchenTimers.isFinished(it, at))),
        allowanceSeconds: CookClock.stepAllowance(text),
      });
    }
    return CookClock.estimate(timed, facts);
    // Worked out once, when the cook stops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timed]);
  /** This cook's seconds once "You made it!" shows, when it counts toward the average (MakeTime's limits). */
  const thisCook = estimate === null ? null : CookClock.total(estimate, countAs);
  const step = index === null ? undefined : steps[index];

  const inline = useMemo(
    () => (step === undefined ? null : InlineAmounts.build(step.text, recipe.ingredients, factor, units, step.section)),
    [step, recipe.ingredients, factor, units],
  );
  const found = useMemo(() => (step === undefined ? [] : TimerDetector.find(step.text)), [step]);

  // Todd (2026-12-06): the screen stays on while Cook mode is open (Cook together's cooking along too), and goes back
  // to normal sleep when it closes. expo-keep-awake is in the store builds already, so this goes out over the air.
  useEffect(() => {
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
  }, []);

  // Cook Together: report the step for the host's progress view.
  const onPage = together?.onPage;
  useEffect(() => {
    if (CookPages.isMadeIt(pages, page)) return;
    const at = CookPages.together(pages, page);
    onPage?.(at.step, at.total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pages]);

  useEffect(() => {
    if (timers.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [timers.length]);

  // Flutter _startTimer: the first timer asks for notifications (Android 13+, not yet granted).
  const startTimer = (f: DetectedTimer, key: string): void => {
    if (!asked.current) {
      asked.current = true;
      notificationPermission.request().then(() => redraw((n) => n + 1), () => {});
    }
    if (index === null) return;
    // The step number a clashing label carries ("Simmer (step 3)") is the one on screen, gather page counted.
    const result = timerManager.start(f.label, f.seconds, { pendingKey: key, stepNumber: CookPages.timerStepNumber(pages, index) });
    // Left running when Cook mode closes: the recipe page and the tab bar show it (ui/cookingNow.ts, TimerChip).
    if (together === undefined) cookingNow.value = { recipeId: recipe.id, title: recipe.title, step: index, own: data.recipes.get(recipe.id) !== null, box };
    if (!myTimers.current.has(result.timer.id)) myTimers.current.set(result.timer.id, { step: index, seconds: result.timer.totalSeconds });
    setHighlight(result.timer.id);
    setTimeout(() => setHighlight((h) => (h === result.timer.id ? null : h)), 2500);
    if (result.alreadyRunning) toast(`Your ${kotlinLowercase(result.timer.label)} timer is already running`, false);
    else {
      // Exact alarms off (Android 14+ new installs): the first time on this phone, the explainer; after that, the note.
      const ask = ExactAlarmWords.decide({ platform: Platform.OS, canScheduleExact: timerManager.canScheduleExact(), explained: data.settings.exactAlarmExplained(), canOpenSettings: canOpenExactAlarmSettings });
      if (ask === 'explain') setExplainExact(true);
      else if (ask === 'note' && exactWarning === 'none') setExactWarning('shown');
    }
  };
  const answerExact = (open: boolean): void => {
    data.settings.setExactAlarmExplained();
    setExplainExact(false);
    // The note stays until the phone says exact alarms are allowed (checked again when the app comes back to the front,
    // which also sets the running timers again as exact: services/notifications.ts).
    setExactWarning('shown');
    if (open) void timerManager.alarms.openExactAlarmSettings();
  };
  const prefix = !original && recipe.simplifiedSteps != null ? 's' : 'o';
  // Keyed by the recipe's own step, not the page: a timer started before the gather page existed is still this step's.
  const keyOf = (f: DetectedTimer): string => `${prefix}:${index ?? -1}:${f.start}`;
  const pendingRows = found.filter((f) => !timers.some((it) => !KitchenTimers.isFinished(it, now) && it.sourceKey === keyOf(f)));

  const onMadeIt = CookPages.isMadeIt(pages, page);
  const toMadeIt = (): void => {
    setPage(pages.pages);
  };

  // Hands-free (Flutter _toggleHandsFree / _obey): the mic in the top bar; spoken commands move, read and time.
  const voice = useHandsFree(data, recipe.id, naturalVoiceNow(), {
    // Hands-free counts as the screen does: "step 1" is the gather page (read as the list), "step 2" the first step.
    page,
    steps: pages.pages,
    goTo: (p) => (p >= pages.pages ? toMadeIt() : setPage(Math.max(0, p))),
    textOf: (p) => {
      if (CookPages.isGather(pages, p)) return CookPages.gatherSpoken(gatherList);
      const i = CookPages.stepOf(pages, p);
      const s = i === null ? undefined : steps[i];
      return s === undefined ? '' : InlineAmounts.build(s.text, recipe.ingredients, factor, units, s.section).text;
    },
    ingredients: OptionalIngredients.used(recipe.ingredients).filter((i) => i.raw.trim() !== '' || i.name.trim() !== '').map((i) => (i.raw.trim() === '' ? i.name : i.raw)),
    startTimer: () => {
      const f = found[0];
      if (f === undefined) return null;
      startTimer(f, keyOf(f));
      return f.label;
    },
    timers,
    cancelTimer: (id) => timerManager.cancel(id),
  });

  /** Save on the "You made it!" page: log the cook (ease on the recipe, this cook's time), draw the pantry down, and
   * say what it used with an Undo (Flutter saveCook + PantryUsedContent). */
  const finish = (): void => {
    if (saving || photoBusy) return;
    setSaving(true);
    const trimmed = note.trim();
    const makeSeconds = thisCook;
    // Its id and time go back to the recipe page, whose after-cook sheet can fix the time (Todd, 2026-12-06).
    const cook = { id: data.recipes.logCook({ id: cookId, recipeId: recipe.id, cookedAt: data.clock(), rating: null, note: trimmed === '' ? null : trimmed, photo }, { ease, makeSeconds }), seconds: makeSeconds };
    rateLater.ask(recipe); // the stars are asked for half an hour on, once it has been eaten
    // The cook is logged; a pantry hiccup must not make the cook log it twice.
    try {
      // Family pantry (Todd 2026-12-01): drawn from the pantry the Pantry tab shows (Me or Family).
      const pantry = data.pantryPlaces.current();
      const uses = pantry.drawDown(recipe, factor);
      if (uses.length > 0) {
        Alert.alert('Pantry', `Used from ${pantry === data.familyPantry ? 'the family pantry' : 'your pantry'}: ${uses.map((u) => u.after.name).join(', ')}`, [
          { text: 'Undo', onPress: () => pantry.undoDraw(uses) },
          { text: 'Done', style: 'cancel' },
        ]);
      }
    } catch {
      // nothing drawn
    }
    if (together !== undefined) {
      together.onMadeIt(CookPages.together(pages, pages.pages).total);
      if (!together.saved) {
        together.askKeep(recipe.title, (save) => {
          if (save) together.onSave();
          onDone(true, cook);
        });
        return;
      }
    }
    onDone(true, cook);
  };

  const size = Math.round((24 * textPercent) / 100);
  /** The gather list's type: a little under a step's, so a long list needs less scrolling; it follows the same setting. */
  const gatherSize = Math.round((20 * textPercent) / 100);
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
      <BackBar title={recipe.title} onBack={() => leave()} right={<HandsFreeButton on={voice.on} onPress={() => void voice.toggle()} color={t.onSurface} />} />
      {together?.banner != null && (
        <View style={[styles.banner, { backgroundColor: t.surfaceContainerHigh }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="groups_rounded" size={20} color={t.onSurface} /><Text style={{ color: t.onSurface, flexShrink: 1 }}>{together.banner}</Text></View>
        </View>
      )}
      {onMadeIt ? (
        <ScrollView contentContainerStyle={[styles.body, { alignItems: 'stretch' }]} keyboardShouldPersistTaps="handled">
          <Text style={{ color: t.primary, fontSize: 30, fontWeight: '800', textAlign: 'center', letterSpacing: 1 }} accessibilityRole="header">
            YOU MADE IT!
          </Text>
          <Text style={{ color: t.onSurface, fontSize: 18, textAlign: 'center' }}>How easy was {recipe.title} to make?</Text>
          <View style={styles.easeRow}>
            <EaseRow ease={ease} onPick={setEase} />
          </View>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13, textAlign: 'center' }}>{ease === null ? "We'll ask how it tasted in half an hour." : `${easeWord(ease)} to make`}</Text>
          {thisCook !== null && (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13, textAlign: 'center' }}>
              This time: {MakeTime.format(Math.max(1, Math.round(thisCook / 60)))}. It goes into your average time, and you can change it after Save.
            </Text>
          )}
          {/* Asked once, here, about the page that ran longest past what it needed; left alone, the best guess stands. */}
          {estimate !== null && estimate.ask !== null && (
            <View style={{ gap: space.xs, alignItems: 'center' }}>
              <Text style={{ color: t.onSurface, fontSize: 14, textAlign: 'center' }}>{CookClock.question(estimate.ask, CookPages.number(estimate.ask.page))}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: space.sm }}>
                {estimate.ask.options.map((m) => (
                  <Chip
                    key={m}
                    label={CookClock.optionLabel(estimate.ask!, m)}
                    selected={countTyped === '' && (countAs ?? estimate.ask!.pick) === m}
                    onPress={() => {
                      setCountTyped('');
                      setCountAs(m);
                    }}
                  />
                ))}
                <TextInput
                  value={countTyped}
                  onChangeText={(s) => {
                    const digits = s.replace(/\D/g, '').slice(0, 3);
                    setCountTyped(digits);
                    setCountAs(digits === '' ? null : CookClock.clampAnswer(estimate.ask!, Number(digits)));
                  }}
                  keyboardType="number-pad"
                  placeholder="min"
                  placeholderTextColor={t.onSurfaceVariant}
                  accessibilityLabel="Or type the minutes to count"
                  style={{ color: t.onSurface, borderColor: t.outline, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: space.sm, paddingVertical: 4, minWidth: 64, textAlign: 'center' }}
                />
              </View>
            </View>
          )}
          <TextInput
            value={note}
            onChangeText={setNote}
            multiline
            placeholder="What would you change next time?"
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel="Note to self"
            style={[styles.note, { color: t.onSurface, borderColor: t.outline }]}
          />
          {photo !== null ? (
            <View>
              <Image source={{ uri: photo }} style={styles.cookPhoto} accessibilityLabel="Your photo" />
              <Pressable
                onPress={() => {
                  dropPickedPhoto(photo);
                  setPhoto(null);
                }}
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                style={[styles.removePhoto, { backgroundColor: t.surfaceContainerHigh }]}
              >
                <Icon name="close_rounded" size={20} color={t.onSurface} />
              </Pressable>
            </View>
          ) : (
            <Button label={photoBusy ? 'Adding photo…' : 'Add a photo'} kind="outlined" onPress={() => void addPhoto()} />
          )}
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Button label="Last step" kind="outlined" onPress={() => !saving && setPage(CookPages.last(pages))} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label={saving ? 'Saving…' : 'Save'} onPress={finish} />
            </View>
          </View>
          <Pressable onPress={() => !saving && leave(true)} accessibilityRole="button" style={{ alignSelf: 'center', padding: space.md }}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>Finish without saving</Text>
          </Pressable>
        </ScrollView>
      ) : (
        <>
      <Text style={[styles.progress, { color: t.onSurfaceVariant }]} accessibilityLiveRegion="polite">
        {CookPages.progressLabel(pages, page)}
      </Text>
      {onGather ? (
        <ScrollView contentContainerStyle={styles.body}>
          <View style={{ gap: space.xs }}>
            <Text style={{ color: t.onSurface, fontSize: size, lineHeight: Math.round(size * 1.3), fontWeight: '700' }} accessibilityRole="header">
              {CookPages.GATHER_TITLE}
            </Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 14 }} accessibilityLiveRegion="polite">
              {CookPages.gatheredLabel(gatherList.reduce((n, s) => n + s.lines.filter((l) => gathered.has(l.index)).length, 0), gatherCount)}. Tap each one as you get it out.
            </Text>
          </View>
          {gatherList.map((s, k) => (
            <View key={k} style={{ gap: space.xs }}>
              {s.section !== null && <Text style={{ color: t.primary, fontWeight: '700', fontSize: Math.round(gatherSize * 0.85) }}>{s.section}</Text>}
              {s.lines.map((l) => {
                const got = gathered.has(l.index);
                return (
                  <Pressable key={l.index} onPress={() => tick(l.index)} accessibilityRole="checkbox" accessibilityState={{ checked: got }} accessibilityLabel={l.optional ? `${l.text}, optional` : l.text} style={styles.gatherRow}>
                    <Checkbox checked={got} />
                    <Text style={{ flex: 1, color: got ? t.onSurfaceVariant : t.onSurface, fontSize: gatherSize, lineHeight: Math.round(gatherSize * 1.35), textDecorationLine: got ? 'line-through' : 'none' }}>
                      {l.amount !== '' && l.text.startsWith(l.amount) ? (
                        <>
                          <Text style={{ fontWeight: '700', color: got ? t.onSurfaceVariant : t.primary }}>{l.amount}</Text>
                          {l.text.substring(l.amount.length)}
                        </>
                      ) : (
                        l.text
                      )}
                      {l.optional && <Text style={{ color: t.onSurfaceVariant, fontStyle: 'italic' }}> (optional)</Text>}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </ScrollView>
      ) : (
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
      </ScrollView>
      )}
      <View style={styles.timers}>
        {!timerManager.canNotify() && timers.length > 0 && (
          <Warning text="Timers can't ring: allow notifications." detail="With the app open they still beep and buzz." onAllow={() => void timerManager.alarms.openNotificationSettings()} />
        )}
        {exactWarning === 'shown' && !timerManager.canScheduleExact() && (
          <Warning
            text="Timers may ring a little late."
            detail="Allow Alarms & reminders"
            onAllow={() => {
              setExactWarning('gone');
              void timerManager.alarms.openExactAlarmSettings();
            }}
          />
        )}
        {pendingRows.map((f) => {
          const key = keyOf(f);
          const extra = pending.get(key) ?? 0;
          return (
            <View key={key} style={[styles.card, { backgroundColor: t.surfaceContainer }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="timer_rounded" size={18} color={t.onSurface} /><Text numberOfLines={1} style={[styles.cardName, { color: t.onSurface, flexShrink: 1 }]}>{f.label}</Text></View>
              <View style={styles.cardRow}>
                <Text style={[styles.cardTime, { color: t.onSurface }]}>{timerDuration(f.seconds + extra)}</Text>
                <TimeButton minutes={-1} label={f.label} color={t.primary} enabled={f.seconds + extra > 60} onPress={() => timerManager.takePending(key, 60, f.seconds)} />
                <TimeButton minutes={1} label={f.label} color={t.primary} onPress={() => timerManager.addPending(key, 60)} />
                <TimeButton minutes={5} label={f.label} color={t.primary} onPress={() => timerManager.addPending(key, 300)} />
                <Pressable onPress={() => startTimer(f, key)} accessibilityRole="button" accessibilityLabel={`Start the ${kotlinLowercase(f.label)} timer`} style={styles.play}>
                  <Icon name="play_arrow_rounded" size={28} color={t.primary} />
                </Pressable>
              </View>
            </View>
          );
        })}
        {timers.map((x) => (
          <TimerCard key={x.id} timer={x} now={now} highlighted={x.id === highlight} />
        ))}
      </View>
      {together !== undefined && !onGather && page === CookPages.last(pages) && (
        <View style={{ paddingHorizontal: space.lg }}>
          <Button label={together.saved ? 'Saved to your recipes' : 'Save to my recipes'} kind="outlined" onPress={() => !together.saved && together.onSave()} />
        </View>
      )}
      <View style={styles.nav}>
        <View style={{ flex: 1 }}>{page > 0 && <Button label="Back" kind="outlined" onPress={() => setPage(page - 1)} />}</View>
        <View style={{ flex: 1 }}>
          {/* Next on the gather page works whether or not everything is ticked. */}
          {page < pages.pages - 1 ? <Button label="Next" onPress={() => setPage(page + 1)} /> : <Button label="I made this" onPress={toMadeIt} />}
        </View>
      </View>
        </>
      )}
      <ExactAlarmExplainer visible={explainExact} onOpenSettings={() => answerExact(true)} onNotNow={() => answerExact(false)} />
    </View>
  );
}

function Warning({ text, detail, onAllow }: { text: string; detail: string; onAllow: () => void }) {
  const t = useTheme();
  return (
    <View style={[styles.warning, { backgroundColor: t.tertiaryContainer }]}>
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="alarm_on_rounded" size={20} color={t.onSurface} /><Text style={{ color: t.onSurface, fontWeight: '700', flexShrink: 1 }}>{text}</Text></View>
        <Text style={{ color: t.onSurfaceVariant }}>{detail}</Text>
      </View>
      <Pressable onPress={onAllow} accessibilityRole="button" style={styles.play}>
        <Text style={{ color: t.tertiary, fontWeight: '700' }}>Allow</Text>
      </Pressable>
    </View>
  );
}

function TimeButton({ minutes, label, color, onPress, enabled = true }: { minutes: number; label: string; color: string; onPress: () => void; enabled?: boolean }) {
  const n = Math.abs(minutes);
  const words = minutes < 0 ? `Take ${n} ${n === 1 ? 'minute' : 'minutes'} off` : `Add ${n} ${n === 1 ? 'minute' : 'minutes'} to`;
  return (
    <Pressable
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityLabel={`${words} the ${kotlinLowercase(label)} timer`}
      style={[styles.timeButton, { borderColor: color, opacity: enabled ? 1 : 0.4 }]}
    >
      <Text style={{ color, fontWeight: '600' }}>{minutes < 0 ? `${minutes}` : `+${minutes}`} min</Text>
    </Pressable>
  );
}

/** One started timer (Flutter _TimerChips): a tap on the name opens Stop / Dismiss; -1 / +1 / +5 min change it. */
function TimerCard({ timer, now, highlighted }: { timer: KitchenTimer; now: number; highlighted: boolean }) {
  const t = useTheme();
  const finished = KitchenTimers.isFinished(timer, now);
  const bg = finished ? t.tertiaryContainer : t.primaryContainer;
  const fg = finished ? t.tertiary : t.onPrimaryContainer;
  const menu = (): void =>
    Alert.alert(timer.label, undefined, [
      finished ? { text: 'Dismiss', onPress: () => timerManager.dismiss(timer.id) } : { text: 'Stop timer', style: 'destructive', onPress: () => timerManager.cancel(timer.id) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  return (
    <View style={[styles.card, { backgroundColor: bg, borderColor: highlighted ? t.primary : 'transparent', borderWidth: 2 }]}>
      <Pressable onPress={menu} onLongPress={menu} accessibilityRole="button" accessibilityHint="Timer options">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="timer_rounded" size={18} color={fg} /><Text numberOfLines={1} style={[styles.cardName, { color: fg, flexShrink: 1 }]}>{timer.label}</Text><Icon name="more_vert_rounded" size={18} color={fg} /></View>
      </Pressable>
      <View style={styles.cardRow}>
        <Text style={[styles.cardTime, { color: fg }]}>{finished ? 'done' : timerClock(KitchenTimers.remainingSeconds(timer, now))}</Text>
        {!finished && <TimeButton minutes={-1} label={timer.label} color={fg} onPress={() => timerManager.takeTime(timer.id, 60)} />}
        <TimeButton minutes={1} label={timer.label} color={fg} onPress={() => timerManager.addTime(timer.id, 60)} />
        <TimeButton minutes={5} label={timer.label} color={fg} onPress={() => timerManager.addTime(timer.id, 300)} />
        {finished && (
          <Pressable onPress={() => timerManager.dismiss(timer.id)} accessibilityRole="button" accessibilityLabel={`Dismiss the ${kotlinLowercase(timer.label)} timer`} style={styles.play}>
            <Icon name="close_rounded" size={20} color={fg} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cookPhoto: { width: '100%', aspectRatio: 4 / 3, borderRadius: radius.md },
  removePhoto: { position: 'absolute', top: space.sm, right: space.sm, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  easeRow: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
  ease: { alignItems: 'center', borderWidth: 2, borderRadius: radius.lg, paddingHorizontal: space.sm, paddingVertical: space.xs },
  note: { borderWidth: 1, borderRadius: radius.md, minHeight: 80, padding: space.md, textAlignVertical: 'top', fontSize: 16 },
  fill: { flex: 1 },
  progress: { paddingHorizontal: space.lg, paddingTop: space.md, fontSize: 14 },
  gatherRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, minHeight: 44 },
  body: { padding: space.lg, gap: space.lg },
  timers: { paddingHorizontal: space.lg, gap: space.xs },
  card: { borderRadius: radius.md, paddingLeft: space.md, paddingRight: space.xs, paddingTop: space.sm, paddingBottom: space.xs },
  cardName: { fontSize: 16, fontWeight: '600' },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  cardTime: { flex: 1, fontSize: 18, fontWeight: '600', paddingLeft: space.lg },
  timeButton: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 4 },
  play: { padding: space.sm },
  warning: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, padding: space.md },
  nav: { flexDirection: 'row', gap: space.md, padding: space.lg, paddingBottom: space.xl },
  banner: { marginHorizontal: space.lg, marginTop: space.sm, borderRadius: radius.md, padding: space.md },
});
