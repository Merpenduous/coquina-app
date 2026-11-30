// Cook Together (Flutter features/cooktogether: cook_together_parts, host screen, cook screen). The group's host (its
// owner) starts a session from a recipe in their box and watches which step each cook is on; cooks join and get Cook
// mode on the session's recipe copy, with their step written (debounced) for the host. Same words as Flutter.
import {
  CookProgresses,
  CookSessions,
  CookTogetherCards,
  CookTogetherIds,
  Groups,
  Stuck,
  kotlinLowercase,
  type CookProgress,
  type CookSession,
  type CookTogetherRepository,
  type DataContainer,
  type Group,
  type Recipe,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { BackBar, Button } from '../components';
import { useObserved } from '../hooks';
import { radius, space, useTheme } from '../theme';
import { CookScreen } from './CookScreen';
import { Icon } from '../icons';

export const CookTogetherText = {
  start: 'Cook Together',
  openHost: 'Open Cook Together',
  join: 'Join cooking',
  badge: 'Cooking now',
  pickTitle: 'Cook which recipe together?',
  pickHelp: "Everyone in the group cooks from a copy of it. You'll see which step each cook is on.",
  noRecipes: 'Add a recipe to your box first.',
  keepTitle: 'Keep this recipe?',
  save: 'Save to my recipes',
  saved: 'Saved to your recipes',
  notNow: 'Not now',
  end: 'End session',
  endForEveryone: 'End for everyone',
  endConfirm: 'End Cook Together for everyone?',
  endHelp: 'Cooks keep the recipe on their screen and can still save it. Their progress stops updating.',
  cookAlong: 'Cook along',
  nobodyYet: 'Nobody has joined yet. Your cooks see "Join cooking" in the group.',
  stuck: 'No change for 5 minutes',
  ended: 'This session has ended.',
  hostOnlyView: "Only the host sees everyone's progress.",
  waiting: (hostName: string | null): string =>
    hostName === null || hostName.trim() === ''
      ? 'Cook Together: when the host starts one, you can join here.'
      : `Cook Together: when ${hostName} (the host) starts one, you can join here.`,
  cookingNow: (title: string): string => `Cooking now: ${title}`,
  keepHelp: (title: string): string => `Save "${title}" to your recipes so you can cook it again.`,
  bannerCook: (hostName: string): string => `Cooking together with ${hostName}. Your host sees which step you're on.`,
  bannerHost: "You're cooking along. You show up in your own list too.",
  bannerEnded: (hostName: string): string => `${hostName} ended this session. You can still finish and save the recipe.`,
};

/** The clock, re-read every 30 s (expiry and "stuck" are re-checked with it). */
function useNow(clock: () => number, periodMs = 30_000): number {
  const [now, setNow] = useState(clock);
  useEffect(() => {
    const id = setInterval(() => setNow(clock()), periodMs);
    return () => clearInterval(id);
  }, [clock, periodMs]);
  return now;
}

function useOpenSession(ct: CookTogetherRepository, groupId: string): CookSession | null {
  return useObserved<CookSession | null>((cb) => ct.observeOpenSession(groupId, cb), null, [ct, groupId]);
}

function Badge({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={{ alignSelf: 'flex-start', backgroundColor: t.primaryContainer, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 4 }}>
      <Text style={{ color: t.onPrimaryContainer, fontWeight: '700', fontSize: 13 }}>{text}</Text>
    </View>
  );
}

/** On a group card: only a "Cooking now: (recipe)" badge while a session runs. */
export function CookingNowBadge({ ct, data, groupId }: { ct: CookTogetherRepository; data: DataContainer; groupId: string }) {
  const open = useOpenSession(ct, groupId);
  const now = useNow(data.clock);
  if (open === null || !CookSessions.isOpen(open, now)) return null;
  return <Badge text={CookTogetherText.cookingNow(open.recipe.title)} />;
}

/** Near the top of the group screen: the host starts or opens a session; cooks see a badge and "Join cooking". */
export function CookTogetherGroupSection({ ct, data, group, myUid, onOpenHost, onJoin }: {
  ct: CookTogetherRepository; data: DataContainer; group: Group; myUid: string | null;
  onOpenHost: (sessionId: string) => void; onJoin: (sessionId: string) => void;
}) {
  const t = useTheme();
  const open = useOpenSession(ct, group.id);
  const now = useNow(data.clock);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = CookTogetherCards.of(Groups.isOwner(group, myUid), open, now);
  const pick = async (r: Recipe): Promise<void> => {
    setPicking(false);
    setBusy(true);
    const res = await ct.start(group.id, r);
    setBusy(false);
    if (res.kind === 'Ok') {
      if (res.sessionId !== null) onOpenHost(res.sessionId);
    } else setError(res.message);
  };
  return (
    <View style={{ gap: space.xs }}>
      {card.kind === 'HostCanStart' && <Button label={busy ? 'Starting…' : CookTogetherText.start} onPress={() => { if (!busy) { setError(null); setPicking(true); } }} />}
      {card.kind === 'HostRunning' && (
        <>
          <Badge text={CookTogetherText.cookingNow(card.session.recipe.title)} />
          <Button label={CookTogetherText.openHost} onPress={() => onOpenHost(card.session.id)} />
        </>
      )}
      {card.kind === 'CookCanJoin' && (
        <>
          <Badge text={CookTogetherText.cookingNow(card.session.recipe.title)} />
          <Button label={CookTogetherText.join} onPress={() => onJoin(card.session.id)} />
        </>
      )}
      {card.kind === 'CookWaiting' && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{CookTogetherText.waiting(Groups.member(group, group.ownerUid)?.name ?? null)}</Text>}
      {error !== null && <Text style={{ color: t.error, fontSize: 13 }}>{error}</Text>}
      <Modal visible={picking} transparent animationType="fade" onRequestClose={() => setPicking(false)}>
        {picking && <RecipePicker data={data} onPick={(r) => void pick(r)} onDismiss={() => setPicking(false)} />}
      </Modal>
    </View>
  );
}

/** The host picks a recipe from their own box. */
function RecipePicker({ data, onPick, onDismiss }: { data: DataContainer; onPick: (r: Recipe) => void; onDismiss: () => void }) {
  const t = useTheme();
  const recipes = useObserved<Recipe[]>((cb) => data.recipes.observe(cb), [], [data]);
  const sorted = useMemo(() => [...recipes].sort((a, b) => { const x = kotlinLowercase(a.title); const y = kotlinLowercase(b.title); return x < y ? -1 : x > y ? 1 : 0; }), [recipes]);
  return (
    <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.32)', justifyContent: 'center', padding: space.lg }}>
      <View style={{ backgroundColor: t.surface, borderRadius: radius.md, padding: space.lg, gap: space.sm, maxHeight: '80%' }}>
        <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }}>{CookTogetherText.pickTitle}</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{CookTogetherText.pickHelp}</Text>
        {recipes.length === 0 ? (
          <Text style={{ color: t.onSurface }}>{CookTogetherText.noRecipes}</Text>
        ) : (
          <ScrollView style={{ maxHeight: 360 }}>
            {sorted.map((r) => (
              <Pressable key={r.id} onPress={() => onPick(r)} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center', paddingVertical: space.xs }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>{r.title}</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{`${r.steps.length} step${r.steps.length === 1 ? '' : 's'}`}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
        <Pressable onPress={onDismiss} accessibilityRole="button" style={{ alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm }}>
          <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** "3:45 PM". */
export function shortTime(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** The host's view: one row per cook, "Cook along" and "End session". */
export function CookTogetherHostScreen({ ct, data, groupId, sessionId, onBack, onCookAlong }: {
  ct: CookTogetherRepository; data: DataContainer; groupId: string; sessionId: string; onBack: () => void; onCookAlong: () => void;
}) {
  const t = useTheme();
  const session = useObserved<CookSession | null | undefined>((cb) => ct.observeSession(groupId, sessionId, cb), undefined, [ct, groupId, sessionId]);
  const progress = useObserved<CookProgress[]>((cb) => ct.observeProgress(groupId, sessionId, cb), [], [ct, groupId, sessionId]);
  const now = useNow(data.clock);
  const [message, setMessage] = useState<string | null>(null);
  const myUid = ct.uid;
  const confirmEnd = (): void =>
    Alert.alert(CookTogetherText.endConfirm, CookTogetherText.endHelp, [
      {
        text: CookTogetherText.endForEveryone,
        onPress: () =>
          void ct.end(groupId, sessionId).then((r) => setMessage(r.kind === 'Failed' ? r.message : null)),
      },
      { text: 'Keep cooking', style: 'cancel' },
    ]);
  let body: React.ReactNode;
  if (session === undefined) body = <Text style={{ color: t.onSurface, fontSize: 16 }}>Loading…</Text>;
  else if (session === null) body = <Text style={{ color: t.onSurface, fontSize: 16 }}>{CookTogetherText.ended}</Text>;
  else if (!CookSessions.isHost(session, myUid)) body = <Text style={{ color: t.onSurface, fontSize: 16 }}>{CookTogetherText.hostOnlyView}</Text>;
  else {
    const open = CookSessions.isOpen(session, now);
    body = (
      <>
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{session.recipe.title}</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
          {open ? `Open until ${shortTime(CookSessions.closesAt(session))} · ${CookSessions.totalSteps(session)} steps` : CookTogetherText.ended}
        </Text>
        {message !== null && <Text style={{ color: t.error, fontSize: 13 }}>{message}</Text>}
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <View style={{ flex: 1 }}>
            <Button label={CookTogetherText.cookAlong} onPress={onCookAlong} />
          </View>
          {open && (
            <View style={{ flex: 1 }}>
              <Button label={CookTogetherText.end} kind="outlined" onPress={confirmEnd} />
            </View>
          )}
        </View>
        <Text accessibilityRole="header" style={{ color: t.onSurface, fontSize: 17, fontWeight: '700', marginTop: space.sm }}>{`Cooks (${progress.length})`}</Text>
        {progress.length === 0 && <Text style={{ color: t.onSurfaceVariant }}>{CookTogetherText.nobodyYet}</Text>}
        {progress.map((p) => (
          <ProgressRow key={p.uid} p={p} stuck={open && Stuck.isStuck(p, now)} isMe={p.uid === myUid} />
        ))}
      </>
    );
  }
  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title={CookTogetherText.start} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>{body}</ScrollView>
    </View>
  );
}

function ProgressRow({ p, stuck, isMe }: { p: CookProgress; stuck: boolean; isMe: boolean }) {
  const t = useTheme();
  const label = CookProgresses.label(p);
  const name = p.name + (isMe ? ' (you)' : '');
  return (
    <View
      accessible
      accessibilityLabel={[name, label, ...(stuck ? [CookTogetherText.stuck] : [])].join(', ')}
      style={[styles.card, { backgroundColor: stuck ? t.tertiaryContainer : t.surfaceContainerLow, borderColor: t.outlineVariant, flexDirection: 'row', alignItems: 'center' }]}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: t.onSurface, fontWeight: '600' }}>{name}</Text>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: t.surfaceContainerHigh, overflow: 'hidden' }}>
          <View style={{ height: 4, width: `${Math.round(CookProgresses.fraction(p) * 100)}%`, backgroundColor: t.primary }} />
        </View>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
        {stuck && <Text style={{ color: t.tertiary, fontSize: 13, fontWeight: '600' }}>{CookTogetherText.stuck}</Text>}
      </View>
      {p.done && <View style={{ marginLeft: space.md }}><Icon name="check_circle_rounded" size={26} color={t.primary} label="Done" /></View>}
    </View>
  );
}

/** A cook in a session: Cook mode on the session's recipe copy, with their step written for the host. */
export function CookTogetherCookScreen({ ct, data, groupId, sessionId, onClose }: {
  ct: CookTogetherRepository; data: DataContainer; groupId: string; sessionId: string; onClose: () => void;
}) {
  const t = useTheme();
  const session = useObserved<CookSession | null | undefined>((cb) => ct.observeSession(groupId, sessionId, cb), undefined, [ct, groupId, sessionId]);
  const writer = useMemo(() => ct.progressWriter(groupId, sessionId), [ct, groupId, sessionId]);
  const now = useNow(data.clock);
  const started = useRef(false);
  const lastPage = useRef<[number, number] | null>(null);
  const [saved, setSaved] = useState(() => data.recipes.get(CookTogetherIds.savedRecipeId(groupId, sessionId)) !== null);
  const open = session != null && CookSessions.isOpen(session, now);
  const recipe = useMemo(() => (session == null ? null : ct.recipeFor(session)), [ct, session]);

  // Joined once the session has loaded: write where they are straight away. Leaving flushes what is waiting.
  useEffect(() => {
    const page = lastPage.current;
    if (open && !started.current && writer !== null && page !== null) {
      started.current = true;
      writer.start(page[0], page[1]);
    }
  }, [open, writer]);
  useEffect(() => () => writer?.flush(), [writer]);

  if (session === undefined) {
    return (
      <View style={[styles.fill, { backgroundColor: t.surface }]}>
        <BackBar title={CookTogetherText.start} onBack={onClose} />
        <Text style={{ color: t.onSurface, padding: space.lg }}>Loading…</Text>
      </View>
    );
  }
  if (session === null || recipe === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.surface }]}>
        <BackBar title={CookTogetherText.start} onBack={onClose} />
        <Text style={{ color: t.onSurface, padding: space.lg }}>{CookTogetherText.ended}</Text>
      </View>
    );
  }
  const banner = !open ? CookTogetherText.bannerEnded(session.hostName) : CookSessions.isHost(session, ct.uid) ? CookTogetherText.bannerHost : CookTogetherText.bannerCook(session.hostName);
  const save = (): void => {
    setSaved(true);
    try {
      ct.saveToMyRecipes(session);
    } catch {
      // Kotlin runCatching: a failure is dropped.
    }
  };
  return (
    <CookScreen
      data={data}
      recipe={recipe}
      factor={1}
      onDone={onClose}
      together={{
        banner,
        saved,
        onSave: save,
        onPage: (step, total) => {
          lastPage.current = [step, total];
          if (writer === null || !open) return;
          if (!started.current) {
            started.current = true;
            writer.start(step, total);
          } else writer.step(step, total);
        },
        onMadeIt: (total) => {
          if (writer !== null && open) writer.done(total);
        },
        askKeep: (title, answer) =>
          Alert.alert(CookTogetherText.keepTitle, CookTogetherText.keepHelp(title), [
            { text: CookTogetherText.notNow, style: 'cancel', onPress: () => answer(false) },
            { text: CookTogetherText.save, onPress: () => answer(true) },
          ], { cancelable: true, onDismiss: () => answer(false) }),
      }}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.sm, paddingBottom: space.xl * 2 },
  card: { borderRadius: radius.md, borderWidth: 1, paddingHorizontal: space.md, paddingVertical: 10 },
});
