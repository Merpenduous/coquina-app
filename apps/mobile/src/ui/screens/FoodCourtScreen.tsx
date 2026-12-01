// Food "Court" (Todd, 2026-12-01; he asked for the name written with the quotes): a court that judges food. Recipes
// from the boxes the person shares (the family box and each group's box), one short summary at a time; swipe up if it
// sounds good, down if not; 15 votes a day each (core foodcourt/foodCourt.ts keeps the verdicts and the count).
//
// Swipe up = "Sounds good": recorded as your verdict and, in a family, also sent as the family's existing Sounds good
// vote (one per person per recipe), so it lands in the family's wishes to put on a day. Swipe down = "Not for me":
// recorded as your verdict only, which keeps that card out of your deck. Summaries use only what the phone already has
// (no AI call). Opened from Rate, beside the sort on the Recipes tab (Todd 2026-12-01 dropped the scale icon).
import {
  FOOD_COURT_DAILY_VOTES,
  FoodCourtCards,
  FoodCourtLimitError,
  type CourtCard,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type FoodCourt,
  type GroupRecipe,
  type GroupsRepository,
  type MealWish,
  MutableStateFlow,
  type Box,
  type Verdict,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Dimensions, PanResponder, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { BackBar, Empty, RecipeTile } from '../components';
import { useStateFlow } from '../hooks';
import { Icon } from '../icons';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';

// Todd (2026-12-01): "just call it 'Rate'" (it was first shown as Food "Court").
export const FOOD_COURT_NAME = 'Rate';

/** How far (dp) or how fast a card must travel to count as a vote. */
const SWIPE_DISTANCE = 110;
const SWIPE_SPEED = 0.9;

/** Every group's shared recipes, live while the screen is open. */
function useAllGroupRecipes(groups: GroupsRepository | null): { groupId: string; name: string; list: GroupRecipe[] }[] {
  const boxes = useStateFlow(groups?.boxes ?? NO_BOXES);
  const groupBoxes = useMemo(() => boxes.filter((b) => b.isGroup), [boxes]);
  const [lists, setLists] = useState<ReadonlyMap<string, GroupRecipe[]>>(new Map());
  useEffect(() => {
    if (groups === null) return;
    const subs = groupBoxes.map((b) => groups.observeRecipes(b.id, (list) => setLists((m) => new Map(m).set(b.id, list))));
    return () => subs.forEach((s) => s.close());
  }, [groups, groupBoxes]);
  return groupBoxes.map((b) => ({ groupId: b.id, name: b.name, list: lists.get(b.id) ?? [] }));
}

const NO_BOXES = new MutableStateFlow<readonly Box[]>([]);
const NO_ITEMS = new MutableStateFlow<readonly FamilyBoxItem[]>([]);

interface LastVote {
  readonly card: CourtCard;
  readonly day: string;
  readonly verdict: Verdict;
  /** The family wish this vote made (null: none, or the person had already said Sounds good). */
  wish: MealWish | null;
}

export function FoodCourtScreen({
  court,
  familyBox,
  family,
  groups,
  myUid,
  onBack,
  onOpenFamily,
  onOpenGroup,
}: {
  court: FoodCourt;
  familyBox: FamilyBox | null;
  family: FamilyService | null;
  groups: GroupsRepository | null;
  myUid: string | null;
  onBack: () => void;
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
  const familyItems = useStateFlow(familyBox?.items ?? NO_ITEMS);
  const inFamily = useStateFlow(family?.family ?? NO_FAMILY) !== null;
  const groupLists = useAllGroupRecipes(groups);
  const fid = familyBox?.familyId ?? null;
  const cards = useMemo(() => {
    const out: CourtCard[] = fid === null ? [] : FoodCourtCards.fromFamily(fid, familyItems, myUid);
    for (const g of groupLists) out.push(...FoodCourtCards.fromGroup(g.groupId, g.name, g.list, myUid));
    return out;
  }, [fid, familyItems, groupLists, myUid]);
  // days is a dependency on purpose: the deck reads the verdicts from the court.
  const deck = useMemo(() => court.deck(cards), [court, cards, days]);
  const left = useMemo(() => court.left(), [court, days]);
  const card = deck[0] ?? null;
  const [last, setLast] = useState<LastVote | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const vote = (verdict: Verdict): void => {
    if (card === null) return;
    let cast: { day: string; saved: Promise<void> };
    try {
      cast = court.vote(card.key, verdict);
    } catch (e) {
      setNote(e instanceof FoodCourtLimitError ? e.message : e instanceof Error ? e.message : "That didn't work. Try again.");
      return;
    }
    const record: LastVote = { card, day: cast.day, verdict, wish: null };
    setLast(record);
    setNote(null);
    cast.saved.catch(() => setNote("Your vote didn't save. Check your connection; it will try again."));
    if (verdict === 'up' && family !== null && inFamily) void soundsGood(family, card, familyBox, myUid, record).catch(() => setNote("Your vote counted, but Sounds good didn't reach your family. Try it from the recipe page."));
  };

  const undo = (): void => {
    if (last === null) return;
    const l = last;
    setLast(null);
    setNote(null);
    void court.undo(l.card.key, l.day).catch(() => {});
    if (l.wish !== null && family !== null) void family.dropWish(l.wish).catch(() => {});
  };

  const open = (c: CourtCard): void => {
    if (c.source.kind === 'family') onOpenFamily(c.source.item);
    else onOpenGroup(c.source.groupId, c.source.shared.recipe.id);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={FOOD_COURT_NAME} onBack={onBack} />
      {!loaded ? (
        <View style={{ padding: space.xl, alignItems: 'center' }}>
          <ActivityIndicator color={t.primary} />
        </View>
      ) : !court.signedIn ? (
        <Empty title="Sign in to vote" body={'Rate recipes from your family box and your groups. Sign in (Settings) to take part.'} />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }} accessibilityLiveRegion="polite">
            {left === 0 ? 'No votes left today. Come back tomorrow for more.' : `${left} of ${FOOD_COURT_DAILY_VOTES} votes left today`}
          </Text>
          {card === null ? (
            <Empty
              title={cards.length === 0 ? 'Nothing to rate yet' : 'All caught up'}
              body={
                cards.length === 0
                  ? 'Recipes from your family box and your groups show up here, one at a time. Join a family or a group, or ask them to add some.'
                  : "You've rated every recipe for now. New ones show up here as your family and groups add them."
              }
            />
          ) : left === 0 ? (
            <Empty title="All done for today" body={`You've used your ${FOOD_COURT_DAILY_VOTES} votes for today. Come back tomorrow for more.`} />
          ) : (
            <>
              <SwipeCard key={card.key} card={card} onVote={vote} onOpen={() => open(card)} />
              <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', fontSize: 13 }}>
                Swipe up if it sounds good, down if it's not for you.{inFamily ? ' Sounds good goes to your family too.' : ''}
              </Text>
              <View style={styles.buttons}>
                <VoteButton label="Not for me" icon="thumb_down_alt_outlined" onPress={() => vote('down')} />
                <VoteButton label="Sounds good" icon="thumb_up_alt_outlined" primary onPress={() => vote('up')} />
              </View>
            </>
          )}
          {note !== null && <Text style={{ color: t.error, textAlign: 'center' }}>{note}</Text>}
          {last !== null && (
            <Pressable onPress={undo} accessibilityRole="button" accessibilityLabel={`Undo your vote on ${last.card.recipe.title}`} hitSlop={8} style={styles.undo}>
              <Icon name="undo_rounded" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>
                Undo {last.verdict === 'up' ? 'Sounds good' : 'Not for me'} on {last.card.recipe.title}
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
async function soundsGood(family: FamilyService, card: CourtCard, familyBox: FamilyBox | null, myUid: string | null, record: LastVote): Promise<void> {
  const full = card.source.kind === 'group' ? card.source.shared.recipe : familyBox === null ? null : await familyBox.open(card.source.item);
  if (full === null) throw new Error('no family box');
  const had = family.wishes.value.some((w) => w.recipeId === full.id && w.wishedBy === myUid && w.plannedFor === null);
  const w = await family.wish(full);
  if (w === null) throw new Error('not sent');
  if (!had) record.wish = w;
}

function SwipeCard({ card, onVote, onOpen }: { card: CourtCard; onVote: (v: Verdict) => void; onOpen: () => void }) {
  const t = useTheme();
  const y = useRef(new Animated.Value(0)).current;
  const voted = useRef(false);
  const height = Dimensions.get('window').height;
  const fling = (v: Verdict): void => {
    if (voted.current) return;
    voted.current = true;
    Animated.timing(y, { toValue: v === 'up' ? -height : height, duration: 220, useNativeDriver: true }).start(() => onVote(v));
  };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
        onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dy) > 12 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_, g) => y.setValue(g.dy),
        onPanResponderRelease: (_, g) => {
          if (g.dy < -SWIPE_DISTANCE || g.vy < -SWIPE_SPEED) fling('up');
          else if (g.dy > SWIPE_DISTANCE || g.vy > SWIPE_SPEED) fling('down');
          else Animated.spring(y, { toValue: 0, useNativeDriver: true }).start();
        },
        onPanResponderTerminate: () => Animated.spring(y, { toValue: 0, useNativeDriver: true }).start(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [y],
  );
  const upHint = y.interpolate({ inputRange: [-SWIPE_DISTANCE, 0], outputRange: [1, 0], extrapolate: 'clamp' });
  const downHint = y.interpolate({ inputRange: [0, SWIPE_DISTANCE], outputRange: [0, 1], extrapolate: 'clamp' });
  const rotate = y.interpolate({ inputRange: [-height, 0, height], outputRange: ['-6deg', '0deg', '6deg'] });
  const r = card.recipe;
  const facts = FoodCourtCards.facts(r);
  const ingredients = FoodCourtCards.ingredientLine(r);
  const width = Math.min(Dimensions.get('window').width - space.lg * 2, 420);
  return (
    <Animated.View
      {...pan.panHandlers}
      style={[styles.card, { width, backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant, transform: [{ translateY: y }, { rotate }] }]}
      accessible
      accessibilityLabel={`${r.title}, from ${card.from}${card.by !== null ? `, added by ${card.by}` : ''}. ${facts.join(', ')}${ingredients !== null ? `. ${ingredients}` : ''}`}
      accessibilityHint="Swipe up if it sounds good, down if not. Double tap to open the recipe."
      accessibilityActions={[
        { name: 'activate', label: 'Open the recipe' },
        { name: 'increment', label: 'Sounds good' },
        { name: 'decrement', label: 'Not for me' },
      ]}
      onAccessibilityAction={(e) => {
        const a = e.nativeEvent.actionName;
        if (a === 'activate') onOpen();
        else if (a === 'increment') fling('up');
        else if (a === 'decrement') fling('down');
      }}
    >
      <Pressable onPress={onOpen} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <RecipeTile recipe={r} size={width - 2} />
        <Animated.View style={[styles.stamp, styles.stampUp, { opacity: upHint, borderColor: '#2E7D32' }]}>
          <Text style={[styles.stampText, { color: '#2E7D32' }]}>SOUNDS GOOD</Text>
        </Animated.View>
        <Animated.View style={[styles.stamp, styles.stampDown, { opacity: downHint, borderColor: t.primary }]}>
          <Text style={[styles.stampText, { color: t.primary }]}>NOT FOR ME</Text>
        </Animated.View>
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

function VoteButton({ label, icon, primary, onPress }: { label: string; icon: 'thumb_up_alt_outlined' | 'thumb_down_alt_outlined'; primary?: boolean; onPress: () => void }) {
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
  stampUp: { top: space.lg, left: space.lg, transform: [{ rotate: '-8deg' }] },
  stampDown: { top: space.lg, right: space.lg, transform: [{ rotate: '8deg' }] },
  stampText: { fontSize: 20, fontWeight: '900' },
  buttons: { flexDirection: 'row', gap: space.md, flexWrap: 'wrap', justifyContent: 'center' },
  voteButton: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: 12 },
  undo: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
});
