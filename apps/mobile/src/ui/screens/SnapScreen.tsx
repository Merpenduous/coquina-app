// Snap a recipe (Flutter features/add/snap/snap_screen.dart + snap_photos.dart, Todd's change 1.0.10): a handwritten
// card or a cookbook page. Up to three photos (front and back, two pages), each can be turned and cropped. With
// advanced features on, Claude reads the photos themselves (Todd 2026-12-01; 2 actions, 3 for three photos on Opus); off, a cookbook page is
// read on the phone (free) and laid out here, and nothing is sent. Always ends on the check screen before
// anything is saved; the first photo becomes the recipe's own photo, the original. The photo work and the reading are
// in the intake module (Android: ML Kit's on-phone text recognizer, as Flutter's OcrChannel).
import { ActionCosts, AdvancedFeatures, copyRecipe, draftToRecipe, newId, SnapModes, SnapText, type AiGate, type AiQuota, type AiResult, type DataContainer, type Recipe, type SnapMode, type SnapResult } from '@coquina/core';
import { File } from 'expo-file-system';
import { launchCameraAsync, launchImageLibraryAsync } from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { Image, Modal, PanResponder, Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Text } from '../typography';
import { Intake } from '../../../modules/coquina-intake';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { BackBar, Button } from '../components';
import { GetActionsButton } from '../getActions';
import { useStateFlow } from '../hooks';
import { useImmersive } from '../shellBar';
import { radius, space, useTheme } from '../theme';

const MAX_PHOTOS = 3;
const OFFLINE_HINT = 'Read on your phone, free. Up to 3 photos: two pages is fine.';
const OFFLINE_UNCLEAR = "Couldn't read that clearly on your phone. Try a closer, brighter photo, or type it in with Write my own.";

/** One photo as picked plus the person's turn and crop (left, top, right, bottom as 0..1 of the turned photo). */
interface SnapPhoto {
  readonly uri: string;
  readonly quarterTurns: number;
  readonly crop: readonly [number, number, number, number];
}
const FULL: SnapPhoto['crop'] = [0, 0, 1, 1];
const plainPath = (uri: string): string => decodeURI(uri.replace(/^file:\/\//, ''));

/** Packs-only economics (Todd 2026-12-02): the price before the tap, from the server (getQuota `costs`). */
export const SnapWords = {
  handwritten: (price: string): string => `Claude reads the handwriting: ${price}. Up to 3 photos: front and back.`,
  cookbook: (price: string): string => `Claude reads the page and lays out the recipe: ${price}. Up to 3 photos: two pages is fine.`,
};

export function SnapScreen({ data, ai, mode: first, onBack, onDraft }: { data: DataContainer; ai: AiGate | null; mode: SnapMode; onBack: () => void; onDraft: (recipe: Recipe) => void }) {
  const t = useTheme();
  // Taking and cropping the photos: the shell's tab bar steps aside, so a tap can't lose them.
  useImmersive('snap');
  const [quota, setQuota] = useState<AiQuota | null>(() => {
    const me = data.auth.signedInUser.value?.uid ?? null;
    return me === null || ai === null ? null : ai.knownQuota(me);
  });
  useEffect(() => {
    let live = true;
    ai?.remaining().then((q) => live && q !== null && setQuota(q)).catch(() => {});
    return () => {
      live = false;
    };
  }, [ai]);
  const advancedOn = useStateFlow(data.settings.advancedFeaturesEnabled);
  const off = AdvancedFeatures.parse(useStateFlow(data.settings.advancedOff));
  // Todd's change (1.0.39): Snap's own switch counts too.
  const advanced = advancedOn && !off.has('snap') && ai !== null;
  const [mode, setMode] = useState<SnapMode>(first);
  const [photos, setPhotos] = useState<SnapPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [cropping, setCropping] = useState<number | null>(null);
  /** The phone's own reading, offered when Claude couldn't read the photo this time. */
  const [phoneReading, setPhoneReading] = useState<{ result: SnapResult; stamp: string } | null>(null);

  const add = async (camera: boolean): Promise<void> => {
    try {
      const room = MAX_PHOTOS - photos.length;
      if (room <= 0) return;
      // Todd 2026-12-11: "import multiple photos for one recipe". From photos takes as many as still fit in one go
      // (front and back, both pages), as the website's picker does; the camera is still one shot at a time.
      const r = camera
        ? await launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
        : await launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, allowsMultipleSelection: room > 1, selectionLimit: room, orderedSelection: true });
      const picked = r.canceled ? [] : (r.assets ?? []).map((a) => a.uri).filter((u) => typeof u === 'string' && u !== '');
      if (picked.length === 0) return;
      // An older phone's picker may not hold to the limit: the first ones that fit are kept, and it says so.
      const uris = picked.slice(0, room);
      const at = photos.length;
      setPhotos((ps) => [...ps, ...uris.slice(0, Math.max(0, MAX_PHOTOS - ps.length)).map((uri) => ({ uri, quarterTurns: 0, crop: FULL }))]);
      setMessage(picked.length > uris.length ? `Up to ${MAX_PHOTOS} photos for one recipe: the first ${uris.length === 1 ? 'one was' : `${uris.length} were`} added.` : null);
      // Todd 2026-12-01: the crop box opens straight after the shot, so the facing page, the shelf behind the book and
      // the hand holding it are cut away before anything is read. Cancel keeps the whole photo. Several picked at once
      // go straight in (the website does the same); each still has its own turn and crop buttons.
      if (uris.length === 1) setCropping(at);
    } catch {
      setMessage(camera ? "Couldn't open the camera. Try From photos." : "Couldn't open your photos.");
    }
  };

  const read = async (): Promise<void> => {
    if (photos.length === 0 || busy) return;
    setBusy(true);
    setMessage(null);
    setPhoneReading(null);
    const fail = (m: string): void => setMessage(m);
    try {
      const work = `${phonePaths().cacheDir}/snap`;
      expoFiles.mkdirs(work);
      const stamp = newId();
      const ready: string[] = [];
      const texts: string[] = [];
      for (let i = 0; i < photos.length; i++) {
        const p = photos[i]!;
        const out = `${work}/${stamp}-${i}.jpg`;
        if (!(await Intake.prepareJpeg(plainPath(p.uri), out, p.quarterTurns, p.crop, 2000, 90))) continue;
        ready.push(out);
        const text = await Intake.readText(out);
        if (text !== null && text.trim() !== '') texts.push(text.trim());
      }
      if (ready.length === 0) return fail("Couldn't open those photos. Try taking them again.");
      const text = texts.join('\n\n');
      // Todd's change (1.0.15): Advanced features off = the phone's reading only (a cookbook page); nothing is sent.
      if (!advanced || ai === null) {
        const local = SnapText.local(text);
        if (local === null) return fail(OFFLINE_UNCLEAR);
        return finish(local, stamp);
      }
      // Todd 2026-12-01: "I need Claude to look at it and parse." With advanced features on, Claude reads the photos
      // themselves (one call, 2 uses), with the phone's text alongside to help with small print. Seeing the page lets
      // it skip what isn't the recipe: the facing page, book covers behind it, a hand. Photos are shrunk to Claude's
      // native size (1568 px on the long side); a bigger one would only cost more.
      const images: string[] = [];
      for (let i = 0; i < photos.length; i++) {
        const p = photos[i]!;
        const small = `${work}/${stamp}-${i}-scan.jpg`;
        if (await Intake.prepareJpeg(plainPath(p.uri), small, p.quarterTurns, p.crop, 1568, 80)) {
          try {
            images.push(await new File(`file://${small}`).base64());
          } catch {
            // left out
          }
        }
      }
      // If Claude can't read it this time, a cookbook page the phone could lay out is offered instead, never silently.
      const fallback = mode === 'cookbook' ? SnapText.local(text) : null;
      const cannot = (why: string): void => {
        setPhoneReading(fallback === null ? null : { result: fallback, stamp });
        fail(fallback === null ? why : `${why} You can use your phone's own reading instead.`);
      };
      let r: AiResult;
      try {
        r = await ai.ask('SCAN', SnapText.payload(mode, text, images));
      } catch {
        return cannot("Couldn't make a recipe from that. Try a clearer photo.");
      }
      if (r.kind !== 'Ok') return cannot(r.message);
      let result: SnapResult;
      try {
        result = SnapText.fromAnswer(r.text);
      } catch {
        return cannot("Couldn't make a recipe from that. Try a clearer photo.");
      }
      return finish(result, stamp);
    } finally {
      setBusy(false);
    }
  };

  /** To the check screen: the first photo, as taken, becomes the recipe's own photo (the original). */
  const finish = (got: SnapResult, stamp: string): void => {
    if (got.draft.ingredients.length === 0 && got.draft.steps.length === 0) {
      setMessage('No recipe found in the photo. Try a closer, brighter photo.');
      return;
    }
    setPhoneReading(null);
    let original: string | null = null;
    try {
      const dir = `${phonePaths().filesDir}/snap-photos`;
      expoFiles.mkdirs(dir);
      const to = `${dir}/${stamp}.jpg`;
      const bytes = new File(photos[0]!.uri).bytesSync();
      expoFiles.write(to, bytes);
      original = to;
    } catch {
      original = null;
    }
    onDraft(copyRecipe(draftToRecipe(got.draft, { sourceName: got.sourceName, tags: got.tags }), { photo: original, notes: got.notes, courses: got.courses }));
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="From a photo" onBack={onBack} />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }}>
        {advanced && (
          <View style={[styles.row, { gap: space.sm }]} accessibilityRole="radiogroup">
            {SnapModes.values.map((m) => (
              <Pressable key={m} onPress={() => setMode(m)} accessibilityRole="radio" accessibilityState={{ selected: mode === m }} style={{ flex: 1, padding: space.sm, borderRadius: radius.md, alignItems: 'center', backgroundColor: mode === m ? t.primaryContainer : t.surfaceContainerHigh }}>
                <Text style={{ color: t.onSurface, fontWeight: mode === m ? '700' : '400' }}>{SnapModes.label(m)}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
          {!advanced
            ? OFFLINE_HINT
            : mode === 'handwritten'
              ? SnapWords.handwritten(ActionCosts.snapWords(quota))
              : SnapWords.cookbook(ActionCosts.snapWords(quota))}
        </Text>
        <View style={[styles.row, { flexWrap: 'wrap', gap: space.sm }]}>
          {photos.map((p, i) => (
            <View key={`${p.uri}-${i}`} style={{ width: 150, borderRadius: radius.md, borderWidth: 1, borderColor: t.outlineVariant, overflow: 'hidden' }}>
              <View style={{ height: 96, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
                <Image source={{ uri: p.uri }} style={{ width: 150, height: 96, transform: [{ rotate: `${90 * p.quarterTurns}deg` }] }} resizeMode="cover" />
              </View>
              <View style={[styles.row, { justifyContent: 'space-evenly', paddingVertical: 4 }]}>
                <Tap label="↻" a11y={`Turn photo ${i + 1}`} onPress={() => setPhotos((ps) => ps.map((x, j) => (j === i ? { ...x, quarterTurns: (x.quarterTurns + 1) % 4, crop: FULL } : x)))} />
                <Tap label="⌗" a11y={`Crop photo ${i + 1}`} onPress={() => setCropping(i)} />
                <Tap label="✕" a11y={`Remove photo ${i + 1}`} onPress={() => setPhotos((ps) => ps.filter((_, j) => j !== i))} />
              </View>
            </View>
          ))}
        </View>
        {photos.length < MAX_PHOTOS && (
          <View style={[styles.row, { gap: space.sm }]}>
            <View style={{ flex: 1 }}>
              <Button label="Take a photo" kind="outlined" onPress={() => !busy && void add(true)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button label="From photos" kind="outlined" onPress={() => !busy && void add(false)} />
            </View>
          </View>
        )}
        {message !== null && (
          <View style={{ borderRadius: radius.md, padding: space.md, backgroundColor: t.tertiaryContainer }}>
            <Text style={{ color: t.onSurface }}>{message}</Text>
            {phoneReading !== null && (
              <View style={{ marginTop: space.sm }}>
                <Button label="Use my phone's reading" kind="outlined" onPress={() => finish(phoneReading.result, phoneReading.stamp)} />
              </View>
            )}
          </View>
        )}
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>You check everything before it's saved. Amounts are never guessed: hard-to-read lines are marked [?].</Text>
        <GetActionsButton />
      </ScrollView>
      <View style={{ padding: space.lg }}>
        <Button label={busy ? 'Reading…' : 'Read it'} onPress={() => void read()} kind={photos.length === 0 || busy ? 'outlined' : 'filled'} />
      </View>
      {cropping !== null && photos[cropping] !== undefined && (
        <CropDialog
          photo={photos[cropping]!}
          onCancel={() => setCropping(null)}
          onDone={(c) => {
            const i = cropping;
            setPhotos((ps) => ps.map((x, j) => (j === i ? { ...x, crop: c } : x)));
            setCropping(null);
          }}
        />
      )}
    </View>
  );
}

function Tap({ label, a11y, onPress }: { label: string; a11y: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={a11y} hitSlop={8} style={{ padding: 6 }}>
      <Text style={{ color: t.primary, fontSize: 18 }}>{label}</Text>
    </Pressable>
  );
}

/** Drag the corners to crop. Answers left, top, right, bottom as 0..1, or nothing for Cancel. */
function CropDialog({ photo, onCancel, onDone }: { photo: SnapPhoto; onCancel: () => void; onDone: (c: SnapPhoto['crop']) => void }) {
  const t = useTheme();
  const [c, setC] = useState<SnapPhoto['crop']>(photo.crop);
  const [size, setSize] = useState({ w: 1, h: 1 });
  const cRef = useRef(c);
  cRef.current = c;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const start = useRef<SnapPhoto['crop']>(c);
  const responders = useRef(
    [0, 1, 2, 3].map((corner) =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          start.current = cRef.current;
        },
        onPanResponderMove: (_, g) => {
          const s = start.current;
          const dx = g.dx / sizeRef.current.w;
          const dy = g.dy / sizeRef.current.h;
          const n: [number, number, number, number] = [s[0], s[1], s[2], s[3]];
          const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
          if (corner === 0 || corner === 2) n[0] = clamp(s[0] + dx, 0, n[2] - 0.1);
          if (corner === 1 || corner === 3) n[2] = clamp(s[2] + dx, n[0] + 0.1, 1);
          if (corner === 0 || corner === 1) n[1] = clamp(s[1] + dy, 0, n[3] - 0.1);
          if (corner === 2 || corner === 3) n[3] = clamp(s[3] + dy, n[1] + 0.1, 1);
          setC(n);
        },
      }),
    ),
  ).current;
  const onLayout = (e: LayoutChangeEvent): void => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
  const handle = (corner: number, x: number, y: number) => (
    <View
      key={corner}
      {...responders[corner]!.panHandlers}
      accessibilityLabel={`Crop corner ${corner + 1}`}
      style={{ position: 'absolute', left: x * size.w - 16, top: y * size.h - 16, width: 32, height: 32, borderRadius: 16, backgroundColor: t.primary, borderWidth: 2, borderColor: '#fff' }}
    />
  );
  return (
    <Modal transparent animationType="fade" onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: space.lg }}>
        <View style={{ backgroundColor: t.surface, borderRadius: radius.lg, padding: space.md, gap: space.md }}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }}>Crop to the recipe</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Drag the corners in to just the recipe, so the facing page and what's behind the book aren't read.</Text>
          <View style={{ aspectRatio: 3 / 4, width: '100%' }} onLayout={onLayout}>
            <Image source={{ uri: photo.uri }} style={{ position: 'absolute', left: 0, top: 0, width: size.w, height: size.h, transform: [{ rotate: `${90 * photo.quarterTurns}deg` }] }} resizeMode="stretch" />
            <View pointerEvents="none" style={{ position: 'absolute', left: c[0] * size.w, top: c[1] * size.h, width: (c[2] - c[0]) * size.w, height: (c[3] - c[1]) * size.h, borderWidth: 2, borderColor: t.primary }} />
            {handle(0, c[0], c[1])}
            {handle(1, c[2], c[1])}
            {handle(2, c[0], c[3])}
            {handle(3, c[2], c[3])}
          </View>
          <View style={[styles.row, { justifyContent: 'flex-end', gap: space.lg }]}>
            <Pressable onPress={() => setC(FULL)} accessibilityRole="button">
              <Text style={{ color: t.primary, fontWeight: '600' }}>Reset</Text>
            </Pressable>
            <Pressable onPress={onCancel} accessibilityRole="button">
              <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
            </Pressable>
            <Pressable onPress={() => onDone(c)} accessibilityRole="button">
              <Text style={{ color: t.primary, fontWeight: '600' }}>Done</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
});
