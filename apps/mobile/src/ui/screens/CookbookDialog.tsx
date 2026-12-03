// Print a cookbook (Flutter features/export/cookbook_flow.dart, Todd's change 1.0.37): a sheet (title, which recipes,
// photos or not), then "Making your cookbook" while the phone's print engine makes the PDF (expo-print) from core's
// Cookbook.html, then the share sheet: print it, save it to Files / Drive, or send it. Photos are only the phone's own
// files, shrunk to 1000 px wide JPEGs; a photo that can't be read is left out.
//
// Groups make cookbooks too (Todd, 2026-12-01): the same sheet from a group's screen makes a book of its shared box
// (the family's, a Friend Group's or a Cooking Class's): every recipe in it or one tag's. Any member can make one;
// nothing is stored, and it costs nothing (no AI). Its photos are the group's: a family or Friend Group photo comes
// from this phone's cache of the box's photos, else through the server (familyBoxPhotos); a website photo is downloaded.
import { Cookbook, cookbookOptions, FamilyPhotos, MY_BOX, RecipePhotos, type CookbookPick, type DataContainer, type FamilyBox, type Recipe } from '@coquina/core';
import { Directory, File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { printToFileAsync } from 'expo-print';
import { shareAsync } from 'expo-sharing';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Switch } from '../brandSwitch';
import { Text, TextInput } from '../typography';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { Button } from '../components';
import { radius, space, useTheme } from '../theme';

export const COOKBOOK_LABEL = 'Print a cookbook';
export const COOKBOOK_BODY = 'A PDF of your recipes, one to a page with photos, to print or share.';
export const GROUP_COOKBOOK_LABEL = 'Make a cookbook';

type Stage = { readonly kind: 'Options' } | { readonly kind: 'Making' } | { readonly kind: 'Done'; readonly path: string } | { readonly kind: 'Failed' };

/** A group's book: its recipes (read when the sheet opens) and their photos. */
export interface GroupCookbook {
  /** The group's name, for the sheet's words. */
  readonly name: string;
  /** The cover title until one is typed. */
  readonly title: string;
  readonly load: (onProgress: (read: number) => void) => Promise<readonly Recipe[]>;
  /** The chosen recipes' photos as data: URIs (a recipe left out has none). */
  readonly photos: (chosen: readonly Recipe[], onProgress: (done: number) => void) => Promise<ReadonlyMap<string, string>>;
}

const webPhoto = (p: string | null | undefined): p is string => typeof p === 'string' && /^https:\/\//i.test(p);

/** A photo file (file:// uri), shrunk, as a data: URI; null when it can't be read. */
async function shrunk(uri: string): Promise<string | null> {
  try {
    const f = new File(uri);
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

/** The phone's own photo, shrunk, as a data: URI; null when there is none or it can't be read. */
async function photoUri(r: Recipe): Promise<string | null> {
  const path = RecipePhotos.isLocal(r.photo) ? RecipePhotos.fileOf(r.photo) : null;
  if (path === null) return null;
  return shrunk(path.startsWith('file:') ? path : `file://${path}`);
}

let tmpCount = 0;
/** Photo bytes, shrunk, as a data: URI (through a cache file, which goes again). */
async function bytesUri(jpeg: Uint8Array): Promise<string | null> {
  if (jpeg.length < 4 || jpeg.length > Cookbook.maxPhotoBytes) return null;
  const dir = `${phonePaths().cacheDir}/${Cookbook.folder}-photos`;
  const path = `${dir}/${Date.now()}-${tmpCount++}.jpg`;
  try {
    expoFiles.mkdirs(dir);
    expoFiles.write(path, jpeg);
    return await shrunk(`file://${encodeURI(path)}`);
  } catch {
    return null;
  } finally {
    try {
      expoFiles.delete(path);
    } catch {
      // the cache folder is the system's to clear too
    }
  }
}

/** A website photo, downloaded and shrunk, as a data: URI; null when it can't be had in 20 seconds. */
async function webUri(url: string): Promise<string | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 20_000);
  try {
    const res = await fetch(url, { signal: stop.signal });
    if (!res.ok) return null;
    return await bytesUri(new Uint8Array(await res.arrayBuffer()));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A family box's or a Friend Group's book. [family]: the family's own box (its title follows the family's name). */
export function familyBoxCookbook(box: FamilyBox, name: string, family: boolean): GroupCookbook {
  return {
    name,
    title: Cookbook.groupTitle(name, family),
    load: (onProgress) => box.allRecipes(onProgress),
    photos: async (chosen, onProgress) => {
      const out = new Map<string, string>();
      const fid = box.familyId;
      const withPhoto = new Set(box.items.value.filter((x) => x.entry.ph).map((x) => x.entry.i));
      const cacheDir = fid === null ? null : `${phonePaths().cacheDir}/${FamilyPhotos.dirName}/${fid}`;
      const ask: string[] = [];
      let done = 0;
      for (const r of chosen) {
        const cached = cacheDir === null ? null : `${cacheDir}/${r.id}.jpg`;
        if (cached === null || !expoFiles.exists(cached)) {
          if (!webPhoto(r.photo) && withPhoto.has(r.id)) {
            ask.push(r.id);
            continue;
          }
        }
        const got = cached !== null && expoFiles.exists(cached) ? await shrunk(`file://${encodeURI(cached)}`) : webPhoto(r.photo) ? await webUri(r.photo) : null;
        if (got !== null) out.set(r.id, got);
        onProgress(++done);
      }
      if (ask.length > 0) {
        const fetched = await box.photosOf(ask);
        for (const id of ask) {
          const p = fetched.get(id);
          const got = p === undefined ? null : 'url' in p ? (webPhoto(p.url) ? await webUri(p.url) : null) : await bytesUri(p.jpeg);
          if (got !== null) out.set(id, got);
          onProgress(++done);
        }
      }
      return out;
    },
  };
}

/** A Cooking Class's book: its shared recipes as this phone has them. A photo is the phone's own file or a website's. */
export function groupRecipesCookbook(recipes: readonly Recipe[], name: string): GroupCookbook {
  return {
    name,
    title: Cookbook.groupTitle(name, false),
    load: async () => recipes,
    photos: async (chosen, onProgress) => {
      const out = new Map<string, string>();
      let done = 0;
      for (const r of chosen) {
        const got = webPhoto(r.photo) ? await webUri(r.photo) : await photoUri(r);
        if (got !== null) out.set(r.id, got);
        onProgress(++done);
      }
      return out;
    },
  };
}

/** [data]: the person's own book (Settings). [group]: a group's book (its screen); one of the two is given. */
export function CookbookDialog({ data, group, onClose }: { data?: DataContainer; group?: GroupCookbook; onClose: () => void }) {
  const t = useTheme();
  const [source] = useState(group ?? null);
  const shared = source !== null;
  // A group's recipes are read once, when the sheet opens; null while they come.
  const [loaded, setLoaded] = useState<readonly Recipe[] | null>(null);
  const [readSoFar, setReadSoFar] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    if (source === null) return;
    let live = true;
    source.load((n) => live && setReadSoFar(n)).then(
      (rs) => live && setLoaded(rs),
      () => {
        if (!live) return;
        setLoaded([]);
        setLoadFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [source]);
  const box = useMemo(() => (source !== null ? (loaded ?? []) : (data?.recipes.all().filter((r) => r.boxId === MY_BOX) ?? [])), [source, loaded, data]);
  const from = useMemo(() => ({ shared }), [shared]);
  const tags = useMemo(() => Cookbook.tagsIn(box, from), [box, from]);
  const [title, setTitle] = useState(source?.title ?? Cookbook.defaultTitle);
  const [pick, setPick] = useState<CookbookPick>('ALL');
  const [tag, setTag] = useState<string | null>(null);
  const [photos, setPhotos] = useState(true);
  const [stage, setStage] = useState<Stage>({ kind: 'Options' });
  const [making, setMaking] = useState<string | null>(null);
  const shownTag = tag !== null && tags.includes(tag) ? tag : (tags[0] ?? null);
  const options = cookbookOptions(title, { pick, tag: shownTag, photos });
  const chosen = Cookbook.pick(box, options, from);
  const count = chosen.length;
  const loading = shared && loaded === null;

  const make = async (): Promise<void> => {
    setStage({ kind: 'Making' });
    setMaking(null);
    try {
      let shots = new Map<string, string | null>();
      if (photos && source !== null) {
        shots = new Map(await source.photos(chosen, (k) => setMaking(`Getting photos (${k} of ${count})`)));
        setMaking(null);
      } else if (photos) for (const r of chosen) shots.set(r.id, await photoUri(r));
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

  const makeLabel = loading
    ? readSoFar > 0
      ? `Reading the recipes… ${readSoFar} so far`
      : 'Reading the recipes…'
    : count === 0
      ? 'No recipes to print'
      : count === 1
        ? 'Make the PDF (1 recipe)'
        : `Make the PDF (${count} recipes)`;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={stage.kind === 'Making' ? () => {} : onClose}>
      <View style={styles.scrim}>
        <View style={[styles.card, { backgroundColor: t.surface }]}>
          {stage.kind === 'Options' && (
            <ScrollView contentContainerStyle={{ gap: space.md }}>
              <Text style={[styles.title, { color: t.onSurface }]} accessibilityRole="header">{source !== null ? GROUP_COOKBOOK_LABEL : COOKBOOK_LABEL}</Text>
              <Text style={{ color: t.onSurfaceVariant }}>
                {source !== null ? `A PDF of the recipes in ${source.name}: a title page, a contents page, then each recipe on its own page.` : 'A title page, a contents page, then each recipe on its own page.'}
              </Text>
              {loadFailed && <Text style={{ color: t.error }}>Couldn&apos;t read the recipes. Check the connection and try again.</Text>}
              <TextInput value={title} onChangeText={setTitle} accessibilityLabel="Title on the cover" placeholder="Title on the cover" placeholderTextColor={t.onSurfaceVariant} style={[styles.input, { color: t.onSurface, borderColor: t.outline }]} />
              {choice('ALL', source !== null ? `All the recipes in ${source.name}` : 'All my recipes')}
              {source === null && choice('FAVORITES', 'Favorites')}
              {tags.length > 0 && choice('TAG', 'Recipes with a tag')}
              {pick === 'TAG' && (
                <View style={styles.tags}>
                  {tags.map((g) => (
                    <Pressable key={g} onPress={() => setTag(g)} accessibilityRole="radio" accessibilityState={{ selected: shownTag === g }} style={[styles.tag, { borderColor: t.outline, backgroundColor: shownTag === g ? t.primaryContainer : 'transparent' }]}>
                      <Text style={{ color: shownTag === g ? t.onPrimaryContainer : t.onSurface }}>{g}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
              <View style={styles.radioRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurface, fontSize: 16 }}>Photos</Text>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{source !== null ? "The group's recipe photos" : 'The photos saved on this phone'}</Text>
                </View>
                <Switch value={photos} onValueChange={setPhotos} accessibilityLabel="Photos" />
              </View>
              <Button label={makeLabel} onPress={() => !loading && count > 0 && void make()} />
              <Button label="Cancel" kind="outlined" onPress={onClose} />
            </ScrollView>
          )}
          {stage.kind === 'Making' && (
            <View style={{ gap: space.md, alignItems: 'center' }}>
              <Text style={[styles.title, { color: t.onSurface }]}>Making your cookbook</Text>
              <Text style={{ color: t.onSurfaceVariant }}>{making ?? (count === 1 ? '1 recipe' : `${count} recipes`)}</Text>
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
