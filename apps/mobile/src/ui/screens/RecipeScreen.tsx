// One recipe (Flutter features/detail): photo, times, servings with scaling, ingredients in the chosen units, steps,
// favourite and stars, Add to grocery list, and Delete.
import { displayFull, FunctionsAiGateway, IngredientFormatter, SamplePhotos, type DataContainer, type Recipe, type RecipeAi, type Safety, AdaptLogic, AdvancedFeatures } from '@coquina/core';
import { ReportAnswerButton } from '../safetyUi';
import { useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Icon } from '../icons';
import { display, Text } from '../typography';
import { BackBar, Button, useRecipePhoto } from '../components';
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

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar
        title={recipe.title}
        onBack={onBack}
        right={
          <Pressable
            onPress={() => data.recipes.toggleFavorite(recipe.id)}
            accessibilityRole="button"
            accessibilityLabel={recipe.favorite ? 'Remove from favorites' : 'Add to favorites'}
            hitSlop={12}
            style={{ paddingHorizontal: space.md }}
          >
            <Icon name={recipe.favorite ? 'heart' : 'heart-outline'} size={26} color={t.primary} />
          </Pressable>
        }
      />
      <ScrollView contentContainerStyle={{ paddingBottom: space.xl * 2 }}>
        {src !== null && <Image source={src} style={styles.hero} accessibilityIgnoresInvertColors />}
        {credit !== null && <Text style={[styles.credit, { color: t.onSurfaceVariant }]}>{SamplePhotos.creditLine(credit)}</Text>}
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
          {recipe.description !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{recipe.description}</Text>}
          <Text style={{ color: t.onSurfaceVariant }}>
            {[
              recipe.prepMinutes !== null ? `Prep ${recipe.prepMinutes} min` : null,
              recipe.cookMinutes !== null ? `Cook ${recipe.cookMinutes} min` : null,
              recipe.yieldText,
              recipe.sourceName,
            ]
              .filter((x) => x !== null)
              .join(' · ')}
          </Text>

          <View style={styles.stars} accessibilityLabel={`Rating ${recipe.rating ?? 0} of 5`}>
            {[1, 2, 3, 4, 5].map((n) => (
              <Pressable key={n} onPress={() => data.recipes.setRating(recipe.id, recipe.rating === n ? null : n)} accessibilityRole="button" accessibilityLabel={`${n} stars`} hitSlop={6}>
                <Text style={{ fontSize: 26, color: (recipe.rating ?? 0) >= n ? t.tertiary : t.outlineVariant }}>★</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.sectionHead}>
            <Text style={[styles.h2, { color: t.onSurface }]}>INGREDIENTS</Text>
            {base !== null && shownServings !== null && (
              <View style={styles.stepper}>
                <Pressable onPress={() => setServings(Math.max(1, shownServings - 1))} accessibilityLabel="Fewer servings" hitSlop={8}>
                  <Text style={[styles.stepperButton, { color: t.primary }]}>−</Text>
                </Pressable>
                <Text style={{ color: t.onSurface }}>{shownServings} servings</Text>
                <Pressable onPress={() => setServings(shownServings + 1)} accessibilityLabel="More servings" hitSlop={8}>
                  <Text style={[styles.stepperButton, { color: t.primary }]}>+</Text>
                </Pressable>
              </View>
            )}
          </View>
          {recipe.ingredients.map((ing, i) => (
            <Text key={i} style={[styles.line, { color: t.onSurface }]}>
              • {displayFull(IngredientFormatter.display(ing, factor, units))}
            </Text>
          ))}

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
            {steps.length > 0 && <Button label="Start cooking" onPress={() => setCooking(true)} />}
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
    </View>
  );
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
  hero: { width: '100%', height: undefined, aspectRatio: 4 / 3 },
  credit: { fontSize: 12, paddingHorizontal: space.lg, paddingTop: 4 },
  body: { padding: space.lg, gap: space.sm },
  h1: { ...display.recipeTitle },
  h2: { ...display.section, marginTop: space.lg },
  stars: { flexDirection: 'row', gap: 4, marginTop: space.sm },
  sectionHead: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.pill },
  stepperButton: { fontSize: 24, paddingHorizontal: space.sm },
  line: { fontSize: 16, lineHeight: 24 },
  step: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  stepNumber: { fontSize: 18, fontWeight: '700', width: 24 },
  actions: { marginTop: space.xl, gap: space.md },
});
