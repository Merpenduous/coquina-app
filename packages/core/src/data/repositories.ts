// Port of coquina_flutter lib/data/repositories.dart and recipe_decoder.dart (Kotlin Repositories.kt,
// RecipeDecoder.kt): RecipeRepository, PantryRepository, PlanRepository, GroceryRepository, BoxRepository.
//
// Same rules as Kotlin: a row and its queued sync write go in one transaction with ONE timestamp. The SqlPort is
// synchronous and JavaScript runs one thing at a time, so every call here is already "alone" (Kotlin's write Mutex +
// withTransaction): read-modify-write changes cannot interleave. Room Flows are `observe*(onValue)` callbacks with
// distinctUntilChanged.
import type { Closeable } from '../cooktogether/cookTogether';
import { MakeTime } from '../cooking/makeTime';
import { GroceryLists, newId } from '../grocery/merger';
import { kotlinJsonEncode } from '../kotlin/json';
import { kotlinIsBlank, kotlinLowercase } from '../kotlin/strings';
import type { StateFlow } from '../kotlin/stateFlow';
import {
  barsFraction,
  copyRecipe,
  groceryItemFromJson,
  groceryItemToJson,
  levelOfFraction,
  MY_BOX,
  toBars,
  toCounted,
  withCount,
  PANTRY_BARS,
  pantryBars,
  pantryItem,
  pantryItemToJson,
  recipeFromJson,
  recipeToJson,
  topFraction,
  type Box,
  type GroceryItem,
  type MealSlot,
  type PantryItem,
  type PantryLevel,
  type Recipe,
} from '../model/models';
import type { Step } from '../model/units';
import { PlanCourses, planEntry, planEntryToJson, type PlanEntry } from '../model/plan';
import { MadeMeals } from '../plan/madeMeals';
import { PlanEntryMenu } from '../plan/entryMenu';
import { PantryDraw, reconciled, withFraction, type PantryUse } from '../pantry/draw';
import { addContainer, amountsOf, containerBars, inUseIndex, setContainerBars, usedUpContainer } from '../pantry/containers';
import { PhotoRefs } from '../photo/photoBackup';
import { RecipePhotos } from '../tidy/duplicates';
import { kx } from '../kotlin/jsonElement';
import type { CookLogEntity, GroceryEntity, PantryDetails, PantryEntity, PlanEntity, RecipeDatabase, RecipeEntity } from './recipeDatabase';
import { CookLogTable, PhotoNoteKinds } from './recipeDatabase';
import { CookLabs, EMPTY_COOK_LAB, type CookLab } from '../cooking/cookLab';
import { SyncOutboxWriter, type Clock } from './syncOutboxWriter';

// ---------------------------------------------------------------------------------------------- RecipeJson

/** Kotlin RecipeJson (ignoreUnknownKeys, encodeDefaults = false): the text stored in the json columns, tidy-up.json and
 * the outbox, byte for byte as Kotlin writes it. */
export const RecipeJson = {
  encodeRecipe: (r: Recipe): string => kotlinJsonEncode(recipeToJson(r)),
  decodeRecipe: (json: string): Recipe => recipeFromJson(JSON.parse(json)),
  encodeGrocery: (g: GroceryItem): string => kotlinJsonEncode(groceryItemToJson(g)),
  decodeGrocery: (json: string): GroceryItem => groceryItemFromJson(JSON.parse(json)),
};

/** A cook's lab from its side-table JSON (missing or unreadable: empty). */
function cookLabOf(raw: string | undefined): CookLab {
  if (raw === undefined) return EMPTY_COOK_LAB;
  try {
    return CookLabs.fromJson(JSON.parse(raw));
  } catch {
    return EMPTY_COOK_LAB;
  }
}

/** A cook_log row as a CookLog, with its lab notes when it has some (otherwise no lab key at all). */
function withLab(e: CookLogEntity, labs: ReadonlyMap<string, string>): CookLog {
  const c = cookLog(e.id, e.recipeId, e.cookedAt, { rating: e.rating, note: e.note, photo: e.photo });
  const raw = labs.get(e.id);
  if (raw === undefined) return c;
  let lab: CookLab;
  try {
    lab = CookLabs.fromJson(JSON.parse(raw));
  } catch {
    return c;
  }
  return CookLabs.isEmpty(lab) ? c : { ...c, lab };
}

/** Kotlin CookLog: one cook of a recipe on this phone. */
export interface CookLog {
  readonly id: string;
  readonly recipeId: string;
  /** Epoch milliseconds. */
  readonly cookedAt: number;
  readonly rating: number | null;
  readonly note: string | null;
  readonly photo: string | null;
  /** Cooking lab (2026-12-01): set only when this cook has notes (cook_lab table; the backup's `lab`). */
  readonly lab?: CookLab | null;
}

export const cookLog = (id: string, recipeId: string, cookedAt: number, f: Partial<Pick<CookLog, 'rating' | 'note' | 'photo'>> = {}): CookLog => ({
  id,
  recipeId,
  cookedAt,
  rating: f.rating ?? null,
  note: f.note ?? null,
  photo: f.photo ?? null,
});

/** PantryLevel.next(): the old 3-bar tap (one level per tap; OUT wraps to FULL). The gauge now taps by bars (tap()). */
export const nextPantryLevel = (l: PantryLevel): PantryLevel => ({ FULL: 'HALF', HALF: 'LOW', LOW: 'OUT', OUT: 'FULL' } as const)[l];

/** PantryItem.withLevel: a whole bucket; the fraction goes to its top value. */
export const withLevel = (p: PantryItem, level: PantryLevel): PantryItem => ({ ...p, level, fraction: topFraction(level), containers: null });

// Value equality for the data classes, by their full kotlinx text.
const sameText = <T>(enc: (x: T) => unknown) => (a: T, b: T): boolean => kotlinJsonEncode(enc(a)) === kotlinJsonEncode(enc(b));
export const pantryItemEquals = sameText<PantryItem>((p) => pantryItemToJson(p, true));
export const groceryItemEquals = sameText<GroceryItem>((g) => groceryItemToJson(g, true));
export const planEntryEquals = sameText<PlanEntry>((e) => planEntryToJson(e, true));

const listEquals = <T>(eq: (a: T, b: T) => boolean) => (a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((x, i) => eq(x, b[i]!));

function distinctUntilChanged<T>(eq: (a: T, b: T) => boolean, onValue: (v: T) => void): (v: T) => void {
  let has = false;
  let last: T;
  return (v) => {
    if (has && eq(last, v)) return;
    has = true;
    last = v;
    onValue(v);
  };
}

/** Kotlin `Recipe.toRecipeEntity()` (shared with sync, which writes remote changes straight into the table). */
export function toRecipeEntity(r: Recipe): RecipeEntity {
  let search = `${kotlinLowercase(r.title)} `;
  for (const i of r.ingredients) search += `${kotlinLowercase(i.name)} `;
  for (const t of r.tags) search += `${kotlinLowercase(t)} `;
  return {
    id: r.id, boxId: r.boxId, title: r.title, searchText: search, favorite: r.favorite, json: RecipeJson.encodeRecipe(r),
    createdAt: r.createdAt, updatedAt: r.updatedAt, isDeleted: false, pendingSync: true, remoteId: null,
  };
}

/** Recipe rows -> recipes, decoding only the rows whose JSON changed since they were last decoded, so one favourite
 * tap does not re-read a box of 1000 recipes for every screen. At most max are remembered (least recently used goes). */
export class RecipeDecoder {
  private readonly known = new Map<string, readonly [string, Recipe]>();
  private decodeCount = 0;

  constructor(readonly max = 4096) {}

  /** Rows really parsed; for tests. */
  get decodes(): number {
    return this.decodeCount;
  }

  decode(rows: readonly RecipeEntity[]): Recipe[] {
    return rows.map((row) => {
      const hit = this.known.get(row.id);
      if (hit !== undefined) this.known.delete(row.id);
      if (hit !== undefined && hit[0] === row.json) {
        this.known.set(row.id, hit); // most recently used
        return hit[1];
      }
      this.decodeCount++;
      const r = RecipeJson.decodeRecipe(row.json);
      this.known.set(row.id, [row.json, r]);
      while (this.known.size > this.max) this.known.delete(this.known.keys().next().value!);
      return r;
    });
  }
}

/** Unchanged rows give the very same objects back, so this costs nothing. */
const sameObjects = (a: readonly Recipe[], b: readonly Recipe[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** More changed rows than this at once (an import, a sync after a long time away) and the whole list is read again. */
const MAX_ROWS_READ_ALONE = 100;
/** More lists than this (all recipes, my box, a few others) and a further one is read straight from the table. */
const MAX_LISTS_KEPT = 6;

interface KeptList {
  /** Null = every recipe (RecipeDao.all); else that box. */
  readonly boxId: string | null;
  recipes: readonly Recipe[];
  readonly watchers: Set<(rs: Recipe[]) => void>;
}

/** The recipe lists the screens watch (every recipe, my box), read once and shared.
 *
 * Before this, every watcher ran its own `SELECT *` of the whole table after every write: with the Recipes tab, the
 * Pantry tab and the photo backup watching, one tap on a heart read 951 recipes' JSON out of the database three times
 * (37 ms on a PC, far more on a phone, where every string crosses into JavaScript). Now a write tells this which rows
 * it changed (RecipeDatabase.onRows); the lists are brought up to date once, by reading the ids in order and only the
 * changed rows whole, and every watcher is given the same result. A write that cannot name its rows, a rollback, or a
 * big batch reads the lists whole again, exactly as before. The statements are RecipeDao's own, so the order of the
 * lists is the order it always was.
 *
 * It is correct at any moment, not only after a transaction: a read brings the lists up to date first, so code that
 * writes and then reads inside one transaction sees its own writes. */
class RecipeLists {
  private readonly lists = new Map<string, KeptList>();
  private readonly byId = new Map<string, Recipe>();
  /** Rows changed since the lists were last brought up to date; 'all' = cannot say which. */
  private stale: Set<string> | 'all' = new Set();
  private listening = false;

  constructor(private readonly db: RecipeDatabase, private readonly decoder: RecipeDecoder) {}

  /** The list now. A new array each time (callers sort and keep them). */
  read(boxId: string | null): Recipe[] {
    const list = this.list(boxId);
    if (list === null) return this.decoder.decode(this.db.recipes.rows(boxId));
    this.refresh();
    return [...list.recipes];
  }

  watch(boxId: string | null, onValue: (rs: Recipe[]) => void): Closeable {
    const list = this.list(boxId);
    if (list === null) return this.db.watch(['recipes'], () => this.decoder.decode(this.db.recipes.rows(boxId)), onValue);
    this.refresh();
    list.watchers.add(onValue);
    onValue([...list.recipes]);
    return { close: () => void list.watchers.delete(onValue) };
  }

  private list(boxId: string | null): KeptList | null {
    const key = boxId === null ? 'all' : `box:${boxId}`;
    const kept = this.lists.get(key);
    if (kept !== undefined) return kept;
    if (this.lists.size >= MAX_LISTS_KEPT) return null;
    if (!this.listening) {
      this.listening = true;
      this.db.onRows('recipes', (ids) => this.changed(ids));
      // After each write (or the outermost transaction): once for all the lists, then every watcher.
      this.db.watch(['recipes'], () => null, () => this.emit());
    }
    this.refresh(); // what is already kept is current before a list joins
    const list: KeptList = { boxId, recipes: this.readWhole(boxId), watchers: new Set() };
    this.lists.set(key, list);
    return list;
  }

  private changed(ids: readonly string[] | null): void {
    if (this.stale === 'all') return;
    if (ids === null) this.stale = 'all';
    else for (const id of ids) this.stale.add(id);
  }

  private emit(): void {
    this.refresh();
    for (const list of [...this.lists.values()]) {
      for (const w of [...list.watchers]) if (list.watchers.has(w)) w([...list.recipes]);
    }
  }

  private readWhole(boxId: string | null): Recipe[] {
    const recipes = this.decoder.decode(this.db.recipes.rows(boxId));
    for (const r of recipes) this.byId.set(r.id, r);
    return recipes;
  }

  private refresh(): void {
    const stale = this.stale;
    if (stale !== 'all' && stale.size === 0) return;
    this.stale = new Set();
    if (stale === 'all' || stale.size > MAX_ROWS_READ_ALONE) {
      this.byId.clear();
      for (const list of this.lists.values()) list.recipes = this.readWhole(list.boxId);
      return;
    }
    const rows = this.db.recipes.byIds([...stale]);
    const fresh = this.decoder.decode(rows);
    for (const id of stale) this.byId.delete(id);
    for (const r of fresh) this.byId.set(r.id, r);
    for (const list of this.lists.values()) {
      const out: Recipe[] = [];
      let whole = false;
      for (const id of this.db.recipes.ids(list.boxId)) {
        const r = this.byId.get(id);
        if (r === undefined) {
          whole = true; // a row this never saw: read the list as before
          break;
        }
        out.push(r);
      }
      list.recipes = whole ? this.readWhole(list.boxId) : out;
    }
  }
}

// ---------------------------------------------------------------------------------------------- recipes

export class RecipeRepository {
  /** Shared by every screen: a change decodes only the rows it touched. */
  readonly decoder = new RecipeDecoder();
  private readonly outbox: SyncOutboxWriter;
  private readonly lists: RecipeLists;

  constructor(private readonly db: RecipeDatabase, private readonly clock: Clock, outbox?: SyncOutboxWriter) {
    this.outbox = outbox ?? SyncOutboxWriter.none(db);
    this.lists = new RecipeLists(db, this.decoder);
  }

  /** The box's recipes, newest change first; boxId defaults to "my-box". */
  observe(onValue: (rs: Recipe[]) => void, boxId: string = MY_BOX): Closeable {
    return this.lists.watch(boxId, distinctUntilChanged(sameObjects, onValue));
  }

  observeAll(onValue: (rs: Recipe[]) => void): Closeable {
    return this.lists.watch(null, distinctUntilChanged(sameObjects, onValue));
  }

  observeOne(id: string, onValue: (r: Recipe | null) => void): Closeable {
    let lastJson: string | null | undefined;
    return this.db.recipes.observe(id, (e) => {
      const json = e?.json ?? null;
      if (json === lastJson) return;
      lastJson = json;
      onValue(e === null ? null : RecipeJson.decodeRecipe(e.json));
    });
  }

  get(id: string): Recipe | null {
    const e = this.db.recipes.get(id);
    return e === null ? null : RecipeJson.decodeRecipe(e.json);
  }

  all(): Recipe[] {
    return this.lists.read(null);
  }

  count(): number {
    return this.db.recipes.count();
  }

  /** Saves and returns the stored copy (id assigned, timestamps set). */
  save(recipe: Recipe): Recipe {
    return this.saveExact(recipe, false);
  }

  /** exactPhotoRef: recipe was made from the row as it is now (Undo), so its photoRef is meant, null included. */
  private saveExact(recipe: Recipe, exactPhotoRef: boolean): Recipe {
    return this.db.transaction(() => {
      // Read inside the transaction: whoever writes last also carries the later time.
      const now = this.clock();
      const existing = !kotlinIsBlank(recipe.id) ? this.get(recipe.id) : null;
      const stored = copyRecipe(recipe, {
        id: kotlinIsBlank(recipe.id) ? newId() : recipe.id,
        photoRef: existing === null || exactPhotoRef ? recipe.photoRef : PhotoRefs.afterSave(existing, recipe),
        createdAt: recipe.createdAt === 0 ? now : recipe.createdAt,
        updatedAt: now,
      });
      this.db.recipes.upsert(toRecipeEntity(stored));
      this.noteReplaced(existing?.photoRef ?? null, stored.photoRef, now);
      this.outbox.recipe(existing, stored, now);
      return stored;
    });
  }

  /** A backed-up photo that was replaced or removed is deleted later, once nothing points at it (PhotoBackup.sweep). */
  private noteReplaced(old: string | null, neu: string | null, now: number): void {
    const uid = PhotoRefs.parse(old)?.uid;
    if (uid === undefined || uid === null) return;
    if (old !== null && old !== neu) this.db.photoNotes.addIfNew({ key: old, uid, kind: PhotoNoteKinds.DELETE, at: now });
  }

  /** Photo backup: recipe id -> [the photo that was uploaded, its Storage path]. Touches nothing else. */
  setPhotoRefs(uid: string, refs: ReadonlyMap<string, readonly [string, string]>): void {
    if (refs.size === 0) return;
    this.db.transaction(() => {
      for (const [id, [photo, ref]] of refs) {
        const now = this.get(id);
        if (now === null || now.photo !== photo) {
          this.noteReplaced(ref, null, this.clock());
          continue;
        }
        if (now.photoRef === ref) continue;
        this.noteReplaced(now.photoRef, ref, this.clock());
        this.db.recipes.setJson(id, RecipeJson.encodeRecipe(copyRecipe(now, { photoRef: ref })));
        this.outbox.photoRef(uid, now, ref);
      }
    });
  }

  saveAll(recipes: readonly Recipe[]): void {
    const now = this.clock();
    const here = recipes.length === 0 ? new Map<string, Recipe>() : new Map(this.all().map((r) => [r.id, r] as const));
    const stored = recipes.map((r) => {
      const h = here.get(r.id);
      const it = h === undefined ? r : copyRecipe(r, { photoRef: PhotoRefs.afterSave(h, r) });
      return copyRecipe(it, { createdAt: it.createdAt === 0 ? now : it.createdAt, updatedAt: it.updatedAt > 0 ? it.updatedAt : now });
    });
    this.db.transaction(() => {
      const before = this.outbox.active ? new Map(this.all().map((r) => [r.id, r] as const)) : new Map<string, Recipe>();
      this.db.recipes.upsertAll(stored.map(toRecipeEntity));
      // Stamped with each recipe's own updatedAt: the seeded samples must lose to any real cloud edit.
      for (const it of stored) this.outbox.recipe(before.get(it.id) ?? null, it, it.updatedAt);
    });
  }

  /** A file import: brand-new rows, all or none, stamped at; whatever check throws undoes everything.
   * keepCreatedAt (Todd's change 1.0.15, a Coquina export): a recipe's own createdAt stays. */
  addNew(recipes: Iterable<Recipe>, at: number, o: { check?: () => void; keepCreatedAt?: boolean } = {}): void {
    const check = o.check ?? (() => {});
    const all = [...recipes];
    this.db.transaction(() => {
      for (let i = 0; i < all.length; i += 50) {
        check();
        const stored = all.slice(i, i + 50).map((r) => copyRecipe(r, { createdAt: o.keepCreatedAt && r.createdAt > 0 ? r.createdAt : at, updatedAt: at }));
        this.db.recipes.upsertAll(stored.map(toRecipeEntity));
        for (const it of stored) this.outbox.recipe(null, it, at);
      }
      check();
    });
  }

  /** Undo of addNew: deletes those of ids still as they were written at. Second = how many were changed since. */
  removeUnchanged(ids: readonly string[], at: number): [string[], number] {
    return this.db.transaction(() => {
      const removed: string[] = [];
      let changed = 0;
      for (const id of ids) {
        const row = this.db.recipes.get(id);
        if (row === null) continue;
        if (row.updatedAt !== at) {
          changed++;
          continue;
        }
        const c = this.clock();
        const now = c > at + 1 ? c : at + 1;
        this.db.recipes.softDelete(id, now);
        this.outbox.deleted('RECIPES', id, now);
        removed.push(id);
      }
      return [removed, changed];
    });
  }

  /** A row over 2 MB can't be read back from the database, and a synced document stops at 1 MB. */
  static fits(r: Recipe): boolean {
    const MAX = 900000;
    const text = RecipeJson.encodeRecipe(r);
    return text.length <= Math.floor(MAX / 3) || new TextEncoder().encode(text).length <= MAX;
  }

  delete(id: string): void {
    this.db.transaction(() => {
      const now = this.clock();
      this.db.recipes.softDelete(id, now);
      this.outbox.deleted('RECIPES', id, now);
    });
  }

  update(id: string, change: (r: Recipe) => Recipe): Recipe | null {
    return this.db.transaction(() => {
      const r = this.get(id);
      return r === null ? null : this.save(change(r));
    });
  }

  /** Like update, but writes nothing at all (no timestamp, nothing for sync) when change answers null. */
  updateIf(id: string, change: (r: Recipe) => Recipe | null, exactPhotoRef = false): Recipe | null {
    return this.db.transaction(() => {
      const r = this.get(id);
      const changed = r === null ? null : change(r);
      return changed === null ? null : this.saveExact(changed, exactPhotoRef);
    });
  }

  /** Every cook of recipe [from] on this phone now belongs to [to] (a recipe moved into a family box: its cooks follow
   * it to its id there; Copy all brings them back to the copy), their docs in the account too. */
  moveAllCooks(from: string, to: string): void {
    if (from === to) return;
    this.moveCooks(this.db.cookLog.idsFor(from), from, to);
  }

  /** Merging duplicates, and its Undo: the cooks follow the recipe, and so do their docs in the account. */
  moveCooks(ids: readonly string[], from: string, to: string): void {
    if (ids.length === 0) return;
    this.db.transaction(() => {
      const moving = this.db.cookLog.of(ids, from);
      this.db.cookLog.move(ids, from, to);
      const me = this.outbox.owner;
      if (me === null) return;
      for (const c of moving) {
        if (c.ownerUid === me && PhotoRefs.isOwn(c.photoRef, me)) {
          this.outbox.enqueue(`users/${me}/cooks`, c.id, new Map([['recipeId', kx.str(to)]]), this.clock());
        }
      }
    });
  }

  /** Sync gave up sending ref: while the photo file is here, photo backup works it out again. */
  photoRefNotSent(id: string, ref: string): void {
    this.db.transaction(() => {
      const now = this.get(id);
      if (now !== null && now.photoRef === ref && now.photo !== null && RecipePhotos.isWorkingLocal(now.photo)) {
        this.db.recipes.setJson(id, RecipeJson.encodeRecipe(copyRecipe(now, { photoRef: null })));
      }
    });
  }

  toggleFavorite = (id: string): Recipe | null => this.update(id, (it) => copyRecipe(it, { favorite: !it.favorite }));
  setRating = (id: string, rating: number | null): Recipe | null => this.update(id, (it) => copyRecipe(it, { rating }));
  /** Todd's change (1.0.39): "how easy was this to make", 1 (hard) .. 5 (easy); since 2026-11-30 any of the five,
   * and null takes it away (sync sends the clear as a null field, like a cleared rating). */
  setEase = (id: string, ease: number | null): Recipe | null => this.update(id, (it) => copyRecipe(it, { easeRating: ease }));
  /** Todd's change (1.0.39): the main protein (one of ProteinGuess.names). */
  setProtein = (id: string, protein: string): Recipe | null => this.update(id, (it) => copyRecipe(it, { protein }));
  /** The original steps are never touched. */
  setSimplified = (id: string, steps: readonly Step[] | null): Recipe | null => this.update(id, (it) => copyRecipe(it, { simplifiedSteps: steps }));

  /** Puts a photo file on a recipe that has none to show on this phone. False = not needed any more. */
  restorePhoto(id: string, path: string): boolean {
    return this.db.transaction(() => {
      const current = this.get(id);
      if (current === null || RecipePhotos.usable(current.photo) !== null) return false;
      this.db.recipes.setJson(id, RecipeJson.encodeRecipe(copyRecipe(current, { photo: path })));
      return true;
    });
  }

  /** ease (1.0.5): kept on the recipe like the stars. makeSeconds (1.0.29): this cook's time, added to the average. */
  logCook(log: CookLog, o: { ease?: number | null; makeSeconds?: number | null } = {}): string {
    const id = kotlinIsBlank(log.id) ? newId() : log.id;
    this.db.transaction(() => {
      this.db.cookLog.upsert({
        id, recipeId: log.recipeId, cookedAt: log.cookedAt, rating: log.rating, note: log.note,
        photo: log.photo, photoRef: null, ownerUid: this.outbox.owner,
      });
      const mine = this.update(log.recipeId, (it) =>
        MakeTime.add(
          copyRecipe(it, { cookedCount: it.cookedCount + 1, rating: log.rating ?? it.rating, easeRating: o.ease ?? it.easeRating }),
          o.makeSeconds ?? null,
        ),
      );
      // Todd (2026-12-06): each cook keeps its time, so it can be fixed later (setCookTime); 0 = logged with no time.
      // Only on your own recipes, the ones whose average it goes into.
      const lab = mine === null ? log.lab : CookLabs.of({ ...(log.lab ?? EMPTY_COOK_LAB), madeSeconds: o.makeSeconds ?? 0 });
      if (!CookLabs.isEmpty(lab)) this.db.cookLab.put(id, JSON.stringify(CookLabs.toJson(lab!)));
    });
    return id;
  }

  /** Todd's change (1.0.15): every cook on this phone (Export my recipes), oldest first. Cooking lab notes ride along. */
  allCooks(): CookLog[] {
    const labs = this.db.cookLab.all();
    return [...this.db.cookLog.all()].sort((a, b) => a.cookedAt - b.cookedAt).map((e) => withLab(e, labs));
  }

  /** Cooking lab (2026-12-01): a recipe's cooks, newest first, with their notes; again after every change. */
  observeCooks(recipeId: string, onValue: (cooks: CookLog[]) => void): Closeable {
    return this.db.watch(
      ['cook_log', 'cook_lab'],
      () => {
        const labs = this.db.cookLab.all();
        return this.db.select(CookLogTable, 'SELECT * FROM cook_log WHERE recipeId = ? ORDER BY cookedAt DESC', [recipeId]).map((e) => withLab(e, labs));
      },
      onValue,
    );
  }

  /** Todd (2026-12-06): fix one cook's time (seconds; null or 0 = no time), and the recipe's average with it. Only a
   * cook whose time is known (logged on this phone since then) on your own recipe; false otherwise. */
  setCookTime(cookId: string, seconds: number | null): boolean {
    return this.db.transaction(() => {
      const cook = this.db.cookLog.get(cookId);
      if (cook === null || this.get(cook.recipeId) === null) return false;
      const was = cookLabOf(this.db.cookLab.all().get(cookId));
      const before = was.madeSeconds ?? null;
      if (before === null) return false;
      const to = seconds !== null && seconds > 0 ? Math.min(MakeTime.maxSeconds, Math.trunc(seconds)) : 0;
      if (to === before) return true;
      this.update(cook.recipeId, (it) => MakeTime.change(it, before, to));
      this.db.cookLab.put(cookId, JSON.stringify(CookLabs.toJson(CookLabs.of({ ...was, madeSeconds: to }))));
      return true;
    });
  }

  /** Todd (2026-12-06): your time to make it, set by hand (MakeTime.setAverage; null clears it). */
  setMakeAverage = (id: string, minutes: number | null): Recipe | null => this.update(id, (it) => MakeTime.setAverage(it, minutes));

  /** Cooking lab: one cook's notes; empty notes remove them. */
  setCookLab(cookId: string, lab: CookLab): void {
    // The cook's time stays as it is: only setCookTime changes it, with the average.
    const madeSeconds = cookLabOf(this.db.cookLab.all().get(cookId)).madeSeconds ?? null;
    const kept = CookLabs.of({ ...lab, madeSeconds });
    this.db.cookLab.put(cookId, CookLabs.isEmpty(kept) ? null : JSON.stringify(CookLabs.toJson(kept)));
  }

  /** Todd's change (1.0.15): cooks brought in by an import, as they were. One whose id is taken gets a new id. */
  addCooks(cooks: readonly CookLog[]): number {
    if (cooks.length === 0) return 0;
    const here = new Set(this.db.cookLog.ids());
    let added = 0;
    this.db.transaction(() => {
      for (const c of cooks) {
        const id = kotlinIsBlank(c.id) || here.has(c.id) ? newId() : c.id;
        here.add(id);
        this.db.cookLog.upsert({ id, recipeId: c.recipeId, cookedAt: c.cookedAt, rating: c.rating, note: c.note, photo: c.photo, photoRef: null, ownerUid: this.outbox.owner });
        if (!CookLabs.isEmpty(c.lab)) this.db.cookLab.put(id, JSON.stringify(CookLabs.toJson(c.lab!)));
        added++;
      }
    });
    return added;
  }

  /** Recipe id -> when it was last cooked on this phone. */
  lastCooked(): Map<string, number> {
    return new Map(this.db.cookLog.lastCooked().map((l) => [l.recipeId, l.cookedAt]));
  }
}

// ---------------------------------------------------------------------------------------------- pantry

const toPantryItem = (
  e: PantryEntity,
  counts: ReadonlyMap<string, number>,
  containers: ReadonlyMap<string, number[]>,
  details: ReadonlyMap<string, PantryDetails>,
): PantryItem =>
  reconciled(
    pantryItem(e.id, e.name, {
      category: e.category, level: e.level, note: e.note, usesSinceRestock: e.usesSinceRestock, updatedAt: e.updatedAt, fraction: e.fraction,
      count: counts.get(e.id) ?? null,
      containers: containers.get(e.id) ?? null,
      brand: details.get(e.id)?.brand ?? null,
      quantity: details.get(e.id)?.quantity ?? null,
    }),
  );

const toPantryEntity = (p: PantryItem): PantryEntity => ({
  id: p.id, name: p.name, category: p.category, level: p.level, note: p.note, usesSinceRestock: p.usesSinceRestock, updatedAt: p.updatedAt,
  isDeleted: false, pendingSync: true, fraction: p.fraction,
});

export class PantryRepository {
  private readonly outbox: SyncOutboxWriter;
  private lastStamp = 0;

  // Family pantry (Todd 2026-12-01: "family should share a pantry"): FamilyPantryRepository (pantry/familyPantry.ts)
  // keeps every action below and stores its rows elsewhere, by overriding observe, all, write and delete.
  constructor(protected readonly db: RecipeDatabase, protected readonly clock: Clock, outbox?: SyncOutboxWriter) {
    this.outbox = outbox ?? SyncOutboxWriter.none(db);
  }

  observe(onValue: (items: PantryItem[]) => void): Closeable {
    const emit = distinctUntilChanged(listEquals(pantryItemEquals), onValue);
    return this.db.pantry.observe((rows) => {
      const counts = this.db.pantry.counts();
      const containers = this.db.pantry.containers();
      const details = this.db.pantry.details();
      emit(rows.map((r) => toPantryItem(r, counts, containers, details)));
    });
  }

  all(): PantryItem[] {
    const counts = this.db.pantry.counts();
    const containers = this.db.pantry.containers();
    const details = this.db.pantry.details();
    return this.db.pantry.all().map((r) => toPantryItem(r, counts, containers, details));
  }

  /** Two changes in the same millisecond get different stamps (sync breaks an exact tie by value, not by order). */
  protected stamp(): number {
    const now = this.clock();
    const next = now <= this.lastStamp && this.lastStamp - now < 1000 ? this.lastStamp + 1 : now;
    this.lastStamp = next;
    return next;
  }

  upsert(items: readonly PantryItem[]): void {
    this.db.transaction(() => this.write(items));
  }

  protected write(items: readonly PantryItem[]): void {
    const now = this.stamp();
    const before = this.outbox.active ? new Map(this.all().map((p) => [p.id, p] as const)) : new Map<string, PantryItem>();
    // reconciled(): a copy with a new level keeps a stale fraction; the level name wins.
    const stored = items.map((it) => ({ ...reconciled(it), id: kotlinIsBlank(it.id) ? newId() : it.id, updatedAt: now }));
    this.db.pantry.upsertAll(stored.map(toPantryEntity));
    this.db.pantry.setCounts(stored.map((it) => [it.id, it.count] as const));
    this.db.pantry.setContainers(stored.map((it) => [it.id, it.containers] as const));
    this.db.pantry.setDetails(stored.map((it) => [it.id, { brand: it.brand, quantity: it.quantity }] as const));
    for (const it of stored) this.outbox.pantry(before.get(it.id) ?? null, it, now);
  }

  protected stored(id: string): PantryItem | null {
    return this.all().find((it) => it.id === id) ?? null;
  }

  /** A whole bucket (long-press menu): the fraction goes to its top value. Only the level changes. */
  setLevel(item: PantryItem, level: PantryLevel): void {
    this.db.transaction(() => this.writeLevel(this.stored(item.id) ?? item, level));
  }

  private writeLevel(item: PantryItem, level: PantryLevel): void {
    this.write([{ ...withLevel(item, level), usesSinceRestock: level === 'FULL' ? 0 : item.usesSinceRestock }]);
  }

  /** A number of bars (0..5, PANTRY_BARS) from the hold menu or the scanner: the amount goes to that many fifths. */
  setBars(item: PantryItem, bars: number): void {
    this.db.transaction(() => this.writeBars(this.stored(item.id) ?? item, bars));
  }

  private writeBars(item: PantryItem, bars: number): void {
    const f = barsFraction(bars);
    this.write([{ ...withFraction(item, f), usesSinceRestock: f >= 1.0 ? 0 : item.usesSinceRestock }]);
  }

  /** Counted items: how many there are (the + and - and the scanner). Back up from none is a restock. */
  setCount(item: PantryItem, count: number): void {
    this.db.transaction(() => {
      const current = this.stored(item.id) ?? item;
      const next = withCount(current, count);
      const restocked = (current.count ?? 0) < (next.count ?? 0);
      this.write([{ ...next, usesSinceRestock: restocked ? 0 : current.usesSinceRestock }]);
    });
  }

  /** Several containers (Todd 2026-12-01): "Add another container", a new full one. Bought, so a restock. */
  addContainer(item: PantryItem): void {
    this.db.transaction(() => {
      const current = this.stored(item.id) ?? item;
      this.write([{ ...addContainer(current), usesSinceRestock: 0 }]);
    });
  }

  /** "Used up" on container i; the last one makes the item Out. The new level; null when the item is gone. */
  usedUpContainer(item: PantryItem, i: number): PantryLevel | null {
    return this.db.transaction(() => {
      const current = this.stored(item.id);
      if (current === null) return null;
      const next = usedUpContainer(current, i);
      this.write([next]);
      return next.level;
    });
  }

  /** Bars tapped on container i (0 = used up). The new level; null when the item is gone. */
  setContainerBars(item: PantryItem, i: number, bars: number): PantryLevel | null {
    return this.db.transaction(() => {
      const current = this.stored(item.id);
      if (current === null) return null;
      const next = setContainerBars(current, i, bars);
      const a = amountsOf(current);
      this.write([{ ...next, usesSinceRestock: bars >= PANTRY_BARS && i < a.length && containerBars(a[i]!) < PANTRY_BARS ? 0 : current.usesSinceRestock }]);
      return next.level;
    });
  }

  /** "Count it" / "Use bars" from the hold menu. */
  setCounted(item: PantryItem, counted: boolean): void {
    this.db.transaction(() => {
      const current = this.stored(item.id) ?? item;
      this.write([counted ? toCounted(current) : toBars(current)]);
    });
  }

  /**
   * One tap on the gauge uses one of the five bars; out wraps to full. On a counted item it uses one (down to none).
   * The new level; null when the item is gone.
   */
  tap(item: PantryItem): PantryLevel | null {
    return this.db.transaction(() => {
      // The stored row, not the (possibly a frame old) item the screen drew: two quick taps must be two bars.
      const current = this.stored(item.id);
      if (current === null) return null;
      if (current.count !== null) {
        const next = withCount(current, current.count - 1);
        this.write([next]);
        return next.level;
      }
      if (current.containers !== null) {
        // Several containers: one bar from the one in use; its last bar uses it up.
        const a = amountsOf(current);
        const i = inUseIndex(a);
        const next = setContainerBars(current, i, containerBars(a[i]!) - 1);
        this.write([next]);
        return next.level;
      }
      const bars = pantryBars(current);
      const next = bars === 0 ? PANTRY_BARS : bars - 1;
      this.writeBars(current, next);
      return levelOfFraction(barsFraction(next));
    });
  }

  delete(id: string): void {
    this.db.transaction(() => {
      const now = this.stamp();
      this.db.pantry.softDelete(id, now);
      this.outbox.deleted('PANTRY', id, now);
    });
  }

  /** The hold menu's Remove (bug hunt 2026-12-02: its Undo left the item gone): takes the item out and hands back
   * exactly what was stored (count, containers, brand and size included), for Undo (restore). Null when already gone. */
  remove(id: string): PantryItem | null {
    return this.db.transaction(() => {
      const was = this.stored(id);
      if (was === null) return null;
      this.delete(id);
      return was;
    });
  }

  /** Undo of remove: the item back as it was (same id). Written after the delete, so it is newer than the tombstone
   * and revives the item everywhere it syncs (the family pantry's too). */
  restore(item: PantryItem): void {
    this.db.transaction(() => this.write([item]));
  }

  /** "I made this": the recipe's herbs, spices, blends, basics and oils drain by the amount used (PantryDraw). */
  drawDown(recipe: Recipe, factor = 1.0): PantryUse[] {
    return this.db.transaction(() => {
      const uses = PantryDraw.draw(recipe, this.all(), this.clock(), factor);
      if (uses.length > 0) this.write(uses.map((u) => u.after));
      return uses;
    });
  }

  /** Undo of drawDown: puts back each item exactly as it was; an item changed again since is left alone. */
  undoDraw(uses: readonly PantryUse[]): void {
    this.db.transaction(() => {
      const now = new Map(this.all().map((p) => [p.id, p] as const));
      const restore = uses
        .filter((u) => {
          const it = now.get(u.after.id);
          return it !== undefined && it.fraction === u.after.fraction && it.level === u.after.level && it.usesSinceRestock === u.after.usesSinceRestock;
        })
        .map((u) => u.before);
      if (restore.length > 0) this.write(restore);
    });
  }
}

// ---------------------------------------------------------------------------------------------- plan

/** A stored plan row as an entry, course as saved (null when a 0.2.4 phone left it unset). */
const planEntryOf = (row: PlanEntity): PlanEntry =>
  ({
    id: row.id, epochDay: row.epochDay, kind: row.kind, title: row.title, recipeId: row.recipeId, servings: row.servings, note: row.note,
    makesExtra: row.makesExtra, course: row.course,
  }) as PlanEntry;

const LONG_MIN = Number.MIN_SAFE_INTEGER;
const LONG_MAX = Number.MAX_SAFE_INTEGER;

export class PlanRepository {
  private readonly outbox: SyncOutboxWriter;

  constructor(private readonly db: RecipeDatabase, private readonly clock: Clock, outbox?: SyncOutboxWriter) {
    this.outbox = outbox ?? SyncOutboxWriter.none(db);
  }

  /** Entries come back with a course: one a 0.2.4 phone wrote (no course) gets its recipe's default slot. */
  observeRange(fromDay: number, toDay: number, onValue: (es: PlanEntry[]) => void): Closeable {
    return this.db.plan.observeRange(fromDay, toDay, (rows) => onValue(this.resolve(rows)));
  }

  range(fromDay: number, toDay: number): PlanEntry[] {
    return this.resolve(this.db.plan.range(fromDay, toDay));
  }

  upsert(entry: PlanEntry): void {
    this.upsertAll([entry]);
  }

  upsertAll(entries: readonly PlanEntry[]): void {
    const stored = entries.map((e) => ({ ...e, id: kotlinIsBlank(e.id) ? newId() : e.id }));
    this.db.transaction(() => {
      const now = this.clock();
      const before = this.outbox.active ? new Map(this.range(LONG_MIN, LONG_MAX).map((p) => [p.id, p] as const)) : new Map<string, PlanEntry>();
      this.db.plan.upsertAll(
        stored.map((it) => ({
          id: it.id, epochDay: it.epochDay, kind: it.kind, title: it.title, recipeId: it.recipeId, servings: it.servings, note: it.note,
          makesExtra: it.makesExtra, updatedAt: now, isDeleted: false, pendingSync: true, course: it.course,
        })),
      );
      for (const it of stored) this.outbox.plan(before.get(it.id) ?? null, it, now);
    });
  }

  delete(id: string): void {
    this.db.transaction(() => {
      const now = this.clock();
      this.db.plan.softDelete(id, now);
      this.outbox.deleted('PLAN', id, now);
    });
  }

  /** Saves only the entries whose day and meal slot are still empty, and whose recipe is not already planned in the
   * week from weekStart (or, for Plan my meals, weekStart..to). Returns what was saved. */
  addWhereFree(entries: readonly PlanEntry[], weekStart: number, to: number = weekStart + 6): PlanEntry[] {
    if (entries.length === 0) return [];
    return this.db.transaction(() => {
      const there = this.range(weekStart, to);
      const key = (day: number, slot: MealSlot): string => `${day}|${slot}`;
      const takenSlots = new Set(there.map((it) => key(it.epochDay, it.course ?? 'DINNER')));
      const takenRecipes = new Set(there.flatMap((it) => (it.recipeId === null ? [] : [it.recipeId])));
      const free: PlanEntry[] = [];
      for (const e0 of entries) {
        const e = { ...e0, id: kotlinIsBlank(e0.id) ? newId() : e0.id };
        const slot = key(e.epochDay, e.course ?? 'DINNER');
        if (!takenSlots.has(slot) && (e.recipeId === null || !takenRecipes.has(e.recipeId))) {
          takenSlots.add(slot);
          if (e.recipeId !== null) takenRecipes.add(e.recipeId);
          free.push(e);
        }
      }
      if (free.length > 0) this.upsertAll(free);
      return free;
    });
  }

  /** Undo of addWhereFree: removes them, except any moved or changed since. Returns how many went. */
  removeIfUnchanged(entries: readonly PlanEntry[]): number {
    if (entries.length === 0) return 0;
    return this.db.transaction(() => {
      const days = entries.map((e) => e.epochDay);
      const there = this.range(Math.min(...days), Math.max(...days));
      const gone = entries.filter((it) => there.some((t) => planEntryEquals(t, it)));
      for (const it of gone) this.delete(it.id);
      return gone.length;
    });
  }

  /** "Repeat a week": copies fromDay..+6 onto toDay..+6. */
  copyWeek(fromDay: number, toDay: number): void {
    const src = this.range(fromDay, fromDay + 6);
    this.upsertAll(src.map((it) => ({ ...it, id: newId(), epochDay: it.epochDay - fromDay + toDay })));
  }

  /** Every entry on recipe [from] names [to] instead (Todd, 2026-12-02: "plan entries moved to family box should point at
   * family box"): a recipe moved into a family or Friend Group box, or copied back out of one when leaving it
   * (plan/planFollow.ts). The same per-field change sync sends for any edit. Returns the entries changed. */
  repointRecipe(from: string, to: string): PlanEntry[] {
    if (from === to) return [];
    return this.db.transaction(() => {
      const hit = this.range(LONG_MIN, LONG_MAX).filter((it) => it.recipeId === from);
      if (hit.length > 0) this.upsertAll(hit.map((it) => ({ ...it, recipeId: to })));
      return hit;
    });
  }

  /** The plan's hold menu, Remove (Todd, 2026-12-02: long-press no longer deletes at once): takes the entry off the plan
   * and hands back exactly what was stored (course as saved, even when unset), for Undo (restore). Null when it was
   * already gone. */
  remove(id: string): PlanEntry | null {
    return this.db.transaction(() => {
      const row = this.db.plan.get(id);
      if (row === null) return null;
      this.delete(id);
      return planEntryOf(row);
    });
  }

  /** Undo of remove or move: puts the entry back exactly as it was (same id, day, meal, recipe, servings, note). Synced
   * like any edit: written after the delete, it revives the document everywhere (FieldMerge's "an edit newer than the
   * delete revives it"), the family's shared plan included. */
  restore(entry: PlanEntry): void {
    this.upsertAll([entry]);
  }

  /** The hold menu's Move to another day: the same entry (id, recipe, servings, note, makes extra) on [day] at [slot];
   * nothing else on that day is touched. Hands back the entry as it was stored, for Undo (restore); null when gone.
   * A made meal stays on its day (Todd, 2026-12-08; plan/madeMeals.ts): null, and nothing moves. */
  move(id: string, day: number, slot: MealSlot): PlanEntry | null {
    return this.db.transaction(() => {
      const row = this.db.plan.get(id);
      if (row === null) return null;
      const before = planEntryOf(row);
      if (this.isMade(before)) return null;
      if (before.epochDay !== day || before.course !== slot) this.upsert({ ...before, epochDay: day, course: slot });
      return before;
    });
  }

  /** The hold menu's Add to another day (Todd, 2026-12-08, for a made meal): the same meal (recipe, title, servings,
   * note, makes extra) planned again on [day] at [slot] as a new entry; the one held stays as it is, and so does
   * anything else on that meal. Hands back the new entry, for Undo (removeIfUnchanged); null when the meal is gone. */
  planAgain(id: string, day: number, slot: MealSlot): PlanEntry | null {
    return this.db.transaction(() => {
      const row = this.db.plan.get(id);
      if (row === null) return null;
      const again = { ...planEntryOf(row), id: newId(), epochDay: day, course: slot };
      this.upsert(again);
      return again;
    });
  }

  /** The hold menu's Leftovers on another day (Todd, 2026-12-08; Flutter PlanViewModel.addLeftovers): "Leftover
   * <title>" (kind LEFTOVERS, the same recipe, no servings or note) on [day] at [slot], a new entry; nothing else on
   * that meal is touched. Hands back the new entry, for Undo (removeIfUnchanged); null when the meal is gone. */
  planLeftovers(id: string, day: number, slot: MealSlot): PlanEntry | null {
    return this.db.transaction(() => {
      const row = this.db.plan.get(id);
      if (row === null) return null;
      const from = planEntryOf(row);
      const left = planEntry(newId(), day, 'LEFTOVERS', PlanEntryMenu.leftoversTitle(from), { recipeId: from.recipeId, course: slot });
      this.upsert(left);
      return left;
    });
  }

  /** Was this meal made: a cook of its recipe logged on this phone on the meal's day (plan/madeMeals.ts). */
  isMade(entry: PlanEntry): boolean {
    return MadeMeals.canBeMade(entry) && this.madeIn([entry]).has(entry.id);
  }

  /** The made meals from [fromDay] to [toDay], by entry id; again whenever the plan or the cook log changes. */
  observeMade(fromDay: number, toDay: number, onValue: (ids: ReadonlySet<string>) => void): Closeable {
    let last: ReadonlySet<string> | null = null;
    return this.db.watch(['plan', 'cook_log'], () => this.madeIn(this.range(fromDay, toDay)), (ids) => {
      if (last !== null && last.size === ids.size && [...ids].every((id) => last!.has(id))) return;
      last = ids;
      onValue(ids);
    });
  }

  private madeIn(entries: readonly PlanEntry[]): ReadonlySet<string> {
    const meals = entries.filter(MadeMeals.canBeMade);
    if (meals.length === 0) return new Set();
    const days = meals.map((e) => e.epochDay);
    const cooks = this.db.cookLog.stampsBetween(MadeMeals.startOf(Math.min(...days)), MadeMeals.startOf(Math.max(...days) + 1));
    return MadeMeals.madeIds(meals, cooks);
  }

  /** Moves an entry to another meal slot (same day). */
  setCourse(entry: PlanEntry, slot: MealSlot): void {
    this.upsert({ ...entry, course: slot });
  }

  private resolve(rows: readonly PlanEntity[]): PlanEntry[] {
    const recipes = new Map<string, Recipe | null>();
    return rows.map((row) => {
      const entry = planEntryOf(row);
      if (entry.course !== null) return entry;
      let recipe: Recipe | null = null;
      const id = entry.recipeId;
      if (id !== null) {
        if (!recipes.has(id)) {
          const e = this.db.recipes.get(id);
          recipes.set(id, e === null ? null : RecipeJson.decodeRecipe(e.json));
        }
        recipe = recipes.get(id) ?? null;
      }
      return { ...entry, course: PlanCourses.defaultSlot(recipe) };
    });
  }
}

// ---------------------------------------------------------------------------------------------- grocery

export class GroceryRepository {
  private readonly outbox: SyncOutboxWriter;

  constructor(private readonly db: RecipeDatabase, private readonly clock: Clock, outbox?: SyncOutboxWriter) {
    this.outbox = outbox ?? SyncOutboxWriter.none(db);
  }

  observe(onValue: (items: GroceryItem[]) => void): Closeable {
    return this.db.grocery.observe((rows) => onValue(rows.map((e) => RecipeJson.decodeGrocery(e.json))));
  }

  all(): GroceryItem[] {
    return this.db.grocery.all().map((e) => RecipeJson.decodeGrocery(e.json));
  }

  /** Replaces the whole list (after a merge). Items no longer present are soft-deleted. On a shared (family) list a
   * line new here is marked with who added it (addedBy, Shopping mode 2026-12-03), so the others' phones can say so. */
  replaceAll(itemsIn: readonly GroceryItem[]): void {
    this.db.transaction(() => {
      const beforeRows = this.db.grocery.all();
      const now = this.clock();
      const items = GroceryRepository.markAdded(itemsIn, new Set(beforeRows.map((r) => r.id)), this.outbox.family === null ? null : this.outbox.owner);
      this.db.grocery.upsertAll(items.map((g, i): GroceryEntity => ({ id: g.id, checked: g.checked, sortOrder: i, json: RecipeJson.encodeGrocery(g), updatedAt: now, isDeleted: false, pendingSync: true })));
      const kept = new Set(items.map((it) => it.id));
      const gone = beforeRows.map((r) => r.id).filter((id) => !kept.has(id));
      if (gone.length > 0) this.db.grocery.softDelete(gone, now);
      if (this.outbox.active) {
        const old = new Map(beforeRows.map((r) => [r.id, [RecipeJson.decodeGrocery(r.json), r.sortOrder] as const]));
        items.forEach((it, i) => this.outbox.grocery(old.get(it.id) ?? null, it, i, now));
        for (const id of gone) this.outbox.deleted('GROCERY', id, now);
      }
    });
  }

  /** [items] with addedBy = [who] on each line not in [had] that has none yet (who null: unchanged). */
  static markAdded(items: readonly GroceryItem[], had: ReadonlySet<string>, who: string | null): readonly GroceryItem[] {
    if (who === null) return items;
    return items.map((g) => (had.has(g.id) || g.addedBy != null ? g : { ...g, addedBy: who }));
  }

  private mutate(change: (list: GroceryItem[]) => GroceryItem[]): void {
    this.db.transaction(() => this.replaceAll(change(this.all())));
  }

  /** Merge a recipe's ingredients into the list. */
  addRecipe(recipe: Recipe, factor = 1.0): void {
    const incoming = GroceryLists.fromRecipe(recipe, factor);
    this.mutate((it) => GroceryLists.merge(it, incoming));
  }

  /** Merge a recipe's ingredients in, tagged with source. False, and nothing changed, when that source is already on
   * the list, unless force. */
  addRecipeOnce(recipe: Recipe, factor: number, source: string, force = false): boolean {
    const incoming = GroceryLists.fromRecipe(recipe, factor, source);
    return this.db.transaction(() => {
      const current = this.all();
      if (!force && GroceryLists.hasSource(current, source)) return false;
      this.replaceAll(GroceryLists.merge(current, incoming));
      return true;
    });
  }

  /** Marks an item as wanted even though the pantry has it ("Add anyway"). */
  setManual(id: string): void {
    this.mutate((list) => list.map((it) => (it.id === id ? { ...it, manual: true } : it)));
  }

  /** Removes one item (the list row's Remove). */
  remove(id: string): void {
    this.mutate((list) => list.filter((it) => it.id !== id));
  }

  addItems(items: readonly GroceryItem[]): void {
    this.mutate((it) => GroceryLists.merge(it, items));
  }

  /** Todd's change (1.0.18): addItems that says what it did, for Undo: [before, after] per line it added (before null)
   * or merged into. */
  addItemsForUndo(items: readonly GroceryItem[]): [GroceryItem | null, GroceryItem][] {
    const changed: [GroceryItem | null, GroceryItem][] = [];
    this.mutate((list) => {
      const before = new Map(list.map((it) => [it.id, it] as const));
      const merged = GroceryLists.merge(list, items);
      for (const it of merged) {
        const was = before.get(it.id) ?? null;
        if (was === null || !groceryItemEquals(was, it)) changed.push([was, it]);
      }
      return merged;
    });
    return changed;
  }

  /** Todd's change (1.0.18): Undo of addItemsForUndo. A line changed again since is left alone. */
  undoAdd(changes: readonly (readonly [GroceryItem | null, GroceryItem])[]): void {
    const byId = new Map(changes.map((c) => [c[1].id, c] as const));
    this.mutate((list) =>
      list.flatMap((item) => {
        const c = byId.get(item.id);
        if (c === undefined || !groceryItemEquals(c[1], item)) return [item];
        return c[0] === null ? [] : [c[0]];
      }),
    );
  }

  /** Todd (2026-12-01): a line's brand and note ("" or blank clears either). */
  setDetails(id: string, brand: string, note: string): void {
    const clean = (s: string): string | null => {
      const t = s.replace(/[ \t]+/g, ' ').trim();
      return t === '' ? null : t;
    };
    this.mutate((list) => list.map((it) => (it.id === id ? { ...it, brand: clean(brand), note: clean(note) } : it)));
  }

  /** Todd's change (1.0.8): pushes these items to store's cart (null = back to the master list only). */
  setStore(ids: readonly string[], store: string | null): void {
    const want = new Set(ids);
    this.mutate((list) => list.map((it) => (want.has(it.id) ? { ...it, store } : it)));
  }

  setChecked(id: string, checked: boolean): void {
    this.mutate((list) => list.map((it) => (it.id === id ? { ...it, checked } : it)));
  }

  /** Changes which recipe some items came from. Returns [before, after]. */
  repointSource(from: string, to: string): [GroceryItem, GroceryItem][] {
    if (!this.all().some((it) => it.sources.includes(from))) return [];
    const changed: [GroceryItem, GroceryItem][] = [];
    this.mutate((list) =>
      list.map((item) => {
        if (!item.sources.includes(from)) return item;
        const after = { ...item, sources: [...new Set(item.sources.map((s) => (s === from ? to : s)))] };
        changed.push([item, after]);
        return after;
      }),
    );
    return changed;
  }

  /** Undo of repointSource, item id -> [sources before, after]: only where the sources are still what it left. */
  restoreSources(changes: ReadonlyMap<string, readonly [readonly string[], readonly string[]]>): void {
    this.mutate((list) =>
      list.map((item) => {
        const c = changes.get(item.id);
        return c !== undefined && c[1].length === item.sources.length && c[1].every((s, i) => s === item.sources[i]) ? { ...item, sources: [...c[0]] } : item;
      }),
    );
  }

  clearChecked(): void {
    this.mutate((list) => list.filter((it) => !it.checked));
  }

  clearAll(): void {
    this.replaceAll([]);
  }
}

/** The Library box switcher's list: "My box" + one per group. Fed by GroupsRepository.boxes. */
export class BoxRepository {
  constructor(readonly boxes: StateFlow<readonly Box[]>) {}
}

