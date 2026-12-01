// Rate (Todd, 2026-12-01; first built as Food "Court"): "just put the next 15 things in that don't have a star rating".
// The cards come from the box showing on the Recipes tab (My box, the family box or a group's), in that tab's order,
// handed over by LibraryScreen; one short summary at a time; 15 votes a day each (core foodcourt/foodCourt.ts keeps the
// verdicts and the count). Todd sees it as "a bulk sounds good type thing".
//
// Todd (2026-12-01): "up for good, down for no, right to skip, left to go back. Don't do a confirm on each". Every
// swipe acts at once:
// - Up = Sounds good: a vote ('up'), and in a family the same Sounds good the recipe page sends (FamilyService.wish).
// - Down = No: a vote ('down'), kept to yourself; the recipe stays out of your next 15 for 90 days.
// - Right = Skip: no vote and not counted in the 15; the card comes back the next time Rate is opened.
// - Left = Back: the previous card again, its vote (and the Sounds good it sent) or its skip taken back.
// Summaries use only what the phone already has (no AI call). Opened from Rate, beside the sort on the Recipes tab.
import {
  FOOD_COURT_DAILY_VOTES,
  FoodCourtCards,
  FoodCourtLimitError,
  type CourtCard,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type FoodCourt,
  type MealWish,
  MutableStateFlow,
  type Verdict,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Dimensions, PanResponder, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { BackBar, Empty, RecipeTile } from '../components';
import { useStateFlow } from '../hooks';
import { Icon, type IconName } from '../icons';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';

// Todd (2026-12-01): "just call it 'Rate'" (it was first shown as Food "Court").
export const FOOD_COURT_NAME = 'Rate';

/** How far (dp) or how fast a card must travel to count. */
const SWIPE_DISTANCE = 110;
const SWIPE_SPEED = 0.9;

type Move = Verdict | 'skip';

/** One step taken on a card, so Back can take it again. */
interface Step {
  readonly card: CourtCard;
  readonly move: Move;
  /** The day the vote went on (null for a skip). */
  readonly day: string | null;
  /** The family wish this vote made (null: none, or the person had already said Sounds good). */
  wish: MealWish | null;
}

export function FoodCourtScreen({
  court,
  cards,
  boxName,
  familyBox,
  family,
  myUid,
  onBack,
  onOpenOwn,
  onOpenFamily,
  onOpenGroup,
}: {
  court: FoodCourt;
  /** The box's recipes in the Recipes tab's order, each with the person's own stars (the deck takes unrated ones). */
  cards: readonly CourtCard[];
  /** The box they came from, for the empty messages ("My box", "Family box", a group's name). */
  boxName: string;
  familyBox: FamilyBox | null;
  family: FamilyService | null;
  myUid: string | null;
  onBack: () => void;
  onOpenOwn: (id: string) => void;
  onOpenFamily: (item: FamilyBoxItem) => void;
  onOpenGroup: (groupId: string, recipeId: string) => void;
}) {
  const t = useTheme();
  useEffect(() => {
    const h = court.open();
    return () => h.close();
  }, [court]);
  const loaded = useStateFlow(court.loaded);
  const days = useStateFlow(court.days);
  const inFamily = useStateFlow(family?.family ?? NO_FAMILY) !== null;
  /** Skipped this time (they come back the next time Rate opens). */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [history, setHistory] = useState<readonly Step[]>([]);
  const unskipped = useMemo(() => cards.filter((c) => !skipped.has(c.key)), [cards, skipped]);
  // days is a dependency on purpose: the deck reads the verdicts (and votes left) from the court.
  const deck = useMemo(() => court.deck(unskipped), [court, unskipped, days]);
  const left = useMemo(() => court.left(), [court, days]);
  const card = deck[0] ?? null;
  const [note, setNote] = useState<string | null>(null);

  const act = (move: Move): void => {
    if (card === null) return;
    setNote(null);
    if (move === 'skip') {
      setSkipped((s) => new Set(s).add(card.key));
      setHistory((h) => [...h, { card, move, day: null, wish: null }]);
      return;
    }
    let cast: { day: string; saved: Promise<void> };
    try {
      cast = court.vote(card.key, move);
    } catch (e) {
      setNote(e instanceof FoodCourtLimitError ? e.message : e instanceof Error ? e.message : "That didn't work. Try again.");
      return;
    }
    const step: Step = { card, move, day: cast.day, wish: null };
    setHistory((h) => [...h, step]);
    cast.saved.catch(() => setNote("Your vote didn't save. Check your connection; it will try again."));
    if (move === 'up' && family !== null && inFamily) void soundsGood(family, card, familyBox, myUid, step).catch(() => setNote("Your vote counted, but Sounds good didn't reach your family. Try it from the recipe page."));
  };

  /** Back to the previous card, taking its step back (it is the first one left in the deck again). */
  const back = (): void => {
    const step = history[history.length - 1];
    if (step === undefined) return;
    setHistory(history.slice(0, -1));
    setNote(null);
    if (step.move === 'skip') {
      setSkipped((s) => {
        const n = new Set(s);
        n.delete(step.card.key);
        return n;
      });
      return;
    }
    if (step.day !== null) void court.undo(step.card.key, step.day).catch(() => {});
    if (step.wish !== null && family !== null) void family.dropWish(step.wish).catch(() => {});
  };

  const open = (c: CourtCard): void => {
    if (c.source.kind === 'own') onOpenOwn(c.recipe.id);
    else if (c.source.kind === 'family') onOpenFamily(c.source.item);
    else onOpenGroup(c.source.groupId, c.source.shared.recipe.id);
  };

  const canBack = history.length > 0;
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={FOOD_COURT_NAME} onBack={onBack} />
      {!loaded ? (
        <View style={{ padding: space.xl, alignItems: 'center' }}>
          <ActivityIndicator color={t.primary} />
        </View>
      ) : !court.signedIn ? (
        <Empty title="Sign in to rate" body="Your votes are kept with your account. Sign in (Settings) to take part." />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          {/* Todd (2026-12-01): "say something about picking which recipes sound good to make; I'm envisioning it as a
              bulk sounds good type thing". */}
          <View style={{ gap: 4, maxWidth: 420 }}>
            <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '800', textAlign: 'center' }} accessibilityRole="header">
              Pick the recipes that sound good to make
            </Text>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>
              {inFamily
                ? 'Swipe up on each one you’d like to make soon: it’s the same as tapping Sounds good on the recipe, so it goes on your family’s Sounds good list on the Plan tab.'
                : 'Swipe up on each one you’d like to make soon. Join or start a family (Groups) and your Sounds good picks go on the family’s list on the Plan tab.'}
            </Text>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', fontSize: 13 }}>Up: sounds good · Down: no · Right: skip · Left: back</Text>
          </View>
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }} accessibilityLiveRegion="polite">
            {left === 0 ? 'No votes left today. Come back tomorrow for more.' : `${left} of ${FOOD_COURT_DAILY_VOTES} votes left today`}
          </Text>
          {card === null ? (
            <Empty
              title={cards.length === 0 ? `Nothing in ${boxName} yet` : skipped.size > 0 ? 'That’s the lot for now' : 'All caught up'}
              body={
                skipped.size > 0
                  ? `The ${skipped.size === 1 ? 'one' : skipped.size} you skipped will come back the next time you open Rate.`
                  : `Every recipe in ${boxName} has a star rating, or you've voted on it lately. New ones show up here as they're added.`
              }
            />
          ) : left === 0 ? (
            <Empty title="All done for today" body={`You've used your ${FOOD_COURT_DAILY_VOTES} votes for today. Come back tomorrow for more.`} />
          ) : (
            <>
              <SwipeCard key={card.key} card={card} onMove={act} onBack={canBack ? back : null} onOpen={() => open(card)} />
              <View style={styles.buttons}>
                <VoteButton label="No" icon="thumb_down_alt_outlined" onPress={() => act('down')} />
                <VoteButton label="Skip" icon="arrow_forward_rounded" onPress={() => act('skip')} />
                <VoteButton label="Sounds good" icon="thumb_up_alt_outlined" primary onPress={() => act('up')} />
              </View>
            </>
          )}
          {note !== null && <Text style={{ color: t.error, textAlign: 'center' }}>{note}</Text>}
          {/* Back also works when today's votes are used up or the deck is empty, where there is no card to swipe. */}
          {canBack && (
            <Pressable onPress={back} accessibilityRole="button" accessibilityLabel={`Back to ${history[history.length - 1]!.card.recipe.title}`} hitSlop={8} style={styles.undo}>
              <Icon name="undo_rounded" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>
                Back to {history[history.length - 1]!.card.recipe.title}
              </Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const NO_FAMILY = new MutableStateFlow<unknown>(null);

/** The family's Sounds good, with the full recipe (a family box card only carries the titles list). */
async function soundsGood(family: FamilyService, card: CourtCard, familyBox: FamilyBox | null, myUid: string | null, step: Step): Promise<void> {
  const s = card.source;
  const full = s.kind === 'own' ? card.recipe : s.kind === 'group' ? s.shared.recipe : familyBox === null ? null : await familyBox.open(s.item);
  if (full === null) throw new Error('no family box');
  const had = family.wishes.value.some((w) => w.recipeId === full.id && w.wishedBy === myUid && w.plannedFor === null);
  const w = await family.wish(full);
  if (w === null) throw new Error('not sent');
  if (!had) step.wish = w;
}

function SwipeCard({ card, onMove, onBack, onOpen }: { card: CourtCard; onMove: (m: Move) => void; onBack: (() => void) | null; onOpen: () => void }) {
  const t = useTheme();
  const pos = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const done = useRef(false);
  const { width: screenW, height: screenH } = Dimensions.get('window');
  // The pan handler is made once: read the latest Back through a ref.
  const backRef = useRef(onBack);
  backRef.current = onBack;
  const settle = (): void => Animated.spring(pos, { toValue: { x: 0, y: 0 }, useNativeDriver: true }).start();
  const fling = (m: Move): void => {
    if (done.current) return;
    done.current = true;
    const to = m === 'up' ? { x: 0, y: -screenH } : m === 'down' ? { x: 0, y: screenH } : { x: screenW, y: 0 };
    Animated.timing(pos, { toValue: to, duration: 200, useNativeDriver: true }).start(() => onMove(m));
  };
  const goBack = (): void => {
    settle();
    backRef.current?.();
  };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8 || Math.abs(g.dy) > 8,
        onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 12 || Math.abs(g.dy) > 12,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_, g) => pos.setValue(Math.abs(g.dx) > Math.abs(g.dy) ? { x: g.dx, y: 0 } : { x: 0, y: g.dy }),
        onPanResponderRelease: (_, g) => {
          if (Math.abs(g.dx) > Math.abs(g.dy)) {
            if (g.dx > SWIPE_DISTANCE || g.vx > SWIPE_SPEED) fling('skip');
            else if (g.dx < -SWIPE_DISTANCE || g.vx < -SWIPE_SPEED) goBack();
            else settle();
          } else if (g.dy < -SWIPE_DISTANCE || g.vy < -SWIPE_SPEED) fling('up');
          else if (g.dy > SWIPE_DISTANCE || g.vy > SWIPE_SPEED) fling('down');
          else settle();
        },
        onPanResponderTerminate: settle,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pos],
  );
  const upHint = pos.y.interpolate({ inputRange: [-SWIPE_DISTANCE, 0], outputRange: [1, 0], extrapolate: 'clamp' });
  const downHint = pos.y.interpolate({ inputRange: [0, SWIPE_DISTANCE], outputRange: [0, 1], extrapolate: 'clamp' });
  const skipHint = pos.x.interpolate({ inputRange: [0, SWIPE_DISTANCE], outputRange: [0, 1], extrapolate: 'clamp' });
  const backHint = pos.x.interpolate({ inputRange: [-SWIPE_DISTANCE, 0], outputRange: [1, 0], extrapolate: 'clamp' });
  const rotate = pos.x.interpolate({ inputRange: [-screenW, 0, screenW], outputRange: ['-10deg', '0deg', '10deg'] });
  const r = card.recipe;
  const facts = FoodCourtCards.facts(r);
  const ingredients = FoodCourtCards.ingredientLine(r);
  const width = Math.min(screenW - space.lg * 2, 420);
  const actions = [
    { name: 'activate', label: 'Open the recipe' },
    { name: 'increment', label: 'Sounds good' },
    { name: 'decrement', label: 'No' },
    { name: 'skip', label: 'Skip' },
    ...(onBack !== null ? [{ name: 'back', label: 'Back to the previous recipe' }] : []),
  ];
  return (
    <Animated.View
      {...pan.panHandlers}
      style={[styles.card, { width, backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant, transform: [{ translateX: pos.x }, { translateY: pos.y }, { rotate }] }]}
      accessible
      accessibilityLabel={`${r.title}, from ${card.from}${card.by !== null ? `, added by ${card.by}` : ''}. ${facts.join(', ')}${ingredients !== null ? `. ${ingredients}` : ''}`}
      accessibilityHint="Swipe up if it sounds good to make, down for no, right to skip, left to go back. Double tap to open the recipe."
      accessibilityActions={actions}
      onAccessibilityAction={(e) => {
        const a = e.nativeEvent.actionName;
        if (a === 'activate') onOpen();
        else if (a === 'increment') fling('up');
        else if (a === 'decrement') fling('down');
        else if (a === 'skip') fling('skip');
        else if (a === 'back') goBack();
      }}
    >
      <Pressable onPress={onOpen} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <RecipeTile recipe={r} size={width - 2} />
        <Stamp label="SOUNDS GOOD" color="#2E7D32" opacity={upHint} style={styles.stampLeft} />
        <Stamp label="NO" color={t.primary} opacity={downHint} style={styles.stampRight} />
        <Stamp label="SKIP" color={t.onSurfaceVariant} opacity={skipHint} style={styles.stampLeft} />
        {onBack !== null && <Stamp label="BACK" color={t.onSurfaceVariant} opacity={backHint} style={styles.stampRight} />}
        <View style={styles.cardText}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '800' }} numberOfLines={2}>
            {r.title}
          </Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }} numberOfLines={1}>
            {card.from}
            {card.by !== null ? ` · added by ${card.by}` : ''}
          </Text>
          {facts.length > 0 && (
            <View style={styles.facts}>
              {facts.map((f) => (
                <View key={f} style={[styles.fact, { backgroundColor: t.surfaceContainerHigh }]}>
                  <Text style={{ color: t.onSurface, fontSize: 13 }}>{f}</Text>
                </View>
              ))}
            </View>
          )}
          {ingredients !== null && (
            <Text style={{ color: t.onSurfaceVariant }} numberOfLines={2}>
              {ingredients}
            </Text>
          )}
          <Text style={{ color: t.primary, fontWeight: '700', fontSize: 13 }}>Tap to see the recipe</Text>
        </View>
      </Pressable>
    </Animated.View>
  );
}

function Stamp({ label, color, opacity, style }: { label: string; color: string; opacity: Animated.AnimatedInterpolation<number>; style: object }) {
  return (
    <Animated.View style={[styles.stamp, style, { opacity, borderColor: color }]}>
      <Text style={[styles.stampText, { color }]}>{label}</Text>
    </Animated.View>
  );
}

function VoteButton({ label, icon, primary, onPress }: { label: string; icon: IconName; primary?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.voteButton, { backgroundColor: primary ? t.primary : 'transparent', borderColor: t.primary, opacity: pressed ? 0.8 : 1 }]}
    >
      <Icon name={icon} size={22} color={primary ? t.onPrimary : t.primary} />
      <Text style={{ color: primary ? t.onPrimary : t.primary, fontWeight: '700', fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, alignItems: 'center', paddingBottom: space.xl * 2 },
  card: { borderRadius: radius.lg, borderWidth: 1, overflow: 'hidden' },
  cardText: { padding: space.lg, gap: space.sm },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  fact: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 4 },
  stamp: { position: 'absolute', borderWidth: 3, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.xs, backgroundColor: 'rgba(255,255,255,0.85)' },
  stampLeft: { top: space.lg, left: space.lg, transform: [{ rotate: '-8deg' }] },
  stampRight: { top: space.lg, right: space.lg, transform: [{ rotate: '8deg' }] },
  stampText: { fontSize: 20, fontWeight: '900' },
  buttons: { flexDirection: 'row', gap: space.md, flexWrap: 'wrap', justifyContent: 'center' },
  voteButton: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: 12 },
  undo: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
});
