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
// set and the recipe isn't changed.
// Todd (2026-12-02): "on rate - those aren't doing 'sounds good' to add to suggestions for the week, they are just
// adding to 'sounds good' in general." Right: a thumbs up never puts anything on a day. It is a general "I'd be
// interested" list (the vote, and in a family the family's Sounds good, which waits until someone puts it on a day).
// Plan my meals can draw on it ("Include Sounds good recipes", core plan/soundsGood.ts). The words below say so. Summaries use only what the phone already has (no AI call). Opened from Rate,
// beside the sort on the Recipes tab.
import {
  FoodCourtCards,
  FoodCourtRound,
  type CourtCard,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyService,
  type FoodCourt,
  MutableStateFlow,
  type Verdict,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { BackBar, Empty, RecipeTile } from '../components';
import { useStateFlow } from '../hooks';
import { Icon, type IconName } from '../icons';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';

// Todd (2026-12-01): "just call it 'Rate'" (it was first shown as Food "Court").
export const FOOD_COURT_NAME = 'Rate';

export function FoodCourtScreen({
  court,
  cards,
  boxName,
  familyBox,
  family,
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
  /** How many were rated in this round (Rate a few more starts the next one). */
  const [done, setDone] = useState(0);
  // days is a dependency on purpose: the deck reads the verdicts from the court.
  const deck = useMemo(() => court.deck(cards), [court, cards, days]);
  const card = deck[0] ?? null;
  const roundOver = FoodCourtRound.over(done, deck.length);
  const [note, setNote] = useState<string | null>(null);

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
    if (move === 'up' && family !== null && inFamily) void soundsGood(family, card, familyBox).catch(() => setNote("Your answer counted, but Sounds good didn't reach your family. Try it from the recipe page."));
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
        <ScrollView contentContainerStyle={styles.body}>
          {/* Todd (2026-12-01): "say something about picking which recipes sound good to make; I'm envisioning it as a
              bulk sounds good type thing", then "put something that says you're only saying if you'd be interested for
              you, not doing anything to the recipe". A thumbs up is the family's Sounds good (it shows on the Plan tab);
              a thumbs down stays private. Todd (2026-12-02): it is Sounds good in general, not this week's plan, and
              Plan my meals can include them. */}
          <View style={{ gap: 4, maxWidth: 420 }}>
            <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '800', textAlign: 'center' }} accessibilityRole="header">
              Pick the recipes that sound good to make
            </Text>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>
              Thumbs up adds a recipe to your Sounds good list: ones you’d be interested in making sometime. It doesn’t plan it for this week, and it doesn’t change or rate the recipe.
            </Text>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', fontSize: 13 }}>
              {inFamily
                ? 'Your family sees your Sounds good on the Plan tab. Thumbs down stays private. Plan my meals can include Sounds good recipes when you plan a week or month.'
                : 'Nobody else sees your answers. Plan my meals can include Sounds good recipes when you plan a week or month.'}
            </Text>
          </View>
          {card === null ? (
            <Empty
              title={cards.length === 0 ? `Nothing in ${boxName} yet` : done > 0 ? 'That’s the lot for now' : 'All caught up'}
              body={`Every recipe in ${boxName} has a star rating, or you've answered on it lately. New ones show up here as they're added.`}
            />
          ) : roundOver ? (
            <View style={styles.more}>
              <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '800', textAlign: 'center' }}>Nice, that’s a round</Text>
              <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>You’ve answered {done}. There are more waiting if you’d like.</Text>
              <Pressable onPress={() => setDone(0)} accessibilityRole="button" accessibilityLabel="Rate a few more" style={[styles.moreButton, { backgroundColor: t.primary }]}>
                <Text style={{ color: t.onPrimary, fontWeight: '700', fontSize: 16 }}>Rate a few more</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <RateCard key={card.key} card={card} onOpen={() => open(card)} />
              <View style={styles.buttons}>
                <ThumbButton label="Not for me" icon="thumb_down_alt_outlined" onPress={() => act('down')} />
                <ThumbButton label="Sounds good" icon="thumb_up_alt_outlined" primary onPress={() => act('up')} />
              </View>
            </>
          )}
          {note !== null && <Text style={{ color: t.error, textAlign: 'center' }}>{note}</Text>}
        </ScrollView>
      )}
    </View>
  );
}

const NO_FAMILY = new MutableStateFlow<unknown>(null);

/** The family's Sounds good, with the full recipe (a family box card only carries the titles list). */
async function soundsGood(family: FamilyService, card: CourtCard, familyBox: FamilyBox | null): Promise<void> {
  const s = card.source;
  const full = s.kind === 'own' ? card.recipe : s.kind === 'group' ? s.shared.recipe : familyBox === null ? null : await familyBox.open(s.item);
  if (full === null) throw new Error('no family box');
  const w = await family.wish(full);
  if (w === null) throw new Error('not sent');
}

function RateCard({ card, onOpen }: { card: CourtCard; onOpen: () => void }) {
  const t = useTheme();
  const { width: screenW } = useWindowDimensions();
  const r = card.recipe;
  const facts = FoodCourtCards.facts(r);
  const ingredients = FoodCourtCards.ingredientLine(r);
  const width = Math.min(screenW - space.lg * 2, 420);
  return (
    <View style={[styles.card, { width, backgroundColor: t.surfaceContainerLow, borderColor: t.outlineVariant }]}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${r.title}, from ${card.from}${card.by !== null ? `, added by ${card.by}` : ''}. ${facts.join(', ')}${ingredients !== null ? `. ${ingredients}` : ''}`}
        accessibilityHint="Opens the recipe."
      >
        <RecipeTile recipe={r} size={width - 2} />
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
    </View>
  );
}


function ThumbButton({ label, icon, primary, onPress }: { label: string; icon: IconName; primary?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.thumb, { backgroundColor: primary ? t.primary : 'transparent', borderColor: t.primary, opacity: pressed ? 0.8 : 1 }]}
    >
      <Icon name={icon} size={40} color={primary ? t.onPrimary : t.primary} />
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
  buttons: { flexDirection: 'row', gap: space.lg, justifyContent: 'center', alignSelf: 'stretch' },
  thumb: { flex: 1, maxWidth: 200, minHeight: 96, alignItems: 'center', justifyContent: 'center', gap: space.xs, borderWidth: 2, borderRadius: radius.lg, paddingVertical: space.md },
  more: { gap: space.md, alignItems: 'center', maxWidth: 420, paddingVertical: space.xl },
  moreButton: { borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: 14 },
});
