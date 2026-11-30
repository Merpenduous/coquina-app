// Print a cookbook (Flutter features/export/cookbook_flow.dart, Todd's change 1.0.37): a sheet (title, which recipes,
// photos or not), then "Making your cookbook" while the phone's print engine makes the PDF (expo-print) from core's
// Cookbook.html, then the share sheet: print it, save it to Files / Drive, or send it. Photos are only the phone's own
// files, shrunk to 1000 px wide JPEGs; a photo that can't be read is left out.
import { Cookbook, cookbookOptions, MY_BOX, RecipePhotos, type CookbookPick, type DataContainer, type Recipe } from '@coquina/core';
import { Directory, File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { printToFileAsync } from 'expo-print';
import { shareAsync } from 'expo-sharing';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { phonePaths } from '../../data/phonePaths';
import { Button } from '../components';
import { radius, space, useTheme } from '../theme';

export const COOKBOOK_LABEL = 'Print a cookbook';
export const COOKBOOK_BODY = 'A PDF of your recipes, one to a page with photos, to print or share.';

type Stage = { readonly kind: 'Options' } | { readonly kind: 'Making' } | { readonly kind: 'Done'; readonly path: string } | { readonly kind: 'Failed' };

/** The phone's own photo, shrunk, as a data: URI; null when there is none or it can't be read. */
async function photoUri(r: Recipe): Promise<string | null> {
  const path = RecipePhotos.isLocal(r.photo) ? RecipePhotos.fileOf(r.photo) : null;
  if (path === null) return null;
  try {
    const f = new File(path.startsWith('file:') ? path : `file://${path}`);
    if (!f.exists || f.size < 1 || f.size > Cookbook.maxPhotoBytes) return null;
    const probe = await ImageManipulator.manipulate(f.uri).renderAsync();
    const ctx = ImageManipulator.manipulate(f.uri);
    if (probe.width > Cookbook.photoWidth) ctx.resize({ width: Cookbook.photoWidth });
    const saved = await (await ctx.renderAsync()).saveAsync({ compress: 0.8, format: SaveFormat.JPEG, base64: true });
    try {
      new File(saved.uri).delete();
    } catch {
      // a cache file
    }
    return saved.base64 === undefined ? null : `data:image/jpeg;base64,${saved.base64}`;
  } catch {
    return null;
  }
}

export function CookbookDialog({ data, onClose }: { data: DataContainer; onClose: () => void }) {
  const t = useTheme();
  const box = useMemo(() => data.recipes.all().filter((r) => r.boxId === MY_BOX), [data]);
  const tags = useMemo(() => Cookbook.tagsIn(box), [box]);
  const [title, setTitle] = useState(Cookbook.defaultTitle);
  const [pick, setPick] = useState<CookbookPick>('ALL');
  const [tag, setTag] = useState<string | null>(tags[0] ?? null);
  const [photos, setPhotos] = useState(true);
  const [stage, setStage] = useState<Stage>({ kind: 'Options' });
  const options = cookbookOptions(title, { pick, tag, photos });
  const chosen = Cookbook.pick(box, options);
  const count = chosen.length;

  const make = async (): Promise<void> => {
    setStage({ kind: 'Making' });
    try {
      const shots = new Map<string, string | null>();
      if (photos) for (const r of chosen) shots.set(r.id, await photoUri(r));
      const html = Cookbook.html(chosen, options, new Date(), (r) => shots.get(r.id) ?? null);
      const made = await printToFileAsync({ html, width: 612, height: 792 });
      const dir = new Directory(`file://${phonePaths().cacheDir}/${Cookbook.folder}`);
      try {
        if (dir.exists) dir.delete();
      } catch {
        // a file still open in a share target: written beside
      }
      dir.create({ intermediates: true, idempotent: true });
      const out = new File(dir, Cookbook.fileName(title));
      if (out.exists) out.delete();
      new File(made.uri).move(out);
      setStage({ kind: 'Done', path: out.uri });
    } catch {
      setStage({ kind: 'Failed' });
    }
  };

  const share = async (uri: string): Promise<void> => {
    try {
      await shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: title, UTI: 'com.adobe.pdf' });
    } catch {
      // closed or nothing to share with
    }
  };

  const choice = (p: CookbookPick, label: string) => (
    <Pressable key={p} onPress={() => setPick(p)} accessibilityRole="radio" accessibilityState={{ selected: pick === p }} style={styles.radioRow}>
      <View style={[styles.radio, { borderColor: t.primary }]}>{pick === p && <View style={[styles.dot, { backgroundColor: t.primary }]} />}</View>
      <Text style={{ color: t.onSurface, fontSize: 16 }}>{label}</Text>
    </Pressable>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={stage.kind === 'Making' ? () => {} : onClose}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          {stage.kind === 'Options' && (
            <ScrollView contentContainerStyle={{ gap: space.md }}>
              <Text style={[styles.title, { color: t.onSurface }]} accessibilityRole="header">{COOKBOOK_LABEL}</Text>
              <Text style={{ color: t.onSurfaceVariant }}>A title page, a contents page, then each recipe on its own page.</Text>
              <TextInput value={title} onChangeText={setTitle} accessibilityLabel="Title on the cover" placeholder="Title on the cover" placeholderTextColor={t.onSurfaceVariant} style={[styles.input, { color: t.onSurface, borderColor: t.outline }]} />
              {choice('ALL', 'All my recipes')}
              {choice('FAVORITES', 'Favorites')}
              {tags.length > 0 && choice('TAG', 'Recipes with a tag')}
              {pick === 'TAG' && (
                <View style={styles.tags}>
                  {tags.map((g) => (
                    <Pressable key={g} onPress={() => setTag(g)} accessibilityRole="radio" accessibilityState={{ selected: tag === g }} style={[styles.tag, { borderColor: t.outline, backgroundColor: tag === g ? t.primaryContainer : 'transparent' }]}>
                      <Text style={{ color: tag === g ? t.onPrimaryContainer : t.onSurface }}>{g}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
              <View style={styles.radioRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurface, fontSize: 16 }}>Photos</Text>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>The photos saved on this phone</Text>
                </View>
                <Switch value={photos} onValueChange={setPhotos} />
              </View>
              <Button label={count === 0 ? 'No recipes to print' : count === 1 ? 'Make the PDF (1 recipe)' : `Make the PDF (${count} recipes)`} onPress={() => count > 0 && void make()} />
              <Button label="Cancel" kind="outlined" onPress={onClose} />
            </ScrollView>
          )}
          {stage.kind === 'Making' && (
            <View style={{ gap: space.md, alignItems: 'center' }}>
              <Text style={[styles.title, { color: t.onSurface }]}>Making your cookbook</Text>
              <Text style={{ color: t.onSurfaceVariant }}>{count === 1 ? '1 recipe' : `${count} recipes`}</Text>
              <ActivityIndicator color={t.primary} />
            </View>
          )}
          {stage.kind === 'Done' && (
            <View style={{ gap: space.md }}>
              <Text style={[styles.title, { color: t.onSurface }]}>Cookbook ready</Text>
              <Text style={{ color: t.onSurfaceVariant }}>{count === 1 ? '1 recipe.' : `${count} recipes.`}</Text>
              <Text style={{ color: t.onSurfaceVariant }}>Share it to print it, save it to your files, or send it.</Text>
              <Button label="Share or print" onPress={() => void share(stage.path)} />
              <Button label="Done" kind="outlined" onPress={onClose} />
            </View>
          )}
          {stage.kind === 'Failed' && (
            <View style={{ gap: space.md }}>
              <Text style={[styles.title, { color: t.onSurface }]}>Couldn&apos;t make the cookbook</Text>
              <Text style={{ color: t.onSurfaceVariant }}>Something went wrong, so no PDF was made. Try again.</Text>
              <Button label="Close" kind="outlined" onPress={onClose} />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: space.lg },
  card: { borderRadius: radius.lg, padding: space.xl, maxHeight: '90%' },
  title: { fontSize: 22, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: radius.md, padding: space.md, fontSize: 16 },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.xs },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tag: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: space.xs },
});
