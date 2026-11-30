// One recipe (Flutter features/detail): photo, times, servings with scaling, ingredients in the chosen units, steps,
// favourite and stars, Add to grocery list, and Delete.
import { displayFull, effectiveTotalMinutes, FunctionsAiGateway, IngredientFormatter, MakeTime, ProteinGuess, SamplePhotos, type DataContainer, type Recipe, type RecipeAi, type Safety, AdaptLogic, AdvancedFeatures } from '@coquina/core';
import { ReportAnswerButton } from '../safetyUi';
import { useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, Share, StyleSheet, Switch, View } from 'react-native';
import { Icon, type IconName } from '../icons';
import { display, Text } from '../typography';
import { BackBar, Button, useRecipePhoto } from '../components';
import { Checkbox, EaseRow, easeWord, PickMenu, ratingWord, StarRating } from '../faces';
import { FeedbackButton } from '../feedback';
import { AddToDay } from './AddToDay';
import { CookScreen } from './CookScreen';
import { useObserved, useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

/** Flutter detail_screen.dart simplifiedStepsLine: "6 steps, down from 11" only when the count really went down. */
export function simplifiedStepsLine(simplified: number, original: number): string {
  const head = simplified >= 1 && simplified < original ? `${simplified} ${simplified === 1 ? 'step' : 'steps'}, down from ${original}` : 'Clearer steps';
  return `${head} · Original is one tap away`;
}
/** A simplification an older version saved with as many steps as the original is redone once. */
const NO_PHOTO = { photo: null, photoRef: null };
const isStaleSimplification = (simplified: number, original: number): boolean => original >= 4 && simplified >= original;
/** Todd's change (1.0.26): up to two bolder "Go further" passes per visit. */
const MAX_FURTHER_PASSES = 2;

export function RecipeScreen({
  data,
  id,
  onBack,
  onEdit,
  ai,
  advanced,
  extra,
  safety = null,
  onAdapt = null,
}: {
  data: DataContainer;
  id: string;
  onBack: () => void;
  onEdit: () => void;
  /** Simplify: the server when it can, the kitchen rules otherwise. */
  ai: RecipeAi;
  /** The Simplify card shows only while Advanced features are on (Todd's change, 1.0.16). */
  advanced: boolean;
  /** More actions under the recipe (Share with a group). */
  extra?: (r: Recipe) => React.ReactNode;
  /** "Report this answer" under the simplified steps (App Store 5.1.2). */
  safety?: Safety | null;
  /** "Adapt to my preferences" (Todd's change 1.0.21), beside Simplify; null = not offered. */
  onAdapt?: (() => void) | null;
}) {
  const t = useTheme();
  const recipe = useObserved<Recipe | null>((cb) => data.recipes.observeOne(id, cb), () => data.recipes.get(id), [data, id]);
  const units = useStateFlow(data.settings.unitSystem);
  const adaptOff = AdvancedFeatures.parse(useStateFlow(data.settings.advancedOff)).has('adapt');
  const [servings, setServings] = useState<number | null>(null);
  const heroSrc = useRecipePhoto(recipe ?? NO_PHOTO);
  const [simplified, setSimplified] = useState(false);
  const [simplifying, setSimplifying] = useState(false);
  const [furtherPasses, setFurtherPasses] = useState(0);
  const [furtherDone, setFurtherDone] = useState(false);
  const [redidStale, setRedidStale] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [cooking, setCooking] = useState(false);
  const [addingToDay, setAddingToDay] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [proteinMenu, setProteinMenu] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  if (recipe === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Recipe" onBack={onBack} />
        <Text style={{ padding: space.lg, color: t.onSurfaceVariant }}>This recipe is no longer in your box.</Text>
      </View>
    );
  }

  const base = recipe.servings;
  const shownServings = servings ?? base;
  const factor = base !== null && shownServings !== null && base > 0 ? shownServings / base : 1;
  const steps = simplified && recipe.simplifiedSteps !== null ? recipe.simplifiedSteps : recipe.steps;
  const canGoFurther = simplified && !simplifying && !furtherDone && furtherPasses < MAX_FURTHER_PASSES && (recipe.simplifiedSteps?.length ?? 0) > 0;

  const setSimplify = (on: boolean): void => {
    setSimplified(on);
    if (!on || simplifying) return;
    const saved = recipe.simplifiedSteps;
    if (saved !== null) {
      if (redidStale || !isStaleSimplification(saved.length, recipe.steps.length)) return;
      setRedidStale(true);
    }
    setSimplifying(true);
    void ai
      .simplify(recipe)
      .then((st) => {
        data.recipes.setSimplified(id, st);
      })
      .catch(() => {
        if (saved === null) {
          setSimplified(false);
          setNote("Couldn't simplify this recipe");
        }
      })
      .finally(() => setSimplifying(false));
  };

  const goFurther = (): void => {
    const current = recipe.simplifiedSteps;
    if (!canGoFurther || current === null || current.length === 0) return;
    setSimplifying(true);
    const asSimpleAsItGets = (): void => {
      setFurtherDone(true);
      setNote("That's as simple as it gets");
    };
    void ai
      .simplifyFurther(recipe, current, furtherPasses + 2)
      .then((st) => {
        if (st === null) return asSimpleAsItGets();
        data.recipes.setSimplified(id, st);
        setFurtherPasses(furtherPasses + 1);
      })
      .catch(asSimpleAsItGets)
      .finally(() => setSimplifying(false));
  };
  const src = heroSrc;
  const credit = SamplePhotos.creditFor(recipe.photo);

  if (cooking) {
    return (
      <CookScreen
        data={data}
        recipe={recipe}
        factor={factor}
        onDone={(made) => {
          setCooking(false);
          if (made) setNote('Logged. Enjoy!');
        }}
      />
    );
  }

  const addToList = (): void => {
    const added = data.grocery.addRecipeOnce(recipe, factor, `recipe:${recipe.id}`);
    setNote(added ? 'Added to your grocery list.' : 'Already on your grocery list.');
  };

  const remove = (): void =>
    Alert.alert('Delete this recipe?', recipe.title, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          data.recipes.delete(recipe.id);
          onBack();
        },
      },
    ]);

  const share = (): void => void Share.share({ title: recipe.title, message: shareTextOf(recipe) });
  const toggleFavorite = (): void => {
    data.recipes.toggleFavorite(recipe.id);
  };
  const favoriteLabel = recipe.favorite ? 'Remove from favorites' : 'Add to favorites';
  const heart: IconName = recipe.favorite ? 'favorite_rounded' : 'favorite_border_rounded';
  const stats: Array<[string, number]> = [];
  for (const [label, m] of [['Prep', recipe.prepMinutes], ['Cook', recipe.cookMinutes], ['Total', effectiveTotalMinutes(recipe)]] as Array<[string, number | null]>) {
    if (m !== null && m > 0) stats.push([label, m]);
  }

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      {src === null && (
        <BackBar
          title={recipe.title}
          onBack={onBack}
          right={
            <View style={{ flexDirection: 'row' }}>
              <Pressable onPress={share} accessibilityRole="button" accessibilityLabel="Share recipe" hitSlop={8} style={{ paddingHorizontal: space.sm }}>
                <Icon name="ios_share_rounded" size={26} color={t.onSurface} />
              </Pressable>
              <Pressable onPress={toggleFavorite} accessibilityRole="button" accessibilityLabel={favoriteLabel} hitSlop={8} style={{ paddingHorizontal: space.sm }}>
                <Icon name={heart} size={26} color={t.primary} />
              </Pressable>
            </View>
          }
        />
      )}
      <ScrollView
        contentContainerStyle={{ paddingBottom: 120 }}
        scrollEventThrottle={32}
        // Flutter's _CollapsingHeader: past the photo, a compact bar (back, title, share, favourite, Feedback) takes over.
        onScroll={(e) => {
          const past = src !== null && e.nativeEvent.contentOffset.y > e.nativeEvent.layoutMeasurement.width / 1.5 - 80;
          if (past !== collapsed) setCollapsed(past);
        }}
      >
        {src !== null && (
          // Flutter's _Hero: the photo edge to edge under the status bar, with white round buttons along its foot.
          <View>
            <Image source={src} style={styles.hero} accessibilityIgnoresInvertColors />
            <View style={styles.heroButtons}>
              <HeroButton icon="arrow_back_rounded" label="Back" onPress={onBack} color={t.onSurface} />
              <View style={{ flex: 1 }} />
              <HeroButton icon="ios_share_rounded" label="Share recipe" onPress={share} color={t.onSurface} />
              <HeroButton icon={heart} label={favoriteLabel} onPress={toggleFavorite} color={recipe.favorite ? t.primary : t.onSurface} />
              <FeedbackButton screen="Recipe" color={t.onSurface} pill="#FFFFFF" />
            </View>
          </View>
        )}
        <View style={styles.body}>
          {AdaptLogic.hasBanner(recipe.notes) && (
            <View style={{ borderRadius: radius.md, padding: space.md, backgroundColor: t.tertiaryContainer }}>
              <Text style={{ color: t.onSurface }}>
                <Text style={{ fontWeight: '700' }}>{AdaptLogic.bannerBold} </Text>
                {AdaptLogic.bannerRest}
              </Text>
            </View>
          )}
          <Text style={[styles.h1, { color: t.onSurface }]}>{recipe.title}</Text>
          {recipe.sourceName !== null && recipe.sourceName.trim() !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>From {recipe.sourceName}</Text>}
          {credit !== null && <Text style={[styles.credit, { color: t.onSurfaceVariant }]}>{SamplePhotos.creditLine(credit)}</Text>}
          {recipe.description !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{recipe.description}</Text>}

          <View style={styles.metaRow}>
            <StarRating rating={recipe.rating} size={30} onRate={(n) => data.recipes.setRating(recipe.id, n)} />
            <Text style={{ color: t.onSurfaceVariant, fontSize: 15, flexShrink: 1, marginLeft: space.sm }} numberOfLines={1}>
              {recipe.rating !== null ? `You: ${ratingWord(recipe.rating)}` : 'Liked it? Tap to rate'}
            </Text>
            {recipe.rating !== null && <ClearButton label="Clear your star rating" onPress={() => data.recipes.setRating(recipe.id, null)} />}
          </View>
          <View style={styles.metaRow}>
            <EaseRow ease={recipe.easeRating} size={28} onPick={(e) => data.recipes.setEase(recipe.id, e)} />
            <Text style={{ color: t.onSurfaceVariant, fontSize: 15, flexShrink: 1, marginLeft: space.sm }} numberOfLines={1}>
              {recipe.easeRating !== null ? `${easeWord(recipe.easeRating)} to make` : 'How easy to make?'}
            </Text>
            {recipe.easeRating !== null && <ClearButton label="Clear how easy it is" onPress={() => data.recipes.setEase(recipe.id, null)} />}
          </View>
          <View style={[styles.metaRow, { paddingVertical: space.xs }]}>
            <Icon name="timer_rounded" size={22} color={t.onSurfaceVariant} />
            <Text style={{ color: t.onSurfaceVariant, fontSize: 15, flexShrink: 1, marginLeft: space.sm }}>
              {MakeTime.summary(recipe) ?? 'Your average time to make it shows here once you cook it in Cook mode.'}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 15, marginRight: space.sm }}>Protein</Text>
            <Pressable onPress={() => setProteinMenu(true)} accessibilityRole="button" accessibilityLabel="Change the main protein" style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm }}>
              <Text style={{ color: t.primary, fontWeight: '700', fontSize: 17 }}>{recipe.protein === null ? `${ProteinGuess.of(recipe)} (guessed)` : ProteinGuess.of(recipe)}</Text>
              <Icon name="arrow_drop_down_rounded" size={26} color={t.primary} />
            </Pressable>
          </View>
          <PickMenu
            visible={proteinMenu}
            title="Main protein"
            options={ProteinGuess.names.map((n) => ({ value: n, label: n }))}
            selected={ProteinGuess.of(recipe)}
            onPick={(n) => data.recipes.setProtein(recipe.id, n)}
            onClose={() => setProteinMenu(false)}
          />
          {stats.length > 0 && (
            <View style={styles.statRow}>
              {stats.map(([label, m], i) => (
                <View key={label} style={[styles.stat, i === 0 ? { paddingLeft: 0 } : { borderLeftWidth: 1, borderLeftColor: t.outlineVariant }]}>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>{label}</Text>
                  <Text style={{ color: t.onSurface, fontSize: 19, fontWeight: '700' }}>{minutesText(m)}</Text>
                </View>
              ))}
            </View>
          )}
          {recipe.yieldText !== null && recipe.yieldText.trim() !== '' && <Text style={{ color: t.onSurfaceVariant }}>Makes {recipe.yieldText}</Text>}

          <View style={styles.sectionHead}>
            <Text style={[styles.h2, { color: t.onSurface }]}>INGREDIENTS</Text>
            {base !== null && shownServings !== null && (
              <View style={styles.stepper}>
                <Pressable onPress={() => setServings(Math.max(1, shownServings - 1))} accessibilityRole="button" accessibilityLabel="Fewer servings" style={[styles.round, { borderColor: t.onSurface }]}>
                  <Icon name="remove_rounded" size={24} color={t.onSurface} />
                </Pressable>
                <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }}>Serves {shownServings}</Text>
                <Pressable onPress={() => setServings(shownServings + 1)} accessibilityRole="button" accessibilityLabel="More servings" style={[styles.round, { borderColor: t.onSurface }]}>
                  <Icon name="add_rounded" size={24} color={t.onSurface} />
                </Pressable>
              </View>
            )}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: space.sm }}>
            {base !== null && shownServings !== null && shownServings !== base && (
              <Pressable onPress={() => setServings(null)} accessibilityRole="button" style={{ flex: 1 }}>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  Scaled from {base} · <Text style={{ color: t.primary, fontWeight: '700' }}>Reset</Text>
                </Text>
              </Pressable>
            )}
            <View style={[styles.segmented, { backgroundColor: t.surfaceContainer }]}>
              {(['US', 'METRIC'] as const).map((u) => (
                <Pressable key={u} onPress={() => data.settings.setUnitSystem(u)} accessibilityRole="button" accessibilityState={{ selected: units === u }} style={[styles.segment, units === u && { backgroundColor: t.surface }]}>
                  <Text style={{ color: units === u ? t.onSurface : t.onSurfaceVariant, fontSize: 15 }}>{u === 'US' ? 'US' : 'Metric'}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          {recipe.ingredients.map((ing, i) => {
            const on = ticked.has(i);
            const toggle = (): void => {
              const next = new Set(ticked);
              if (on) next.delete(i);
              else next.add(i);
              setTicked(next);
            };
            return (
              <Pressable key={i} onPress={toggle} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.ingredient}>
                <Checkbox checked={on} />
                <Text style={[styles.line, { color: on ? t.onSurfaceVariant : t.onSurface, flex: 1, textDecorationLine: on ? 'line-through' : 'none' }]}>
                  {displayFull(IngredientFormatter.display(ing, factor, units))}
                </Text>
              </Pressable>
            );
          })}

          <View style={styles.sectionHead}>
            <Text style={[styles.h2, { color: t.onSurface }]}>STEPS</Text>
            {!advanced && recipe.simplifiedSteps !== null && (
              <Pressable onPress={() => setSimplified(!simplified)} accessibilityRole="switch" accessibilityState={{ checked: simplified }}>
                <Text style={{ color: t.primary }}>{simplified ? 'Show original' : 'Show simplified'}</Text>
              </Pressable>
            )}
          </View>
          {advanced && (
            <View style={[styles.simplify, { backgroundColor: simplified ? t.primaryContainer : t.surfaceContainer }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>Simplify and standardize</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  {simplifying
                    ? FunctionsAiGateway.workingMessage
                    : simplified && recipe.simplifiedSteps !== null
                      ? simplifiedStepsLine(recipe.simplifiedSteps.length, recipe.steps.length)
                      : 'Fewest steps, same result'}
                </Text>
              </View>
              {simplifying ? <ActivityIndicator color={t.primary} /> : <Switch value={simplified} onValueChange={setSimplify} accessibilityLabel="Simplify and standardize" />}
            </View>
          )}
          {advanced && simplified && recipe.simplifiedSteps !== null && safety !== null && (
            <ReportAnswerButton safety={safety} signedIn={data.auth.signedInUser.value !== null} kind="simplify" answer={() => (recipe.simplifiedSteps ?? []).map((s) => s.text).join('\n')} />
          )}
          {advanced && onAdapt !== null && !adaptOff && <Button label="Adapt to my preferences" kind="outlined" onPress={onAdapt} />}
          {advanced && canGoFurther && <Button label={`Go further (${MAX_FURTHER_PASSES - furtherPasses} left, 1 use each)`} kind="outlined" onPress={goFurther} />}
          {steps.map((s, i) => (
            <View key={i} style={styles.step}>
              <Text style={[styles.stepNumber, { color: t.primary }]}>{i + 1}</Text>
              <Text style={[styles.line, { color: t.onSurface, flex: 1 }]}>{s.text}</Text>
            </View>
          ))}

          {recipe.notes !== '' && (
            <>
              <Text style={[styles.h2, { color: t.onSurface }]}>Notes</Text>
              <Text style={[styles.line, { color: t.onSurface }]}>{recipe.notes}</Text>
            </>
          )}

          <View style={styles.actions}>
            {addingToDay ? (
              <AddToDay
                data={data}
                recipe={recipe}
                factor={factor}
                onDone={(m) => {
                  setAddingToDay(false);
                  if (m !== null) setNote(m);
                }}
              />
            ) : (
              <Button label="Add to a day" kind="outlined" onPress={() => setAddingToDay(true)} />
            )}
            <Button label="Add to grocery list" kind="outlined" onPress={addToList} />
            <Button label="I made this" kind="outlined" onPress={() => setNote(logCook(data, recipe))} />
            {extra?.(recipe)}
            <Button label="Edit recipe" kind="outlined" onPress={onEdit} />
            {note !== null && <Text style={{ color: t.onSurfaceVariant }}>{note}</Text>}
            <Pressable onPress={remove} accessibilityRole="button" style={{ paddingVertical: space.md }}>
              <Text style={{ color: t.error }}>Delete recipe</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
      {src !== null && collapsed && (
        <View style={styles.compact}>
          <BackBar
            title={recipe.title}
            onBack={onBack}
            right={
              <View style={{ flexDirection: 'row' }}>
                <Pressable onPress={share} accessibilityRole="button" accessibilityLabel="Share recipe" hitSlop={8} style={{ paddingHorizontal: space.sm }}>
                  <Icon name="ios_share_rounded" size={26} color={t.onSurface} />
                </Pressable>
                <Pressable onPress={toggleFavorite} accessibilityRole="button" accessibilityLabel={favoriteLabel} hitSlop={8} style={{ paddingHorizontal: space.sm }}>
                  <Icon name={heart} size={26} color={t.primary} />
                </Pressable>
              </View>
            }
          />
        </View>
      )}
      {steps.length > 0 && (
        // Flutter's FloatingActionButton.extended: "Start cooking" with the ladle, bottom right over the page.
        <Pressable onPress={() => setCooking(true)} accessibilityRole="button" accessibilityLabel="Start cooking" style={({ pressed }) => [styles.cookFab, { backgroundColor: t.primary, opacity: pressed ? 0.9 : 1 }]}>
          <Icon name="soup_kitchen_rounded" size={28} color={t.onPrimary} />
          <Text style={{ color: t.onPrimary, fontSize: 20, fontWeight: '800' }}>Start cooking</Text>
        </Pressable>
      )}
    </View>
  );
}

function HeroButton({ icon, label, onPress, color }: { icon: IconName; label: string; onPress: () => void; color: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.heroButton, { opacity: pressed ? 0.85 : 1 }]}>
      <Icon name={icon} size={28} color={color} />
    </Pressable>
  );
}

/** The small Clear link beside a rating. */
function ClearButton({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ paddingHorizontal: space.md, paddingVertical: space.md }}>
      <Text style={{ color: t.primary, fontWeight: '700', fontSize: 16 }}>Clear</Text>
    </Pressable>
  );
}

const minutesText = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 > 0 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** Flutter shareTextOf (or the title and the link, when the recipe came from one). */
function shareTextOf(r: Recipe): string {
  const url = r.sourceUrl !== null && /^https?:\/\//i.test(r.sourceUrl.trim()) ? r.sourceUrl.trim() : null;
  if (url !== null) return `${r.title}\n${url}`;
  const out: string[] = [r.title];
  if (r.description.trim() !== '') out.push('', r.description);
  if (r.ingredients.length > 0) out.push('', 'Ingredients', ...r.ingredients.map((i) => `- ${i.raw}`));
  if (r.steps.length > 0) out.push('', 'Steps', ...r.steps.map((s, i) => `${i + 1}. ${s.text}`));
  return out.join('\n');
}

function logCook(data: DataContainer, r: Recipe): string {
  data.recipes.logCook({ id: '', recipeId: r.id, cookedAt: data.clock(), rating: null, note: null, photo: null });
  const uses = data.pantry.drawDown(r);
  return uses.length === 0 ? 'Logged. Enjoy!' : `Logged, and ${uses.length} pantry ${uses.length === 1 ? 'item was' : 'items were'} drawn down.`;
}

const styles = StyleSheet.create({
  simplify: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.md, padding: space.md },
  fill: { flex: 1 },
  // height: undefined, or a bundled sample photo keeps its own pixel height and fills the screen.
  hero: { width: '100%', height: undefined, aspectRatio: 3 / 2 },
  heroButtons: { position: 'absolute', left: space.lg, right: space.sm, bottom: space.md, flexDirection: 'row', alignItems: 'center', gap: space.md },
  heroButton: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', elevation: 2 },
  credit: { fontSize: 14 },
  body: { padding: space.lg, gap: space.sm },
  h1: { ...display.recipeTitle, fontSize: display.recipeTitle.fontSize * 1.25, lineHeight: display.recipeTitle.fontSize * 1.32 },
  h2: { ...display.section, marginTop: space.lg },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  statRow: { flexDirection: 'row', marginTop: space.md },
  stat: { paddingHorizontal: space.xl, paddingVertical: 2, gap: 2 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  round: { width: 48, height: 48, borderRadius: 24, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  segmented: { flexDirection: 'row', borderRadius: radius.pill, padding: 3 },
  segment: { paddingHorizontal: space.lg, paddingVertical: 6, borderRadius: radius.pill },
  ingredient: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  compact: { position: 'absolute', top: 0, left: 0, right: 0 },
  cookFab: { position: 'absolute', right: space.lg, bottom: space.lg, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.xl, height: 64, borderRadius: 18, elevation: 6 },
  line: { fontSize: 16, lineHeight: 24 },
  step: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  stepNumber: { fontSize: 18, fontWeight: '700', width: 24 },
  actions: { marginTop: space.xl, gap: space.md },
});
