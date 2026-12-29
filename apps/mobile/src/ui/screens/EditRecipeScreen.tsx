// Add a recipe (from the web, a photo, a file, "Write my own": one box, typed or pasted, or "Meals from memory": the
// name alone, saved at once) and the check screen they lead to, which
// is also Edit (Flutter features/add import_link_screen.dart, write_own_screen.dart and check_screen.dart). The rules
// are the core's recipeEditor and importer.
import {
  AdvancedFeatures,
  checkedRecipe,
  checkFieldsOf,
  COURSE_LABELS,
  COURSES,
  digitsOnly,
  draftToRecipe,
  DuplicateChecker,
  IMPORT_ERROR_MESSAGES,
  importExtras,
  importPost,
  lineItems,
  memoryToRecipe,
  missingContent,
  writtenToRecipe,
  WRITE_OWN_HINT,
  ImportDestinations,
  searchOrLink,
  SocialPosts,
  copyRecipe,
  WebRecipeImporter,
  type AiGate,
  type CheckFields,
  type Course,
  type DataContainer,
  type ImportError,
  type ImportDelivery,
  type PostOutcome,
  type SocialSite,
  type Recipe,
  type RecipePart,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { useStateFlow } from '../hooks';
import { innerBack, useLeaveGuard } from '../shellBar';
import { FormBody, FormScroll } from '../formKeyboard';
import { AboveNavBar, BackBar, Button, Chip, RecipeTile } from '../components';
import { dropPickedPhoto, pickRecipePhoto } from '../../data/recipePhotoFiles';
import { radius, space, useTheme } from '../theme';
import { ImportFileScreen } from './ImportFileScreen';
import { SnapScreen } from './SnapScreen';
import { BrowserScreen } from './BrowserScreen';
import { DestinationRow, useImportDestination, type DestinationPick, type ImportTo } from '../importDestination';
import type { SharedFile } from '../../../modules/coquina-intake';

type Start = 'choose' | 'link' | 'browse' | 'own' | 'memory' | 'file' | 'snap';

const PART_WORDS: Record<RecipePart, string> = {
  TITLE: 'title',
  INGREDIENTS: 'ingredients',
  STEPS: 'steps',
  PHOTO: 'photo',
  TIMES: 'cooking times',
  SERVINGS: 'servings',
};

/** Flutter CheckUiState.missingNote: plain words for what the page didn't give us; null when nothing is missing. */
export function missingNote(missing: readonly RecipePart[]): string | null {
  const names = missing.map((p) => PART_WORDS[p]);
  if (names.length === 0) return null;
  const list =
    names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} or ${names[1]}` : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
  return `We couldn't find the ${list} on this page.`;
}

export function EditRecipeScreen({
  data,
  editingId,
  onDone,
  initialUrl,
  initialCaption = null,
  initialFile,
  ai,
  importTo = null,
  familyEdit = null,
}: {
  /** Todd (2026-12-01, "the family recipe box should function just like the personal one"): edit a family recipe in
   * place. Saved through [save] (the server), not into My box; it says what happened (straight in, or waiting for the
   * owner). Photo and notes aren't offered: the family copy keeps its photo, and notes are each person's own. */
  familyEdit?: { recipe: Recipe; save: (r: Recipe) => Promise<string> } | null;
  data: DataContainer;
  editingId: string | null;
  /** [savedId]: the recipe to open (null when nothing was saved, or it went on to a shared box); [said]: what happened
   * on the way to a shared box, to show the person. */
  onDone: (savedId: string | null, said?: string) => void;
  /** A link shared into the app: opens straight on Import with it filled in. */
  initialUrl?: string | null;
  /** The words shared along with a Facebook, TikTok or Instagram link: the post's caption. */
  initialCaption?: string | null;
  /** A file shared or opened with Coquina: opens straight on Import from a file. */
  initialFile?: SharedFile | null;
  /** Advanced features (Snap's handwritten card); null signed out or without the cloud. */
  ai?: AiGate | null;
  /** Todd (2026-12-02): where a new recipe goes, from every way in (the box the Recipes tab shows); null = My box. */
  importTo?: ImportTo | null;
}) {
  // Read once (the screen is keyed by the id), not on every keystroke: each read is a query and a JSON decode.
  const [editing] = useState(() => (editingId === null ? null : data.recipes.get(editingId)));
  const [base, setBase] = useState<{ recipe: Recipe; note: string | null } | null>(editing === null ? null : { recipe: editing, note: null });
  /** "Paste the caption": the post a pasted caption belongs to, kept as the recipe's source. */
  const [captionOf, setCaptionOf] = useState<PostSource | null>(null);
  const [start, setStartNow] = useState<Start>(initialFile ? 'file' : initialUrl ? 'link' : 'choose');
  // The add steps taken, so each one's back arrow (and Android's Back) goes up one step (Search for recipes -> Add a
  // recipe), not out of the whole add flow (bug hunt 2026-12-02). The step it opened on is the top.
  const [trail, setTrail] = useState<Start[]>([]);
  const setStart = (next: Start): void => {
    if (next === start) return;
    // Back to a step already on the trail (the browser's Close to Search for recipes) drops what was after it.
    const at = trail.indexOf(next);
    if (at >= 0) setTrail(trail.slice(0, at));
    else setTrail([...trail, start]);
    setStartNow(next);
  };
  const up = (): void => {
    const prev = trail[trail.length - 1];
    if (prev === undefined) return onDone(null);
    setTrail(trail.slice(0, -1));
    setStartNow(prev);
  };
  // Todd's change (1.0.17): the in-app browser, reached only from Search for recipes; Check opens over it and comes back.
  const [browseUrl, setBrowseUrl] = useState<string | null>(null);
  // A link on a site the browser doesn't show, handed back to Search for recipes to import (feedback 2026-12-05); n
  // remounts the screen so it reads at once, as a shared link does.
  const [handed, setHanded] = useState<{ url: string; n: number } | null>(null);
  const [review, setReview] = useState<{ recipe: Recipe; note: string | null; done: (r: { id: string | null; said: string } | null) => void } | null>(null);
  const advancedOn = useStateFlow(data.settings.advancedFeaturesEnabled);
  const advancedOff = useStateFlow(data.settings.advancedOff);
  const dest = useImportDestination(importTo, data);
  if (familyEdit !== null) return <Check data={data} base={familyEdit.recipe} note={null} editingId={familyEdit.recipe.id} onDone={onDone} family={familyEdit.save} />;
  if (start === 'browse' && base === null)
    return (
      <>
        <BrowserScreen
          initialUrl={browseUrl}
          onClose={() => setStart('link')}
          importHtml={(h, u) => importer.importHtml(h, u)}
          addLabel={dest.target.kind === 'me' ? null : `Add to ${ImportDestinations.label(dest.target)}`}
          errorMessage={(e) => IMPORT_ERROR_MESSAGES[e]}
          onReview={(r) =>
            new Promise<{ id: string | null; said: string } | null>((done) =>
              setReview({ recipe: draftToRecipe(r.parsed.draft, importExtras(r.parsed)), note: missingNote(r.parsed.missing), done }),
            )
          }
          onOpenRecipe={(id) => onDone(id)}
          onWriteOwn={() => setStart('own')}
          onSnap={advancedOn && !AdvancedFeatures.parse(advancedOff).has('snap') ? () => setStart('snap') : null}
          onImportLink={(u) => {
            setHanded((h) => ({ url: u, n: (h?.n ?? 0) + 1 }));
            setStart('link');
          }}
        />
        <Modal visible={review !== null} animationType="slide" onRequestClose={() => {
          // Android's Back over the Check screen: its own back arrow's (asks before throwing the import away).
          if (innerBack()) return;
          review?.done(null);
          setReview(null);
        }}>
          <AboveNavBar>
          {review !== null && (
            <Check
              data={data}
              base={review.recipe}
              note={review.note}
              editingId={null}
              dest={dest}
              onDone={(saved, said) => {
                review.done(saved === null && said === undefined ? null : { id: saved, said: said ?? '' });
                setReview(null);
              }}
            />
          )}
          </AboveNavBar>
        </Modal>
      </>
    );
  if (base !== null) return <Check data={data} base={base.recipe} note={base.note} editingId={editing === null ? null : editingId} onDone={onDone} dest={editing === null ? dest : undefined} />;
  if (start === 'link')
    return (
      <ImportLink
        key={handed === null ? 'link' : `link-${handed.n}`}
        initialUrl={handed?.url ?? initialUrl ?? ''}
        initialCaption={handed === null ? initialCaption : null}
        dest={dest}
        onClose={up}
        onWriteOwn={() => {
          setCaptionOf(null);
          setStart('own');
        }}
        onPasteCaption={(post) => {
          setCaptionOf(post);
          setStart('own');
        }}
        onSnap={() => setStart('snap')}
        onNext={(recipe, note) => setBase({ recipe, note })}
        onBrowse={(typed) => {
          setBrowseUrl(typed);
          setStart('browse');
        }}
      />
    );
  if (start === 'file') return <ImportFileScreen data={data} onClose={up} shared={initialFile ?? null} ai={ai} dest={dest} />;
  if (start === 'snap')
    return <SnapScreen data={data} ai={ai ?? null} mode="cookbook" onBack={up} onDraft={(recipe) => setBase({ recipe, note: null })} />;
  if (start === 'own') return <WriteOwn source={captionOf} onClose={up} onNext={(recipe) => setBase({ recipe, note: null })} />;
  if (start === 'memory') return <FromMemory data={data} dest={dest} onClose={up} onDone={onDone} />;
  return <Choose data={data} ai={ai ?? null} dest={dest} onClose={() => onDone(null)} onPick={setStart} />;
}

function Choose({ data, ai, dest, onClose, onPick }: { data: DataContainer; ai: AiGate | null; dest: DestinationPick; onClose: () => void; onPick: (s: Start) => void }) {
  const t = useTheme();
  // Todd's change (1.0.15): a handwritten card needs Advanced features, so it goes while they are off.
  const advancedOn = useStateFlow(data.settings.advancedFeaturesEnabled);
  const advancedOff = useStateFlow(data.settings.advancedOff);
  const snapOn = advancedOn && !AdvancedFeatures.parse(advancedOff).has('snap') && ai !== null;
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Add a recipe" onBack={onClose} />
      <View style={styles.body}>
        <DestinationRow pick={dest} />
        {/* Todd (2026-12-07, "simplify" #2): plain names for the ways in. The web one searches words or imports a link;
            one photo option, whose screen picks a cookbook page or (with advanced features on) a handwritten card. */}
        <AddOption label="From the web" note="Search for a recipe, or paste a link" onPress={() => onPick('link')} />
        <AddOption label="From a photo" note={snapOn ? 'A cookbook page or a handwritten card; keeps the photo' : 'A cookbook page, read on your phone; keeps the photo'} onPress={() => onPick('snap')} />
        <AddOption label="Write my own" note="Type it or paste it in one box" onPress={() => onPick('own')} />
        {/* Todd (2026-12-24): "type the name of the recipe and don't do ingredients or anything". */}
        <AddOption label="Meals from memory" note="Just the name, for a meal you know by heart" onPress={() => onPick('memory')} />
        <AddOption label="Import from another app" note="Any file with recipes in it: Coquina works out what is inside" onPress={() => onPick('file')} />
      </View>
    </View>
  );
}

function AddOption({ label, note, onPress }: { label: string; note: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint={note} style={{ paddingVertical: 12, paddingHorizontal: 16, borderRadius: 16, backgroundColor: t.surfaceContainerHigh }}>
      <Text style={{ color: t.onSurface, fontSize: 16, fontWeight: '600' }}>{label}</Text>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{note}</Text>
    </Pressable>
  );
}

const importer = new WebRecipeImporter();

/** A Facebook, TikTok or Instagram post a recipe came from. */
interface PostSource {
  readonly url: string;
  readonly site: SocialSite;
}

// Search for recipes (Todd 2026-12-05; was "Import a recipe"): what the person types is searched for on Google in the
// phone's own browser ("waffles" -> "waffles recipes"), and the recipe page they find comes back through Share ->
// Coquina, which opens this screen on that link and reads it straight away. A link typed or pasted here is imported as
// before, and Browse still opens Coquina's own recipe-site browser.
function ImportLink({
  initialUrl,
  initialCaption,
  dest,
  onClose,
  onWriteOwn,
  onPasteCaption,
  onSnap,
  onNext,
  onBrowse,
}: {
  initialUrl: string;
  /** The caption shared along with a post's link, when the other app handed one over. */
  initialCaption: string | null;
  dest: DestinationPick;
  onClose: () => void;
  onWriteOwn: () => void;
  /** A post with no recipe we could read: paste its caption, keeping the post as the source. */
  onPasteCaption: (post: PostSource) => void;
  /** The recipe is only on screen in the video: a screenshot through the photo import. */
  onSnap: () => void;
  onNext: (r: Recipe, note: string | null) => void;
  /** Todd's change (1.0.17): open the in-app browser (its only way in), on the link typed here if there is one. */
  onBrowse: (typed: string | null) => void;
}) {
  const t = useTheme();
  const [url, setUrl] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<ImportError | null>(null);
  /** A Facebook, TikTok or Instagram post that needs a choice or gave no recipe (Todd 2026-12-29). */
  const [post, setPost] = useState<{ out: PostOutcome; from: PostSource } | null>(null);
  /** The words last searched for: the steps for coming back with a recipe show under the box. */
  const [searched, setSearched] = useState<string | null>(null);
  const [noBrowser, setNoBrowser] = useState(false);
  const run = useRef(0);
  const what = searchOrLink(url);

  const takeCaption = (out: PostOutcome & { kind: 'recipe' }): void =>
    onNext(draftToRecipe(out.recipe.draft, { sourceUrl: out.recipe.sourceUrl, sourceName: out.recipe.sourceName }), out.note);
  const importLink = async (link: string, caption: string | null = null): Promise<void> => {
    const mine = ++run.current;
    setLoading(true);
    setFailed(null);
    setPost(null);
    try {
      // A post is not a recipe page: its caption is read (from the share, or from the site where it shows one to
      // anyone), and only what the caption wrote becomes the draft.
      const site = SocialPosts.siteOf(link);
      if (site !== null) {
        const out = await importPost({ url: link, site, caption });
        if (run.current !== mine) return;
        if (out.kind === 'recipe' && out.recipeLink === null) takeCaption(out);
        else setPost({ out, from: { url: link, site } });
        return;
      }
      const r = await importer.import(link, () => run.current !== mine);
      if (run.current !== mine) return;
      if (r.kind === 'failure') setFailed(r.error);
      else onNext(draftToRecipe(r.parsed.draft, importExtras(r.parsed)), missingNote(r.parsed.missing));
    } catch {
      // cancelled
    } finally {
      if (run.current === mine) setLoading(false);
    }
  };
  const go = (): void => {
    if (what === null || loading) return;
    if (what.kind === 'link') {
      void importLink(what.url, SocialPosts.shared(url)?.caption ?? null);
      return;
    }
    setNoBrowser(false);
    setSearched(url.trim());
    void Linking.openURL(what.url).catch(() => setNoBrowser(true));
  };
  // A link shared into Coquina (Share -> Coquina from the browser) is read at once: the person already picked it.
  useEffect(() => {
    const shared = searchOrLink(initialUrl);
    if (shared !== null && shared.kind === 'link') void importLink(shared.url, initialCaption);
    // Once, for the link the screen was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const cancel = (): void => {
    run.current++;
    setLoading(false);
  };
  const shareSteps =
    Platform.OS === 'ios'
      ? 'Found one you like? Tap Share in your browser, then Coquina (under More the first time), and come back here. Or copy the page link and paste it above.'
      : 'Found one you like? In your browser tap ⋮ then Share, and pick Coquina. It comes straight back here. Or copy the page link and paste it above.';

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="From the web" onBack={onClose} />
      <FormBody>
      <FormScroll contentContainerStyle={styles.body}>
        <DestinationRow pick={dest} />
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>What do you want to make?</Text>
        <TextInput
          value={url}
          onChangeText={(s) => {
            setUrl(s);
            setFailed(null);
            setPost(null);
          }}
          editable={!loading}
          autoFocus={initialUrl === ''}
          placeholder="Waffles, or paste a recipe link"
          placeholderTextColor={t.onSurfaceVariant}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType={what?.kind === 'link' ? 'go' : 'search'}
          onSubmitEditing={go}
          accessibilityLabel="What do you want to make, or a recipe link"
          style={[styles.input, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
        />
        {loading ? (
          <View style={{ gap: space.sm }} accessibilityLiveRegion="polite">
            <Text style={{ color: t.onSurface }}>Reading the page…</Text>
            <ActivityIndicator color={t.primary} />
            <Button label="Cancel" onPress={cancel} />
          </View>
        ) : post !== null ? (
          <View style={{ gap: space.sm }} accessibilityLiveRegion="polite">
            <View style={[styles.note, { backgroundColor: t.tertiaryContainer, gap: space.xs }]}>
              <Text style={{ color: t.onSurface }}>
                {post.out.kind === 'recipe' ? 'The caption has a recipe written in it. It also links to a recipe page, which usually has the whole recipe.' : post.out.message}
              </Text>
              {post.out.kind === 'none' && post.out.recipeLink !== null && <Text style={{ color: t.onSurface }}>The caption links to a recipe page.</Text>}
              {post.out.kind === 'none' && <Text style={{ color: t.onSurface }}>{post.out.instead}</Text>}
            </View>
            {post.out.recipeLink !== null && (
              <Button
                label="Import the recipe page"
                onPress={() => {
                  const link = post.out.recipeLink!;
                  setUrl(link);
                  void importLink(link);
                }}
              />
            )}
            {post.out.kind === 'recipe' ? (
              <Button label="Use the caption" kind="outlined" onPress={() => post.out.kind === 'recipe' && takeCaption(post.out)} />
            ) : (
              <>
                <Button label="Paste the caption" kind={post.out.recipeLink === null ? 'filled' : 'outlined'} onPress={() => onPasteCaption(post.from)} />
                <Button label="Use a screenshot" kind="outlined" onPress={onSnap} />
              </>
            )}
          </View>
        ) : failed !== null ? (
          <View style={{ gap: space.sm }} accessibilityLiveRegion="polite">
            <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
              <Text style={{ color: t.onSurface }}>{IMPORT_ERROR_MESSAGES[failed]}</Text>
            </View>
            <Button label="Try again" onPress={go} />
            <Button label="Write it in instead" onPress={onWriteOwn} />
          </View>
        ) : (
          <Button label={what?.kind === 'link' ? 'Import' : 'Search'} onPress={go} kind={what === null ? 'outlined' : 'filled'} />
        )}
        {!loading && searched !== null && (
          <View style={[styles.note, { backgroundColor: t.surfaceContainerHigh, gap: space.xs }]} accessibilityLiveRegion="polite">
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>
              {noBrowser ? "Couldn't open your browser." : `Searching Google for “${searched}” in your browser.`}
            </Text>
            <Text style={{ color: t.onSurface }}>{noBrowser ? 'Try Browse below, or paste a recipe link above.' : shareSteps}</Text>
          </View>
        )}
        {!loading && <Button label="Browse" kind="outlined" onPress={() => onBrowse(url.trim() === '' ? null : url.trim())} />}
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
          {searched === null ? 'Search opens Google in your browser. Share the recipe page to Coquina and we read it, keeping the link to the original site.' : 'We read one page and keep the link to the original site.'}
        </Text>
      </FormScroll>
      </FormBody>
    </View>
  );
}

function Field({ label, value, onChange, multiline, numeric, short, error }: { label: string; value: string; onChange: (s: string) => void; multiline?: boolean; numeric?: boolean; short?: boolean; error?: string | null }) {
  const t = useTheme();
  return (
    <View style={{ flex: numeric ? 1 : undefined, gap: 4 }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={(s) => onChange(numeric ? digitsOnly(s) : s)}
        multiline={multiline}
        keyboardType={numeric ? 'number-pad' : 'default'}
        textAlignVertical={multiline ? 'top' : 'center'}
        accessibilityLabel={label}
        style={[styles.input, multiline && (short ? styles.multilineShort : styles.multiline), { color: t.onSurface, borderColor: error ? t.error : t.outlineVariant, backgroundColor: t.surface }]}
      />
      {error ? <Text style={{ color: t.error, fontSize: 13 }}>{error}</Text> : null}
    </View>
  );
}

function CourseChips({ selected, onToggle }: { selected: readonly Course[]; onToggle: (c: Course) => void }) {
  return (
    <View style={styles.chips}>
      {COURSES.map((c) => (
        <Chip key={c} label={COURSE_LABELS[c]} selected={selected.includes(c)} onPress={() => onToggle(c)} />
      ))}
    </View>
  );
}

const toggled = (list: readonly Course[], c: Course): Course[] => (list.includes(c) ? list.filter((x) => x !== c) : [...list, c]);

// Todd (2026-12-07, "simplify" #2): one box instead of "Paste it all" / "Type it in". Whatever is written or pasted
// is split into a title, ingredients and steps, and the check screen after it has every field to fix by hand.
function WriteOwn({ source = null, onClose, onNext }: { source?: PostSource | null; onClose: () => void; onNext: (r: Recipe) => void }) {
  const t = useTheme();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const dirty = text.trim() !== '';

  const confirmDiscard = (then: () => void): void =>
    Alert.alert('Discard this recipe?', 'What you wrote is not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: then },
    ]);
  const close = (): void => {
    if (!dirty) return onClose();
    confirmDiscard(onClose);
  };
  // A tab pressed asks the same as Back.
  useLeaveGuard(dirty ? confirmDiscard : null);

  const next = (): void => {
    // A caption pasted for a post: read the way a shared caption is, with the post and its creator kept as the source.
    if (source !== null) {
      const creator = SocialPosts.creatorFromUrl(source.url);
      const c = SocialPosts.draft(text, { ...source, creator });
      if (c.kind === 'recipe') return onNext(draftToRecipe(c.recipe.draft, { sourceUrl: c.recipe.sourceUrl, sourceName: c.recipe.sourceName }));
    }
    const r = writtenToRecipe(text);
    if ('error' in r) setError(r.error);
    else onNext(source === null ? r.recipe : copyRecipe(r.recipe, { sourceUrl: source.url, sourceName: SocialPosts.sourceName(source.site, SocialPosts.creatorFromUrl(source.url)) }));
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={source === null ? 'Write my own' : 'Paste the caption'} onBack={close} />
      {/* A tester's iPhone (2026-12-26): the keyboard stayed up over "Next" with no way to close it. The box now fills
          the room above the keyboard (and scrolls inside itself), and Next is pinned under it, never behind the keys. */}
      <FormBody
        footer={
          <>
            {error !== null && <Text style={{ color: t.error }}>{error}</Text>}
            <Button label="Next: check it" onPress={next} />
          </>
        }
      >
        <View style={styles.ownBox}>
          <TextInput
            value={text}
            onChangeText={(s) => {
              setText(s);
              setError(null);
            }}
            multiline
            autoFocus
            textAlignVertical="top"
            placeholder={WRITE_OWN_HINT}
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel="The recipe: title on the first line, then ingredients and steps"
            style={[styles.input, styles.fill, { color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
          />
        </View>
      </FormBody>
    </View>
  );
}

/** Todd (2026-12-02): a new recipe goes on to the box the Recipes tab shows (family, Friend Group or Cooking Class), by
 * that box's own path; it is safe in My box until the box has it. */
function sendOn(savedId: string, dest: DestinationPick, setSaving: (on: boolean) => void, onDone: (savedId: string | null, said?: string) => void): void {
  if (dest.target.kind === 'me') return onDone(savedId);
  setSaving(true);
  void dest.deliver([savedId]).then((d: ImportDelivery) => {
    setSaving(false);
    // Opened after saving only when it is still (only) in My box: not once it is in the shared box, nor for a Cooking
    // Class share (as the group's "Add a recipe and share it here" always did).
    onDone(d.inMyBox.includes(savedId) && dest.target.kind !== 'class' ? savedId : null, d.text);
  });
}

// Meals from memory (Todd, 2026-12-24): the name and nothing else. No check screen; Save puts it in the box, and Edit
// adds ingredients or steps later if they are ever wanted.
function FromMemory({ data, dest, onClose, onDone }: { data: DataContainer; dest: DestinationPick; onClose: () => void; onDone: (savedId: string | null, said?: string) => void }) {
  const t = useTheme();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The recipe this name looks like, once Save found one; the next Save goes ahead. */
  const [like, setLike] = useState<string | null>(null);
  const dirty = name.trim() !== '';
  const confirmDiscard = (then: () => void): void =>
    Alert.alert('Discard this meal?', 'It is not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: then },
    ]);
  const close = (): void => {
    if (saving) return;
    if (dirty) confirmDiscard(onClose);
    else onClose();
  };
  useLeaveGuard(dirty && !saving ? confirmDiscard : null);

  const save = (): void => {
    if (saving) return;
    const r = memoryToRecipe(name);
    if (r === null) return setError('Type the name of the meal.');
    if (like === null) {
      const found = DuplicateChecker.find(r, data.recipes.all());
      if (found !== null) return setLike(found.existing.title);
    }
    let savedId: string;
    try {
      savedId = data.recipes.save(r).id;
    } catch {
      return setError("Couldn't save that. Try again.");
    }
    sendOn(savedId, dest, setSaving, onDone);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="Meals from memory" onBack={close} />
      <FormBody>
      <FormScroll contentContainerStyle={styles.body}>
        <DestinationRow pick={dest} verb="Saving to" />
        <TextInput
          value={name}
          onChangeText={(s) => {
            setName(s);
            setError(null);
            setLike(null);
          }}
          editable={!saving}
          autoFocus
          autoCapitalize="words"
          placeholder="Grandma's meatloaf"
          placeholderTextColor={t.onSurfaceVariant}
          returnKeyType="done"
          onSubmitEditing={save}
          accessibilityLabel="Name of the meal"
          style={[styles.input, { color: t.onSurface, borderColor: error !== null ? t.error : t.outlineVariant, backgroundColor: t.surface }]}
        />
        {error !== null && <Text style={{ color: t.error }}>{error}</Text>}
        {like !== null && (
          <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]} accessibilityLiveRegion="polite">
            <Text style={{ color: t.onSurface }}>This looks like “{like}”. Save it anyway?</Text>
          </View>
        )}
        <Button label={saving ? `Sending to ${ImportDestinations.label(dest.target)}…` : like !== null ? 'Save anyway' : ImportDestinations.saveLabel(dest.target)} onPress={save} />
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Only the name is needed. You can add ingredients and steps later with Edit.</Text>
      </FormScroll>
      </FormBody>
    </View>
  );
}

function Check({
  data,
  base,
  note,
  editingId,
  onDone,
  family,
  dest,
}: {
  data: DataContainer;
  base: Recipe;
  note: string | null;
  editingId: string | null;
  onDone: (savedId: string | null, said?: string) => void;
  /** A new recipe: where it goes (saved in My box, then sent on to a shared box). */
  dest?: DestinationPick;
  /** A family recipe: saved through this (returns what to tell the person), not into My box. */
  family?: (r: Recipe) => Promise<string>;
}) {
  const [saving, setSaving] = useState(false);
  const t = useTheme();
  const [f, setF] = useState<CheckFields>(() => checkFieldsOf(base));
  const [tag, setTag] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Photos picked on this screen (copied into recipe-photos at once): the ones not kept are removed. */
  const picked = useRef<string[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const set = (patch: Partial<CheckFields>): void => setF({ ...f, ...patch });
  const dropPickedExcept = (keep: string | null): void => {
    for (const u of picked.current) if (u !== keep) dropPickedPhoto(u);
    picked.current = [];
  };
  const changePhoto = async (): Promise<void> => {
    if (photoBusy) return;
    setPhotoBusy(true);
    const uri = await pickRecipePhoto();
    setPhotoBusy(false);
    if (uri === null) return;
    picked.current.push(uri);
    setF((now) => ({ ...now, photo: uri, photoRef: null }));
  };
  const duplicate = useMemo(() => (editingId !== null ? null : DuplicateChecker.find(base, data.recipes.all())), [base, data, editingId]);
  // Bug hunt 2026-12-02: the back arrow, Android's Back and a tab press threw away an edit or a whole import without a
  // word. A new recipe (an import, a paste, a snap) is unsaved work as it stands; an edit asks only once something
  // changed (a field, a photo picked, a tag being typed).
  const isNew = editingId === null && family === undefined;
  const start = useMemo(() => JSON.stringify(checkFieldsOf(base)), [base]);
  const dirty = isNew || tag.trim() !== '' || JSON.stringify(f) !== start;
  const confirmDiscard = (then: () => void): void =>
    Alert.alert(isNew ? 'Discard this recipe?' : 'Discard changes?', isNew ? 'It is not saved.' : 'Your changes are not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          dropPickedExcept(null);
          then();
        },
      },
    ]);
  const close = (): void => {
    if (saving) return;
    if (!dirty) {
      dropPickedExcept(null);
      onDone(null);
      return;
    }
    confirmDiscard(() => onDone(null));
  };
  // A tab pressed asks the same as Back (ui/shellBar.ts).
  useLeaveGuard(dirty && !saving ? confirmDiscard : null);

  const save = (): void => {
    // A tag typed but not entered with the keyboard's Return is saved too (it was dropped without a word, though the
    // screen counted it as an unsaved change).
    const typed = tag.trim();
    const ff = typed !== '' && !f.tags.some((x) => x.toLowerCase() === typed.toLowerCase()) ? { ...f, tags: [...f.tags, typed] } : f;
    if (f.title.trim() === '') return setError('Give it a title.');
    if (missingContent(base, f, editingId)) return setError('Add an ingredient or a step.');
    if (family !== undefined) {
      if (saving) return;
      setSaving(true);
      family(checkedRecipe(base, ff, editingId)).then(
        (said) => {
          setSaving(false);
          Alert.alert('Family recipe', said);
          onDone(base.id);
        },
        (e: unknown) => {
          setSaving(false);
          setError(e instanceof Error ? e.message : "Couldn't save that. Try again.");
        },
      );
      return;
    }
    if (saving) return;
    let savedId: string;
    try {
      savedId = data.recipes.save(checkedRecipe(base, ff, editingId)).id;
      dropPickedExcept(f.photo);
    } catch {
      return setError("Couldn't save that. Try again.");
    }
    if (dest === undefined || editingId !== null) return onDone(savedId);
    sendOn(savedId, dest, setSaving, onDone);
  };
  const newHere = dest !== undefined && editingId === null && family === undefined;
  const saveLabel = saving ? (family !== undefined ? 'Saving…' : `Sending to ${dest === undefined ? 'the box' : ImportDestinations.label(dest.target)}…`) : family !== undefined ? 'Save to the family box' : editingId === null ? ImportDestinations.saveLabel(dest?.target ?? ImportDestinations.ME) : 'Save changes';

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar
        title={family !== undefined ? 'Edit family recipe' : editingId === null ? 'Check the recipe' : 'Edit recipe'}
        onBack={close}
      />
      <FormBody>
      <FormScroll contentContainerStyle={styles.body}>
        {newHere && dest !== undefined && <DestinationRow pick={dest} verb="Saving to" />}
        {note !== null && (
          <View style={[styles.note, { backgroundColor: t.surfaceContainerHigh }]}>
            <Text style={{ color: t.onSurface }}>{note}</Text>
          </View>
        )}
        {duplicate !== null && (
          <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
            <Text style={{ color: t.onSurface }}>
              {duplicate.reason === 'SAME_SOURCE_URL' ? 'You already saved this page as ' : 'This looks like '}“{duplicate.existing.title}”. Save it anyway?
            </Text>
          </View>
        )}
        {family === undefined && (
        <View style={styles.row}>
          <RecipeTile recipe={{ ...base, title: f.title, photo: f.photo, photoRef: f.photoRef }} size={72} />
          <View style={{ flex: 1, gap: space.xs }}>
            <Button label={photoBusy ? 'Adding photo…' : f.photo !== null || f.photoRef !== null ? 'Change photo' : 'Add a photo'} kind="outlined" onPress={() => void changePhoto()} />
            {(f.photo !== null || f.photoRef !== null) && (
              <Button label="Remove photo" kind="outlined" onPress={() => set({ photo: null, photoRef: null })} />
            )}
          </View>
        </View>
        )}
        <Field label="Title" value={f.title} onChange={(title) => set({ title })} />
        <Field label="Source" value={f.source} onChange={(source) => set({ source })} />
        <Field label="About this recipe" value={f.description} onChange={(description) => set({ description })} multiline short />
        <View style={styles.row}>
          <Field label="Prep" value={f.prep} onChange={(prep) => set({ prep })} numeric />
          <Field label="Cook" value={f.cook} onChange={(cook) => set({ cook })} numeric />
          <Field label="Total" value={f.total} onChange={(total) => set({ total })} numeric />
          <Field label="Serves" value={f.servings} onChange={(servings) => set({ servings })} numeric />
        </View>
        <CourseChips selected={f.courses} onToggle={(c) => set({ courses: toggled(f.courses, c) })} />
        <Field label={`Ingredients (${lineItems(f.ingredients).length})`} value={f.ingredients} onChange={(ingredients) => set({ ingredients })} multiline />
        {/* Todd (2026-12-07): the Optional section. Move a line between the two boxes to make it optional or not. */}
        <Field label={`Optional ingredients (${lineItems(f.optional ?? '').length})`} value={f.optional ?? ''} onChange={(optional) => set({ optional })} multiline short />
        <Field label={`Steps (${lineItems(f.steps).length})`} value={f.steps} onChange={(steps) => set({ steps })} multiline />
        {family === undefined && <Field label="Notes" value={f.notes} onChange={(notes) => set({ notes })} multiline short />}
        <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Tags</Text>
        <View style={styles.chips}>
          {f.tags.map((x) => (
            <Chip key={x} label={`${x} ✕`} selected onPress={() => set({ tags: f.tags.filter((y) => y !== x) })} />
          ))}
        </View>
        <View style={styles.row}>
          <TextInput
            value={tag}
            onChangeText={setTag}
            onSubmitEditing={() => {
              const n = tag.trim();
              if (n !== '' && !f.tags.some((x) => x.toLowerCase() === n.toLowerCase())) set({ tags: [...f.tags, n] });
              setTag('');
            }}
            placeholder="Add a tag"
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { flex: 1, color: t.onSurface, borderColor: t.outlineVariant, backgroundColor: t.surface }]}
          />
        </View>
        {error !== null && <Text style={{ color: t.error }}>{error}</Text>}
        <Button label={saveLabel} onPress={save} />
      </FormScroll>
      </FormBody>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  ownBox: { flex: 1, padding: space.lg },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 3 },
  row: { flexDirection: 'row', gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  input: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  multiline: { minHeight: 140 },
  multilineShort: { minHeight: 72 },
  note: { borderRadius: radius.md, padding: space.md },
});
