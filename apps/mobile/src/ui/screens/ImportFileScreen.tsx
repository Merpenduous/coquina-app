// Import from a file (Flutter features/importfile: import_file_controller.dart + import_file_screen.dart). Any export
// file: it is copied into private storage, recognised by its content (RecipeFileImporter), shown with what the box
// already has left unticked, and only when confirmed handed to FileImports, which goes on if this screen is left. A
// Recipe Keeper export can also put photos back onto recipes that lost them. Undo of recent imports is on the first page.
//
// Not here yet: learning an unknown layout with advanced features (Flutter 1.0.11 LearnedFormatBook), and merging a
// Coquina export's stores (this app has no store book yet). Each row shows the recipe's first photo from the file.
import {
  COURSE_LABELS,
  FileImports,
  LearnedFormat,
  readLearnedBounded,
  type AiGate,
  ImportDuplicates,
  ImportFormats,
  newId,
  RecipeFileImporter,
  RecipeKeeperMapper,
  RecipeKeeperPhotoMatcher,
  REFUSAL_MESSAGES,
  type DataContainer,
  type FileImportResult,
  type ImportBatch,
  type ImportDuplicate,
  type ImportedRecipe,
  type ImportFormat,
  type ImportRun,
  type ImportSession,
  type ImportUndo,
  type PhotoRestorePlan,
  type Recipe,
  type SkippedRecipe,
  MutableStateFlow,
  type FamilyBox,
} from '@coquina/core';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../typography';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { Intake, type SharedFile } from '../../../modules/coquina-intake';
import { applyCoquinaExtras, fileImportsFor, importCopiesDir } from '../../services/fileImports';
import { learnedFormats } from '../../services/learnedFormats';
import { useStateFlow } from '../hooks';
import { BackBar, Button, Chip } from '../components';
import { currentBox } from '../boxChoice';
import { radius, space, useTheme } from '../theme';

import { Checkbox, PickMenu } from '../faces';

const GONE = "We couldn't open that file. It may have been moved or deleted. Choose it again.";

const recipesText = (n: number): string => (n === 1 ? '1 recipe' : `${n} recipes`);
const few = <T,>(list: readonly T[], n: number, text: (t: T) => string): string => list.slice(0, n).map(text).join('\n') + (list.length > n ? `\nand ${list.length - n} more` : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateOf = (at: number): string => {
  const d = new Date(at);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
};
export const undoText = (u: ImportUndo): string => {
  const out = u.removed === 1 ? '1 recipe was taken out again.' : `${u.removed} recipes were taken out again.`;
  return u.leftAlone === 0 ? out : `${out} ${recipesText(u.leftAlone)} changed since, so kept.`;
};
const duplicateText = (d: ImportDuplicate): string => {
  if (d.kind === 'IN_FILE') return `Twice in this file: ${d.first.title}`;
  switch (d.reason) {
    case 'SAME_IMPORT':
      return 'Already imported';
    case 'SAME_LINK':
      return `You have one from this link: ${d.recipe.title}`;
    case 'SAME_TITLE':
      return 'You have one with this name';
    case 'SIMILAR':
      return `Much like one you have: ${d.recipe.title}`;
  }
};
const yieldUi = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

interface Row {
  readonly recipe: ImportedRecipe;
  readonly duplicate: ImportDuplicate | null;
  readonly tags: readonly string[];
}

interface Preview {
  readonly kind: 'Preview';
  readonly headline: string;
  readonly unsure: boolean;
  readonly testedNote: string | null;
  readonly format: ImportFormat;
  readonly rows: readonly Row[];
  readonly checked: ReadonlySet<string>;
  readonly open: ReadonlySet<string>;
  readonly warnings: readonly string[];
  readonly skipped: readonly SkippedRecipe[];
  readonly alternatives: readonly ImportFormat[];
  readonly chosen: boolean;
  readonly inBox: number;
  readonly inFile: number;
  readonly fresh: ReadonlySet<string>;
  readonly photos: number;
  readonly extraPhotos: boolean;
  readonly restore: PhotoRestorePlan;
  readonly restoring: boolean;
  readonly restored: number | null;
  readonly restoreFailed: readonly string[];
}

type State =
  | { readonly kind: 'Start'; readonly message: string | null }
  | { readonly kind: 'Reading' }
  | { readonly kind: 'Refused'; readonly message: string; readonly detail: string | null; readonly canTreatAsText: boolean; readonly chosen: boolean; readonly canLearn?: boolean }
  | Preview
  | { readonly kind: 'HandedOver' };

/** The private copy of the picked file, and the folder the importer may work in. */
interface Copy {
  readonly path: string;
  readonly name: string;
  readonly workDir: string;
}

const release = (c: Copy | null): void => {
  if (c === null) return;
  for (const p of [c.path, c.workDir]) {
    try {
      if (expoFiles.exists(p)) expoFiles.delete(p);
    } catch {
      // File.delete() returns false
    }
  }
};

const workDirOf = (path: string): string => {
  const dot = path.lastIndexOf('.');
  return `${dot > path.lastIndexOf('/') ? path.substring(0, dot) : path}-work`;
};

/** The biggest file copied in: a Coquina export with every photo can be far bigger than other files, and it is read
 * piece by piece (the importer still refuses anything else over 250 MB). */
const MAX_COPY_BYTES = 0xffffffff;

/** Copies a picked (or shared) file into cacheDir/file-import, as `<id>.<ext>`, file to file (never through memory). */
function copyIn(uri: string, displayName: string): Copy | 'TOO_BIG' | 'FAILED' {
  try {
    const src = new File(uri);
    const size = src.size ?? 0;
    if (size > MAX_COPY_BYTES) return 'TOO_BIG';
    const dot = displayName.lastIndexOf('.');
    const raw = dot < 0 ? '' : displayName.substring(dot + 1).toLowerCase();
    const ext = /^[a-z0-9]{1,16}$/.test(raw) ? raw : 'bin';
    const id = newId();
    const dir = importCopiesDir();
    const c: Copy = { path: `${dir}/${id}.${ext}`, name: displayName.length > 200 ? displayName.substring(0, 200) : displayName, workDir: `${dir}/${id}-work` };
    expoFiles.mkdirs(dir);
    src.copySync(new File(`file://${encodeURI(c.path)}`), { overwrite: true });
    try {
      if (uri.includes('/cache/')) src.delete(); // the picker's own cache copy
    } catch {
      // kept by the system
    }
    return c;
  } catch {
    return 'FAILED';
  }
}

/** Drops what a closed app left behind in the copy folder, except the copy in use. */
function sweep(keep: Copy | null): void {
  const dir = importCopiesDir();
  try {
    for (const n of expoFiles.list(dir)) {
      const p = `${dir}/${n}`;
      if (keep !== null && (p === keep.path || p === keep.workDir)) continue;
      try {
        expoFiles.delete(p);
      } catch {
        // deleteRecursively() returns false
      }
    }
  } catch {
    // listFiles() returns null
  }
}

function previewOf(s: ImportSession, chosen: boolean, box: readonly Recipe[], learnedName: string | null = null): Preview {
  const dups = ImportDuplicates.find(s.recipes, box);
  const rows: Row[] = s.recipes.map((r) => ({
    recipe: r,
    duplicate: dups.get(r.key) ?? null,
    tags: r.recipeKeeper !== null ? [...RecipeKeeperMapper.coursesOf(r.recipeKeeper).map((c) => COURSE_LABELS[c]), ...RecipeKeeperMapper.tagsOf(r.recipeKeeper)] : r.tags,
  }));
  const rks = s.recipes.map((r) => r.recipeKeeper).filter((x): x is NonNullable<typeof x> => x !== null);
  const fresh = new Set(rows.filter((it) => it.duplicate === null).map((it) => it.recipe.key));
  let tested = ImportFormats.testedNote(s.format);
  if (tested === null) {
    for (const r of s.recipes) {
      tested = ImportFormats.testedNote(r.format);
      if (tested !== null) break;
    }
  }
  const alternatives: ImportFormat[] = [];
  for (const f of [...s.alternatives, ...(s.certainty === 'UNSURE' && !chosen ? (['PLAIN_TEXT'] as const) : [])]) {
    if (f !== s.format && !alternatives.includes(f)) alternatives.push(f);
  }
  return {
    kind: 'Preview',
    // Todd's change (1.0.11): "Recognized as <format> (learned)".
    headline: learnedName !== null ? `Recognized as ${learnedName} (learned), ${s.recipes.length === 1 ? '1 recipe' : `${s.recipes.length} recipes`}` : s.headline,
    unsure: learnedName === null && s.certainty === 'UNSURE',
    testedNote: tested,
    format: s.format,
    rows,
    checked: new Set(fresh),
    // A guess is shown in full: it can't be judged by its name.
    open: new Set(rows.filter((it) => it.recipe.needsReview).map((it) => it.recipe.key)),
    warnings: s.warnings,
    skipped: s.skipped,
    alternatives: learnedName !== null ? [] : alternatives,
    chosen,
    inBox: rows.filter((it) => it.duplicate?.kind === 'IN_BOX').length,
    inFile: rows.filter((it) => it.duplicate?.kind === 'IN_FILE').length,
    fresh,
    photos: s.photoCount,
    extraPhotos: rows.some((it) => it.recipe.photos.length > 1),
    restore: rks.length === 0 ? { matches: [], unsure: [] } : RecipeKeeperPhotoMatcher.plan(rks, box),
    restoring: false,
    restored: null,
    restoreFailed: [],
  };
}

/** Learned formats read files up to this size (they read the whole text at once). */
const LEARNED_MAX_BYTES = 8 << 20;
const LEARN_FAILED = "Couldn't work out this file's layout. Try exporting it another way, or read it as plain text.";

/** The file's text, or null when it is too big or can't be read. */
function textOf(path: string): string | null {
  try {
    const bytes = expoFiles.read(path);
    if (bytes === null || bytes.length > LEARNED_MAX_BYTES) return null;
    const t = new TextDecoder().decode(bytes);
    return t.startsWith('\uFEFF') ? t.substring(1) : t;
  } catch {
    return null;
  }
}

const NOT_IN_FAMILY = new MutableStateFlow(false);

export function ImportFileScreen({ data, onClose, shared, ai = null, familyBox = null }: { data: DataContainer; onClose: () => void; shared?: SharedFile | null; ai?: AiGate | null; familyBox?: FamilyBox | null }) {
  // Todd (2026-12-01): where the recipes go. The family box gets them through the same path as Move to family
  // (duplicates checked, the owner approves a member's, photos go along), so no second copy stays in My box.
  const familyActive = useStateFlow(familyBox?.active ?? NOT_IN_FAMILY);
  const [dest, setDest] = useState<'me' | 'family'>(() => (currentBox.value === 'family' && familyBox?.active.value === true ? 'family' : 'me'));
  const sentBatch = useRef<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [sentText, setSentText] = useState<string | null>(null);
  const [boxMenu, setBoxMenu] = useState(false);
  const advancedOn = useStateFlow(data.settings.advancedFeaturesEnabled);
  const canAsk = ai !== null && advancedOn;
  const t = useTheme();
  const imports = fileImportsFor(data);
  const [state, setState] = useState<State>({ kind: 'Start', message: null });
  const copy = useRef<Copy | null>(null);
  const session = useRef<ImportSession | null>(null);
  const job = useRef(0);
  const run = useSyncExternalStore(
    (f) => imports.listen(f),
    () => imports.run,
  );
  const history = useSyncExternalStore(
    (f) => imports.listen(f),
    () => imports.history,
  );

  const discard = (): void => {
    job.current++;
    try {
      session.current?.close();
    } catch {
      // already closed
    }
    session.current = null;
    release(copy.current);
    copy.current = null;
  };

  useEffect(() => {
    imports.load();
    if (shared) void readShared(shared);
    return () => discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const read = async (format: ImportFormat | null): Promise<void> => {
    const c = copy.current;
    if (c === null) return;
    try {
      session.current?.close();
    } catch {
      // already closed
    }
    session.current = null;
    setState({ kind: 'Reading' });
    const me = ++job.current;
    await yieldUi();
    if (job.current !== me) return;
    try {
      if (imports.run === null || imports.run.result !== null) sweep(c); // never the copy of an import still going on
      const outcome = new RecipeFileImporter(expoFiles).open(c.path, c.name, c.workDir, { treatAs: format, cancelled: () => job.current !== me });
      if (job.current !== me) {
        if (outcome.kind === 'Ready') outcome.session.close();
        return;
      }
      if (outcome.kind === 'Cancelled') return;
      if (outcome.kind === 'Refused') {
        // Todd's change (1.0.11): before saying no, a format learned before may read it.
        const learnable = outcome.canTreatAsText && (outcome.reason === 'UNKNOWN' || outcome.reason === 'NO_RECIPES');
        const learned = format === null && learnable ? await tryLearned(c, me, null) : null;
        if (job.current !== me) {
          learned?.session.close();
          return;
        }
        if (learned !== null) {
          session.current = learned.session;
          setState(previewOf(learned.session, false, data.recipes.all(), learned.name));
          return;
        }
        setState({ kind: 'Refused', message: REFUSAL_MESSAGES[outcome.reason], detail: outcome.detail, canTreatAsText: outcome.canTreatAsText, chosen: format !== null, canLearn: format === null && learnable });
        return;
      }
      session.current = outcome.session;
      setState(previewOf(outcome.session, format !== null, data.recipes.all()));
    } catch {
      if (job.current === me) setState({ kind: 'Start', message: GONE });
    }
  };

  /** A learned format (or fresh, just learned) reads the file; its recipes go through the built-in schema.org reader,
   * so the preview, duplicates and import are the usual ones. Null = no learned format reads it. */
  const tryLearned = async (c: Copy, me: number, fresh: LearnedFormat | null): Promise<{ session: ImportSession; name: string } | null> => {
    const t = textOf(c.path);
    if (t === null || job.current !== me) return null;
    const m = fresh ?? (await learnedFormats().match(c.name, t));
    if (m === null || job.current !== me) return null;
    const got = readLearnedBounded(m, t);
    if (got.length === 0) return null;
    const json = `${c.workDir}/learned-${Date.now()}.json`;
    expoFiles.mkdirs(c.workDir);
    expoFiles.write(json, new TextEncoder().encode(LearnedFormat.schemaOrgFile(got)));
    const again = new RecipeFileImporter(expoFiles).open(json, `${c.name}.json`, c.workDir, { treatAs: 'SCHEMA_ORG', cancelled: () => job.current !== me });
    return again.kind === 'Ready' ? { session: again.session, name: m.formatName } : null;
  };

  /** Todd's change (1.0.11): "Learn this layout". The answer is a mapping, checked here against the recipes advanced
   * features found; kept (on this phone and for everyone) only when it reads them the same way. */
  const learn = async (): Promise<void> => {
    const c = copy.current;
    if (state.kind !== 'Refused' || c === null || ai === null) return;
    const was = state;
    const refuse = (message: string, canLearn = false): void => setState({ kind: 'Refused', message, detail: null, canTreatAsText: was.canTreatAsText, chosen: false, canLearn });
    setState({ kind: 'Reading' });
    const me = ++job.current;
    await yieldUi();
    try {
      const t = textOf(c.path);
      if (t === null) return refuse(LEARN_FAILED);
      const r = await ai.ask('LEARN_FORMAT', JSON.stringify({ fileName: c.name, sample: t.length > 30000 ? t.substring(0, 30000) : t }));
      if (job.current !== me) return;
      if (r.kind === 'LimitReached') return refuse(r.message);
      if (r.kind === 'Error') return refuse(r.message, true);
      let answer: unknown = null;
      try {
        answer = JSON.parse(r.text);
      } catch {
        answer = null;
      }
      const m = LearnedFormat.fromJson(answer);
      const read = m === null ? [] : readLearnedBounded(m, t);
      if (m === null || !LearnedFormat.agrees(read, LearnedFormat.answerRecipes(answer))) return refuse(LEARN_FAILED);
      await learnedFormats().keep(m);
      const got = await tryLearned(c, me, m);
      if (job.current !== me) {
        got?.session.close();
        return;
      }
      if (got === null) return refuse(LEARN_FAILED);
      session.current = got.session;
      setState(previewOf(got.session, false, data.recipes.all(), got.name));
    } catch {
      if (job.current === me) refuse(LEARN_FAILED);
    }
  };

  const readUri = async (uri: string, name: string): Promise<void> => {
    discard();
    setState({ kind: 'Reading' });
    await yieldUi();
    const c = copyIn(uri, name);
    if (c === 'TOO_BIG') return setState({ kind: 'Refused', message: REFUSAL_MESSAGES.TOO_BIG, detail: null, canTreatAsText: false, chosen: false });
    if (c === 'FAILED') return setState({ kind: 'Start', message: GONE });
    copy.current = c;
    await read(null);
  };

  /** A file shared or opened with Coquina: copied natively first (its read grant is this activity's). */
  const readShared = async (f: SharedFile): Promise<void> => {
    discard();
    setState({ kind: 'Reading' });
    const me = job.current;
    const r = await Intake.copyFile(f.uri, importCopiesDir(), MAX_COPY_BYTES);
    if (job.current !== me) {
      if (r.kind === 'ok') release({ path: r.path, name: '', workDir: workDirOf(r.path) });
      return;
    }
    if (r.kind === 'tooBig') return setState({ kind: 'Refused', message: REFUSAL_MESSAGES.TOO_BIG, detail: null, canTreatAsText: false, chosen: false });
    if (r.kind === 'failed') return setState({ kind: 'Start', message: GONE });
    copy.current = { path: r.path, name: r.name || f.name, workDir: workDirOf(r.path) };
    await read(null);
  };

  const choose = async (): Promise<void> => {
    // The picker shows everything: what a file is, is decided by its content.
    const r = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
    const asset = r.canceled ? null : (r.assets?.[0] ?? null);
    if (asset === null) return;
    await readUri(asset.uri, asset.name ?? 'file');
  };

  const cancelReading = (): void => {
    discard();
    setState({ kind: 'Start', message: null });
  };

  const setPreview = (change: (p: Preview) => Preview): void => setState((s) => (s.kind === 'Preview' ? change(s) : s));

  /** The first photo of a row as a file the Image can show (Flutter thumbnail): a small LRU, so a long list never
   * holds every photo at once. Null = nothing to show (the letter tile). The files go with the copy's work folder. */
  const thumbs = useRef<{ session: ImportSession | null; files: Map<string, string | null>; n: number }>({ session: null, files: new Map(), n: 0 });
  const thumb = (r: ImportedRecipe): string | null => {
    const open = session.current;
    const c = copy.current;
    const photo = r.photos[0];
    if (photo === undefined || open === null || c === null) return null;
    const cache = thumbs.current;
    if (cache.session !== open) {
      cache.session = open;
      cache.files = new Map();
    }
    if (cache.files.has(r.key)) {
      const hit = cache.files.get(r.key) ?? null;
      cache.files.delete(r.key);
      cache.files.set(r.key, hit);
      return hit;
    }
    let uri: string | null = null;
    try {
      const bytes = open.photoBytes(photo);
      if (bytes !== null) {
        const path = `${c.workDir}/thumbs/${++cache.n}.img`;
        expoFiles.write(path, bytes);
        uri = `file://${path}`;
      }
    } catch {
      uri = null;
    }
    cache.files.set(r.key, uri);
    while (cache.files.size > THUMB_CACHE) {
      const [oldest, old] = cache.files.entries().next().value as [string, string | null];
      cache.files.delete(oldest);
      if (old !== null) {
        try {
          expoFiles.delete(old.substring('file://'.length));
        } catch {
          // a cache file
        }
      }
    }
    return uri;
  };

  const importChecked = (): void => {
    if (state.kind !== 'Preview' || state.restoring) return;
    const open = session.current;
    if (open === null) return;
    const picked = state.rows.filter((it) => state.checked.has(it.recipe.key));
    if (picked.length === 0) return;
    const recipes = picked.map((it) => it.recipe);
    const c = copy.current;
    const now = state;
    const started = imports.start({
      session: open,
      recipes,
      leftOut: state.rows.length - picked.length,
      label: FileImports.label(state.format, picked.length),
      onFinished: () => release(c),
      afterSave:
        state.format === 'COQUINA'
          ? (ids) => {
              const alreadyHere = new Map<string, string>();
              for (const r of now.rows) {
                const cq = r.recipe.coquina;
                if (cq !== null && r.duplicate?.kind === 'IN_BOX' && !ids.has(r.recipe.key)) alreadyHere.set(cq.recipe.id, r.duplicate.recipe.id);
              }
              applyCoquinaExtras(data, open, recipes, ids, alreadyHere);
            }
          : undefined,
    });
    if (!started) return;
    session.current = null;
    copy.current = null;
    setState({ kind: 'HandedOver' });
  };

  /** Recipe Keeper: the file's photos go back onto recipes that lost theirs; nothing else about them changes. */
  const restorePhotos = async (): Promise<void> => {
    if (state.kind !== 'Preview' || state.restoring || state.restore.matches.length === 0) return;
    const open = session.current;
    if (open === null) return;
    const matches = state.restore.matches;
    setPreview((p) => ({ ...p, restoring: true }));
    await yieldUi();
    let restored = 0;
    const failed: string[] = [];
    for (const m of matches) {
      let path: string | null = null;
      try {
        const bytes = open.photoBytesOf(m.from);
        if (bytes === null) failed.push(m.recipe.title);
        else {
          path = `${phonePaths().recipePhotosDir}/${newId()}.jpg`;
          expoFiles.write(path, bytes);
          if (data.recipes.restorePhoto(m.recipe.id, path)) restored++;
          else expoFiles.delete(path);
        }
      } catch {
        try {
          if (path !== null && expoFiles.exists(path)) expoFiles.delete(path);
        } catch {
          // File.delete() returns false
        }
        failed.push(m.recipe.title);
      }
    }
    setPreview((p) => {
      const rks = p.rows.map((r) => r.recipe.recipeKeeper).filter((x): x is NonNullable<typeof x> => x !== null);
      return { ...p, restoring: false, restored: (p.restored ?? 0) + restored, restoreFailed: failed, restore: RecipeKeeperPhotoMatcher.plan(rks, data.recipes.all()) };
    });
  };

  const askUndo = (b: ImportBatch): void => {
    Alert.alert(`Take out ${recipesText(b.items.length)}?`, `${b.label}, imported ${dateOf(b.at)}. The ones you changed since stay. This can't be taken back, but you can import the file again.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Take out',
        style: 'destructive',
        onPress: () => {
          try {
            const u = imports.undo(b.id);
            setUndone(u);
          } catch {
            setUndone(null);
            Alert.alert("The undo didn't work. Try again.");
          }
        },
      },
    ]);
  };
  const [undone, setUndone] = useState<ImportUndo | null>(null);

  // Imported into the family box: the batch goes there (a move), once, when the import has finished.
  useEffect(() => {
    const r = run?.result ?? null;
    if (familyBox === null || dest !== 'family' || r === null || r.cancelled || r.error !== null || r.batchId === null) return;
    if (sentBatch.current === r.batchId) return;
    sentBatch.current = r.batchId;
    const batch = history.batches.find((b) => b.id === r.batchId);
    const ids = batch === undefined ? [] : batch.items.map((it) => it.id);
    if (ids.length === 0) return;
    setSending(`Sending to the family box: 0 of ${ids.length}…`);
    familyBox.add(ids, { move: true, onProgress: (d, n) => setSending(`Sending to the family box: ${d} of ${n}…`) }).then(
      (sum) => {
        setSending(null);
        const bits: string[] = [];
        if (sum.added + sum.updated > 0) bits.push(`${recipesText(sum.added + sum.updated)} added to the family box.`);
        if (sum.pending > 0) bits.push(`${recipesText(sum.pending)} sent to the family's owner for approval; they stay in My box until then.`);
        if (sum.duplicates.length > 0) bits.push(`${recipesText(sum.duplicates.length)} already in the family box, so they stayed in My box.`);
        if (sum.photoKept.length > 0) bits.push(`${recipesText(sum.photoKept.length)} stayed in My box too: their photos couldn't be read.`);
        if (sum.failed > 0) bits.push(`${recipesText(sum.failed)} didn't go; they're in My box. Use Select, Move to family to try again.`);
        setSentText(bits.join(' ') || 'Done.');
      },
      (e: unknown) => {
        setSending(null);
        setSentText(`They're in My box: ${e instanceof Error ? e.message : "the family box couldn't be reached"}. Use Select, Move to family later.`);
      },
    );
  }, [run, dest, familyBox, history]);

  // An import that is going on (or just finished) is what this screen shows, whatever else it was doing.
  if (run !== null && (state.kind === 'HandedOver' || state.kind === 'Start')) {
    return (
      <View style={[styles.fill, { backgroundColor: t.surface }]}>
        <BackBar title="Import" onBack={onClose} />
        {(sending !== null || sentText !== null) && (
          <View style={[styles.pad, { paddingBottom: 0 }]}>
            {sending !== null ? <Note bold="Family box" text={sending} /> : <Note bold="Family box" text={sentText ?? ''} />}
          </View>
        )}
        <RunView run={run} canUndo={run.result?.batchId != null && imports.undoable(history).some((b) => b.id === run.result?.batchId)} onCancel={() => imports.cancel()} onUndo={() => {
          const b = imports.undoable(history).find((it) => it.id === run.result?.batchId);
          if (b !== undefined) askUndo(b);
        }} onDone={() => {
          imports.dismiss();
          setState({ kind: 'Start', message: null });
          onClose();
        }} />
      </View>
    );
  }

  let body: React.ReactNode;
  switch (state.kind) {
    case 'Start':
    case 'HandedOver': {
      const recent = imports.undoable(history);
      body = (
        <ScrollView contentContainerStyle={styles.pad}>
          {state.kind === 'Start' && state.message !== null && <Note text={state.message} warn />}
          {/* Todd (2026-12-01): "at the top of import, give a button for 'select recipe box'". */}
          <Pressable
            onPress={() => setBoxMenu(true)}
            accessibilityRole="button"
            accessibilityLabel={`Recipe box: ${dest === 'family' ? 'Family box' : 'My box'}. Tap to choose.`}
            style={[styles.boxButton, { borderColor: t.primary }]}
          >
            <Text style={{ color: t.onSurfaceVariant }}>Import into</Text>
            <Text style={{ color: t.primary, fontWeight: '800', flex: 1 }}>{dest === 'family' ? 'Family box' : 'My box'}</Text>
            <Text style={{ color: t.primary, fontWeight: '700' }}>Select recipe box</Text>
          </Pressable>
          {dest === 'family' && <Small text="The recipes go into the family box (photos too), not into My box. If you're not the family's owner, they wait for the owner's approval." />}
          <PickMenu
            visible={boxMenu}
            title="Select recipe box"
            options={familyActive ? [{ value: 'me', label: 'My box' }, { value: 'family', label: 'Family box' }] : [{ value: 'me', label: 'My box' }]}
            selected={dest}
            onPick={(v) => setDest(v as 'me' | 'family')}
            onClose={() => setBoxMenu(false)}
          />
          {history.interrupted !== null && (
            <Note bold="The last import didn't finish." text={`${history.interrupted}: Coquina was closed before it was saved, so nothing was added. You can import it again.`} warn />
          )}
          <Text style={{ color: t.onSurface, fontSize: 16 }}>
            Export your recipes from your other app and choose the file here. Coquina works out which app it came from and shows you what's inside. Nothing is added until you say so.
          </Text>
          <Button label="Choose a file" onPress={() => void choose()} />
          {undone !== null && <Note bold="Undone." text={undoText(undone)} />}
          {recent.length > 0 && (
            <>
              <Heading text="Recent imports" />
              {recent.map((b) => (
                <View key={b.id} style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.onSurface }}>{b.label}</Text>
                    <Small text={dateOf(b.at)} />
                  </View>
                  <Pressable onPress={() => askUndo(b)} accessibilityRole="button" accessibilityLabel={`Undo ${b.label}, ${dateOf(b.at)}`} hitSlop={8}>
                    <Text style={{ color: t.primary, fontWeight: '600' }}>Undo</Text>
                  </Pressable>
                </View>
              ))}
            </>
          )}
          {/* Todd (2026-12-01): no list of apps or formats here; people should try any file they have. */}
          <Small text="Pick any file with recipes in it, from another recipe app or anywhere else. Coquina works out what is inside." />
          <Small text="Sharing a file to Coquina, or opening it with Coquina, works too. Nothing is sent anywhere while a file is read." />
        </ScrollView>
      );
      break;
    }
    case 'Reading':
      body = (
        <View style={[styles.pad, { alignItems: 'center' }]} accessibilityLiveRegion="polite">
          <ActivityIndicator color={t.primary} />
          <Text style={{ color: t.onSurface }}>Reading the file…</Text>
          <Button label="Cancel" kind="outlined" onPress={cancelReading} />
        </View>
      );
      break;
    case 'Refused':
      body = (
        <ScrollView contentContainerStyle={styles.pad}>
          <Note bold="Can't import this." text={state.message} warn />
          {state.canLearn === true && canAsk && (
            <>
              <Button label="Learn this layout" onPress={() => void learn()} />
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                Advanced features work out how this file is laid out (1 use, once). Coquina remembers it, so files like this one are read on your phone after that, for everyone.
              </Text>
            </>
          )}
          {state.canTreatAsText && <Button label="Read it as plain text" kind="outlined" onPress={() => void read('PLAIN_TEXT')} />}
          {state.chosen && <Button label="Work it out again" kind="outlined" onPress={() => void read(null)} />}
          <Button label="Choose another file" onPress={() => void choose()} />
        </ScrollView>
      );
      break;
    case 'Preview':
      body = <PreviewView s={state} busy={run !== null && run.result === null} onTreatAs={(f) => void read(f)} onToggle={(k) => setPreview((p) => ({ ...p, checked: toggled(p.checked, k) }))} onToggleOpen={(k) => setPreview((p) => ({ ...p, open: toggled(p.open, k) }))} onSelect={(all) => setPreview((p) => ({ ...p, checked: all ? new Set(p.fresh) : new Set() }))} onRestore={() => void restorePhotos()} onImport={importChecked} thumb={thumb} />;
      break;
  }
  return (
    <View style={[styles.fill, { backgroundColor: t.surface }]}>
      <BackBar title="Import" onBack={onClose} />
      {body}
    </View>
  );
}

const toggled = (s: ReadonlySet<string>, k: string): Set<string> => {
  const out = new Set(s);
  if (out.has(k)) out.delete(k);
  else out.add(k);
  return out;
};

function PreviewView({
  s,
  busy,
  onTreatAs,
  onToggle,
  onToggleOpen,
  onSelect,
  onRestore,
  onImport,
  thumb,
}: {
  thumb: (r: ImportedRecipe) => string | null;
  s: Preview;
  busy: boolean;
  onTreatAs: (f: ImportFormat | null) => void;
  onToggle: (key: string) => void;
  onToggleOpen: (key: string) => void;
  onSelect: (allNew: boolean) => void;
  onRestore: () => void;
  onImport: () => void;
}) {
  const t = useTheme();
  const facts = [
    s.inBox > 0 ? `${s.inBox} already in your box` : null,
    s.inFile > 0 ? `${s.inFile} twice in this file` : null,
    s.photos > 0 ? (s.photos === 1 ? '1 photo' : `${s.photos} photos`) : null,
  ].filter((x): x is string => x !== null);
  const none = s.checked.size > 0;
  const n = s.checked.size;
  const pn = s.restore.matches.length;
  const head = (
    <View style={{ paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.sm }}>
      {s.unsure ? (
        <Note bold={`${s.headline}.`} text="Check each recipe before you import it." warn />
      ) : (
        <>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '700' }} accessibilityRole="header">
            {s.headline}
          </Text>
          {s.rows.some((it) => it.recipe.needsReview) && <Note text="Check each recipe before you import it." warn />}
        </>
      )}
      {s.testedNote !== null && <Note bold={`${s.testedNote}.`} text="Look the recipes over before you import them." warn />}
      {s.alternatives.map((f) => (
        <Button key={f} kind="outlined" label={f === 'PLAIN_TEXT' ? 'Treat it as plain text' : f === 'SCHEMA_ORG' ? 'Read it as recipe data' : `Read it as ${ImportFormats.label(f)}`} onPress={() => !s.restoring && onTreatAs(f)} />
      ))}
      {s.chosen && <Button kind="outlined" label="Work it out again" onPress={() => !s.restoring && onTreatAs(null)} />}
      {s.warnings.length > 0 && <Note bold="Heads up." text={few(s.warnings, 8, (it) => it)} warn />}
      {s.skipped.length > 0 && <Note bold={s.skipped.length === 1 ? "1 couldn't be read:" : `${s.skipped.length} couldn't be read:`} text={few(s.skipped, 8, (it) => `${it.name}: ${it.reason}`)} warn />}
      {s.extraPhotos && <Small text="Recipes here have one photo, so only the first of several comes in." />}
      {s.restored !== null && <Note bold={s.restored === 1 ? '1 photo restored.' : `${s.restored} photos restored.`} text="Nothing else about those recipes changed." />}
      {s.restoreFailed.length > 0 && <Note text={`Couldn't restore: ${few(s.restoreFailed, 8, (it) => it)}`} warn />}
      {pn > 0 && (
        <>
          <Note bold={pn === 1 ? '1 recipe in your box lost its photo.' : `${pn} recipes in your box lost their photos.`} text="This file has them. Only the photo is put back: no second copies, and photos you still have stay." />
          <Button kind="outlined" label={s.restoring ? 'Restoring…' : `Restore photos for ${recipesText(pn)}`} onPress={onRestore} />
        </>
      )}
      {s.restore.unsure.length > 0 && <Note bold="Not restored:" text={`${few(s.restore.unsure, 8, (it) => it)}\nMore than one recipe fits, so we didn't guess. Merging duplicates in Tidy up first usually fixes this.`} warn />}
      <View style={styles.row}>
        <Text style={{ color: t.onSurface, flex: 1 }}>{facts.length === 0 ? 'Tick the ones you want' : facts.join(' · ')}</Text>
        {(none || s.fresh.size > 0) && (
          <Pressable onPress={() => onSelect(!none)} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>{none ? 'Select none' : 'Select all new'}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
  return (
    <>
      <FlatList
        data={s.rows}
        keyExtractor={(it) => it.recipe.key}
        ListHeaderComponent={head}
        renderItem={({ item }) => <RowView thumb={thumb} row={item} checked={s.checked.has(item.recipe.key)} open={s.open.has(item.recipe.key)} onToggle={() => !s.restoring && onToggle(item.recipe.key)} onToggleOpen={() => onToggleOpen(item.recipe.key)} />}
      />
      <View style={{ padding: space.lg, gap: space.xs }}>
        {busy && <Small text="Another import is still going on." />}
        <Button label={`Import ${recipesText(n)}`} onPress={onImport} kind={n === 0 || busy || s.restoring ? 'outlined' : 'filled'} />
      </View>
    </>
  );
}

const THUMB_CACHE = 40;

/** 56 px: the recipe's first photo out of the file, or its letter on a tile. */
function Thumb({ recipe, thumb }: { recipe: ImportedRecipe; thumb: (r: ImportedRecipe) => string | null }) {
  const t = useTheme();
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUri(null);
    // After the row is drawn: reading a photo out of a big zip must not hold up the scroll.
    const id = setTimeout(() => {
      const u = thumb(recipe);
      if (live && u !== null) setUri(u);
    }, 0);
    return () => {
      live = false;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.key]);
  if (uri !== null) return <Image source={{ uri }} style={styles.thumb} resizeMode="cover" onError={() => setUri(null)} accessibilityIgnoresInvertColors />;
  return (
    <View style={[styles.thumb, { backgroundColor: t.surfaceContainerHigh, alignItems: 'center', justifyContent: 'center' }]}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 22, fontWeight: '700' }}>{(recipe.title.trim()[0] ?? '?').toUpperCase()}</Text>
    </View>
  );
}

function RowView({ row, checked, open, onToggle, onToggleOpen, thumb }: { row: Row; checked: boolean; open: boolean; onToggle: () => void; onToggleOpen: () => void; thumb: (r: ImportedRecipe) => string | null }) {
  const t = useTheme();
  const r = row.recipe;
  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.outlineVariant }}>
      <View style={[styles.row, { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md }]}>
        <Pressable onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={r.title} style={[styles.row, { flex: 1, gap: space.md }]}>
          <Checkbox checked={checked} />
          <Thumb recipe={r} thumb={thumb} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontWeight: '600', fontSize: 16 }} numberOfLines={2}>
              {r.title}
            </Text>
            {row.tags.length > 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{row.tags.join(' · ')}</Text>}
            {row.duplicate !== null && <Text style={{ color: t.primary, fontSize: 13 }}>{duplicateText(row.duplicate)}</Text>}
            {r.warnings.slice(0, 5).map((w) => (
              <Text key={w} style={{ color: t.error, fontSize: 13 }}>
                {w}
              </Text>
            ))}
          </View>
        </Pressable>
        <Pressable onPress={onToggleOpen} accessibilityRole="button" accessibilityLabel={`${open ? 'Hide ' : 'Look at '}${r.title}`} hitSlop={8}>
          <Text style={{ color: t.primary, fontWeight: '600' }}>{open ? 'Hide' : 'Look'}</Text>
        </Pressable>
      </View>
      {open && <Details r={r} />}
    </View>
  );
}

const SHOWN = 2000;

function Details({ r }: { r: ImportedRecipe }) {
  const t = useTheme();
  const facts = [
    r.servings !== null ? `Serves ${r.servings}` : r.yieldText,
    r.prepMinutes !== null ? `Prep ${r.prepMinutes} min` : null,
    r.cookMinutes !== null ? `Cook ${r.cookMinutes} min` : null,
    r.totalMinutes !== null ? `Total ${r.totalMinutes} min` : null,
    r.rating !== null ? `rated ${r.rating} of 5` : null,
    r.favorite ? 'Favorite' : null,
    r.sourceName ?? r.sourceUrl,
  ].filter((x): x is string => x !== null);
  const lines = (title: string, ls: readonly { text: string; section: string | null }[]) => {
    if (ls.length === 0) return null;
    const out: React.ReactNode[] = [];
    let section: string | null = null;
    ls.forEach((l, i) => {
      if (l.section !== null && l.section !== section) out.push(<Text key={`s${i}`} style={{ color: t.onSurface, fontWeight: '600', fontSize: 13 }}>{l.section}</Text>);
      section = l.section;
      out.push(
        <Text key={i} style={{ color: t.onSurface, fontSize: 13 }}>
          {l.text.length > SHOWN ? l.text.substring(0, SHOWN) : l.text}
        </Text>,
      );
    });
    return (
      <>
        <Text style={{ color: t.onSurface, fontWeight: '700' }}>{title}</Text>
        {out}
      </>
    );
  };
  return (
    <View style={{ paddingHorizontal: space.lg, paddingBottom: space.md, gap: 2 }}>
      {facts.length > 0 && <Small text={facts.join(' · ')} />}
      {r.description.trim() !== '' && <Small text={r.description.length > 600 ? r.description.substring(0, 600) : r.description} />}
      {lines('Ingredients', r.ingredients)}
      {lines('Steps', r.steps)}
      {(r.notes.trim() !== '' || r.photoLink !== null) && (
        <>
          <Text style={{ color: t.onSurface, fontWeight: '700' }}>Notes</Text>
          {r.notes.trim() !== '' && <Text style={{ color: t.onSurface, fontSize: 13 }}>{r.notes.length > SHOWN ? `${r.notes.substring(0, SHOWN)}…` : r.notes}</Text>}
          {r.photoLink !== null && <Text style={{ color: t.onSurface, fontSize: 13 }}>{`Photo: ${r.photoLink}`}</Text>}
        </>
      )}
    </View>
  );
}

function RunView({ run, canUndo, onCancel, onUndo, onDone }: { run: ImportRun; canUndo: boolean; onCancel: () => void; onUndo: () => void; onDone: () => void }) {
  const t = useTheme();
  const result: FileImportResult | null = run.result;
  if (result === null) {
    return (
      <View style={[styles.pad, { alignItems: 'center' }]} accessibilityLiveRegion="polite">
        <ActivityIndicator color={t.primary} />
        <Text style={{ color: t.onSurface }}>{run.saving ? `Saving ${recipesText(run.total)}…` : `Importing ${run.done} of ${run.total}…`}</Text>
        <Small text="You can leave this screen; it goes on while Coquina is open." />
        {!run.saving && <Button label={run.cancelling ? 'Cancelling…' : 'Cancel'} kind="outlined" onPress={onCancel} />}
      </View>
    );
  }
  const facts = [result.photos > 0 ? (result.photos === 1 ? '1 photo copied' : `${result.photos} photos copied`) : null, result.leftOut > 0 ? `${result.leftOut} left out` : null].filter((x): x is string => x !== null);
  return (
    <ScrollView contentContainerStyle={styles.pad}>
      {result.cancelled ? (
        <Note bold="Cancelled." text="Nothing was added." />
      ) : result.error !== null ? (
        <Note text={result.error} warn />
      ) : run.undone !== null ? (
        <Note bold="Undone." text={undoText(run.undone)} />
      ) : (
        <>
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }} accessibilityRole="header">{`Imported ${recipesText(result.imported)}`}</Text>
          {facts.length > 0 && <Text style={{ color: t.onSurface, fontSize: 16 }}>{facts.join(' · ')}</Text>}
          {result.photosFailed > 0 && <Small text={result.photosFailed === 1 ? "1 photo couldn't be read." : `${result.photosFailed} photos couldn't be read.`} />}
          {result.notesOnly > 0 && <Small text={`${recipesText(result.notesOnly)} came in as notes. Open and edit to sort out ingredients and steps.`} />}
          {result.tidyable > 0 && <Note bold="Want help tidying?" text="Advanced features can clean up the text in Tidy up. You pick the recipes and see every change first." />}
          {result.failed.length > 0 && <Note bold="Couldn't save:" text={few(result.failed, 8, (it) => it)} warn />}
          {result.batchId !== null && !canUndo && <Small text="To undo this import, sign in to the account it was imported with." />}
          {canUndo && <Button label="Undo this import" kind="outlined" onPress={onUndo} />}
        </>
      )}
      <Button label="Done" onPress={onDone} />
    </ScrollView>
  );
}

function Heading({ text }: { text: string }) {
  const t = useTheme();
  return (
    <Text style={{ color: t.primary, fontWeight: '700', marginTop: space.md }} accessibilityRole="header">
      {text}
    </Text>
  );
}

function Small({ text }: { text: string }) {
  const t = useTheme();
  return <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{text}</Text>;
}

function Note({ text, bold, warn }: { text: string; bold?: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ borderRadius: radius.md, padding: space.md, backgroundColor: warn ? t.tertiaryContainer : t.surfaceContainerHigh }}>
      <Text style={{ color: t.onSurface }}>
        {bold ? <Text style={{ fontWeight: '700' }}>{`${bold} `}</Text> : null}
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  boxButton: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1.5, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 52 },
  thumb: { width: 56, height: 56, borderRadius: radius.sm },
  fill: { flex: 1 },
  pad: { padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center' },
});
