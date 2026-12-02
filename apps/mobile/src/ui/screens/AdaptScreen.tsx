// "Adapt to my preferences" (Flutter features/detail/adapt_screen.dart + adapt_controller.dart, Todd's changes 1.0.21
// and 1.0.22). Pick suggestion chips or type preferences, the Adapt price (AI economics review 2026-12-02: 2 actions
// while it runs on Opus, 1 on Sonnet; the server says which in getQuota `costs`, shown before the tap), review before / after per line,
// then Save as a NEW copy "<title> (adapted)". The original is never written. In the order a tap goes through them:
//   1. the phone's own pre-check (AdaptPreCheck): "Probably not adaptable. Try anyway?", nothing sent;
//   2. the one-time disclaimer: "I understand" writes the server record first (AdaptConsentStore.accept);
//   3. the server's verdict: "not" = nothing to review, no use counted; "partly" = the review lists what could not be
//      changed, and the one use is paid only on Save (ADAPT_SAVE); Cancel costs nothing.
// Same words as Flutter; nothing here says the result is safe for an allergy or meets a diet.
import {
  ActionCosts,
  AdaptLogic,
  AdaptPreCheck,
  FunctionsAiGateway,
  paysOnSave,
  type AdaptAnswer,
  type AdaptConsentStore,
  type AiGate,
  type AiResult,
  type DataContainer,
  type Recipe,
  type Safety,
} from '@coquina/core';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button, Chip } from '../components';
import { GetActionsButton } from '../getActions';
import { useObserved, useStateFlow } from '../hooks';
import { ReportAnswerButton } from '../safetyUi';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Icon } from '../icons';

export const AdaptWords = {
  button: 'Adapt to my preferences',
  title: 'Adapt to my preferences',
  /** [cost] = actions an Adapt costs right now (ActionCosts.of(quota, 'adapt')). */
  intro: (cost: number): string =>
    'Pick what to change, or type your own. Coquina rewrites the ingredients and steps and saves a new copy. ' +
    `The original stays as it is. Adapt: ${ActionCosts.words(cost)}, none if it can't be adapted.`,
  typeHint: 'Something else, e.g. no onions',
  ask: 'Adapt this recipe',
  pickOne: 'Pick or type at least one preference.',
  tooLong: 'This recipe is too long to adapt.',
  nothing: 'This recipe has no ingredients or steps to adapt.',
  unsafe: "Advanced features couldn't adapt this one safely, so nothing was saved.",
  reviewHead: 'Nothing is saved until you tap Save.',
  savesCopy: 'Saves a new recipe. The original stays as it is.',
  save: 'Save as a new recipe',
  again: 'Try other preferences',
  couldNotSave: "Couldn't save the new recipe. Try again.",
  off: 'Advanced features are off. Turn them on in Settings > Advanced features.',
  gone: 'This recipe was deleted.',
  disclaimerTitle: 'Before you adapt a recipe',
  understand: 'I understand',
  disclaimerNotSaved: "Couldn't save your answer. Check your connection and try again. Nothing was sent.",
  probablyNot: 'Probably not adaptable. Try anyway?',
  probablyNotWhy: (preference: string): string => `"${preference}" takes out what this dish is made of.`,
  tryAnyway: 'Try anyway',
  cancel: 'Cancel',
  notAdaptable: "This recipe can't be adapted for that",
  noUse: 'No advanced feature use was counted.',
  partlyHead: 'Not everything could be changed.',
  notChanged: (unmet: readonly string[]): string => `Not changed: ${unmet.join(', ')}`,
  paysOnSave: (cost: number): string => `Saving uses ${ActionCosts.words(cost)}. Cancel costs nothing.`,
  consentAgain: 'Please read the note about adapted recipes again, then tap Adapt this recipe.',
};

type Stage = 'PICK' | 'ASKING' | 'REVIEW';

export function AdaptScreen({ data, ai, consent, safety, recipeId, onBack, onSaved }: {
  data: DataContainer; ai: AiGate; consent: AdaptConsentStore; safety: Safety | null; recipeId: string; onBack: () => void; onSaved: (id: string) => void;
}) {
  const t = useTheme();
  const advanced = useStateFlow(data.settings.advancedFeaturesEnabled);
  const recipe = useObserved<Recipe | null>((cb) => data.recipes.observeOne(recipeId, cb), () => data.recipes.get(recipeId), [data, recipeId]);
  const [stage, setStage] = useState<Stage>('PICK');
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [answer, setAnswer] = useState<AdaptAnswer | null>(null);
  const [sent, setSent] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [probablyNot, setProbablyNot] = useState<string | null>(null);
  const [notAdaptable, setNotAdaptable] = useState<string | null>(null);
  const [disclaimer, setDisclaimer] = useState<((yes: boolean) => void) | null>(null);
  // The price before the tap: the server's (getQuota `costs`), read when the screen opens; its default until then.
  const [quota, setQuota] = useState(() => {
    const me = data.auth.signedInUser.value?.uid ?? null;
    return me === null ? null : ai.knownQuota(me);
  });
  useEffect(() => {
    let live = true;
    ai.remaining().then((q) => live && q !== null && setQuota(q)).catch(() => {});
    return () => {
      live = false;
    };
  }, [ai]);
  const cost = ActionCosts.of(quota, 'adapt');

  const clearNotes = (): void => {
    setMessage(null);
    setProbablyNot(null);
    setNotAdaptable(null);
  };
  const toggle = (p: string): void => {
    if (stage !== 'PICK') return;
    const next = [...picked];
    const i = next.indexOf(p);
    if (i >= 0) next.splice(i, 1);
    else next.push(p);
    setPicked(AdaptLogic.preferences(next));
    clearNotes();
  };
  const addTyped = (): void => {
    if (stage !== 'PICK') return;
    setPicked(AdaptLogic.preferences([...picked, typed]));
    setTyped('');
    clearNotes();
  };

  const confirmDisclaimer = (): Promise<boolean> => new Promise((resolve) => setDisclaimer(() => (yes: boolean) => {
    setDisclaimer(null);
    resolve(yes);
  }));

  const disclaimerAccepted = async (uid: string): Promise<boolean> => {
    if (await consent.acceptedHere(uid)) return true;
    if (!(await confirmDisclaimer())) return false;
    try {
      await consent.accept(uid);
      return true;
    } catch {
      setMessage(AdaptWords.disclaimerNotSaved);
      return false;
    }
  };

  const ask = async (anyway = false): Promise<void> => {
    if (recipe === null || stage !== 'PICK') return;
    const prefs = AdaptLogic.preferences(picked);
    if (prefs.length === 0) return setMessage(AdaptWords.pickOne);
    if (!AdaptLogic.hasText(recipe)) return setMessage(AdaptWords.nothing);
    if (AdaptLogic.tooLong(recipe, prefs)) return setMessage(AdaptWords.tooLong);
    if (!anyway) {
      const flagged = AdaptPreCheck.flag(recipe, prefs);
      if (flagged !== null) {
        setProbablyNot(flagged);
        setMessage(null);
        setNotAdaptable(null);
        return;
      }
    }
    clearNotes();
    // Signed out: the gateway answers "sign in" without the network, so there is nothing to record.
    const uid = data.auth.signedInUser.value?.uid ?? null;
    if (uid !== null && !(await disclaimerAccepted(uid))) return;
    setStage('ASKING');
    let r: AiResult;
    try {
      r = await ai.ask('ADAPT', AdaptLogic.payload(recipe, prefs));
    } catch {
      r = { kind: 'Error', message: FunctionsAiGateway.genericMessage, reason: null, detail: null };
    }
    setStage('PICK');
    if (r.kind === 'Ok') {
      const a = AdaptLogic.parse(recipe, r.text);
      if (a.kind === 'ok' && a.value.verdict === 'not') setNotAdaptable(a.value.reason);
      else if (a.kind === 'ok') {
        setAnswer(a.value);
        setSent(prefs);
        setStage('REVIEW');
      } else if (a.kind === 'stub') setMessage(FunctionsAiGateway.notOnYetMessage);
      else setMessage(AdaptWords.unsafe);
    } else if (r.kind === 'LimitReached') setMessage(r.message);
    else if (r.reason === 'notAdaptable') setNotAdaptable(r.detail ?? '');
    else if (r.reason === 'consent') {
      // The server has no record of the disclaimer: ask again next time.
      if (uid !== null) await consent.forget(uid);
      setMessage(AdaptWords.consentAgain);
    } else setMessage(r.message);
  };

  const save = async (): Promise<void> => {
    if (recipe === null || answer === null || saving) return;
    setSaving(true);
    setMessage(null);
    if (paysOnSave(answer)) {
      let paid: AiResult;
      try {
        paid = await ai.ask('ADAPT_SAVE', AdaptLogic.savePayload(answer.saveToken ?? ''));
      } catch {
        paid = { kind: 'Error', message: FunctionsAiGateway.genericMessage, reason: null, detail: null };
      }
      if (paid.kind !== 'Ok') {
        setSaving(false);
        setMessage(paid.message);
        return;
      }
    }
    try {
      const stored = data.recipes.save(AdaptLogic.copy(recipe, sent, answer.text, answer.unmet));
      setSaving(false);
      onSaved(stored.id);
    } catch {
      setSaving(false);
      setMessage(AdaptWords.couldNotSave);
    }
  };

  const busy = stage === 'ASKING' || saving;
  let body: React.ReactNode;
  if (recipe === null) body = <Text style={{ color: t.onSurface }}>{AdaptWords.gone}</Text>;
  else if (!advanced) body = <Text style={{ color: t.onSurface }}>{AdaptWords.off}</Text>;
  else if (stage === 'ASKING')
    body = (
      <View style={{ gap: space.md }} accessibilityLiveRegion="polite">
        <ActivityIndicator color={t.primary} />
        <Text style={{ color: t.onSurface }}>{`Adapting ${recipe.title}`}</Text>
        <Text style={{ color: t.onSurfaceVariant }}>{FunctionsAiGateway.workingMessage}</Text>
      </View>
    );
  else if (stage === 'PICK') {
    const chips = [...AdaptLogic.suggestions, ...picked.filter((p) => !AdaptLogic.suggestions.includes(p))];
    body = (
      <>
        <Text style={{ color: t.onSurface }}>{AdaptWords.intro(cost)}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {chips.map((c) => (
            <Chip key={c} label={c} selected={picked.includes(c)} onPress={() => toggle(c)} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <TextInput
            value={typed}
            onChangeText={(v) => setTyped(v.substring(0, AdaptLogic.maxPreferenceChars))}
            onSubmitEditing={addTyped}
            placeholder={AdaptWords.typeHint}
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel={AdaptWords.typeHint}
            style={[styles.input, { flex: 1, color: t.onSurface, borderColor: t.outlineVariant }]}
          />
          <Pressable onPress={addTyped} accessibilityRole="button" accessibilityLabel="Add" style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="add_rounded" size={28} color={t.primary} />
          </Pressable>
        </View>
        {message !== null && <Text style={{ color: t.error, fontSize: 16 }}>{message}</Text>}
        {probablyNot !== null && (
          <View style={[styles.card, { borderColor: t.outlineVariant, backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurface, fontWeight: '700' }}>{AdaptWords.probablyNot}</Text>
            <Text style={{ color: t.onSurfaceVariant }}>{AdaptWords.probablyNotWhy(probablyNot)}</Text>
            <View style={{ flexDirection: 'row', gap: space.sm, justifyContent: 'flex-end' }}>
              <Button label={AdaptWords.cancel} kind="outlined" onPress={() => setProbablyNot(null)} />
              <Button label={AdaptWords.tryAnyway} onPress={() => void ask(true)} />
            </View>
          </View>
        )}
        {notAdaptable !== null && (
          <View style={[styles.card, { borderColor: t.outlineVariant, backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurface, fontWeight: '700' }}>{AdaptWords.notAdaptable}</Text>
            {notAdaptable !== '' && <Text style={{ color: t.onSurface }}>{notAdaptable}</Text>}
            <Text style={{ color: t.onSurfaceVariant }}>{AdaptWords.noUse}</Text>
          </View>
        )}
        <Button label={AdaptWords.ask} onPress={() => void ask()} kind={AdaptLogic.preferences(picked).length === 0 ? 'outlined' : 'filled'} />
      </>
    );
  } else if (answer !== null) {
    const lines = AdaptLogic.diff(recipe, answer.text);
    body = (
      <>
        <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
          <Text style={{ color: t.onSurface }}>
            <Text style={{ fontWeight: '700' }}>Please note: </Text>
            {AdaptLogic.disclaimerText}
          </Text>
        </View>
        <Text style={{ color: t.onSurfaceVariant }}>{AdaptWords.reviewHead}</Text>
        <Text style={{ color: t.onSurfaceVariant }}>{AdaptWords.savesCopy}</Text>
        {(answer.unmet.length > 0 || paysOnSave(answer)) && (
          <View style={[styles.card, { borderColor: t.outlineVariant, backgroundColor: t.surfaceContainerLow }]}>
            <Text style={{ color: t.onSurface, fontWeight: '700' }}>{AdaptWords.partlyHead}</Text>
            {answer.unmet.length > 0 && <Text style={{ color: t.onSurface }}>{AdaptWords.notChanged(answer.unmet)}</Text>}
            {answer.reason !== '' && <Text style={{ color: t.onSurfaceVariant }}>{answer.reason}</Text>}
            {paysOnSave(answer) && <Text style={{ color: t.onSurfaceVariant }}>{AdaptWords.paysOnSave(cost)}</Text>}
          </View>
        )}
        <View style={[styles.card, { borderColor: t.outlineVariant, backgroundColor: t.surfaceContainerLow }]}>
          <Text style={{ color: t.onSurface, fontWeight: '700', fontSize: 17 }}>{AdaptLogic.copyTitle(answer.text.title)}</Text>
          <Text style={{ color: t.onSurfaceVariant }}>{`You asked for: ${sent.join(', ')}`}</Text>
          {answer.text.changes.map((c, i) => (
            <Text key={`c${i}`} style={{ color: t.onSurfaceVariant }}>{c}</Text>
          ))}
          {lines.map((c, i) => (
            <View key={`l${i}`} style={{ gap: 2 }}>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Now</Text>
              <Text style={{ color: t.onSurfaceVariant }}>{c.before.trim() === '' ? '(none)' : c.before}</Text>
              <Text style={{ color: t.primary, fontSize: 12 }}>Suggested</Text>
              <Text style={{ color: t.onSurface }}>{c.after.trim() === '' ? '(none)' : c.after}</Text>
            </View>
          ))}
          {safety !== null && (
            <ReportAnswerButton safety={safety} signedIn={data.auth.signedInUser.value !== null} kind="adapt" answer={() => [answer.text.title, ...answer.text.ingredients, ...answer.text.steps, ...answer.text.changes].join('\n')} />
          )}
        </View>
        {message !== null && <Text style={{ color: t.error, fontSize: 16 }}>{message}</Text>}
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Button label={AdaptWords.again} kind="outlined" onPress={() => !saving && (setStage('PICK'), setAnswer(null), setMessage(null))} />
          <Button label={AdaptWords.cancel} kind="outlined" onPress={() => !saving && onBack()} />
        </View>
        <Button label={saving ? 'Saving…' : AdaptWords.save} onPress={() => void save()} />
      </>
    );
  }
  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title={AdaptWords.title} onBack={() => !busy && onBack()} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {body}
        <GetActionsButton />
      </ScrollView>
      <Modal visible={disclaimer !== null} transparent animationType="slide" onRequestClose={() => disclaimer?.(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
          <Pressable style={{ flex: 1 }} onPress={() => disclaimer?.(false)} accessibilityLabel="Close" />
          <View style={{ backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: space.lg, paddingBottom: space.lg + navBarInset, gap: space.md }}>
            <Text accessibilityRole="header" style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{AdaptWords.disclaimerTitle}</Text>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{AdaptLogic.disclaimerText}</Text>
            <Button label={AdaptWords.understand} onPress={() => disclaimer?.(true)} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  card: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: space.xs },
  note: { borderRadius: radius.md, padding: space.md },
  input: { borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
});
