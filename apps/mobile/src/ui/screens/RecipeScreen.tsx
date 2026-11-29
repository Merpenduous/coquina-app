// One recipe (Flutter features/detail): photo, times, servings with scaling, ingredients in the chosen units, steps,
// favourite and stars, Add to grocery list, and Delete.
import { displayFull, IngredientFormatter, SamplePhotos, type DataContainer, type Recipe } from '@coquina/core';
import { useState } from 'react';
import { Alert, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BackBar, Button, photoSource } from '../components';
import { AddToDay } from './AddToDay';
import { CookScreen } from './CookScreen';
import { useObserved, useStateFlow } from '../hooks';
import { radius, space, useTheme } from '../theme';

export function RecipeScreen({ data, id, onBack, onEdit }: { data: DataContainer; id: string; onBack: () => void; onEdit: () => void }) {
  const t = useTheme();
  const recipe = useObserved<Recipe | null>((cb) => data.recipes.observeOne(id, cb), data.recipes.get(id), [data, id]);
  const units = useStateFlow(data.settings.unitSystem);
  const [servings, setServings] = useState<number | null>(null);
  const [simplified, setSimplified] = useState(false);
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
  const src = photoSource(recipe.photo);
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
            <Text style={{ fontSize: 24, color: t.primary }}>{recipe.favorite ? '♥' : '♡'}</Text>
          </Pressable>
        }
      />
      <ScrollView contentContainerStyle={{ paddingBottom: space.xl * 2 }}>
        {src !== null && <Image source={src} style={styles.hero} accessibilityIgnoresInvertColors />}
        {credit !== null && <Text style={[styles.credit, { color: t.onSurfaceVariant }]}>{SamplePhotos.creditLine(credit)}</Text>}
        <View style={styles.body}>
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
            <Text style={[styles.h2, { color: t.onSurface }]}>Ingredients</Text>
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
            <Text style={[styles.h2, { color: t.onSurface }]}>Steps</Text>
            {recipe.simplifiedSteps !== null && (
              <Pressable onPress={() => setSimplified(!simplified)} accessibilityRole="switch" accessibilityState={{ checked: simplified }}>
                <Text style={{ color: t.primary }}>{simplified ? 'Show original' : 'Show simplified'}</Text>
              </Pressable>
            )}
          </View>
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
  fill: { flex: 1 },
  hero: { width: '100%', aspectRatio: 4 / 3 },
  credit: { fontSize: 12, paddingHorizontal: space.lg, paddingTop: 4 },
  body: { padding: space.lg, gap: space.sm },
  h1: { fontSize: 26, fontWeight: '700' },
  h2: { fontSize: 20, fontWeight: '700', marginTop: space.lg },
  stars: { flexDirection: 'row', gap: 4, marginTop: space.sm },
  sectionHead: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.pill },
  stepperButton: { fontSize: 24, paddingHorizontal: space.sm },
  line: { fontSize: 16, lineHeight: 24 },
  step: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  stepNumber: { fontSize: 18, fontWeight: '700', width: 24 },
  actions: { marginTop: space.xl, gap: space.md },
});
