// Report, block and the Terms of Use (Flutter features/common/safety_ui.dart, 1.0.13 store readiness: Play UGC policy,
// App Store 1.2 and 5.1.2). Same words as Flutter.
import {
  Agreements,
  ContentReports,
  ReportLimits,
  ReportReasons,
  SafetyProblem,
  SafetyText,
  siteUrl,
  type AccountAgreements,
  type ContentReport,
  type ReportReason,
  type Safety,
} from '@coquina/core';
import { useState } from 'react';
import { Alert, Linking, Modal, Pressable, ScrollView, ToastAndroid, View } from 'react-native';
import { Text, TextInput } from './typography';
import { Button } from './components';
import { navBarInset, radius, space, useTheme } from './theme';
import { Icon } from './icons';

// The public website's terms (core misc/siteHosts.ts: coquina.cooking since 2026-12-03; Settings > About links the same page).
const TERMS_URL = siteUrl('/terms');

const toast = (m: string): void => ToastAndroid.show(m, ToastAndroid.LONG);

/** Asks for a reason (and an optional note), then sends the report. */
export function ReportModal({ safety, base, title, onClose }: { safety: Safety; base: ContentReport; title?: string; onClose: (sent: boolean) => void }) {
  const t = useTheme();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const send = async (): Promise<void> => {
    if (reason === null || sending) return;
    setSending(true);
    try {
      await safety.report(ContentReports.withReason(base, reason, note));
      toast(SafetyText.reportSent);
      onClose(true);
    } catch (e) {
      toast(e instanceof SafetyProblem ? e.message : SafetyText.reportFailed);
      setSending(false);
    }
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => onClose(false)}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable style={{ flex: 1 }} onPress={() => onClose(false)} accessibilityLabel="Close" />
        <ScrollView style={{ maxHeight: '85%', backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24 }} contentContainerStyle={{ padding: space.lg, paddingBottom: space.lg + navBarInset, gap: space.sm }} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{title ?? SafetyText.reportTitle}</Text>
          <Text style={{ color: t.onSurface }}>{"What's wrong with it?"}</Text>
          {ReportReasons.forTarget(base.target).map((r) => (
            <Pressable key={r} onPress={() => setReason(r)} accessibilityRole="radio" accessibilityState={{ checked: reason === r }} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: space.sm }}>
              <Text style={{ fontSize: 20, color: t.primary }}>{reason === r ? '◉' : '○'}</Text>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{ReportReasons.label(r)}</Text>
            </Pressable>
          ))}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Anything else? (optional)</Text>
          <TextInput
            value={note}
            onChangeText={(v) => setNote(v.substring(0, ReportLimits.note))}
            multiline
            accessibilityLabel="Anything else? (optional)"
            style={{ minHeight: 72, textAlignVertical: 'top', borderWidth: 1, borderColor: t.outlineVariant, borderRadius: radius.sm, padding: space.sm, color: t.onSurface }}
          />
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Button label="Cancel" kind="outlined" onPress={() => onClose(false)} />
            </View>
            <View style={{ flex: 1, opacity: reason === null ? 0.5 : 1 }}>
              <Button label={sending ? 'Sending…' : 'Send report'} onPress={() => void send()} />
            </View>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

/** "Block (name)?" then blocks; onDone(true) when they were blocked. */
export function confirmBlock(safety: Safety, uid: string, name: string, onDone?: (blocked: boolean) => void): void {
  const who = name.trim() === '' ? 'this person' : name.trim();
  Alert.alert(`Block ${who}?`, SafetyText.blockHelp, [
    { text: 'Cancel', style: 'cancel', onPress: () => onDone?.(false) },
    {
      text: 'Block',
      onPress: () =>
        void safety.block(uid, who).then(
          () => {
            toast(SafetyText.blocked);
            onDone?.(true);
          },
          (e: unknown) => {
            toast(e instanceof SafetyProblem ? e.message : SafetyText.blockFailed);
            onDone?.(false);
          },
        ),
    },
  ]);
}

/** The Terms of Use, once per account (on the phone and on the account). Resolves true = agreed (now or before). */
export async function ensureTermsAccepted(agreements: AccountAgreements, uid: string | null): Promise<boolean> {
  if (uid === null) return false;
  if (await agreements.has(uid, Agreements.terms)) return true;
  const yes = await new Promise<boolean>((resolve) =>
    Alert.alert(
      SafetyText.termsTitle,
      SafetyText.termsSummary,
      [
        { text: 'Read the full Terms of Use', onPress: () => { void Linking.openURL(TERMS_URL); resolve(false); } },
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'I agree', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
  if (!yes) return false;
  await agreements.record(uid, Agreements.terms);
  return true;
}

/** "Report this answer" under an advanced features result (kind = the server kind, answer = what it said). */
export function ReportAnswerButton({ safety, signedIn, kind, answer }: { safety: Safety; signedIn: boolean; kind: string; answer: () => string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  if (!signedIn) return null;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon name="flag_outlined" size={16} color={t.primary} /><Text style={{ color: t.primary, fontSize: 13 }}>{SafetyText.reportAnswer}</Text></View>
      </Pressable>
      {open && <ReportModal safety={safety} base={ContentReports.of('aiAnswer', `ai/${kind}`, { kind, excerpt: answer() })} title={SafetyText.reportAnswer} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Settings > Blocked people, with Unblock. */
export function BlockedPeopleSection({ safety, blocked }: { safety: Safety; blocked: ReadonlyMap<string, string> }) {
  const t = useTheme();
  const n = blocked.size;
  return (
    <View style={{ gap: space.xs }}>
      <Text style={{ color: t.onSurface, fontSize: 17, fontWeight: '700', marginTop: space.md }}>Blocked people</Text>
      <Text style={{ color: t.onSurfaceVariant }}>
        {n === 0 ? "You haven't blocked anyone." : n === 1 ? '1 person. Their ideas and shared recipes are hidden.' : `${n} people. Their ideas and shared recipes are hidden.`}
      </Text>
      {[...blocked].map(([uid, name]) => (
        <View key={uid} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}>
          <Text style={{ color: t.onSurface, flex: 1 }}>{name.trim() === '' ? 'Someone' : name}</Text>
          <Pressable onPress={() => void safety.unblock(uid).catch((e: unknown) => toast(e instanceof SafetyProblem ? e.message : SafetyText.unblockFailed))} accessibilityRole="button" hitSlop={8} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm }}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>Unblock</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
