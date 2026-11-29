// Import from a file (Flutter features/importfile: recipe_keeper_controller.dart + recipe_keeper_screen.dart). For now
// it reads a Recipe Keeper export zip: what is in it, which ones the box already has (left unticked), the recipes that
// lost their photo and this export can give back, then saves the picked ones through the recipe repository (the normal
// save path, so they sync). The other formats the Flutter file importer reads come with the file importer port.
import {
  COURSE_LABELS,
  newId,
  RECIPE_KEEPER_ERROR_MESSAGES,
  RecipeKeeperImporter,
  RecipeKeeperImports,
  RecipeKeeperMapper,
  RecipeKeeperPhotoMatcher,
  type DataContainer,
  type PhotoRestorePlan,
  type RecipeKeeperDuplicate,
  type RecipeKeeperImport,
  type RecipeKeeperRecipe,
} from '@coquina/core';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { BackBar, Button } from '../components';
import { radius, space, useTheme } from '../theme';

const NO_FILE = 'No file was picked. Choose your Recipe Keeper export zip.';
const READ_FAILED = "We couldn't open that file. Try exporting again from Recipe Keeper.";
const NO_RECIPES = "We didn't find any recipes in that export.";

interface Row {
  readonly recipe: RecipeKeeperRecipe;
  readonly tags: readonly string[];
  readonly duplicate: RecipeKeeperDuplicate | null;
  readonly checked: boolean;
}

type State =
  | { readonly kind: 'Pick' }
  | { readonly kind: 'Loading' }
  | { readonly kind: 'Failed'; readonly message: string }
  | {
      readonly kind: 'Ready';
      readonly rows: readonly Row[];
      readonly warnings: readonly string[];
      readonly photos: PhotoRestorePlan;
      readonly restoring: boolean;
      readonly restored: number | null;
      readonly restoreFailed: readonly string[];
    }
  | { readonly kind: 'Importing'; readonly done: number; readonly total: number }
  | { readonly kind: 'Done'; readonly imported: number; readonly photos: number; readonly skipped: number; readonly failed: readonly string[] };

const yieldUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export function ImportFileScreen({ data, onClose }: { data: DataContainer; onClose: () => void }) {
  const t = useTheme();
  const [state, setState] = useState<State>({ kind: 'Pick' });
  const parsed = useRef<RecipeKeeperImport | null>(null);

  /** The main photo only (a recipe holds one), copied to files/recipe-photos/<id>.jpg: its path, or null. */
  const copyPhoto = (imp: RecipeKeeperImport, rk: RecipeKeeperRecipe): string | null => {
    const bytes = RecipeKeeperImports.mainPhotoBytes(imp, rk);
    if (bytes === null || bytes.length === 0) return null;
    const path = `${phonePaths().recipePhotosDir}/${newId()}.jpg`;
    expoFiles.write(path, bytes);
    return path;
  };
  const drop = (path: string | null): void => {
    try {
      if (path !== null) expoFiles.delete(path);
    } catch {
      // already gone
    }
  };

  const pick = async (): Promise<void> => {
    const r = await getDocumentAsync({ type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream', '*/*'], copyToCacheDirectory: true, multiple: false });
    const uri = r.canceled ? null : (r.assets?.[0]?.uri ?? null);
    if (uri === null) return setState({ kind: 'Failed', message: NO_FILE });
    setState({ kind: 'Loading' });
    await yieldUi();
    try {
      const f = new File(uri);
      const bytes = f.bytesSync();
      try {
        f.delete(); // the picker's cache copy
      } catch {
        // kept by the system
      }
      const result = new RecipeKeeperImporter().import(bytes);
      if (result.kind === 'Failure') return setState({ kind: 'Failed', message: RECIPE_KEEPER_ERROR_MESSAGES[result.error] });
      const imp = result.import;
      if (imp.recipes.length === 0) return setState({ kind: 'Failed', message: NO_RECIPES });
      parsed.current = imp;
      const existing = data.recipes.all();
      const rows: Row[] = imp.recipes.map((rk) => {
        const dup = RecipeKeeperMapper.findDuplicate(rk, existing);
        // Preview line: courses first (Breakfast, Dinner...), then the tags that aren't courses.
        return { recipe: rk, tags: [...RecipeKeeperMapper.coursesOf(rk).map((c) => COURSE_LABELS[c]), ...RecipeKeeperMapper.tagsOf(rk)], duplicate: dup, checked: dup === null };
      });
      setState({ kind: 'Ready', rows, warnings: imp.warnings, photos: RecipeKeeperPhotoMatcher.plan(imp.recipes, existing), restoring: false, restored: null, restoreFailed: [] });
    } catch {
      setState({ kind: 'Failed', message: READ_FAILED });
    }
  };

  const restorePhotos = async (): Promise<void> => {
    const imp = parsed.current;
    if (state.kind !== 'Ready' || imp === null || state.restoring || state.photos.matches.length === 0) return;
    setState({ ...state, restoring: true });
    await yieldUi();
    let restored = 0;
    const failed: string[] = [];
    for (const m of state.photos.matches) {
      let path: string | null = null;
      try {
        path = copyPhoto(imp, m.from);
        if (path === null) failed.push(m.recipe.title);
        else if (data.recipes.restorePhoto(m.recipe.id, path)) restored++;
        else drop(path); // it got a photo meanwhile, or is gone
      } catch {
        drop(path);
        failed.push(m.recipe.title);
      }
    }
    const left = RecipeKeeperPhotoMatcher.plan(imp.recipes, data.recipes.all());
    setState({ ...state, restoring: false, restored: (state.restored ?? 0) + restored, restoreFailed: failed, photos: left });
  };

  const importChecked = async (): Promise<void> => {
    const imp = parsed.current;
    if (state.kind !== 'Ready' || imp === null) return;
    const picked = state.rows.filter((it) => it.checked);
    if (picked.length === 0) return;
    setState({ kind: 'Importing', done: 0, total: picked.length });
    let imported = 0;
    let photos = 0;
    const failed: string[] = [];
    for (let i = 0; i < picked.length; i++) {
      const row = picked[i]!;
      let path: string | null = null;
      try {
        path = copyPhoto(imp, row.recipe);
        data.recipes.save(RecipeKeeperMapper.toRecipe(row.recipe, { photo: path }));
        imported++;
        if (path !== null) photos++;
      } catch {
        drop(path);
        failed.push(row.recipe.draft.title);
      }
      setState({ kind: 'Importing', done: i + 1, total: picked.length });
      await yieldUi();
    }
    setState({ kind: 'Done', imported, photos, skipped: state.rows.length - picked.length, failed });
  };

  const setRows = (change: (rows: readonly Row[]) => Row[]): void => {
    if (state.kind === 'Ready') setState({ ...state, rows: change(state.rows) });
  };

  let body: React.ReactNode;
  switch (state.kind) {
    case 'Pick':
      body = (
        <View style={styles.pad}>
          <Text style={{ color: t.onSurface, fontSize: 16 }}>
            In Recipe Keeper, use Export all recipes, then pick the zip it made. You see what is in it before anything is saved.
          </Text>
          <Button label="Choose the export zip" onPress={() => void pick()} />
        </View>
      );
      break;
    case 'Loading':
      body = <Busy text="Reading your export…" />;
      break;
    case 'Importing':
      body = <Busy text={`Importing ${state.done} of ${state.total}… Keep this screen open until it's done.`} />;
      break;
    case 'Failed':
      body = (
        <View style={styles.pad}>
          <Text style={{ color: t.onSurface, fontSize: 16 }}>{state.message}</Text>
          <Button label="Choose another file" onPress={() => void pick()} />
          <Button label="Close" kind="outlined" onPress={onClose} />
        </View>
      );
      break;
    case 'Done': {
      const lines = [state.photos > 0 ? (state.photos === 1 ? '1 photo copied' : `${state.photos} photos copied`) : null, state.skipped > 0 ? `${state.skipped} left out` : null].filter((x): x is string => x !== null);
      body = (
        <View style={styles.pad}>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{state.imported === 1 ? 'Imported 1 recipe' : `Imported ${state.imported} recipes`}</Text>
          {lines.length > 0 && <Text style={{ color: t.onSurface, fontSize: 16 }}>{lines.join(' · ')}</Text>}
          {state.failed.length > 0 && <Note text={`Couldn't save: ${state.failed.join(', ')}`} warn />}
          <Button label="Done" onPress={onClose} />
        </View>
      );
      break;
    }
    case 'Ready': {
      const n = state.rows.filter((it) => it.checked).length;
      const allChecked = n === state.rows.length;
      const pn = state.photos.matches.length;
      body = (
        <>
          <View style={[styles.row, { paddingHorizontal: space.lg, paddingVertical: space.sm }]}>
            <Text style={{ color: t.onSurface, flex: 1 }}>{`${state.rows.length} recipes in this export`}</Text>
            <Pressable onPress={() => setRows((rows) => rows.map((it) => ({ ...it, checked: !allChecked })))} accessibilityRole="button" hitSlop={8}>
              <Text style={{ color: t.primary, fontWeight: '600' }}>{allChecked ? 'Select none' : 'Select all'}</Text>
            </Pressable>
          </View>
          {state.warnings.length > 0 && (
            <View style={{ paddingHorizontal: space.lg }}>
              <Note text={`Heads up. ${state.warnings.length} thing(s) in the export couldn't be read and were left out.`} warn />
            </View>
          )}
          <FlatList
            data={state.rows}
            keyExtractor={(it) => it.recipe.recipeId}
            ListHeaderComponent={
              <View style={{ paddingHorizontal: space.lg, gap: space.sm, paddingVertical: space.sm }}>
                {state.restored !== null && <Note text={`${state.restored === 1 ? '1 photo restored.' : `${state.restored} photos restored.`} Nothing else about those recipes changed.`} />}
                {state.restoreFailed.length > 0 && <Note text={`Couldn't restore: ${state.restoreFailed.join(', ')}`} warn />}
                {pn > 0 && (
                  <>
                    <Note text={`${pn === 1 ? '1 recipe in your box lost its photo.' : `${pn} recipes in your box lost their photos.`} This export has them. Only the photo is put back: no second copies, and photos you still have stay.`} />
                    <Button label={state.restoring ? 'Restoring…' : pn === 1 ? 'Restore photos for 1 recipe' : `Restore photos for ${pn} recipes`} onPress={() => void restorePhotos()} />
                  </>
                )}
                {state.photos.unsure.length > 0 && (
                  <Note text={`Not restored: ${state.photos.unsure.join(', ')}. More than one recipe fits, so we didn't guess. Merging duplicates in Tidy up first usually fixes this.`} warn />
                )}
              </View>
            }
            renderItem={({ item }) => (
              <Pressable
                onPress={() => setRows((rows) => rows.map((it) => (it.recipe.recipeId === item.recipe.recipeId ? { ...it, checked: !it.checked } : it)))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: item.checked }}
                style={[styles.row, { paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.outlineVariant, gap: space.md }]}
              >
                <Text style={{ fontSize: 22, color: t.primary }}>{item.checked ? '☑' : '☐'}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }}>{item.recipe.draft.title}</Text>
                  {item.tags.length > 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{item.tags.join(' · ')}</Text>}
                  {item.duplicate !== null && (
                    <Text style={{ color: t.tertiary, fontSize: 13, fontWeight: '600' }}>{item.duplicate.reason === 'SAME_RECIPE_KEEPER_ID' ? 'Already imported' : 'You have one with this name'}</Text>
                  )}
                </View>
                {item.recipe.photoEntries.length > 0 && <Text style={{ color: t.onSurfaceVariant }}>📷</Text>}
              </Pressable>
            )}
          />
          <View style={{ padding: space.lg }}>
            <Button label={n === 1 ? 'Import 1 recipe' : `Import ${n} recipes`} onPress={() => void importChecked()} kind={n === 0 ? 'outlined' : 'filled'} />
          </View>
        </>
      );
      break;
    }
  }
  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="Recipe Keeper" onBack={onClose} />
      {body}
    </View>
  );
}

function Busy({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={[styles.pad, { alignItems: 'center' }]} accessibilityLiveRegion="polite">
      <ActivityIndicator color={t.primary} />
      <Text style={{ color: t.onSurface, textAlign: 'center' }}>{text}</Text>
    </View>
  );
}

function Note({ text, warn }: { text: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ borderRadius: radius.md, padding: space.md, backgroundColor: warn ? t.tertiaryContainer : t.surfaceContainerHigh }}>
      <Text style={{ color: t.onSurface }}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pad: { padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center' },
});
