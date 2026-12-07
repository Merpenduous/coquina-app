// Organize and Clean up (Flutter features/tidy ai_tidy_screen.dart, tidy_parts.dart): pick recipes -> run (server AI,
// keeps going if the screen is left) -> review -> apply -> undo. The controllers are the app's (cloud.ts tidyRuns), so a
// run outlives this screen and a killed run comes back as a review. The words are Flutter's.
import {
  applyPantryCleanUpOn,
  batchProgressLabel,
  EverythingPantryWords,
  everythingPantryStep,
  everythingPantryStepDue,
  PantryCleanUpWords,
  shownPantry,
  type DataContainer,
  type EverythingState,
  type PantryCleanUpApplied,
  type PantryItem,
  type UndoResult,
  EverythingPlans,
  EverythingStates,
  MANY_BATCHES_MESSAGE,
  SIMPLIFY_LEVELS,
  strengthOf,
  CleanUpLogic,
  COURSE_LABELS,
  FunctionsAiGateway,
  recipeEquals,
  runSizeLabel,
  TidyCostWords,
  TidyFilters,
  timeLeftLabel,
  usesLeft,
  ActionCosts,
  type AiRow,
  type AiTidyController,
  type AiTidyState,
  type CleanedText,
  type CleanUpController,
  type OrganizeController,
  type OrganizeSuggestion,
  type Recipe,
  type Safety,
  type EverythingPhase,
  type EvRow,
  type TidyEverythingController,
  TidyBatchWords,
  type BackgroundView,
  type BackgroundReady,
  type TidyBatchTool,
  type TidyWay,
} from '@coquina/core';
import { ReportAnswerButton } from '../safetyUi';
import { GetActionsButton } from '../getActions';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Switch } from '../brandSwitch';
import { Text } from '../typography';
import { BackBar, Button, Chip } from '../components';
import { useObserved, useStateFlow } from '../hooks';
import { PantryCleanUpSheet } from '../PantryCleanUpSheet';
import { radius, space, useTheme } from '../theme';
import { undoText } from './TidyScreens';

import { Checkbox } from '../faces';
import { Icon } from '../icons';

const TIDY_SIGN_IN = 'Sign in to use advanced features.';
const TIDY_OFFLINE = "Can't reach advanced features right now. Connect to the internet and try again.";
const TIDY_NOT_ON = "This isn't switched on yet.";
const KEEPS_GOING = 'You can leave this screen. It keeps going, and what is done so far is kept even if Coquina is closed.';

const recipeCount = (n: number): string => (n === 1 ? '1 recipe' : `${n} recipes`);
// Todd 2026-12-02: prices in actions at the server's price (Organize 3 per 20 recipes), core TidyCostWords.
const priceOf = TidyCostWords.price;

function Note({ bold, text, warn }: { bold?: string | undefined; text: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: warn ? t.tertiaryContainer : t.surfaceContainerHigh }]}>
      <Text style={{ color: t.onSurface }}>
        {bold ? <Text style={{ fontWeight: '700' }}>{bold} </Text> : null}
        {text}
      </Text>
    </View>
  );
}

function Muted({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{children}</Text>;
}

function BeforeAfter({ before, after }: { before: string; after: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Now</Text>
      <Text style={{ color: t.onSurfaceVariant }}>{before.trim() === '' ? '(none)' : before}</Text>
      <Text style={{ color: t.primary, fontSize: 12 }}>Suggested</Text>
      <Text style={{ color: t.onSurface }}>{after.trim() === '' ? '(none)' : after}</Text>
    </View>
  );
}

function Tick({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.tick}>
      <Checkbox checked={on} />
      <Text style={{ color: t.onSurface, flex: 1 }} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

/** What a run costs, or why it can't run (Flutter AiCost). */
function AiCost<T>({ vm, s, needed, onSignIn }: { vm: AiTidyController<T>; s: AiTidyState<T>; needed: number; onSignIn: () => void }) {
  const r = s.readiness;
  if (r === null) return <Muted>{TidyCostWords.checking}</Muted>;
  if (r.kind === 'SignedOut') return <Problem text={TIDY_SIGN_IN} button="Sign in" onPress={onSignIn} />;
  if (r.kind === 'Offline') return <Problem text={TIDY_OFFLINE} button="Try again" onPress={() => vm.check()} />;
  if (r.kind === 'NotOnYet') return <Problem text={TIDY_NOT_ON} button="Try again" onPress={() => vm.check()} />;
  const left = usesLeft(r.quota);
  const family = TidyCostWords.family(r);
  const text =
    left <= 0 ? TidyCostWords.noneLeft(family) : needed === 0 ? 'Pick some recipes first.' : needed > left ? TidyCostWords.tooMany(needed, left, family) : '';
  return (
    <>
      <Note bold={needed > 0 ? priceOf(r, needed) : ''} text={text} warn={needed > left || left <= 0} />
      <GetActionsButton quota={r.quota} />
    </>
  );
}

function Problem({ text, button, onPress }: { text: string; button: string; onPress: () => void }) {
  return (
    <View style={{ gap: space.sm }}>
      <Note text={text} warn />
      <Button label={button} kind="outlined" onPress={onPress} />
    </View>
  );
}

/**
 * Todd (2026-12-01): "We don't want people accidentally re-running 10000 recipes over and over again". A run of more
 * than 50 recipes asks first, with the count and the actions it uses (the count only on a family account); Cancel is
 * the default answer. The controllers refuse such a run without this yes.
 */
function confirmThen(text: string | null, go: () => void, yes = 'Tidy them'): void {
  if (text === null) {
    go();
    return;
  }
  Alert.alert(text, undefined, [{ text: 'Cancel', style: 'cancel' }, { text: yes, onPress: go }], { cancelable: true });
}

// ------------------------------------------------------------------------------------------------ Tidy in the background
// Todd (2026-12-02): 50 or more recipes run in the background (core tidy/tidyBatch.ts). The words are the core's
// TidyBatchWords, the same on the website.

/** The confirm's yes for a run going [way]. */
const yesFor = (way: TidyWay): string => (way === 'background' ? TidyBatchWords.confirmButton : 'Tidy them');

/** Before starting: which way this run will go. */
function WayNote({ way, recipes }: { way: TidyWay; recipes: number }) {
  if (recipes <= 0) return null;
  return way === 'background'
    ? <Note bold={`${TidyBatchWords.wayBackgroundTitle}.`} text={TidyBatchWords.wayBackground(recipes)} />
    : <Note bold={`${TidyBatchWords.wayInstantTitle}.`} text={TidyBatchWords.wayInstant} />;
}

/** The top of the pick screen: a background tidy that couldn't start or was cleared, another tool's job in this box. */
function BackgroundNotes({ notice, otherTool, onDismiss }: {
  notice: { readonly title: string | null; readonly text: string } | null; otherTool: TidyBatchTool | null; onDismiss: () => void;
}) {
  const t = useTheme();
  return (
    <>
      {notice !== null && (
        <View style={{ gap: space.xs }}>
          <Note bold={notice.title === null ? undefined : `${notice.title}.`} text={notice.text} warn={notice.title === null} />
          <Pressable onPress={onDismiss} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary }}>{TidyBatchWords.ok}</Text>
          </Pressable>
        </View>
      )}
      {otherTool !== null && <Note text={TidyBatchWords.otherTool(otherTool)} />}
    </>
  );
}

/** Under the price: a background run needs more actions than the person has (it sets them all aside). */
function ShortNote({ short }: { short: { needed: number; left: number } | null }) {
  return short === null ? null : <Note text={TidyBatchWords.needsAllUpFront(short.needed, short.left)} warn />;
}

/** The waiting screen: warm, plain, and what happens next. */
function Waiting({ view, onCheck, onCancel }: { view: BackgroundView; onCheck: () => void; onCancel: () => void }) {
  const t = useTheme();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  if (view.phase === 'sending' || view.phase === 'collecting') {
    return (
      <View style={{ gap: space.md }} accessibilityLiveRegion="polite">
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 20 }}>
          {view.phase === 'sending' ? TidyBatchWords.headline : TidyBatchWords.readyTitle}
        </Text>
        <ActivityIndicator color={t.primary} />
        {view.phase === 'sending' && <Muted>{TidyBatchWords.sending}</Muted>}
      </View>
    );
  }
  const ask = (): void =>
    Alert.alert(TidyBatchWords.cancelQuestion, TidyBatchWords.cancelBody, [
      { text: TidyBatchWords.cancelKeep, style: 'cancel' },
      { text: TidyBatchWords.cancelYes, style: 'destructive', onPress: onCancel },
    ], { cancelable: true });
  return (
    <View style={{ gap: space.md }} accessibilityLiveRegion="polite">
      <View style={[styles.row, { gap: space.sm }]}>
        <Icon name="schedule_rounded" size={28} color={t.primary} />
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 20, flex: 1 }}>{TidyBatchWords.headline}</Text>
      </View>
      <Text style={{ color: t.onSurface, fontSize: 16 }}>{TidyBatchWords.body}</Text>
      <View style={[styles.card, { borderColor: t.outlineVariant, backgroundColor: t.surfaceContainerLow }]}>
        {TidyBatchWords.reassurance.map((line) => (
          <View key={line} style={[styles.row, { alignItems: 'flex-start', flexWrap: 'nowrap' }]}>
            <Icon name="check_circle_rounded" size={20} color={t.primary} />
            <Text style={{ color: t.onSurface, flex: 1 }}>{line}</Text>
          </View>
        ))}
      </View>
      <Muted>{TidyBatchWords.started(view.recipes, view.startedAt, now)}</Muted>
      {view.phase === 'canceling' && <Note text={TidyBatchWords.canceling} />}
      {view.offline && <Note text={TidyBatchWords.offline} warn />}
      {view.notYet && !view.offline && !view.checking && view.phase === 'waiting' && <Muted>{TidyBatchWords.stillGoing}</Muted>}
      <Button label={view.checking ? TidyBatchWords.checking : TidyBatchWords.checkNow} kind="outlined" onPress={() => !view.checking && onCheck()} />
      {view.phase === 'waiting' && (
        <Pressable onPress={ask} accessibilityRole="button" hitSlop={8}>
          <Text style={{ color: t.primary }}>{TidyBatchWords.cancel}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** On top of a review that came from a background tidy. */
function ReadyNote({ ready }: { ready: BackgroundReady | null }) {
  if (ready === null) return null;
  const back = TidyBatchWords.givenBack(ready.givenBack, ready.unit);
  return <Note bold={`${TidyBatchWords.readyTitle}.`} text={[ready.canceled ? TidyBatchWords.readyCanceled : TidyBatchWords.ready, back].filter((x) => x !== '').join(' ')} />;
}

/** "Redo recipes already tidied": off every time the screen opens (never remembered), with how many it would add. */
function RedoSwitch({ on, count, onChange }: { on: boolean; count: number; onChange: (on: boolean) => void }) {
  const t = useTheme();
  if (count === 0 && !on) return null;
  return (
    <View style={[styles.row, { justifyContent: 'space-between' }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.onSurface, fontWeight: '600' }}>Redo recipes already tidied</Text>
        <Muted>{`Off: they're skipped. On: ${recipeCount(count)} already tidied would be done again, and use actions again.`}</Muted>
      </View>
      <Switch value={on} onValueChange={onChange} accessibilityLabel="Redo recipes already tidied" />
    </View>
  );
}

/** Todd's change (1.0.34): one tap runs every recipe this tool hasn't done, with one review at the end. A recipe it
 * did stays done when it's edited (Todd, 2026-12-01: "don't have editing a recipe count as new again"). */
function OneTapRun<T>({ vm, s, verb }: { vm: AiTidyController<T>; s: AiTidyState<T>; verb: string }) {
  const [fresh, done] = useStateFlow(vm.doneCounts);
  const n = s.redo ? fresh + done : fresh;
  return (
    <View style={{ gap: space.xs }}>
      <Button
        label={n === 0 ? 'All recipes done' : `${verb} all ${s.redo ? '' : 'new '}(${n})`}
        onPress={() => {
          if (n === 0) return;
          confirmThen(vm.confirmText(vm.allNew()), () => vm.runAllNew(true), yesFor(vm.wayFor(vm.allNew())));
        }}
        kind={n === 0 ? 'outlined' : 'filled'}
      />
      <Muted>
        {done === 0
          ? 'Recipes not tidied yet. Runs in the background, with one review at the end.'
          : `Runs in the background, with one review at the end. ${recipeCount(done)} already tidied ${s.redo ? 'are included' : 'are skipped, even after an edit'}.`}
      </Muted>
      <RedoSwitch on={s.redo} count={done} onChange={(on) => vm.setRedo(on)} />
    </View>
  );
}

function Scaffold({ title, onBack, children, footer }: { title: string; onBack: () => void; children: ReactNode; footer?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={title} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>{children}</ScrollView>
      {footer !== undefined && <View style={styles.footer}>{footer}</View>}
    </View>
  );
}

/** The pick list. Its Run button is PickFooter, pinned under the list (Todd, 2026-12-01: "clean up 30 recipes needs to
 * be pinned to the bottom (scrolling 900+ recipes is too much)"). */
function Pick<T>({ vm, s, header, onSignIn }: { vm: AiTidyController<T>; s: AiTidyState<T>; header: ReactNode; onSignIn: () => void }) {
  const needed = vm.needed(s);
  return (
    <>
      <BackgroundNotes notice={s.notice} otherTool={s.otherTool} onDismiss={() => vm.dismissNotice()} />
      {header}
      {s.selected.size > 0 && <Text>{runSizeLabel(s.selected.size, needed, TidyCostWords.family(s.readiness))}</Text>}
      <AiCost vm={vm} s={s} needed={needed} onSignIn={onSignIn} />
      <WayNote way={vm.wayFor(vm.picked(s))} recipes={s.selected.size} />
      <ShortNote short={vm.backgroundShort(s)} />
      {s.loaded && s.recipes.length === 0 && <Muted>Your box is empty.</Muted>}
      {s.recipes.map((r) => (
        <Tick key={r.id} on={s.selected.has(r.id)} label={s.doneIds.has(r.id) ? `${r.title} · already tidied` : r.title} onPress={() => vm.toggle(r.id)} />
      ))}
    </>
  );
}

/** The pick stage's price line and Run button, always on screen below the scrolling list. */
function PickFooter<T>({ vm, s, button }: { vm: AiTidyController<T>; s: AiTidyState<T>; button: string }) {
  const needed = vm.needed(s);
  const can = s.readiness !== null && s.readiness.kind === 'Ready' && usesLeft(s.readiness.quota) > 0 && needed > 0;
  return (
    <View style={{ gap: space.xs }}>
      {needed > 0 && <Text style={{ fontWeight: '600' }}>{priceOf(s.readiness, needed)}</Text>}
      <Button label={button} onPress={() => can && confirmThen(vm.confirmText(vm.picked(s)), () => void vm.run(true), yesFor(vm.wayFor(vm.picked(s))))} kind={can ? 'filled' : 'outlined'} />
    </View>
  );
}

function Running<T>({ vm, s }: { vm: AiTidyController<T>; s: AiTidyState<T> }) {
  const t = useTheme();
  const [done, total] = s.progress;
  const recipes = s.selected.size;
  const label = batchProgressLabel(done, total, vm.batchSize, recipes);
  const left = timeLeftLabel(done, total, vm.runElapsed);
  return (
    <View style={{ gap: space.md }} accessibilityLiveRegion="polite">
      <Text style={{ color: t.onSurface }}>{label ?? 'Asking advanced features'}</Text>
      <ActivityIndicator color={t.primary} />
      <Muted>{left ?? FunctionsAiGateway.workingMessage}</Muted>
      <Muted>{KEEPS_GOING}</Muted>
      <Button label={s.stopping ? 'Cancelling after this one…' : 'Cancel'} kind="outlined" onPress={() => vm.stopRun()} />
    </View>
  );
}

function Review<T>({ vm, s, header, button, row, onDone, report }: {
  vm: AiTidyController<T>; s: AiTidyState<T>; header: ReactNode; button: string; row: (r: AiRow<T>) => ReactNode; onDone: () => void;
  /** 1.0.13 (App Store 5.1.2): each answer can be reported. */
  report?: { safety: Safety; kind: string } | null;
}) {
  const t = useTheme();
  const stoppedText = s.stopped === null ? null : s.stopped === FunctionsAiGateway.notOnYetMessage && s.used > 0 ? TIDY_NOT_ON : s.stopped;
  return (
    <>
      <ReadyNote ready={s.ready} />
      {stoppedText !== null && <Note bold="Stopped early." text={s.rows.length > 0 ? `${stoppedText} What came back so far is below.` : stoppedText} warn />}
      <Muted>{`${TidyCostWords.used(s.used, TidyCostWords.family(s.readiness))} Nothing has been changed yet.`}</Muted>
      {s.rows.length === 0 && s.stopped === null && <Text style={{ color: t.onSurface }}>Nothing to change.</Text>}
      {s.rows.length > 0 && header}
      {s.error !== null && <Text style={{ color: t.error }}>{s.error}</Text>}
      {s.rows.length > 0 && (
        <Pressable onPress={() => !s.busy && vm.reset()} accessibilityRole="button" hitSlop={8}>
          <Text style={{ color: t.primary }}>Throw these suggestions away</Text>
        </Pressable>
      )}
      {s.rows.map((r) => (
        <View key={r.recipe.id} style={[styles.card, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
          {row(r)}
          {report != null && <ReportAnswerButton safety={report.safety} signedIn kind={report.kind} answer={() => `${r.recipe.title}: ${JSON.stringify(r.value)}`} />}
        </View>
      ))}
      {s.skipped.length > 0 && (
        <View style={{ gap: 4 }}>
          <Text style={{ color: t.onSurface, fontWeight: '600' }}>Left as they were</Text>
          {s.skipped.map(([title, why], i) => (
            <Muted key={`${title}-${i}`}>
              {title}: {why}
            </Muted>
          ))}
        </View>
      )}
      {s.rows.length === 0 && (
        <Button
          label="Done"
          onPress={() => {
            vm.reset();
            onDone();
          }}
        />
      )}
    </>
  );
}

/**
 * The review's Accept all and Save/Apply buttons, pinned under the scrolling suggestions (Todd, 2026-12-01: "add an
 * 'accept all' button to clean up"; it was at the very end of a long list). Nothing while there are no suggestions.
 */
function ReviewFooter<T>({ vm, s, button }: { vm: AiTidyController<T>; s: AiTidyState<T>; button: string }) {
  if (s.rows.length === 0) return null;
  return (
    <View style={{ gap: space.xs }}>
      <Button label={`Accept all ${s.rows.length}`} kind="outlined" onPress={() => !s.busy && vm.acceptAllAndApply()} />
      <Button label={button} onPress={() => vm.applyAccepted()} kind={!s.busy && vm.toApply(s).length > 0 ? 'filled' : 'outlined'} />
    </View>
  );
}

function Done<T>({ vm, s, onBack }: { vm: AiTidyController<T>; s: AiTidyState<T>; onBack: () => void }) {
  const result = s.result!;
  return (
    <>
      <Note bold={s.undone !== null ? 'Undone.' : `Changed ${recipeCount(result.changed)}.`} text={s.undone === null ? '' : undoText(s.undone)} />
      {result.stale.length > 0 && <Note bold="Left alone:" text={`${result.stale.join(', ')}. Changed since you looked, so nothing was overwritten.`} />}
      {s.undone === null && result.batchId !== null && <Button label="Undo all of it" kind="outlined" onPress={() => vm.undo()} />}
      <Button
        label="Done"
        onPress={() => {
          vm.reset();
          onBack();
        }}
      />
    </>
  );
}

const labels = (r: Recipe): string => [...r.courses.map((c) => COURSE_LABELS[c]), ...r.tags].join(' · ');
const sameSet = (a: ReadonlySet<string>, b: readonly Recipe[]): boolean => a.size === b.length && b.every((r) => a.has(r.id));

export function OrganizeScreen({ vm, onBack, onSignIn, safety = null }: { vm: OrganizeController; onBack: () => void; onSignIn: () => void; safety?: Safety | null }) {
  const t = useTheme();
  const s = useStateFlow(vm.state);
  const missing = s.recipes.filter((r) => vm.startSelected(r));
  return (
    <Scaffold title="Courses and tags" onBack={onBack} footer={s.stage === 'PICK' ? <PickFooter vm={vm} s={s} button={`Suggest for ${recipeCount(s.selected.size)}`} />
      : s.stage === 'REVIEW' && s.rows.length > 0 ? <ReviewFooter vm={vm} s={s} button={`Apply to ${recipeCount(vm.toApply(s).length)}`} /> : undefined}>
      {s.stage === 'PICK' && (
        <Pick
          vm={vm}
          s={s}
          onSignIn={onSignIn}
          header={
            <>
              <OneTapRun vm={vm} s={s} verb="Fill in courses and tags for" />
              <Text style={{ color: t.onSurface }}>{TidyCostWords.organizeIntro(ActionCosts.perGroup(s.readiness?.kind === 'Ready' ? s.readiness.quota : null, 'organize'), TidyCostWords.family(s.readiness))}</Text>
              <View style={styles.row}>
                <Chip label={`Missing details (${missing.length})`} selected={sameSet(s.selected, missing)} onPress={() => vm.selectOnly(missing)} />
                <Chip label={`All (${s.recipes.length})`} selected={sameSet(s.selected, s.recipes)} onPress={() => vm.selectOnly(s.recipes)} />
              </View>
            </>
          }
        />
      )}
      {s.stage === 'RUNNING' && <Running vm={vm} s={s} />}
      {s.stage === 'WAITING' && s.background !== null && <Waiting view={s.background} onCheck={() => void vm.checkBackground()} onCancel={() => void vm.cancelBackground()} />}
      {s.stage === 'REVIEW' && (
        <Review<OrganizeSuggestion>
          report={safety === null ? null : { safety, kind: 'organize' }}
          vm={vm}
          s={s}
          onDone={onBack}
          button={`Apply to ${recipeCount(vm.toApply(s).length)}`}
          header={
            <View style={[styles.row, { justifyContent: 'space-between' }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>Replace what's there</Text>
                <Muted>Off: only adds. On: the new courses and tags take the place of the old ones.</Muted>
              </View>
              <Switch value={s.replace} onValueChange={(on) => vm.setReplace(on)} accessibilityLabel="Replace what's there" />
            </View>
          }
          row={(row) => {
            const next = TidyFilters.applyOrganize(row.recipe, row.value, s.replace);
            const same = recipeEquals(next, row.recipe);
            return (
              <>
                <Tick on={row.accepted === true} label={row.recipe.title} onPress={() => vm.setAccepted(row.recipe.id, row.accepted !== true)} />
                {same ? <Muted>Already organized.</Muted> : <BeforeAfter before={labels(row.recipe)} after={labels(next)} />}
              </>
            );
          }}
        />
      )}
      {s.stage === 'DONE' && <Done vm={vm} s={s} onBack={onBack} />}
    </Scaffold>
  );
}

export function CleanUpScreen({ vm, onBack, onSignIn, safety = null }: { vm: CleanUpController; onBack: () => void; onSignIn: () => void; safety?: Safety | null }) {
  const t = useTheme();
  const s = useStateFlow(vm.state);
  return (
    <Scaffold title="Fix the text" onBack={onBack} footer={s.stage === 'PICK' ? <PickFooter vm={vm} s={s} button={`Fix ${recipeCount(s.selected.size)}`} />
      : s.stage === 'REVIEW' && s.rows.length > 0 ? <ReviewFooter vm={vm} s={s} button={`Save ${recipeCount(s.rows.filter((r) => r.accepted === true).length)}`} /> : undefined}>
      {s.stage === 'PICK' && (
        <Pick
          vm={vm}
          s={s}
          onSignIn={onSignIn}
          header={
            <>
              <OneTapRun vm={vm} s={s} verb="Fix the text of" />
              <Text style={{ color: t.onSurface }}>{TidyCostWords.cleanUpIntro(TidyCostWords.family(s.readiness))}</Text>
              <Pressable onPress={() => vm.selectOnly(s.selected.size === 0 ? s.recipes : [])} accessibilityRole="button" hitSlop={8}>
                <Text style={{ color: t.primary }}>{s.selected.size === 0 ? 'Select all' : 'Select none'}</Text>
              </Pressable>
            </>
          }
        />
      )}
      {s.stage === 'RUNNING' && <Running vm={vm} s={s} />}
      {s.stage === 'WAITING' && s.background !== null && <Waiting view={s.background} onCheck={() => void vm.checkBackground()} onCancel={() => void vm.cancelBackground()} />}
      {s.stage === 'REVIEW' && (
        <Review<CleanedText>
          report={safety === null ? null : { safety, kind: 'tidy' }}
          vm={vm}
          s={s}
          onDone={onBack}
          button={`Save ${recipeCount(s.rows.filter((r) => r.accepted === true).length)}`}
          header={null}
          row={(row) => (
            <>
              <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>{row.recipe.title}</Text>
              {CleanUpLogic.diff(row.recipe, row.value).map((c, i) => (
                <BeforeAfter key={i} before={c.before} after={c.after} />
              ))}
              <View style={styles.row}>
                <Chip label="Accept" selected={row.accepted === true} onPress={() => vm.setAccepted(row.recipe.id, true)} />
                <Chip label="Skip" selected={row.accepted === false} onPress={() => vm.setAccepted(row.recipe.id, false)} />
              </View>
            </>
          )}
        />
      )}
      {s.stage === 'DONE' && <Done vm={vm} s={s} onBack={onBack} />}
    </Scaffold>
  );
}

// ------------------------------------------------------------------------------------------------ Tidy everything

const KEEPS_GOING_EVERYTHING =
  'You can leave this screen. It keeps going, and what is done so far is kept even if Coquina is closed. Each part is its own step, so a large box can take a while.';
const stepsLabel = (n: number): string => (n === 1 ? '1 step' : `${n} steps`);

/**
 * Tidy everything's last step (Todd 2026-12-02: "include pantry in tidy everything"): once the recipe steps are over,
 * Clean up pantry's preview (the same sheet as Pantry > Clean up pantry) for the pantry on screen, Me or Family, when
 * it has anything to change; nothing at all when it hasn't. Free, no AI; its own Undo (core tidy/tidyPantry.ts).
 */
function EverythingPantryStep({ data, s }: { data: DataContainer; s: EverythingState }) {
  const t = useTheme();
  const side = useStateFlow(data.pantryPlaces.place).side;
  const pantry = data.pantryPlaces.pantryFor(side);
  const items = useObserved<PantryItem[]>((cb) => pantry.observe(cb), () => pantry.all(), [pantry]);
  const plan = useMemo(() => everythingPantryStep(items), [items]);
  const due = everythingPantryStepDue(s);
  const [open, setOpen] = useState<{ note?: string } | null>(null);
  const [done, setDone] = useState<{ applied: PantryCleanUpApplied; undone: UndoResult | null } | null>(null);
  // The preview opens by itself once per run, when the recipe steps are over (not on the first screen).
  const offered = useRef(false);
  useEffect(() => {
    if (s.stage === 'PICK' || s.stage === 'RUNNING' || s.stage === 'WAITING') {
      offered.current = false;
      if (s.stage === 'RUNNING' || s.stage === 'WAITING') setDone(null);
      return;
    }
    if (!due || plan === null || offered.current) return;
    offered.current = true;
    setOpen({});
  }, [s.stage, due, plan]);
  const apply = (p: Parameters<typeof applyPantryCleanUpOn>[2], off: ReadonlySet<string>): void => {
    setOpen(null);
    let r: PantryCleanUpApplied;
    try {
      r = applyPantryCleanUpOn(data, shownPantry(data).side, p, off);
    } catch {
      setOpen({ note: "Couldn't save that. Try again." });
      return;
    }
    if (r.stale) {
      setOpen({ note: PantryCleanUpWords.stale });
      return;
    }
    if (r.changes.length > 0) setDone({ applied: r, undone: null });
  };
  if (!due || (plan === null && done === null)) return null;
  const n = plan === null ? 0 : plan.edits.length + plan.merges.length;
  return (
    <View style={{ gap: space.sm }}>
      <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>{EverythingPantryWords.heading}</Text>
      {done !== null && (
        <>
          <Note
            bold={done.undone !== null ? 'Undone.' : PantryCleanUpWords.applied(done.applied.edited + done.applied.merged)}
            text={done.undone !== null ? undoText(done.undone) : ''}
          />
          {done.undone === null && <Button label={EverythingPantryWords.undo} kind="outlined" onPress={() => setDone({ ...done, undone: done.applied.undo() })} />}
        </>
      )}
      {plan !== null && (
        <>
          <Text style={{ color: t.onSurface }}>{EverythingPantryWords.line(n)}</Text>
          <Muted>{EverythingPantryWords.note}</Muted>
          <Button label={EverythingPantryWords.review} kind={done === null ? 'filled' : 'outlined'} onPress={() => setOpen({})} />
        </>
      )}
      {open !== null && <PantryCleanUpSheet pantry={items} note={open.note} onClose={() => setOpen(null)} onApply={apply} />}
    </View>
  );
}

/** Todd's change (1.0.39): Clean up, Organize and Simplify every new or edited recipe in one go, with one review; then
 * the pantry (2026-12-02). [pantryData] null: no pantry step (a family or group box's Tidy up). */
export function TidyEverythingScreen({ vm, onBack, onSignIn, simplifyOn, preferred = '', safety = null, pantryData = null }: {
  vm: TidyEverythingController; onBack: () => void; onSignIn: () => void; simplifyOn: boolean; safety?: Safety | null;
  pantryData?: DataContainer | null;
  /** The recipe page's remembered Simplify strength ("Remember my preference"): the level picked here to start with. */
  preferred?: string;
}) {
  const t = useTheme();
  const s = useStateFlow(vm.state);
  // Todd (2026-11-30): a strength remembered on the recipe page is the one picked here when the screen opens.
  useEffect(() => {
    const want = strengthOf(preferred);
    if (want !== null && vm.state.value.stage === 'PICK') vm.setLevel(want);
  }, [vm, preferred]);
  // Opening the screen re-checks a stale "signed out" or "offline" answer (Todd, 2026-11-30).
  useEffect(() => {
    const r = vm.state.value.readiness;
    if (r !== null && (r.kind === 'SignedOut' || r.kind === 'Offline')) vm.check();
  }, [vm]);
  const p = s.plan;
  const [open, setOpen] = useState<ReadonlySet<EverythingPhase>>(new Set());
  const family = TidyCostWords.family(s.readiness);
  const line = (what: string, n: number, u: number): string => `${what}: ${recipeCount(n)}${n === 0 ? '' : `, ${TidyCostWords.amount(u, family)}`}`;
  const leave = (): void => {
    if (s.stage === 'DONE') vm.reset();
    onBack();
  };
  const r = s.readiness;
  // Organize's part at the server's price (ActionCosts.perGroup: 3 actions per 20 recipes, 1 use on a family account).
  const perGroup = vm.organizePerGroup;
  const needed = EverythingPlans.uses(p, perGroup);
  const cost =
    r === null ? <Muted>{TidyCostWords.checking}</Muted>
    : r.kind === 'SignedOut' ? <Problem text={TIDY_SIGN_IN} button="Sign in" onPress={onSignIn} />
    : r.kind === 'Offline' ? <Problem text={TIDY_OFFLINE} button="Try again" onPress={() => vm.check()} />
    : r.kind === 'NotOnYet' ? <Problem text={TIDY_NOT_ON} button="Try again" onPress={() => vm.check()} />
    : (() => {
        const left = usesLeft(r.quota);
        const text = left <= 0 ? TidyCostWords.noneLeft(family) : needed > left ? TidyCostWords.tooMany(needed, left, family) : '';
        return (
          <>
            {needed > 0 && <Note bold={priceOf(r, needed)} text={text} warn={needed > left || left <= 0} />}
            <GetActionsButton quota={r.quota} />
          </>
        );
      })();

  const part = <T,>(phase: EverythingPhase, title: string, rows: readonly EvRow<T>[], setOne: (id: string, on: boolean) => void, body: (row: EvRow<T>) => ReactNode, kind: string, answer: (row: EvRow<T>) => string) => {
    if (rows.length === 0) return null;
    const on = rows.filter((it) => it.accepted).length;
    const isOpen = open.has(phase);
    return (
      <View key={phase} style={{ gap: space.sm }}>
        <Pressable
          onPress={() => setOpen((o) => { const n = new Set(o); if (!n.delete(phase)) n.add(phase); return n; })}
          accessibilityRole="button"
          style={[styles.card, { flexDirection: 'row', alignItems: 'center', borderColor: t.outlineVariant, backgroundColor: t.surfaceContainerLow }]}
        >
          <Icon name={isOpen ? 'expand_less_rounded' : 'expand_more_rounded'} size={24} color={t.primary} />
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>{title}</Text>
            <Muted>{`${on} of ${recipeCount(rows.length)}`}</Muted>
          </View>
          <Switch value={on === rows.length} onValueChange={(v) => vm.setAll(phase, v)} accessibilityLabel={`All of ${title}`} />
        </Pressable>
        {isOpen &&
          rows.map((row) => (
            <View key={`${phase}-${row.recipe.id}`} style={[styles.card, { borderColor: t.outlineVariant, backgroundColor: t.surface }]}>
              <Tick on={row.accepted} label={row.recipe.title} onPress={() => setOne(row.recipe.id, !row.accepted)} />
              {body(row)}
              {safety !== null && <ReportAnswerButton safety={safety} signedIn kind={kind} answer={() => `${row.recipe.title}: ${answer(row)}`} />}
            </View>
          ))}
      </View>
    );
  };

  let children: ReactNode;
  let footer: ReactNode = undefined;
  if (s.stage === 'PICK') {
    children = (
      <>
        <BackgroundNotes notice={s.notice} otherTool={s.otherTool} onDismiss={() => vm.dismissNotice()} />
        <Text style={{ color: t.onSurface }}>
          <Text style={{ fontWeight: '700' }}>Fix the text, courses and tags, and simpler steps in one go.</Text> It runs all three on every recipe not tidied yet (an edit doesn't make a recipe new again), in the background, then you see every change in one review. Nothing changes until you apply it, and you can undo it.
          {pantryData !== null ? ' Last, it offers the same clean-up for your pantry, free.' : ''}
        </Text>
        {simplifyOn && (
          <>
            <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>Simplify</Text>
            <View style={styles.row}>
              {SIMPLIFY_LEVELS.map((l) => (
                <Chip key={l.level} label={l.label} selected={s.level === l.level} onPress={() => vm.setLevel(l.level)} />
              ))}
            </View>
            <Muted>{SIMPLIFY_LEVELS.find((l) => l.level === s.level)?.note ?? ''}</Muted>
            <Muted>Each one is a single answer per recipe, the same three as Simplify on a recipe. Simplify keeps your own steps: the recipe shows the simpler ones when you switch Simplify on.</Muted>
          </>
        )}
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>This run</Text>
        {!s.loaded ? (
          <Muted>Counting your recipes…</Muted>
        ) : EverythingPlans.recipes(p) === 0 ? (
          <Text style={{ color: t.onSurface, fontSize: 16 }}>Every recipe is already tidy.</Text>
        ) : (
          <>
            <Text style={{ color: t.onSurface }}>{line('Fix the text', p.cleanUp.length, EverythingPlans.cleanUpUses(p))}</Text>
            <Text style={{ color: t.onSurface }}>{line('Courses and tags', p.organize.length, EverythingPlans.organizeUses(p, perGroup))}</Text>
            {p.level !== 'off' && <Text style={{ color: t.onSurface }}>{line('Simplify', p.simplifyNew.length + p.simplifyHave.length, EverythingPlans.simplifyUses(p))}</Text>}
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>{runSizeLabel(EverythingPlans.recipes(p), needed, family).replace('about', 'at most')}</Text>
            <Muted>{"Answers that change nothing don't count, so it usually takes fewer."}</Muted>
          </>
        )}
        {cost}
        <WayNote way={vm.wayFor()} recipes={EverythingPlans.recipes(p)} />
        <ShortNote short={vm.backgroundShort()} />
        <RedoSwitch on={s.redo} count={s.redoExtra} onChange={(on) => vm.setRedo(on)} />
      </>
    );
    const n = EverythingPlans.recipes(p);
    footer = <Button label={n === 0 ? 'All recipes done' : `Tidy ${recipeCount(n)}`} onPress={() => vm.canStart && confirmThen(vm.confirmText(), () => void vm.run(true), yesFor(vm.wayFor()))} kind={vm.canStart ? 'filled' : 'outlined'} />;
  } else if (s.stage === 'WAITING') {
    children = s.background === null ? <ActivityIndicator color={t.primary} /> : <Waiting view={s.background} onCheck={() => void vm.checkBackground()} onCancel={() => void vm.cancelBackground()} />;
  } else if (s.stage === 'RUNNING') {
    const [done, total] = s.progress;
    const step = s.phase === 'cleanUp' ? 'Step 1 of 3: Fix the text' : s.phase === 'organize' ? 'Step 2 of 3: Courses and tags' : 'Step 3 of 3: Simpler steps';
    // Counts recipes, not calls: Clean up sends 6 a call, Organize 20 (Todd, 2026-12-01: "why so few recipes?").
    const perCall = s.phase === 'organize' ? 20 : s.phase === 'cleanUp' ? vm.cleanUpPerCall : 1;
    const inPhase = s.phase === 'cleanUp' ? EverythingPlans.cleanUpUses(p) : s.phase === 'organize' ? p.organize.length : EverythingPlans.simplifyUses(p);
    const range = batchProgressLabel(done, total, perCall, inPhase);
    children = (
      <View style={{ gap: space.md }} accessibilityLiveRegion="polite">
        <Text style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>{step}</Text>
        {range !== null && <Muted>{range}</Muted>}
        <ActivityIndicator color={t.primary} />
        <Muted>{MANY_BATCHES_MESSAGE}</Muted>
        <Muted>{KEEPS_GOING_EVERYTHING}</Muted>
        <Button label={s.stopping ? 'Cancelling after this one…' : 'Cancel'} kind="outlined" onPress={() => vm.stopRun()} />
      </View>
    );
  } else if (s.stage === 'REVIEW') {
    const stoppedText = s.stopped === null ? null : s.stopped === FunctionsAiGateway.notOnYetMessage && s.used > 0 ? TIDY_NOT_ON : s.stopped;
    const accepted = EverythingStates.accepted(s);
    children = (
      <>
        <ReadyNote ready={s.ready} />
        {stoppedText !== null && <Note bold="Stopped early." text={EverythingStates.hasRows(s) ? `${stoppedText} What came back so far is below.` : stoppedText} warn />}
        <Muted>{`${TidyCostWords.used(s.used, family)} Nothing has been changed yet. Everything is ticked: untick what you don't want, then apply.`}</Muted>
        {!EverythingStates.hasRows(s) && s.stopped === null && <Text style={{ color: t.onSurface }}>Nothing to change.</Text>}
        {s.error !== null && <Text style={{ color: t.error }}>{s.error}</Text>}
        {EverythingStates.hasRows(s) && (
          <Pressable onPress={() => vm.reset()} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary }}>Throw these suggestions away</Text>
          </Pressable>
        )}
        {part('cleanUp', 'Fix the text', s.cleanRows, (id, on) => vm.setClean(id, on), (row) => (
          <>
            {row.value.changes.map((c, i) => <Muted key={`c${i}`}>{c}</Muted>)}
            {CleanUpLogic.diff(row.recipe, row.value).map((c, i) => <BeforeAfter key={i} before={c.before} after={c.after} />)}
          </>
        ), 'tidy', (row) => JSON.stringify(row.value))}
        {part('organize', 'Courses and tags', s.organizeRows, (id, on) => vm.setOrganize(id, on), (row) => (
          <BeforeAfter before={labels(row.recipe)} after={labels(TidyFilters.applyOrganize(row.recipe, row.value, false))} />
        ), 'organize', (row) => JSON.stringify(row.value))}
        {part('simplify', 'Simplify', s.simplifyRows, (id, on) => vm.setSimplify(id, on), (row) => (
          <>
            <Muted>{`${stepsLabel(row.recipe.steps.length)} become ${stepsLabel(row.value.length)}.`}</Muted>
            {row.value.map((st, i) => <Muted key={`s${i}`}>{`${i + 1}. ${st.text}`}</Muted>)}
          </>
        ), 'simplify', (row) => row.value.map((st) => st.text).join('\n'))}
        {s.skipped.length > 0 && (
          <View style={{ gap: 4 }}>
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>Left out</Text>
            {s.skipped.map(([title, why], i) => <Muted key={`k${i}`}>{`${title}: ${why}`}</Muted>)}
          </View>
        )}
      </>
    );
    const total = s.cleanRows.length + s.organizeRows.length + s.simplifyRows.length;
    footer =
      accepted > 0 || total > 0 ? (
        <View style={{ gap: space.sm }}>
          {total > 0 && <Button label={`Accept all ${total === 1 ? '1 change' : `${total} changes`}`} kind="outlined" onPress={() => vm.acceptAllAndApply()} />}
          {accepted > 0 && <Button label={s.busy ? 'Applying…' : `Apply ${accepted === 1 ? '1 change' : `${accepted} changes`}`} onPress={() => vm.applyAccepted()} />}
        </View>
      ) : (
        <Button label="Done" onPress={leave} />
      );
  } else {
    const a = s.applied;
    const undone = s.undone;
    const summary = a === null ? '' : [a.cleaned > 0 ? `Cleaned up ${recipeCount(a.cleaned)}` : null, a.organized > 0 ? `organized ${recipeCount(a.organized)}` : null, a.simplified > 0 ? `simplified ${recipeCount(a.simplified)}` : null].filter((x): x is string => x !== null).join(', ');
    children = (
      <>
        <Note bold={undone !== null ? 'Undone.' : 'Done.'} text={undone !== null ? undoText(undone) : summary === '' ? 'Nothing needed changing.' : `${summary[0]!.toUpperCase()}${summary.substring(1)}.`} />
        {a !== null && a.stale.length > 0 && <Note bold="Left alone:" text={`${a.stale.join(', ')}. Changed since you looked, so nothing was overwritten.`} warn />}
        {a !== null && a.batchIds.length > 0 && undone === null && <Button label="Undo all of it" kind="outlined" onPress={() => vm.undo()} />}
        {undone === null && <Muted>Each part is also in Tidy up {'>'} Recent changes, to undo on its own.</Muted>}
      </>
    );
    footer = <Button label="Done" onPress={leave} />;
  }
  return (
    <Scaffold title="Tidy up everything" onBack={leave} footer={footer}>
      {children}
      {pantryData !== null && <EverythingPantryStep data={pantryData} s={s} />}
    </Scaffold>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  footer: { padding: space.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.sm },
  note: { borderRadius: radius.md, padding: space.md },
  tick: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 48 },
});
