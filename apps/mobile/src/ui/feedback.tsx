// Flutter features/feedback (feedback_button.dart, your_feedback.dart): a labelled "Feedback" pill at the far right of
// every top bar (TabBar and BackBar draw it), the sheet it opens, and Settings' "Your feedback". Collect-only: the
// sender queues one feedback doc and answers at once. One FeedbackHost in App draws the sheet for whichever bar asked.
import {
  FEEDBACK_TYPE_ORDER,
  FEEDBACK_TYPES,
  FeedbackLimits,
  FeedbackMessages,
  FeedbackPayloads,
  FeedbackStatusText,
  FeedbackValidator,
  IdeaLimits,
  IdeaProblem,
  MutableStateFlow,
  MyFeedbacks,
  type AccountAgreements,
  type AuthService,
  type FeedbackSendResult,
  type FeedbackType,
  type IdeasRemote,
  type MyFeedback,
  type Safety,
} from '@coquina/core';
import { IdeasScreen } from './screens/IdeasScreen';
import { useEffect, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from './typography';
import { currentDeviceInfo, feedbackSender, feedbackStatus } from '../services/feedbackRemote';
import { useStateFlow } from './hooks';
import { ensureTermsAccepted } from './safetyUi';
import { radius, space, useTheme } from './theme';
import { Icon } from './icons';

/** The screen whose Feedback pill was tapped; null = the sheet is closed. */
const openFor = new MutableStateFlow<string | null>(null);

export const feedbackLabel = 'Feedback';

/** The labelled pill (no icon). color = the bar's content colour. */
/** pill: a background of its own (the recipe photo's white circle button) in place of the bar's tint. */
export function FeedbackButton({ screen, color, pill }: { screen: string; color: string; pill?: string }) {
  return (
    <Pressable
      onPress={() => (openFor.value = screen)}
      accessibilityRole="button"
      accessibilityLabel="Send feedback"
      hitSlop={8}
      style={[styles.pill, { backgroundColor: pill ?? (color === '#FFFFFF' ? 'rgba(0,0,0,0.18)' : 'rgba(127,127,127,0.14)') }, pill !== undefined && { paddingVertical: 12, paddingHorizontal: space.lg, elevation: 2 }]}
    >
      <Text style={{ color, fontWeight: '700', fontSize: 16 }} numberOfLines={1}>
        {feedbackLabel}
      </Text>
    </Pressable>
  );
}

/** Todd's change (1.0.22): the feedback text ALSO goes up as a public idea, after the private feedback was sent.
 * Todd's change (2026-11-30): no longer a choice; every feedback from someone signed in goes on the board. */
async function postAsIdea(auth: AuthService, ideas: IdeasRemote, agreements: AccountAgreements, message: string): Promise<string> {
  const notPosted = 'Not posted to the Ideas board';
  const user = auth.signedInUser.value;
  if (user === null) return `${notPosted}: sign in first.`;
  const [title, detail] = IdeaLimits.fromText(message);
  const problem = IdeaLimits.problem(title, detail);
  if (problem !== null) return `${notPosted}. ${problem}`;
  if (!(await ensureTermsAccepted(agreements, user.uid))) return `${notPosted}.`;
  try {
    await ideas.post(user.uid, IdeaLimits.firstName(user.displayName), title, detail);
    return 'Also posted to the Ideas board. Others see it there once it has been reviewed.';
  } catch (e) {
    return e instanceof IdeaProblem ? `${notPosted}. ${e.message}` : `${notPosted}. Couldn't post that just now.`;
  }
}

/** Draws the sheet over everything; App renders one. ideas/agreements/safety null = no cloud (no Ideas tab, no posting). */
export function FeedbackHost({ auth, ideas, agreements, safety }: { auth: AuthService; ideas: IdeasRemote | null; agreements: AccountAgreements | null; safety: Safety | null }) {
  const screen = useStateFlow(openFor);
  const user = useStateFlow(auth.signedInUser);
  const close = (): void => void (openFor.value = null);
  const board = ideas !== null && agreements !== null && safety !== null ? { ideas, agreements, safety } : null;
  return (
    <Modal visible={screen !== null} animationType="slide" transparent onRequestClose={close}>
      <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close" />
      {screen !== null && (
        <FeedbackSheet
          screen={screen}
          onDone={close}
          onSend={(type, message, includeScreen) => feedbackSender.send(FeedbackPayloads.build(type, message, screen, includeScreen, currentDeviceInfo(), auth.signedInUser.value))}
          ideasBoard={board === null ? undefined : <IdeasScreen auth={auth} ideas={board.ideas} safety={board.safety} agreements={board.agreements} onBack={null} />}
          onPostIdea={user === null || board === null ? undefined : (m) => postAsIdea(auth, board.ideas, board.agreements, m)}
        />
      )}
    </Modal>
  );
}

function Check({ checked, label, onToggle }: { checked: boolean; label: string; onToggle: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked }} style={styles.checkRow}>
      <View style={[styles.box, { borderColor: t.primary, backgroundColor: checked ? t.primary : 'transparent' }]}>
        {checked && <Icon name="check_rounded" size={16} color={t.onPrimary} />}
      </View>
      <Text style={{ color: t.onSurface, flex: 1 }}>{label}</Text>
    </Pressable>
  );
}

function FeedbackSheet({
  screen,
  onSend,
  onDone,
  ideasBoard,
  onPostIdea,
}: {
  screen: string;
  onSend: (type: FeedbackType, message: string, includeScreen: boolean) => Promise<FeedbackSendResult>;
  onDone: () => void;
  /** The Ideas tab's content (see and vote); undefined = no tabs. */
  ideasBoard?: ReactNode;
  /** Posts the sent feedback to the Ideas board; undefined = signed out or no cloud. */
  onPostIdea?: (message: string) => Promise<string>;
}) {
  const t = useTheme();
  const [tab, setTab] = useState<'send' | 'ideas'>('send');
  const [type, setType] = useState<FeedbackType>('BUG');
  const [message, setMessage] = useState('');
  const [includeScreen, setIncludeScreen] = useState(true);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [postNote, setPostNote] = useState<string | null>(null);
  const tooLong = message.length > FeedbackLimits.MESSAGE_MAX;

  const send = async (): Promise<void> => {
    setSending(true);
    let r: FeedbackSendResult;
    try {
      r = await onSend(type, message, includeScreen);
    } catch {
      r = { kind: 'Failed', message: FeedbackMessages.FAILED };
    }
    setSending(false);
    if (r.kind === 'Sent') setSent(true);
    else setProblem(r.message);
    if (r.kind !== 'Sent' || onPostIdea === undefined) return;
    let note: string;
    try {
      note = await onPostIdea(message);
    } catch {
      note = "Not posted to the Ideas board. Couldn't post that just now.";
    }
    setPostNote(note);
  };

  return (
    <View style={[styles.sheet, { backgroundColor: t.surface }, tab === 'ideas' && { height: '88%' }]}>
      {ideasBoard !== undefined && (
        <View style={[styles.types, { marginBottom: space.md }]}>
          {(['send', 'ideas'] as const).map((k) => {
            const on = tab === k;
            return (
              <Pressable
                key={k}
                onPress={() => setTab(k)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, padding: space.sm, borderRadius: radius.md, backgroundColor: on ? t.primaryContainer : t.surfaceContainerHigh }}
              >
                {k === 'ideas' && <Icon name="lightbulb_outline_rounded" size={18} color={on ? t.onPrimaryContainer : t.onSurface} />}
                <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface, fontWeight: on ? '700' : '400' }}>{k === 'send' ? 'Send feedback' : 'Ideas and votes'}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {tab === 'ideas' && ideasBoard !== undefined ? (
        <View style={{ flex: 1 }}>{ideasBoard}</View>
      ) : (
        <ScrollView contentContainerStyle={{ gap: space.md }} keyboardShouldPersistTaps="handled">
          <Text style={[styles.title, { color: t.onSurface }]}>SEND FEEDBACK</Text>
          {sent ? (
            <>
              <Text style={{ color: t.primary, fontSize: 18, fontWeight: '600' }}>{FeedbackMessages.THANKS}</Text>
              <Text style={{ color: t.onSurfaceVariant }}>We read every one. It goes out as soon as you&apos;re online.</Text>
              {postNote !== null && <Text style={{ color: t.onSurface }}>{postNote}</Text>}
              {ideasBoard !== undefined && <SheetButton label="See ideas and vote" onPress={() => setTab('ideas')} />}
              <SheetButton label="Done" filled onPress={onDone} />
            </>
          ) : (
            <>
              <View style={styles.types}>
                {FEEDBACK_TYPE_ORDER.map((k) => (
                  <Pressable
                    key={k}
                    onPress={() => setType(k)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: type === k }}
                    style={[styles.typePill, { borderColor: t.outline, backgroundColor: type === k ? t.primaryContainer : 'transparent' }]}
                  >
                    <Text style={{ color: type === k ? t.onPrimaryContainer : t.onSurface }}>{FEEDBACK_TYPES[k].label}</Text>
                  </Pressable>
                ))}
              </View>
              <TextInput
                value={message}
                onChangeText={(v) => {
                  setMessage(v);
                  setProblem(null);
                }}
                multiline
                placeholder="What happened, or what would help?"
                placeholderTextColor={t.onSurfaceVariant}
                accessibilityLabel="What happened, or what would help?"
                style={[styles.input, { color: t.onSurface, borderColor: tooLong ? t.error : t.outline }]}
              />
              <View style={styles.counterRow}>
                <Text style={{ color: t.error, flex: 1, fontSize: 12 }}>{tooLong ? FeedbackMessages.TOO_LONG : ''}</Text>
                <Text style={{ color: tooLong ? t.error : t.onSurfaceVariant, fontSize: 12 }}>
                  {message.length} / {FeedbackLimits.MESSAGE_MAX}
                </Text>
              </View>
              <Check checked={includeScreen} label={`Include screen name (${screen})`} onToggle={() => setIncludeScreen(!includeScreen)} />
              {onPostIdea !== undefined && (
                <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>
                  This also goes on the Ideas board, where everyone signed in can see it with your first name and vote on it once it has been reviewed. Your email and phone details stay private.
                </Text>
              )}
              <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>We also send the app version, phone model and Android version (and your account, if you&apos;re signed in).</Text>
              {problem !== null && <Text style={{ color: t.error }}>{problem}</Text>}
              <View style={styles.buttons}>
                <View style={{ flex: 1 }}>
                  <SheetButton label="Cancel" onPress={onDone} />
                </View>
                <View style={{ flex: 1 }}>
                  <SheetButton label="Send" filled enabled={FeedbackValidator.isValid(message) && !sending} onPress={() => void send()} />
                </View>
              </View>
            </>
          )}
        </ScrollView>
      )}
    </View>
  );
}

function SheetButton({ label, onPress, filled = false, enabled = true }: { label: string; onPress: () => void; filled?: boolean; enabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      style={[styles.button, { backgroundColor: filled ? t.primary : 'transparent', borderColor: t.primary, opacity: enabled ? 1 : 0.45 }]}
    >
      <Text style={{ color: filled ? t.onPrimary : t.primary, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

/** Todd's change (1.0.20): Settings > "Your feedback", newest first with its status chip. */
export function YourFeedbackSection({ uid }: { uid: string }) {
  const t = useTheme();
  const [mine, setMine] = useState<readonly MyFeedback[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setMine(undefined);
    feedbackStatus.mine(uid).then(
      (m) => live && setMine(m),
      () => live && setMine(null),
    );
    return () => {
      live = false;
    };
  }, [uid]);
  if (mine === undefined) return null;
  const quiet = { color: t.onSurfaceVariant, fontSize: 13 } as const;
  return (
    <View style={{ gap: space.xs }}>
      <Text style={{ color: t.onSurface, fontWeight: '600' }}>{FeedbackStatusText.HEADING}</Text>
      {mine === null ? (
        <Text style={quiet}>{FeedbackStatusText.UNAVAILABLE}</Text>
      ) : mine.length === 0 ? (
        <Text style={quiet}>{FeedbackStatusText.NONE}</Text>
      ) : (
        mine.map((f) => {
          const label = MyFeedbacks.statusLabel(f);
          const shipped = label.startsWith('Shipped');
          const snippet = MyFeedbacks.snippet(f);
          return (
            <View key={f.id} style={styles.mineRow} accessible>
              <Text style={{ color: t.onSurface, flex: 1 }} numberOfLines={2}>
                {snippet === '' ? '(no text)' : snippet}
              </Text>
              <View style={[styles.chip, shipped ? { backgroundColor: t.primaryContainer } : { borderColor: t.outline, borderWidth: 1 }]}>
                <Text style={{ color: shipped ? t.onPrimaryContainer : t.onSurfaceVariant, fontSize: 12 }}>{label}</Text>
              </View>
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, marginLeft: space.sm },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { maxHeight: '88%', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.xl },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: 1 },
  types: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  typePill: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs },
  input: { borderWidth: 1, borderRadius: radius.md, minHeight: 110, padding: space.md, textAlignVertical: 'top', fontSize: 16 },
  counterRow: { flexDirection: 'row', paddingHorizontal: space.sm },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
  box: { width: 22, height: 22, borderRadius: 4, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  buttons: { flexDirection: 'row', gap: space.md, paddingBottom: space.lg },
  button: { borderWidth: 1, borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center' },
  mineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: space.xs },
  chip: { borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 2 },
});
