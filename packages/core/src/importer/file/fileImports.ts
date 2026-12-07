// Port of coquina_flutter lib/services/importfile/file_imports.dart (Kotlin FileImports.kt): brings the picked recipes of
// a file into the box, apart from any screen; and coquina_import.dart (Todd's change 1.0.15): what a Coquina export
// brings besides its recipes.
//
// All or nothing: first the photos are copied (the slow part, can be cancelled), then every recipe goes in in ONE
// transaction with one timestamp. What it is about to write is in the journal file (filesDir/file-imports.json, the SAME
// file the Kotlin and Flutter apps wrote, kotlinx with encodeDefaults = false) before the first byte, so after the app
// was killed the next start knows whether the recipes made it (they can be undone) or not (the photos are dropped).
//
// TS differences: the repositories and the FilePort are synchronous, so the locks of the Dart version are not needed
// (nothing else runs between two statements); the import yields to the event loop after each photo so the screen keeps
// drawing. A failed write (no room, or anything else) counts as one photo not copied, except when the FilePort's error
// says the disk is full (ENOSPC), which stops the import as "no room".
import type { FilePort } from '../../data/filePort';
import type { CookLog, GroceryRepository, PantryRepository, PlanRepository, RecipeRepository } from '../../data/repositories';
import { RecipeRepository as Recipes } from '../../data/repositories';
import { TidyAi } from '../../ai/tidyAi';
import { newId } from '../../grocery/merger';
import { kotlinJsonEncode } from '../../kotlin/json';
import { bool, list, long, nul, obj, opt, req, str } from '../../kotlin/kxDecode';
import { kotlinIsBlank } from '../../kotlin/strings';
import type { GroceryItem, PantryItem, Recipe } from '../../model/models';
import type { PlanEntry } from '../../model/plan';
import { OptionalIngredients } from '../../model/optionalIngredients';
import { ImportedRecipeMapper } from './importedRecipeMapper';
import { ImportedPhoto, ImportFormats, type ImportedRecipe, type ImportFormat, type ImportSession } from './importModel';

/** photo is a file name in recipe-photos, never a path. */
export interface ImportedItem {
  readonly id: string;
  readonly photo: string | null;
}

/** One import, for Undo. done false = it was still being prepared. at = the one timestamp every recipe of it was
 * written with: a recipe edited since has another. uid = who was signed in. */
export interface ImportBatch {
  readonly id: string;
  readonly label: string;
  readonly at: number;
  readonly uid: string | null;
  readonly done: boolean;
  readonly items: readonly ImportedItem[];
}

/** interrupted = the app was closed in the middle of that import and nothing of it was added. */
export interface ImportHistory {
  readonly batches: readonly ImportBatch[];
  readonly interrupted: string | null;
}

const EMPTY_HISTORY: ImportHistory = { batches: [], interrupted: null };

const itemFromJson = (v: unknown): ImportedItem => {
  const j = obj(v, 'item');
  return { id: req(j, 'id', str), photo: nul(j, 'photo', str) };
};
const batchFromJson = (v: unknown): ImportBatch => {
  const j = obj(v, 'batch');
  return {
    id: req(j, 'id', str),
    label: req(j, 'label', str),
    at: req(j, 'at', long),
    uid: nul(j, 'uid', str),
    done: opt(j, 'done', bool, () => false),
    items: opt(j, 'items', list((x) => itemFromJson(x)), () => []),
  };
};
export function importHistoryFromJson(v: unknown): ImportHistory {
  const j = obj(v, '$');
  return { batches: opt(j, 'batches', list((x) => batchFromJson(x)), () => []), interrupted: nul(j, 'interrupted', str) };
}
export function importHistoryToJson(h: ImportHistory): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (h.batches.length > 0) {
    out['batches'] = h.batches.map((b) => {
      const o: Record<string, unknown> = { id: b.id, label: b.label, at: b.at };
      if (b.uid !== null) o['uid'] = b.uid;
      if (b.done) o['done'] = b.done;
      if (b.items.length > 0) o['items'] = b.items.map((it) => (it.photo !== null ? { id: it.id, photo: it.photo } : { id: it.id }));
      return o;
    });
  }
  if (h.interrupted !== null) out['interrupted'] = h.interrupted;
  return out;
}

/** cancelled or error: nothing was added. tidyable = added, worth a look, and something Tidy up's clean up can work
 * with. notesOnly = added with everything in the notes. */
export interface FileImportResult {
  readonly imported: number;
  readonly photos: number;
  readonly photosFailed: number;
  readonly leftOut: number;
  readonly failed: readonly string[];
  readonly tidyable: number;
  readonly notesOnly: number;
  readonly batchId: string | null;
  readonly cancelled: boolean;
  readonly error: string | null;
}
const result = (f: Partial<FileImportResult> = {}): FileImportResult => ({
  imported: 0,
  photos: 0,
  photosFailed: 0,
  leftOut: 0,
  failed: [],
  tidyable: 0,
  notesOnly: 0,
  batchId: null,
  cancelled: false,
  error: null,
  ...f,
});

/** leftAlone = changed since the import (edited, cooked, synced), so they were kept. */
export interface ImportUndo {
  readonly removed: number;
  readonly leftAlone: number;
}

/** saving: the photos are ready and the recipes are going in, so it is too late to cancel; Undo is next. */
export interface ImportRun {
  readonly label: string;
  readonly done: number;
  readonly total: number;
  readonly saving: boolean;
  readonly cancelling: boolean;
  readonly result: FileImportResult | null;
  readonly undone: ImportUndo | null;
}
export const importRunActive = (r: ImportRun): boolean => r.result === null;

/** What the person confirmed. FileImports owns session from start on; onFinished then drops the copied file. afterSave
 * (Todd's change 1.0.15): once the recipes are in (session still open), ImportedRecipe.key -> the id each got; a failure
 * there keeps the recipes. */
export interface ImportRequest {
  readonly session: ImportSession;
  readonly recipes: readonly ImportedRecipe[];
  readonly leftOut: number;
  readonly label: string;
  readonly onFinished?: () => void;
  readonly afterSave?: (idsByKey: ReadonlyMap<string, string>) => void | Promise<void>;
}

class Stopped extends Error {}
class NoSpace extends Error {}
class AccountChanged extends Error {}

const PHOTO_NAME = /^[0-9a-f-]{36}\.jpg$/;
const MAX_PHOTO_BYTES = 1 << 30;
const diskFull = (e: unknown): boolean => /ENOSPC|no space|disk full|not enough space/i.test(String((e as { message?: unknown })?.message ?? e));
const yieldUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export interface FileImportsDeps {
  readonly recipes: RecipeRepository;
  readonly files: FilePort | null;
  /** filesDir/file-imports.json, or null (tests without storage). */
  readonly journal: string | null;
  /** Where recipe photos are written (AppPaths.recipePhotosDir). */
  readonly photosDir: string | null;
  /** cacheDir/file-import: the copies of picked files. */
  readonly copiesDir: string | null;
  readonly clock: () => number;
  readonly uid: () => string | null;
}

export class FileImports {
  static readonly cacheDirName = 'file-import';
  static readonly journalName = 'file-imports.json';
  static readonly maxBatches = 20;
  static readonly failedMessage = 'Something went wrong while saving. Nothing was added.';

  static label(format: ImportFormat, count: number): string {
    const l = ImportFormats.label(format);
    return `${l.charAt(0).toUpperCase()}${l.substring(1)}, ${count === 1 ? '1 recipe' : `${count} recipes`}`;
  }

  private loaded = false;
  private historyValue: ImportHistory = EMPTY_HISTORY;
  private runValue: ImportRun | null = null;
  private active: Promise<void> | null = null;
  private stop = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly d: FileImportsDeps) {}

  get history(): ImportHistory {
    return this.historyValue;
  }
  /** The import going on, or the last one until dismiss. */
  get run(): ImportRun | null {
    return this.runValue;
  }
  /** Called on every change of history or run. */
  listen(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }
  private changed(): void {
    for (const f of [...this.listeners]) {
      try {
        f();
      } catch {
        // a listener's problem
      }
    }
  }
  private setRun(r: ImportRun | null): void {
    this.runValue = r;
    this.changed();
  }
  private updateRun(change: (r: ImportRun) => ImportRun): void {
    if (this.runValue !== null) this.setRun(change(this.runValue));
  }

  /** False when another import is still going on (the caller keeps its session then). */
  start(request: ImportRequest): boolean {
    if (this.active !== null || request.recipes.length === 0) return false;
    this.stop = false;
    this.setRun({ label: request.label, done: 0, total: request.recipes.length, saving: false, cancelling: false, result: null, undone: null });
    this.active = (async () => {
      await yieldUi();
      await this.go(request);
    })().finally(() => {
      this.active = null;
    });
    return true;
  }

  /** Stops before anything is written. No effect once the recipes are going in. */
  cancel(): void {
    this.stop = true;
    const it = this.runValue;
    if (it !== null && importRunActive(it) && !it.saving) this.setRun({ ...it, cancelling: true });
  }

  /** The summary was read. */
  dismiss(): void {
    if (this.runValue !== null && !importRunActive(this.runValue)) this.setRun(null);
  }

  private async go(request: ImportRequest): Promise<void> {
    let batch: ImportBatch | null = null;
    let r: FileImportResult;
    try {
      this.load();
      const owner = this.d.uid();
      const taken = new Set<string>();
      const items: ImportedItem[] = request.recipes.map((it) => ({ id: this.idFor(it, taken), photo: it.photos.length === 0 ? null : `${newId()}.jpg` }));
      const b: ImportBatch = { id: newId(), label: request.label, at: this.d.clock(), uid: owner, done: false, items };
      batch = b;
      this.update((h) => ({ batches: [b, ...h.batches].slice(0, FileImports.maxBatches), interrupted: null }));
      r = await this.add(request, b, owner);
    } catch (e) {
      if (e instanceof Stopped) r = result({ cancelled: true });
      else if (e instanceof NoSpace) r = result({ error: "There isn't enough room on this phone. Nothing was added." });
      else if (e instanceof AccountChanged) r = result({ error: 'Someone else signed in, so we stopped. Nothing was added.' });
      else r = result({ error: FileImports.failedMessage });
    } finally {
      try {
        request.session.close();
      } catch {
        // runCatching
      }
      try {
        request.onFinished?.();
      } catch {
        // runCatching
      }
    }
    if (r.batchId === null && batch !== null) {
      try {
        this.drop(batch);
      } catch {
        // runCatching
      }
    }
    this.updateRun((it) => ({ ...it, saving: false, cancelling: false, result: r }));
  }

  /** Todd's change (1.0.15): a recipe from a Coquina export keeps its own id while no recipe here has it (so the
   * account's copy and a second import know it); one ticked although it is here gets a new id, never overwrites. */
  private idFor(r: ImportedRecipe, taken: Set<string>): string {
    const own = r.coquina?.recipe.id ?? null;
    if (own !== null && !kotlinIsBlank(own) && !taken.has(own) && this.d.recipes.get(own) === null) {
      taken.add(own);
      return own;
    }
    return newId();
  }

  private photoPath(name: string): string | null {
    return this.d.photosDir === null ? null : `${this.d.photosDir}/${name}`;
  }

  private async add(request: ImportRequest, batch: ImportBatch, owner: string | null): Promise<FileImportResult> {
    const photoPaths = new Map<string, string>();
    let photosFailed = 0;
    let written = 0;
    const files = this.d.files;
    for (let i = 0; i < request.recipes.length; i++) {
      if (this.stop) throw new Stopped();
      const r = request.recipes[i]!;
      const item = batch.items[i]!;
      const path = item.photo === null ? null : this.photoPath(item.photo);
      if (path !== null && files !== null) {
        // The main picture: a recipe here has one. A broken one hands over to the next.
        let bytes: Uint8Array | null = null;
        for (const ph of r.photos) {
          bytes = request.session.photoBytes(ph);
          if (bytes !== null) break;
        }
        if (bytes === null || written + bytes.length > MAX_PHOTO_BYTES) {
          photosFailed++;
        } else {
          try {
            files.write(path, bytes);
            written += bytes.length;
            photoPaths.set(item.id, path);
          } catch (e) {
            try {
              if (files.exists(path)) files.delete(path);
            } catch {
              // nothing more
            }
            if (diskFull(e)) throw new NoSpace();
            photosFailed++;
          }
        }
        await yieldUi(); // let the screen draw between photos
      }
      this.updateRun((it) => ({ ...it, done: i + 1 }));
    }

    // The last moment to cancel: past this line it runs to its end.
    if (this.stop) throw new Stopped();
    this.updateRun((it) => ({ ...it, saving: true, cancelling: false }));
    const failed: string[] = [];
    const kept: ImportedItem[] = [];
    const idsByKey = new Map<string, string>();
    let tidyable = 0;
    let notesOnly = 0;
    const recipes = request.recipes;
    // Made one by one inside the transaction, so thousands of recipes are never held twice.
    function* made(): Generator<Recipe> {
      for (let i = 0; i < recipes.length; i++) {
        const r = recipes[i]!;
        const item = batch.items[i]!;
        let recipe: Recipe | null;
        try {
          const mapped = ImportedRecipeMapper.toRecipe(r, { id: item.id, photo: photoPaths.get(item.id) ?? null });
          // Todd (2026-12-07): lines that say they are optional go to the Optional section; a Coquina file keeps its own.
          const m = r.coquina !== null ? mapped : OptionalIngredients.markRecipe(mapped);
          recipe = Recipes.fits(m) ? m : null;
        } catch {
          recipe = null;
        }
        if (recipe === null) {
          failed.push(r.title);
          continue;
        }
        kept.push({ id: item.id, photo: photoPaths.has(item.id) ? item.photo : null });
        idsByKey.set(r.key, item.id);
        if (r.needsReview) {
          if (recipe.ingredients.length === 0 && recipe.steps.length === 0) notesOnly++;
          else if (TidyAi.canCleanUp(recipe)) tidyable++;
        }
        yield recipe;
      }
    }
    // Todd's change (1.0.15): a Coquina export keeps when each recipe was first added.
    this.d.recipes.addNew(made(), batch.at, {
      keepCreatedAt: request.session.format === 'COQUINA',
      check: () => {
        if (this.d.uid() !== owner) throw new AccountChanged();
      },
    });
    // Should this write fail, the next start finds the recipes in the box and marks the import done itself.
    if (kept.length > 0) {
      try {
        this.update((h) => ({ ...h, batches: h.batches.map((it) => (it.id === batch.id ? { ...batch, done: true, items: kept } : it)) }));
      } catch {
        // runCatching
      }
    }
    if (request.afterSave !== undefined && idsByKey.size > 0) {
      try {
        await request.afterSave(idsByKey);
      } catch {
        // the recipes are in; what came with them is a bonus
      }
    }
    const keptIds = new Set(kept.map((it) => it.id));
    for (const it of batch.items) if (!keptIds.has(it.id) && it.photo !== null) this.deletePhoto(it.photo);
    return result({
      imported: kept.length,
      photos: kept.filter((it) => it.photo !== null).length,
      photosFailed,
      leftOut: request.leftOut,
      failed,
      tidyable,
      notesOnly,
      batchId: kept.length > 0 ? batch.id : null,
    });
  }

  private deletePhoto(name: string): void {
    const files = this.d.files;
    const path = this.photoPath(name);
    if (files === null || path === null || !PHOTO_NAME.test(name)) return;
    try {
      if (files.exists(path)) files.delete(path);
    } catch {
      // Kotlin File.delete() returns false
    }
  }

  /** Nothing of batch is in the box: drop its photos and forget it. */
  private drop(batch: ImportBatch): void {
    for (const it of batch.items) if (it.photo !== null) this.deletePhoto(it.photo);
    this.update((h) => ({ ...h, batches: h.batches.filter((it) => it.id !== batch.id) }));
  }

  /** Reads the journal once per process, and settles an import the app was closed in the middle of. */
  load(): ImportHistory {
    if (this.loaded) return this.historyValue;
    let read: ImportHistory = EMPTY_HISTORY;
    const { files, journal } = this.d;
    if (files !== null && journal !== null) {
      try {
        const b = files.read(journal);
        if (b !== null) read = importHistoryFromJson(JSON.parse(new TextDecoder().decode(b)));
      } catch {
        read = EMPTY_HISTORY;
      }
    }
    let interrupted = read.interrupted;
    const settled: ImportBatch[] = [];
    for (const b of read.batches) {
      if (b.done) {
        settled.push(b);
        continue;
      }
      // One transaction: either all of them are there or none is.
      if (b.items.some((it) => this.d.recipes.get(it.id) !== null)) {
        settled.push({ ...b, done: true });
        continue;
      }
      for (const it of b.items) if (it.photo !== null) this.deletePhoto(it.photo);
      interrupted = b.label;
    }
    this.loaded = true;
    this.historyValue = { batches: settled, interrupted };
    if (kotlinJsonEncode(importHistoryToJson(this.historyValue)) !== kotlinJsonEncode(importHistoryToJson(read))) {
      try {
        this.write(this.historyValue);
      } catch {
        // runCatching
      }
    }
    this.changed();
    return this.historyValue;
  }

  private update(change: (h: ImportHistory) => ImportHistory): void {
    const next = change(this.load());
    this.write(next);
    this.historyValue = next;
    this.changed();
  }

  private write(h: ImportHistory): void {
    const { files, journal } = this.d;
    if (files === null || journal === null) return;
    // Written beside and renamed, so a crash half-way never leaves a broken list.
    const tmp = `${journal}.tmp`;
    files.write(tmp, new TextEncoder().encode(kotlinJsonEncode(importHistoryToJson(h))));
    files.rename(tmp, journal);
  }

  /** The "interrupted" notice was read. */
  forgetInterrupted(): void {
    if (this.load().interrupted !== null) this.update((h) => ({ ...h, interrupted: null }));
  }

  /** What can be undone, newest first. An import made signed out belongs to whoever uses this phone. */
  undoable(h: ImportHistory = this.historyValue): ImportBatch[] {
    const uid = this.d.uid();
    return h.batches.filter((it) => it.done && (it.uid === null || it.uid === uid));
  }

  /** Takes the whole import out again. Recipes changed since stay. */
  undo(batchId: string): ImportUndo {
    this.load();
    const batch = this.undoable().find((it) => it.id === batchId);
    if (batch === undefined) return { removed: 0, leftAlone: 0 };
    const [removed, leftAlone] = this.d.recipes.removeUnchanged(
      batch.items.map((it) => it.id),
      batch.at,
    );
    const gone = new Set(removed);
    // Merging duplicates may have given one of these pictures to another recipe.
    const inUse = new Set(
      this.d.recipes
        .all()
        .map((r) => r.photo)
        .filter((p): p is string => p !== null)
        .map((p) => p.substring(p.lastIndexOf('/') + 1)),
    );
    for (const it of batch.items) if (gone.has(it.id) && it.photo !== null && !inUse.has(it.photo)) this.deletePhoto(it.photo);
    this.update((h) => ({ ...h, batches: h.batches.filter((it) => it.id !== batchId) }));
    const u: ImportUndo = { removed: removed.length, leftAlone };
    const r = this.runValue;
    if (r !== null && r.result?.batchId === batchId) this.setRun({ ...r, undone: u });
    return u;
  }

  /** "Delete data on this phone": stops an import before it writes, then forgets everything. */
  async wipe(): Promise<void> {
    this.stop = true;
    try {
      await this.active;
    } catch {
      // it has settled itself
    }
    this.loaded = true;
    this.historyValue = EMPTY_HISTORY;
    const { files, journal, copiesDir } = this.d;
    try {
      if (files !== null && journal !== null && files.exists(journal)) files.delete(journal);
      if (files !== null && copiesDir !== null && files.exists(copiesDir)) files.delete(copiesDir);
    } catch {
      // best effort
    }
    this.setRun(null);
  }
}

// ---- Coquina export extras -----------------------------------------------------------------------------------------

export interface CoquinaImportDeps {
  readonly recipes: RecipeRepository;
  readonly plan: PlanRepository;
  readonly pantry: PantryRepository;
  readonly grocery: GroceryRepository;
  readonly files: FilePort | null;
  /** filesDir/cook-photos, where "I made this" photos live. */
  readonly cookPhotosDir: string | null;
}

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Todd's change (1.0.15): put in once the recipes are (FileImports' afterSave): each recipe's cooks with their photos,
 * and when the file has them the meal plan, pantry, grocery list and stores. Nothing here replaces anything: only what is
 * not on this phone yet is added, so importing the same file twice adds nothing the second time. */
export const CoquinaImport = {
  cookPhotosDir: 'cook-photos',

  /** picked: the recipes confirmed; idsByKey: the id each got. alreadyHere: exported recipe id -> the recipe in the box
   * it was a copy of (left unticked), so plan entries still point at a recipe. */
  apply(
    d: CoquinaImportDeps,
    session: ImportSession,
    picked: readonly ImportedRecipe[],
    idsByKey: ReadonlyMap<string, string>,
    alreadyHere: ReadonlyMap<string, string> = new Map(),
    mergeStores?: (stores: Readonly<Record<string, unknown>>) => void,
  ): void {
    const newIds = new Map<string, string>(alreadyHere);
    const cooks: CookLog[] = [];
    for (const r of picked) {
      const cq = r.coquina;
      const id = idsByKey.get(r.key);
      if (cq === null || id === undefined) continue;
      if (!kotlinIsBlank(cq.recipe.id)) newIds.set(cq.recipe.id, id);
      for (const c of cq.cooks) cooks.push({ ...c, recipeId: id, photo: cookPhoto(d, session, c.photo) });
    }
    d.recipes.addCooks(cooks);

    const extras = session.coquina;
    if (extras === null) return;
    const plan = extras.plan;
    if (plan !== null && plan.length > 0) {
      const here = new Set(d.plan.range(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER).map((e) => e.id));
      const fresh: PlanEntry[] = plan
        .filter((e) => !here.has(e.id))
        .map((e) => ({ ...e, recipeId: e.recipeId === null ? null : (newIds.get(e.recipeId) ?? e.recipeId) }));
      if (fresh.length > 0) d.plan.upsertAll(fresh);
    }
    const pantry = extras.pantry;
    if (pantry !== null && pantry.length > 0) {
      const now = d.pantry.all();
      const ids = new Set(now.map((it) => it.id));
      const names = new Set(now.map((it) => norm(it.name)));
      const fresh: PantryItem[] = [];
      for (const it of pantry) {
        if (ids.has(it.id) || names.has(norm(it.name))) continue;
        names.add(norm(it.name));
        fresh.push(it);
      }
      if (fresh.length > 0) d.pantry.upsert(fresh);
    }
    const grocery = extras.grocery;
    if (grocery !== null && grocery.length > 0) {
      const now = d.grocery.all();
      const ids = new Set(now.map((it) => it.id));
      const keys = new Set(now.map((it) => it.key));
      const fresh: GroceryItem[] = [];
      for (const it of grocery) {
        if (ids.has(it.id) || keys.has(it.key)) continue;
        keys.add(it.key);
        fresh.push(it);
      }
      if (fresh.length > 0) d.grocery.addItems(fresh);
    }
    if (extras.stores !== null && mergeStores !== undefined) mergeStores(extras.stores);
  },
};

/** The cook's photo copied out of the file, as a file:// uri, or null. */
function cookPhoto(d: CoquinaImportDeps, session: ImportSession, entry: string | null): string | null {
  if (entry === null || d.files === null || d.cookPhotosDir === null) return null;
  const bytes = session.photoBytes(new ImportedPhoto(null, entry));
  if (bytes === null) return null;
  try {
    const path = `${d.cookPhotosDir}/${newId()}.jpg`;
    d.files.write(path, bytes);
    return `file://${path}`;
  } catch {
    return null;
  }
}
