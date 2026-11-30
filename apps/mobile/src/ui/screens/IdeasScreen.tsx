// The ideas board (Flutter features/ideas/ideas_screen.dart; Todd's change 1.0.10, up and down votes 1.0.22,
// moderation 2026-11-27). Top (score) and Newest; post an idea; one vote each (the same arrow again clears it, the other
// switches it); first names only. Todd sets a status, hides an idea, and approves or rejects one waiting for review
// (long press). A blocked person's ideas are hidden; Report or Block is on someone else's idea.
import {
  ContentReports,
  IDEA_STATUS_LABELS,
  IDEA_STATUSES,
  IDEA_WAITING_FOR_REVIEW,
  IdeaLimits,
  IdeaProblem,
  Ideas,
  IdeaVote,
  isIdeaAdmin,
  type AccountAgreements,
  type AuthService,
  type ContentReport,
  type Idea,
  type IdeasRemote,
  type Safety,
} from '@coquina/core';
import { useEffect, useState } from 'react';
import { ActionSheetIOS, Alert, Animated, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, ToastAndroid, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button } from '../components';
import { useStateFlow } from '../hooks';
import { confirmBlock, ensureTermsAccepted, ReportModal } from '../safetyUi';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Icon } from '../icons';

const toast = (m: string): void => (Platform.OS === 'android' ? ToastAndroid.show(m, ToastAndroid.LONG) : Alert.alert(m));

/** A short list of choices (Android: an alert with buttons). */
function choose(title: string, options: readonly string[], onPick: (i: number) => void): void {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({ title, options: [...options, 'Cancel'], cancelButtonIndex: options.length }, (i) => i < options.length && onPick(i));
    return;
  }
  Alert.alert(title, undefined, [...options.map((o, i) => ({ text: o, onPress: () => onPick(i) })), { text: 'Cancel', style: 'cancel' as const }], { cancelable: true });
}

/** onBack null = embedded (Todd's change 2026-11-30: the Feedback sheet's Ideas tab): no top bar and no "Share an idea"
 * button, because whatever is sent as feedback goes on the board. */
export function IdeasScreen({ auth, ideas, safety, agreements, onBack }: { auth: AuthService; ideas: IdeasRemote; safety: Safety; agreements: AccountAgreements; onBack: (() => void) | null }) {
  const embedded = onBack === null;
  const t = useTheme();
  const user = useStateFlow(auth.signedInUser);
  const blocked = useStateFlow(safety.blocked);
  const admin = isIdeaAdmin(user?.email);
  const [newest, setNewest] = useState(false);
  /** Todd's change (2026-11-30): unshipped ideas by default; the slide-out Filters show only mine and/or only shipped. */
  const [mineOnly, setMineOnly] = useState(false);
  const [shippedOnly, setShippedOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [review, setReview] = useState(false);
  const [list, setList] = useState<Idea[] | null>(null);
  const [waiting, setWaiting] = useState<Idea[]>([]);
  const [mine, setMine] = useState<ReadonlyMap<string, number>>(new Map());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [report, setReport] = useState<ContentReport | null>(null);

  useEffect(() => {
    setList(null);
    setWaiting([]);
    if (user === null) return;
    let live = true;
    const offMine = admin ? () => {} : ideas.watchMine(user.uid, (l) => live && setWaiting(l.filter((i) => i.hidden && Ideas.awaitingReview(i))));
    const off = ideas.watch(
      admin,
      (l) => {
        void ideas.myVotes(user.uid, l.map((i) => i.id)).then((m) => {
          if (!live) return;
          setList(l);
          setMine(m);
          setProblem(null);
        });
      },
      () => live && setProblem("Couldn't load the ideas just now."),
    );
    return () => {
      live = false;
      off();
      offMine();
    };
  }, [user?.uid, admin, ideas]);

  const vote = async (i: Idea, tapped: number): Promise<void> => {
    if (user === null || busy.has(i.id)) return;
    const from = mine.get(i.id) ?? IdeaVote.none;
    const to = IdeaVote.next(from, tapped);
    const withVote = (v: number): Map<string, number> => {
      const m = new Map(mine);
      if (v === 0) m.delete(i.id);
      else m.set(i.id, v);
      return m;
    };
    setBusy((b) => new Set(b).add(i.id));
    setMine(withVote(to));
    try {
      await ideas.vote(user.uid, i, from, to);
    } catch (e) {
      setMine(withVote(from));
      toast(e instanceof IdeaProblem ? e.message : "Couldn't count that vote just now.");
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(i.id);
        return n;
      });
    }
  };

  const startPost = async (): Promise<void> => {
    if (user === null) return;
    // 1.0.13 (UGC): the Terms of Use once, before the first post.
    if (!(await ensureTermsAccepted(agreements, user.uid))) return;
    setPosting(true);
  };

  const post = async (title: string, detail: string): Promise<void> => {
    if (user === null) return;
    setPosting(false);
    try {
      await ideas.post(user.uid, IdeaLimits.maskedName(user.email), title, detail);
      // Todd's change (moderation): every new idea is checked before others see it.
      toast('Thanks for the idea! Others see it once it has been reviewed (usually within a day).');
    } catch (e) {
      toast(e instanceof IdeaProblem ? e.message : "Couldn't post that just now. Check your connection.");
    }
  };

  const more = (i: Idea): void =>
    choose(i.title, ['Report this idea', `Block ${i.firstName}`], (n) => {
      if (n === 0) setReport(ContentReports.of('idea', `ideas/${i.id}`, { targetOwnerUid: i.uid, excerpt: `${i.title}\n${i.detail}` }));
      else confirmBlock(safety, i.uid, i.firstName);
    });

  const manage = (i: Idea): void => {
    const options: string[] = [];
    const acts: (() => Promise<void>)[] = [];
    if (Ideas.awaitingReview(i) || Ideas.rejected(i)) {
      options.push('Approve: show it to everyone');
      acts.push(() => ideas.moderate(i.id, true));
      if (!Ideas.rejected(i)) {
        options.push('Reject: keep it hidden');
        acts.push(() => ideas.moderate(i.id, false));
      }
    }
    for (const s of IDEA_STATUSES) {
      options.push(`${s === i.status ? '● ' : '○ '}${IDEA_STATUS_LABELS[s]}`);
      acts.push(() => ideas.setStatus(i.id, s));
    }
    options.push(i.hidden ? 'Show on the board' : 'Hide from the board');
    acts.push(() => ideas.setHidden(i.id, !i.hidden));
    choose(i.title, options, (n) => void acts[n]!().catch(() => toast("Couldn't change that just now.")));
  };

  const listed = new Set((list ?? []).map((i) => i.id));
  const shown = IdeaLimits.sorted(
    [
      ...(list ?? []).filter((i) => (admin || !blocked.has(i.uid)) && (!admin || !review || Ideas.awaitingReview(i) || Ideas.rejected(i))),
      // my own ideas waiting for review (not on the board yet)
      ...(admin ? [] : waiting.filter((i) => !listed.has(i.id))),
    ],
    newest || review,
  ).filter((i) => (review || (i.status === 'shipped') === shippedOnly) && (!mineOnly || i.uid === user?.uid));
  const filtered = mineOnly || shippedOnly;
  const toReview = admin ? (list ?? []).filter((i) => Ideas.awaitingReview(i)).length : 0;

  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      {onBack !== null && <BackBar title="Ideas" onBack={onBack} />}
      <ScrollView contentContainerStyle={{ padding: embedded ? 0 : space.lg, gap: space.sm, paddingBottom: embedded ? space.lg : 96 }}>
        <View style={{ borderRadius: radius.md, padding: space.md, backgroundColor: t.surfaceContainerHigh }}>
          <Text style={{ color: t.onSurface }}>
            <Text style={{ fontWeight: '700' }}>Vote up what you want, down what you don't. </Text>
            Votes help us decide what gets built.
          </Text>
        </View>
        {user === null ? (
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', paddingVertical: space.xl }}>Sign in (Settings) to see the ideas, vote and share your own.</Text>
        ) : (
          <>
            <View style={[styles.row, { gap: space.sm }]}>
              {['Top', 'Newest'].map((label, i) => {
                const on = (i === 1) === newest;
                return (
                  <Pressable key={label} onPress={() => setNewest(i === 1)} accessibilityRole="radio" accessibilityState={{ selected: on }} style={{ flex: 1, padding: space.sm, borderRadius: radius.md, alignItems: 'center', backgroundColor: on ? t.primaryContainer : t.surfaceContainerHigh }}>
                    <Text style={{ color: t.onSurface, fontWeight: on ? '700' : '400' }}>{label}</Text>
                  </Pressable>
                );
              })}
              <Pressable onPress={() => setFiltersOpen(true)} accessibilityRole="button" accessibilityLabel={filtered ? 'Filters, on' : 'Filters'} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, padding: space.sm, borderRadius: radius.md, backgroundColor: filtered ? t.primaryContainer : t.surfaceContainerHigh }}>
                <Icon name="tune_rounded" size={18} color={t.onSurface} />
                <Text style={{ color: t.onSurface, fontWeight: filtered ? '700' : '400' }}>Filters</Text>
              </Pressable>
            </View>
            {filtered && (
              <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{[mineOnly ? 'Mine' : null, shippedOnly ? 'Shipped' : 'Not shipped yet'].filter(Boolean).join(' · ')}</Text>
            )}
            {admin && (
              <Pressable onPress={() => setReview(!review)} accessibilityRole="checkbox" accessibilityState={{ checked: review }} style={{ alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, borderRadius: 99, borderWidth: 1, borderColor: t.outlineVariant, backgroundColor: review ? t.tertiaryContainer : 'transparent' }}>
                <Text style={{ color: t.onSurface }}>{`Review ideas (${toReview})`}</Text>
              </Pressable>
            )}
            {problem !== null && <Text style={{ color: t.onSurface }}>{problem}</Text>}
            {list !== null && shown.length === 0 && filtered && <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', paddingVertical: space.xl }}>Nothing here with these filters.</Text>}
            {list !== null && shown.length === 0 && !filtered && <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', paddingVertical: space.xl }}>{embedded ? 'No ideas yet. Be the first: send some feedback.' : 'No ideas yet. Be the first: tap Share an idea.'}</Text>}
            {shown.map((i) => (
              <IdeaRow key={i.id} idea={i} vote={mine.get(i.id) ?? 0} busy={busy.has(i.id)} admin={admin} onVote={i.hidden ? null : (tapped) => void vote(i, tapped)} onManage={admin ? () => manage(i) : null} onMore={i.uid === user.uid ? null : () => more(i)} />
            ))}
          </>
        )}
      </ScrollView>
      {user !== null && !embedded && (
        <View style={{ position: 'absolute', right: space.lg, bottom: space.lg }}>
          <Button label="Share an idea" onPress={() => void startPost()} />
        </View>
      )}
      {posting && <PostDialog onCancel={() => setPosting(false)} onPost={(a, b) => void post(a, b)} />}
      <FiltersDrawer open={filtersOpen} mine={mineOnly} shipped={shippedOnly} onMine={setMineOnly} onShipped={setShippedOnly} onClose={() => setFiltersOpen(false)} />
      {report !== null && <ReportModal safety={safety} base={report} title="Report this idea" onClose={() => setReport(null)} />}
    </View>
  );
}

function IdeaRow({ idea: i, vote, busy, admin, onVote, onManage, onMore }: { idea: Idea; vote: number; busy: boolean; admin: boolean; onVote: ((tapped: number) => void) | null; onManage: (() => void) | null; onMore: (() => void) | null }) {
  const t = useTheme();
  const score = Ideas.score(i);
  const arrow = (a: number) => {
    const on = vote === a;
    const word = a === 1 ? 'up' : 'down';
    const enabled = onVote !== null && !busy;
    return (
      <Pressable
        onPress={enabled ? () => onVote!(a) : undefined}
        accessibilityRole="button"
        accessibilityState={{ selected: on, disabled: !enabled }}
        accessibilityLabel={on ? `Take back your ${word} vote for ${i.title}` : `Vote ${word} ${i.title}`}
        style={{ width: 56, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <Text style={{ fontSize: 22, color: on ? t.primary : t.onSurfaceVariant }}>{a === 1 ? '▲' : '▼'}</Text>
      </Pressable>
    );
  };
  const hiddenWhy = i.moderation === 'pending' ? 'Hidden: waiting for review' : i.moderation === 'needs_human' ? 'Hidden: needs your review' : i.moderation === 'rejected' ? 'Hidden: rejected' : 'Hidden';
  return (
    <Pressable onLongPress={onManage ?? undefined} style={[styles.row, { alignItems: 'flex-start', paddingVertical: space.sm, gap: space.md }]}>
      <View style={{ width: 56, borderRadius: radius.md, borderWidth: 1, alignItems: 'center', borderColor: vote === 0 ? t.outlineVariant : t.primary, backgroundColor: vote === 0 ? t.surfaceContainerHigh : t.primaryContainer }}>
        {arrow(1)}
        <Text accessibilityLabel={`Score ${score}: ${i.up} up, ${i.down} down`} style={{ fontSize: 16, fontWeight: '700', color: vote === 0 ? t.onSurface : t.primary }}>
          {score}
        </Text>
        {arrow(-1)}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: t.onSurface, fontSize: 16, fontWeight: '600' }}>{i.title}</Text>
        {i.detail !== '' && <Text style={{ color: t.onSurfaceVariant }}>{i.detail}</Text>}
        <View style={[styles.row, { flexWrap: 'wrap', gap: space.xs }]}>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{i.firstName}</Text>
          {i.status !== 'new' && (
            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 99, backgroundColor: t.tertiaryContainer }}>
              <Text style={{ color: t.onSurface, fontSize: 11 }}>{IDEA_STATUS_LABELS[i.status]}</Text>
            </View>
          )}
          {i.hidden && Ideas.awaitingReview(i) && !admin ? <Text style={{ color: t.onSurfaceVariant, fontSize: 11 }}>{IDEA_WAITING_FOR_REVIEW}</Text> : i.hidden ? <Text style={{ color: t.error, fontSize: 11 }}>{hiddenWhy}</Text> : null}
        </View>
      </View>
      {onMore !== null && (
        <Pressable onPress={onMore} accessibilityRole="button" accessibilityLabel="Report or block" hitSlop={8} style={{ padding: 6 }}>
          <Icon name="more_vert_rounded" size={22} color={t.onSurfaceVariant} />
        </Pressable>
      )}
    </Pressable>
  );
}

/** Slides in from the right edge over the board. */
function FiltersDrawer({ open, mine, shipped, onMine, onShipped, onClose }: { open: boolean; mine: boolean; shipped: boolean; onMine: (v: boolean) => void; onShipped: (v: boolean) => void; onClose: () => void }) {
  const t = useTheme();
  const [x] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (open) Animated.timing(x, { toValue: 0, duration: 220, useNativeDriver: true }).start();
    else x.setValue(1);
  }, [open, x]);
  const row = (label: string, detail: string, value: boolean, set: (v: boolean) => void) => (
    <View style={[styles.row, { gap: space.md, paddingVertical: space.sm }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.onSurface, fontSize: 16 }}>{label}</Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{detail}</Text>
      </View>
      <Switch value={value} onValueChange={set} accessibilityLabel={label} />
    </View>
  );
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' }} onPress={onClose} accessibilityLabel="Close filters" />
        <Animated.View style={{ width: 280, backgroundColor: t.surface, padding: space.lg, paddingBottom: space.lg + navBarInset, gap: space.sm, transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, 280] }) }] }}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }}>Filters</Text>
          {row('Mine', 'Only ideas I sent', mine, onMine)}
          {row('Shipped', 'Ideas that are already in the app', shipped, onShipped)}
          <Pressable onPress={onClose} accessibilityRole="button" style={{ alignSelf: 'flex-end', paddingVertical: space.sm }}>
            <Text style={{ color: t.primary, fontWeight: '700' }}>Done</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

function PostDialog({ onCancel, onPost }: { onCancel: () => void; onPost: (title: string, detail: string) => void }) {
  const t = useTheme();
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const problem = title.trim() === '' ? null : IdeaLimits.problem(title, detail);
  const ok = title.trim().length >= IdeaLimits.titleMin && problem === null;
  const input = { borderWidth: 1, borderColor: t.outlineVariant, borderRadius: radius.md, padding: space.sm, color: t.onSurface } as const;
  return (
    <Modal transparent animationType="fade" onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: space.lg }}>
        <View style={{ backgroundColor: t.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm }}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }}>Share an idea</Text>
          <TextInput value={title} onChangeText={setTitle} placeholder="Dark mode for Cook mode" placeholderTextColor={t.onSurfaceVariant} autoFocus accessibilityLabel="Your idea" style={input} />
          <TextInput value={detail} onChangeText={setDetail} placeholder="More detail (optional)" placeholderTextColor={t.onSurfaceVariant} multiline numberOfLines={3} accessibilityLabel="More detail (optional)" style={[input, { minHeight: 64, textAlignVertical: 'top' }]} />
          {problem !== null && <Text style={{ color: t.error }}>{problem}</Text>}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>Everyone signed in sees it, with your name shown as the first two and last two letters of your email name (or Anon).</Text>
          <View style={[styles.row, { justifyContent: 'flex-end', gap: space.lg }]}>
            <Pressable onPress={onCancel} accessibilityRole="button">
              <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
            </Pressable>
            <Pressable onPress={ok ? () => onPost(title, detail) : undefined} accessibilityRole="button" accessibilityState={{ disabled: !ok }}>
              <Text style={{ color: ok ? t.primary : t.onSurfaceVariant, fontWeight: '600' }}>Post</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
});
