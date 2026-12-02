// Rate (Todd, 2026-12-01; first built as Food "Court"): "just put the next 15 things in that don't have a star rating".
// The cards come from the box showing on the Recipes tab (My box, the family box or a group's), in that tab's order,
// handed over by LibraryScreen; one short summary at a time. Todd sees it as "a bulk sounds good type thing".
//
// Todd (2026-12-01): "drop swipes, and go thumbs up, thumbs down only... and put something that says you're only saying
// if you'd be interested for you, not doing anything to the recipe. don't put a hard limit of 15... just something
// around there." So two big buttons, no swipes, no skip, no back:
// - Thumbs up = Sounds good: a vote ('up'), and in a family the same Sounds good the recipe page sends (FamilyService.wish).
// - Thumbs down = Not for me: a vote ('down'), kept to yourself; the recipe stays out of your next rounds for 90 days.
// A round is about 15 (FoodCourtRound: 15, or up to 18 to finish the last few), then "Rate a few more". No stars are
// set and the recipe isn't changed. Summaries use only what the phone already has (no AI call). Opened from Rate,
// beside the sort on the Recipes tab.
// Todd (2026-12-02): "on rate - those aren't doing 'sounds good' to add to suggestions for the week, they are just
// adding to 'sounds good' in general." Right: a thumbs up never puts anything on a day. It is a general "I'd be
// interested" list (the vote, and in a family the family's Sounds good, which waits until someone puts it on a day).
// Plan my meals can draw on it ("Include Sounds good recipes", core plan/soundsGood.ts). The words below say so.
// Todd (2026-12-02, round 4): "sounds good filter by people in family or group". A thumbs up on a friend group's
// recipe is that group's Sounds good (its mealWishes), on a Cooking Class's recipe the class's (groupSoundsGood), so
// their members see who said it in the Sounds good filter; it stays until the person changes their answer.
//
// Todd (2026-12-02): "make sure rate fits everything on one page, and intermittently throws in recipes that don't have
// photos, but rarely". So no scrolling: the card takes the room left between a one-line note at the top and the
// progress and the two buttons at the bottom (always on screen, above the iPhone's home indicator), and its photo
// takes what the text under it leaves. A round is dealt once when it starts (FoodCourtRound.deal): photos in the box's
// order, and now and then (about 1 in 15, at most one a round) a recipe without one, shown on a tinted panel of the
// same size so nothing jumps.
import {
  FoodCourtCards,
  FoodCourtRound,
  FoodCourtWords,
  type GroupsRepository,
  type RateBoxKind,
  type CourtCard,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type FoodCourt,
  MutableStateFlow,
  photoSizeForUse,
  type Recipe,
  type Verdict,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Dimensions, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { BackBar, Empty, useRecipePhoto, useSmallerPhoto } from '../components';
import { PhotoImage } from '../photoImage';
import { useStateFlow } from '../hooks';
import { Icon, type IconName } from '../icons';
import { radius, shortScreen, space, useTheme } from '../theme';
import { Text } from '../typography';
import type { FriendGroup, FriendGroupsService } from '../../services/friendGroups';

// Todd (2026-12-01): "just call it 'Rate'" (it was first shown as Food "Court").
export const FOOD_COURT_NAME = 'Rate';

export function FoodCourtScreen({
  court,
  cards,
  boxName,
  familyBox,
  family,
  groups = null,
  friendGroups = null,
  myUid = null,
  onBack,
  onOpenOwn,
  onOpenFamily,
  onOpenGroup,
}: {
  /** A thumbs up on a Cooking Class's recipe is that group's Sounds good too (groupSoundsGood). */
  groups?: GroupsRepository | null;
  /** A thumbs up on a friend group's recipe is that group's Sounds good too (its mealWishes). */
  friendGroups?: FriendGroupsService | null;
  myUid?: string | null;
  court: FoodCourt;
  /** The box's recipes in the Recipes tab's order, each with the person's own stars (the deck takes unrated ones). */
  cards: readonly CourtCard[];
  /** The box they came from, for the empty messages ("My box", "Family box", a group's name). */
  boxName: string;
  familyBox: FamilyBox | null;
  family: FamilyService | null;
  onBack: () => void;
  onOpenOwn: (id: string) => void;
  onOpenFamily: (item: FamilyBoxItem) => void;
  onOpenGroup: (groupId: string, recipeId: string) => void;
}) {
  const t = useTheme();
  const { fontScale, height: screenH } = useWindowDimensions();
  useEffect(() => {
    const h = court.open();
    return () => h.close();
  }, [court]);
  const loaded = useStateFlow(court.loaded);
  const days = useStateFlow(court.days);
  const inFamily = useStateFlow(family?.family ?? NO_FAMILY) !== null;
  const friends = useStateFlow(friendGroups?.groups ?? NO_FRIENDS);
  // Which box these cards are from (they all come from the one box showing on Recipes).
  const first = cards[0];
  const friend = first?.source.kind === 'family' ? (friends.find((g) => first.key.startsWith(`f_${g.id}_`)) ?? null) : null;
  const boxKind: RateBoxKind = first === undefined || first.source.kind === 'own' ? 'own' : first.source.kind === 'group' ? 'group' : friend !== null ? 'friends' : 'family';
  /** How many were rated in this round (Rate a few more starts the next one). */
  const [done, setDone] = useState(0);
  // days is a dependency on purpose: the deck reads the verdicts from the court.
  const deck = useMemo(() => court.deck(cards), [court, cards, days]);
  // This round's cards, dealt once when it starts (so a vote never reshuffles it), by key. Dealt as soon as the
  // verdicts are in (the deck leaves out what was answered lately), and dealt again by Rate a few more.
  const [round, setRound] = useState<readonly string[] | null>(null);
  if (loaded && round === null) setRound(FoodCourtRound.deal(deck).map((c) => c.key));
  else if (!loaded && round !== null) setRound(null);
  const byKey = useMemo(() => new Map(deck.map((c) => [c.key, c])), [deck]);
  const left = (round ?? []).filter((k) => byKey.has(k));
  const card = left.length > 0 ? byKey.get(left[0]!)! : null;
  const total = round?.length ?? 0;
  const [note, setNote] = useState<string | null>(null);
  const [why, setWhy] = useState(false);

  const act = (move: Verdict): void => {
    if (card === null) return;
    setNote(null);
    let cast: { day: string; saved: Promise<void> };
    try {
      cast = court.vote(card.key, move);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "That didn't work. Try again.");
      return;
    }
    setDone((n) => n + 1);
    cast.saved.catch(() => setNote("Your answer didn't save. Check your connection; it will try again."));
    if (move !== 'up') return;
    // Todd (2026-12-02): "sounds good filter by people in family or group". A friend group's or a Cooking Class's
    // recipe: that group's Sounds good, so its members see who said it.
    const s = card.source;
    if (s.kind === 'family' && friend !== null && family !== null) {
      const name = friend.family.members.find((m) => m.uid === myUid)?.name ?? '';
      void family.wishIn(friend.id, { id: s.item.key, title: card.recipe.title }, name).catch(() => setNote(`Your answer counted, but Sounds good didn't reach ${friend.family.name}. Try again later.`));
      return;
    }
    if (s.kind === 'group' && groups !== null) {
      void groups.soundsGood(s.groupId, s.shared.recipe.id, true).catch(() => setNote(`Your answer counted, but Sounds good didn't reach ${boxName}. Try again later.`));
    }
    if (family !== null && inFamily) void soundsGood(family, card, familyBox).catch(() => setNote("Your answer counted, but Sounds good didn't reach your family. Try it from the recipe page."));
  };

  const nextRound = (): void => {
    setDone(0);
    setRound(FoodCourtRound.deal(deck).map((c) => c.key));
  };

  const open = (c: CourtCard): void => {
    if (c.source.kind === 'own') onOpenOwn(c.recipe.id);
    else if (c.source.kind === 'family') onOpenFamily(c.source.item);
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
        <Empty title="Sign in to rate" body="Your answers are kept with your account. Sign in (Settings) to take part." />
      ) : (
        // One screen, no scrolling (Todd, 2026-12-02): the card flexes to whatever is left over.
        <View style={[styles.body, { paddingBottom: BOTTOM_ROOM }]}>
          {/* Todd (2026-12-01): "put something that says you're only saying if you'd be interested for you, not doing
              anything to the recipe". One line; the rest is behind the chevron. Todd (2026-12-02, #160): Sounds good is a general
              list, not this week's plan, and Plan my meals can include them. */}
          <Pressable
            onPress={() => setWhy((w) => !w)}
            accessibilityRole="button"
            accessibilityState={{ expanded: why }}
            accessibilityLabel="Just for you. It won't change the recipe."
            accessibilityHint={why ? 'Hides the details.' : 'Shows what your answers do.'}
            hitSlop={8}
            style={styles.explainer}
          >
            <Text style={{ color: t.onSurfaceVariant, fontSize: 14, flexShrink: 1 }} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              Just for you. It won’t change the recipe.
            </Text>
            <Icon name={why ? 'expand_less_rounded' : 'expand_more_rounded'} size={20} color={t.onSurfaceVariant} />
          </Pressable>
          {/* At most a fifth of the screen (it scrolls inside that with very large text), so the card keeps its room. */}
          {why && (
            <ScrollView style={[styles.limit, { flexGrow: 0, maxHeight: Math.round(screenH * 0.2) }]}>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13, textAlign: 'center' }} maxFontSizeMultiplier={1.4}>
              {FoodCourtWords.more(boxKind, inFamily, boxName)}
            </Text>
            </ScrollView>
          )}
          {card === null ? (
            deck.length === 0 ? (
              <Empty
                title={cards.length === 0 ? `Nothing in ${boxName} yet` : done > 0 ? 'That’s the lot for now' : 'All caught up'}
                body={`Every recipe in ${boxName} has a star rating, or you've answered on it lately. New ones show up here as they're added.`}
              />
            ) : (
              <View style={styles.more}>
                <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '800', textAlign: 'center' }}>Nice, that’s a round</Text>
                <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>You’ve answered {done}. There are more waiting if you’d like.</Text>
                <Pressable onPress={nextRound} accessibilityRole="button" accessibilityLabel="Rate a few more" style={[styles.moreButton, { backgroundColor: t.primary }]}>
                  <Text style={{ color: t.onPrimary, fontWeight: '700', fontSize: 16 }}>Rate a few more</Text>
                </Pressable>
              </View>
            )
          ) : (
            <>
              <RateCard key={card.key} card={card} onOpen={() => open(card)} large={fontScale > 1.3} />
              <Progress at={total - left.length + 1} of={total} />
              <View style={styles.buttons}>
                <ThumbButton label="Not for me" icon="thumb_down_alt_outlined" stacked={fontScale > 1.3} onPress={() => act('down')} />
                <ThumbButton label="Sounds good" icon="thumb_up_alt_outlined" primary stacked={fontScale > 1.3} onPress={() => act('up')} />
              </View>
            </>
          )}
          {note !== null && (
            <Text style={[styles.limit, { color: t.error, textAlign: 'center' }]} numberOfLines={2} maxFontSizeMultiplier={1.4}>
              {note}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const NO_FAMILY = new MutableStateFlow<unknown>(null);
const NO_FRIENDS = new MutableStateFlow<readonly FriendGroup[]>([]);

/** iPhones without a Home button (every one 800 points tall or more) keep about 34 points at the bottom for the home
 * indicator; nothing else on iPhone. Android's navigation bar is already kept clear by App (navBarInset). */
const HOME_INDICATOR = Platform.OS === 'ios' && Dimensions.get('screen').height >= 800 ? 34 : 0;
/** Room under the buttons: the home indicator's, or a small margin. */
const BOTTOM_ROOM = Math.max(HOME_INDICATOR, space.md);

/** The family's Sounds good, with the full recipe (a family box card only carries the titles list). */
async function soundsGood(family: FamilyService, card: CourtCard, familyBox: FamilyBox | null): Promise<void> {
  const s = card.source;
  const full = s.kind === 'own' ? card.recipe : s.kind === 'group' ? s.shared.recipe : familyBox === null ? null : await familyBox.open(s.item);
  if (full === null) throw new Error('no family box');
  const w = await family.wish(full);
  if (w === null) throw new Error('not sent');
}

/** The card: the photo (or its placeholder) takes the height the text under it leaves, so it always fits. */
function RateCard({ card, onOpen, large }: { card: CourtCard; onOpen: () => void; large: boolean }) {
  const t = useTheme();
  const r = card.recipe;
  const facts = FoodCourtCards.facts(r);
  const ingredients = FoodCourtCards.ingredientLine(r);
  return (
    <Pressable
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${r.title}, from ${card.from}${card.by !== null ? `, added by ${card.by}` : ''}. ${facts.join(', ')}${ingredients !== null ? `. ${ingredients}` : ''}`}
      accessibilityHint="Opens the recipe."
      style={[styles.card, { backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant }]}
    >
      <View style={styles.photo}>
        <CardPhoto recipe={r} />
        <View style={[styles.seeRecipe, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.primary, fontWeight: '700', fontSize: 13 }} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            See recipe
          </Text>
          <Icon name="chevron_right_rounded" size={16} color={t.primary} />
        </View>
      </View>
      <View style={styles.cardText}>
        <Text style={{ color: t.onSurface, fontSize: shortScreen ? 20 : 22, fontWeight: '800' }} numberOfLines={2} maxFontSizeMultiplier={1.5}>
          {r.title}
        </Text>
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }} numberOfLines={1} maxFontSizeMultiplier={1.5}>
          {card.from}
          {card.by !== null ? ` · added by ${card.by}` : ''}
        </Text>
        {facts.length > 0 && (
          <Text style={{ color: t.onSurface, fontSize: 14, fontWeight: '600' }} numberOfLines={1} maxFontSizeMultiplier={1.5}>
            {facts.join('  ·  ')}
          </Text>
        )}
        {/* Large text: the ingredient line goes, so the title, the facts and the photo keep their room. */}
        {ingredients !== null && !large && (
          <Text style={{ color: t.onSurfaceVariant, fontSize: 14 }} numberOfLines={1} maxFontSizeMultiplier={1.5}>
            {ingredients}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** The recipe's photo, filling its panel (cropped to it), or a tinted panel of the same size when it has none. */
function CardPhoto({ recipe }: { recipe: Recipe }) {
  const t = useTheme();
  // Rate's card fills most of the screen: the medium thumbnail (768 px), not the small one, which would look blurry.
  const medium = useRecipePhoto(recipe, photoSizeForUse('rate'));
  // As the recipe page (2026-12-02): the list's small thumbnail, if it is already on this phone, at once; the medium one
  // fades in over it.
  const small = useSmallerPhoto(recipe, photoSizeForUse('rate'));
  const src = medium ?? small;
  // expo-image (photoImage.tsx): the card on screen loads first, and a card seen before comes back from memory.
  if (src !== null)
    return (
      <PhotoImage
        source={src}
        placeholder={small}
        fit="cover"
        resizeMethod="resize"
        style={StyleSheet.absoluteFill}
        recyclingKey={recipe.id}
        priority="high"
        placeholderColor={t.primaryContainer}
        accessibilityIgnoresInvertColors
      />
    );
  return (
    <View style={[StyleSheet.absoluteFill, styles.placeholder, { backgroundColor: t.primaryContainer }]}>
      <Icon name="soup_kitchen_rounded" size={56} color={t.onPrimaryContainer} />
      <Text style={{ color: t.onPrimaryContainer, fontSize: 13, fontWeight: '600' }} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        No photo yet
      </Text>
    </View>
  );
}

/** "3 of 15" and a thin bar. */
function Progress({ at, of }: { at: number; of: number }) {
  const t = useTheme();
  const n = Math.min(Math.max(at, 1), Math.max(of, 1));
  return (
    <View style={[styles.limit, styles.progress]} accessible accessibilityLabel={`Recipe ${n} of ${of}`}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '600' }} maxFontSizeMultiplier={1.3}>
        {n} of {of}
      </Text>
      <View style={[styles.track, { backgroundColor: t.surfaceContainerHigh }]}>
        <View style={[styles.bar, { backgroundColor: t.primary, width: `${(n / Math.max(of, 1)) * 100}%` }]} />
      </View>
    </View>
  );
}

/** A big thumb button, always the same height. stacked (large text): the icon over the label, so the label keeps the
 * button's whole width. */
function ThumbButton({ label, icon, primary, stacked, onPress }: { label: string; icon: IconName; primary?: boolean; stacked: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.thumb, stacked && styles.thumbStacked, { backgroundColor: primary ? t.primary : 'transparent', borderColor: t.primary, opacity: pressed ? 0.8 : 1 }]}
    >
      <Icon name={icon} size={stacked ? 26 : shortScreen ? 30 : 34} color={primary ? t.onPrimary : t.primary} />
      <Text style={{ color: primary ? t.onPrimary : t.primary, fontWeight: '700', fontSize: 16, flexShrink: 1 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={1.25}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The card, the progress and the buttons share one width: the screen's, up to 420. */
const MAX_WIDTH = 420;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { flex: 1, paddingHorizontal: space.lg, paddingTop: space.sm, gap: shortScreen ? space.sm : space.md, alignItems: 'center' },
  limit: { width: '100%', maxWidth: MAX_WIDTH },
  explainer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, maxWidth: '100%' },
  card: { flex: 1, minHeight: 0, width: '100%', maxWidth: MAX_WIDTH, borderRadius: radius.lg, borderWidth: 1, overflow: 'hidden' },
  photo: { flex: 1, minHeight: 0, overflow: 'hidden' },
  placeholder: { alignItems: 'center', justifyContent: 'center', gap: space.xs },
  seeRecipe: { position: 'absolute', right: space.sm, bottom: space.sm, flexDirection: 'row', alignItems: 'center', borderRadius: radius.pill, paddingLeft: space.md, paddingRight: space.xs, paddingVertical: 4, opacity: 0.94 },
  cardText: { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.md, gap: 4 },
  progress: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  track: { flex: 1, height: 6, borderRadius: radius.pill, overflow: 'hidden' },
  bar: { height: 6, borderRadius: radius.pill },
  buttons: { flexDirection: 'row', gap: space.lg, justifyContent: 'center', width: '100%', maxWidth: MAX_WIDTH },
  thumb: { flex: 1, height: shortScreen ? 60 : 72, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, borderWidth: 2, borderRadius: radius.lg, paddingHorizontal: space.md },
  thumbStacked: { flexDirection: 'column', gap: 0, paddingHorizontal: space.sm },
  more: { gap: space.md, alignItems: 'center', maxWidth: MAX_WIDTH, paddingVertical: space.xl },
  moreButton: { borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: 14 },
});
