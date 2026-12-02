// A recipe waiting for the family owner's approval, opened from its faded tile at the top of the family box (Todd,
// 2026-12-02: "ideally it should come up in the top left of the family box (in my view) and be lighter colored, I click
// into it and hit accept or reject"). The recipe as sent, read only, with Accept and Reject along the bottom for the
// owner; a change to a family recipe also shows the current version and what changed. A member opening their own sees
// it is waiting, with nothing to decide. Accept / Reject is decideFamilyBoxPending for this one id (FamilyBox.decideOne);
// the box then shows it as a normal tile (accepted) or not at all (rejected). The bulk list stays in the + menu.
import { displayFull, IngredientFormatter, PendingTiles, type DataContainer, type FamilyBox, type PendingTile, type Recipe } from '@coquina/core';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Dimensions, Image, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AboveNavBar, BackBar, RecipeTile } from '../components';
import { useStateFlow } from '../hooks';
import { Icon } from '../icons';
import { radius, space, useTheme } from '../theme';
import { Text } from '../typography';

type Loaded = { recipe: Recipe | null; photo: string | null } | { error: string };

export function PendingRecipeSheet({ tile, familyBox, owner, data, onClose }: { tile: PendingTile | null; familyBox: FamilyBox | null; owner: boolean; data: DataContainer; onClose: () => void }) {
  return (
    <Modal visible={tile !== null && familyBox !== null} animationType="slide" onRequestClose={onClose}>
      {tile !== null && familyBox !== null && (
        <AboveNavBar>
          <PendingRecipeScreen key={tile.key} tile={tile} familyBox={familyBox} owner={owner} data={data} onClose={onClose} />
        </AboveNavBar>
      )}
    </Modal>
  );
}

function PendingRecipeScreen({ tile, familyBox, owner, data, onClose }: { tile: PendingTile; familyBox: FamilyBox; owner: boolean; data: DataContainer; onClose: () => void }) {
  const t = useTheme();
  const units = useStateFlow(data.settings.unitSystem);
  const p = tile.pending;
  const isEdit = p.edit === true;
  const [proposed, setProposed] = useState<Loaded | null>(null);
  const [current, setCurrent] = useState<Recipe | null>(null);
  const [side, setSide] = useState<'proposed' | 'current'>('proposed');
  const [busy, setBusy] = useState(false);
  const currentItem = tile.current;

  useEffect(() => {
    let live = true;
    familyBox.openPending(p, true).then(
      (got) => live && setProposed(got === null ? { recipe: null, photo: null } : { recipe: got.recipe, photo: got.photoBase64 }),
      (e: unknown) => live && setProposed({ error: e instanceof Error ? e.message : "That didn't work. Try again." }),
    );
    // A change: the version the family box has now, to compare.
    if (currentItem !== null) {
      familyBox.open(currentItem).then(
        (r) => live && setCurrent(r),
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [familyBox, p, currentItem]);

  const decide = (approve: boolean): void => {
    if (busy) return;
    setBusy(true);
    familyBox.decideOne(p.id, approve).then(
      (r) => {
        setBusy(false);
        if (r.duplicates.length > 0) Alert.alert('Already in the family box', 'Someone else added this recipe first, so it was not added again.');
        onClose();
      },
      (e: unknown) => {
        setBusy(false);
        Alert.alert("Couldn't do that", e instanceof Error ? e.message : "That didn't work. Try again.");
      },
    );
  };
  const reject = (): void =>
    Alert.alert(
      isEdit ? 'Reject this change?' : 'Reject this recipe?',
      isEdit ? `The family box keeps its current version of ${p.title}.` : `${p.title} won't go into the family box. It stays in ${p.submittedByName}'s own box.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Reject', style: 'destructive', onPress: () => decide(false) },
      ],
    );

  const sent = proposed !== null && 'recipe' in proposed ? proposed.recipe : null;
  const shown = side === 'current' && current !== null ? current : sent;
  const changes = isEdit && sent !== null && current !== null ? PendingTiles.changes(current, sent) : [];
  const banner = owner
    ? isEdit
      ? `${p.submittedByName} changed this recipe. Accept to put the change in the family box.`
      : `${p.submittedByName} wants to add this to the family box.${p.move ? ' It leaves their own box once you accept.' : ''}`
    : "Waiting for the family owner's approval. It joins the family box once it's approved.";
  const heroSize = Math.min(Dimensions.get('window').width - space.lg * 2, 280);
  const photoUri = side === 'proposed' && proposed !== null && 'photo' in proposed && proposed.photo !== null ? `data:image/jpeg;base64,${proposed.photo}` : null;

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={owner ? (isEdit ? 'Changes waiting' : 'Waiting for you') : 'Waiting for approval'} onBack={onClose} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={[styles.banner, { backgroundColor: t.primaryContainer }]}>
          <Icon name="schedule_rounded" size={20} color={t.onPrimaryContainer} />
          <Text style={{ color: t.onPrimaryContainer, flex: 1, fontWeight: '600' }}>{banner}</Text>
        </View>
        {isEdit && current !== null && sent !== null && (
          <View style={[styles.toggle, { borderColor: t.outline }]} accessibilityRole="tablist">
            {(['proposed', 'current'] as const).map((s) => (
              <Pressable
                key={s}
                onPress={() => setSide(s)}
                accessibilityRole="tab"
                accessibilityState={{ selected: side === s }}
                style={[styles.segment, side === s && { backgroundColor: t.primary }]}
              >
                <Text style={{ color: side === s ? t.onPrimary : t.onSurface, fontWeight: '700' }}>{s === 'proposed' ? 'Proposed' : 'Current'}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {changes.length > 0 && (
          <View style={[styles.changes, { backgroundColor: t.surfaceContainer }]}>
            <Text style={{ color: t.onSurface, fontWeight: '800' }}>What changed</Text>
            {changes.map((c) => (
              <Text key={c} style={{ color: t.onSurfaceVariant }}>
                • {c}
              </Text>
            ))}
          </View>
        )}
        {proposed === null ? (
          <View style={{ padding: space.xl, alignItems: 'center' }}>
            <ActivityIndicator color={t.primary} />
          </View>
        ) : 'error' in proposed ? (
          <Text style={{ color: t.error }}>{proposed.error}</Text>
        ) : shown === null ? (
          <>
            <Text style={[styles.title, { color: t.onSurface }]}>{p.title}</Text>
            <Text style={{ color: t.onSurfaceVariant }}>
              {owner ? "The whole recipe can't be shown here yet. You can still accept or reject it." : "The whole recipe can't be shown here yet."}
            </Text>
          </>
        ) : (
          <RecipeBody recipe={shown} photoUri={photoUri} tileRecipe={tile.recipe} heroSize={heroSize} byline={side === 'current' ? 'In the family box now' : tile.byline} ingredientText={(i) => displayFull(IngredientFormatter.display(i, 1, units))} />
        )}
      </ScrollView>
      <View style={[styles.bar, { backgroundColor: t.surfaceContainer, borderTopColor: t.outlineVariant }]}>
        {!owner ? (
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', flex: 1 }}>Only the family owner can accept or reject it.</Text>
        ) : busy ? (
          <ActivityIndicator color={t.primary} style={{ flex: 1 }} />
        ) : (
          <>
            <Pressable onPress={reject} accessibilityRole="button" accessibilityLabel={isEdit ? 'Reject this change' : 'Reject this recipe'} style={[styles.action, { borderColor: t.error, borderWidth: 1.5 }]}>
              <Icon name="close_rounded" size={22} color={t.error} />
              <Text style={{ color: t.error, fontWeight: '800', fontSize: 17 }}>Reject</Text>
            </Pressable>
            <Pressable onPress={() => decide(true)} accessibilityRole="button" accessibilityLabel={isEdit ? 'Accept this change' : 'Accept this recipe into the family box'} style={[styles.action, { backgroundColor: t.primary }]}>
              <Icon name="check_rounded" size={22} color={t.onPrimary} />
              <Text style={{ color: t.onPrimary, fontWeight: '800', fontSize: 17 }}>Accept</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

function RecipeBody({ recipe, photoUri, tileRecipe, heroSize, byline, ingredientText }: { recipe: Recipe; photoUri: string | null; tileRecipe: Recipe; heroSize: number; byline: string; ingredientText: (i: Recipe['ingredients'][number]) => string }) {
  const t = useTheme();
  const mins = recipe.totalMinutes ?? (recipe.prepMinutes !== null || recipe.cookMinutes !== null ? (recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0) : null);
  const meta = [mins !== null && mins > 0 ? `${mins} min` : null, recipe.servings !== null && recipe.servings > 0 ? `Serves ${recipe.servings}` : null].filter((x) => x !== null).join(' · ');
  return (
    <>
      <View style={{ alignItems: 'center' }}>
        {photoUri !== null ? (
          <Image source={{ uri: photoUri }} style={{ width: heroSize, height: heroSize, borderRadius: 14 }} accessibilityIgnoresInvertColors />
        ) : (
          // A change keeps the family box photo (the tile's); a new recipe without one gets its letter tile.
          <RecipeTile recipe={{ ...tileRecipe, title: recipe.title }} size={heroSize} />
        )}
      </View>
      <Text style={[styles.title, { color: t.onSurface }]}>{recipe.title}</Text>
      <Text style={{ color: t.primary, fontWeight: '700' }}>{byline}</Text>
      {meta !== '' && <Text style={{ color: t.onSurfaceVariant }}>{meta}</Text>}
      {recipe.description.trim() !== '' && <Text style={{ color: t.onSurface, fontSize: 16 }}>{recipe.description.trim()}</Text>}
      {recipe.ingredients.length > 0 && (
        <>
          <Text style={[styles.h2, { color: t.onSurface }]}>Ingredients</Text>
          {recipe.ingredients.map((ing, i) => (
            <Text key={i} style={{ color: t.onSurface, fontSize: 16 }}>
              • {ingredientText(ing)}
            </Text>
          ))}
        </>
      )}
      {recipe.steps.length > 0 && (
        <>
          <Text style={[styles.h2, { color: t.onSurface }]}>Steps</Text>
          {recipe.steps.map((x, i) => (
            <Text key={i} style={{ color: t.onSurface, fontSize: 16 }}>
              {i + 1}. {x.text}
            </Text>
          ))}
        </>
      )}
      {recipe.tags.length > 0 && <Text style={{ color: t.onSurfaceVariant, marginTop: space.sm }}>Tags: {recipe.tags.join(', ')}</Text>}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md },
  toggle: { flexDirection: 'row', borderWidth: 1, borderRadius: radius.pill, padding: 2 },
  segment: { flex: 1, minHeight: 40, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  changes: { padding: space.md, borderRadius: radius.md, gap: 4 },
  title: { fontSize: 26, fontWeight: '800', lineHeight: 31 },
  h2: { fontSize: 18, fontWeight: '800', marginTop: space.sm },
  bar: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, borderTopWidth: 1, alignItems: 'center' },
  action: { flex: 1, minHeight: 52, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
});
