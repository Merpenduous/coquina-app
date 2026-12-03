// Standalone family box (Todd, 2026-12-01: "the family box should be a standalone box, and members can add to it from
// their personal box", with Select all, "Add to family recipes" and "Move to family recipes", de-duplicated when
// several members add the same recipe, and a one-time "copy all" when someone leaves). Replaces the first version, a
// live view over every member's own box.
//
// The family's recipes live at families/{fid}/familyBox/{id}, written and read only by the server
// (Merpenduous/coquina firebase/functions/familyRecipes.js); members read the titles at families/{fid}/familyBoxIndex.
// So the box lists in a couple of small reads however big it gets, and a recipe comes to the phone only when opened.
import type { Closeable } from '../cooktogether/cookTogether';
import { SyncMappers } from '../data/syncOutboxWriter';
import { newId } from '../grocery/merger';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { copyRecipe, COURSES, type Course, MY_BOX, recipe as makeRecipe, type Recipe } from '../model/models';
import { ingredient } from '../model/units';
import { fromFirestore, jsonToFirestoreValue } from '../sync/firestoreValues';
import { FileText, type FilePort } from '../data/filePort';
import type { Family } from './family';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';
import { SharedMarkKeys, type PersonalMarks } from './sharedMarks';
import type { ThumbSize } from '../photo/photoSizes';
import type { FamilyRecipeCache } from './familyRecipeCache';

/** One family recipe in the titles list. */
export interface BoxEntry {
  /** Its id in the family box. */
  readonly i: string;
  readonly t: string;
  readonly tg: readonly string[];
  readonly m: number | null;
  readonly s: number | null;
  readonly ph: boolean;
  /** Who added it. */
  readonly by: string | null;
  /** Ingredient names (up to 20), for search by ingredient and the protein filter. Empty in an old index. */
  readonly g?: readonly string[];
  /** When it was added (ms), for the Recent sort; null in an old index. */
  readonly a?: number | null;
  /** Courses (BREAKFAST, LUNCH, DINNER, SNACKS) the recipe is saved with, for the Course chips. Absent in an old index. */
  readonly c?: readonly Course[];
  /** Ease rating (1-5), for the Ease chips. Absent in an old index. */
  readonly e?: number | null;
  /** The cook's own protein pick, for the Protein chips. */
  readonly p?: string | null;
}

export interface FamilyBoxItem {
  readonly key: string;
  readonly entry: BoxEntry;
  /** The adder's name, or "a former member". */
  readonly addedByName: string;
}

/** A member and how many family recipes they added. */
export interface FamilyBoxMember {
  readonly uid: string;
  readonly name: string;
  readonly count: number | null;
}

export type AddOutcome = 'added' | 'updated' | 'pending' | 'duplicate' | 'invalid';

/** Todd (2026-12-01): "the family owner needs to approve everything that moves in". A member's add waits here. */
export interface PendingFamilyRecipe {
  readonly id: string;
  readonly title: string;
  readonly submittedBy: string;
  readonly submittedByName: string;
  readonly move: boolean;
  readonly ph: boolean;
  /** A change to a recipe already in the family box (not a new one). */
  readonly edit?: boolean;
  /** Minutes and servings for its tile in the box (a server from 2026-12-02 on; absent before). */
  readonly m?: number | null;
  readonly s?: number | null;
}

/** One recipe (or change) waiting for the owner, opened whole (familyBoxRecipe with pending: true). */
export interface FetchedPendingRecipe {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly edit: boolean;
  readonly submittedByName: string;
  /** Its photo as base64 JPEG, when asked for and it has one. */
  readonly photoBase64: string | null;
}

export interface DecideResult {
  readonly approved: number;
  readonly declined: number;
  readonly duplicates: readonly string[];
}

/** Moves waiting for the owner, on this phone: family id -> {family box id: the person's own recipe id}. The personal
 * copy leaves only once the family box shows it as theirs (approved); declined, it stays. */
export class PendingMoves {
  private map: Record<string, Record<string, string>> | null = null;
  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
  ) {}
  static fileIn(filesDir: string): string {
    return `${filesDir}/family_box_moves.json`;
  }
  private load(): Record<string, Record<string, string>> {
    if (this.map !== null) return this.map;
    this.map = {};
    if (this.files !== null && this.path !== null) {
      try {
        const t = FileText.read(this.files, this.path);
        const j: unknown = t === null ? null : JSON.parse(t);
        if (j !== null && typeof j === 'object' && !Array.isArray(j)) this.map = j as Record<string, Record<string, string>>;
      } catch {
        this.map = {};
      }
    }
    return this.map;
  }
  of(familyId: string): Readonly<Record<string, string>> {
    return this.load()[familyId] ?? {};
  }
  set(familyId: string, moves: Record<string, string>): void {
    const m = this.load();
    if (Object.keys(moves).length === 0) delete m[familyId];
    else m[familyId] = moves;
    if (this.files !== null && this.path !== null) FileText.writeAtomic(this.files, this.path, JSON.stringify(m));
  }
}

export interface FetchedFamilyRecipe {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly photoJpeg: Uint8Array | null;
  readonly addedBy: string | null;
  /** Tidy up's flags on it (familyBoxRecipe, 2026-12-02); absent from an older server. */
  readonly tidy?: TidyRecord | null;
}

export interface FamilyBoxRemote {
  listenIndex(familyId: string, onEntries: (entries: BoxEntry[]) => void): Closeable;
  /** fromBox (2026-12-01): a copy from another family or friend group box the person is in; its photo comes along. */
  /** tidy (2026-12-01): Tidy up's flags on the person's own copy go along, so the family box knows it is done. */
  /** ownId (2026-12-02, with move): the recipe's id in the person's box, so the server moves their Rate answers on it
   * to the box recipe along with their marks and cook history (lib/moveCarry.js). */
  add(familyId: string, recipes: readonly { fields: Record<string, unknown>; photoRef: string | null; move: boolean; photoJpeg?: string; fromBox?: { familyId: string; id: string }; tidy?: Record<string, number>; ownId?: string }[]): Promise<{ outcome: AddOutcome; id: string | null }[]>;
  listPending(familyId: string): Promise<{ owner: boolean; pending: PendingFamilyRecipe[] }>;
  decide(familyId: string, o: { ids?: readonly string[]; all?: boolean; approve: boolean }): Promise<DecideResult & { left: number }>;
  remove(familyId: string, ids: readonly string[]): Promise<void>;
  /** Edit one in place (the adder or the owner): the owner's goes straight in, the adder's waits for the owner. */
  update(familyId: string, id: string, fields: Record<string, unknown>): Promise<'updated' | 'pending'>;
  fetchRecipe(familyId: string, id: string, photo: boolean): Promise<FetchedFamilyRecipe>;
  /** A recipe waiting for approval, whole (the owner any, a member their own). Null when the server can't hand it out
   * (one from before 2026-12-02) or it no longer waits. Missing on a remote that can't. */
  fetchPending?(familyId: string, id: string, photo: boolean): Promise<FetchedPendingRecipe | null>;
  /** tidy (2026-12-01): Tidy up's flags on each recipe, when the server sends them (markFamilyBoxTidy). */
  exportPage(familyId: string, after: string | null): Promise<{ recipes: { id: string; fields: Record<string, unknown>; tidy?: TidyRecord | null }[]; next: string | null }>;
  /** Tidy up's flags on family recipes (Todd, 2026-12-01: a flag on every recipe for what's been done): the callable
   * markFamilyBoxTidy, for the recipes the caller may change (the adder, or the owner). Missing on a remote that can't. */
  markTidy?(familyId: string, marks: readonly { id: string; tidy: TidyRecord }[]): Promise<void>;
  /** The first version's titles list of this person's own box (families/{fid}/boxes/{uid}_{part}), taken down. */
  deleteOldList(familyId: string, uid: string, part: number): Promise<void>;
  /** The parts of that list still on the server (read from the server, never the cache; throws when it can't tell).
   * Missing on a remote that can't: then every part 0..3 is tried once. */
  findOldList?(familyId: string, uid: string): Promise<readonly number[]>;
  /** Up to FAMILY_PHOTOS_BATCH family recipes' photos to show (familyBoxPhotos): a stored JPEG or a website photo.
   * A recipe left out has no photo the server can give. size (2026-12-02): 'small' or 'medium' asks for that WebP
   * thumbnail, which a server that has it sends instead (with size set); without it, always the original. */
  fetchPhotos?(familyId: string, ids: readonly string[], size?: ThumbSize): Promise<Record<string, FamilyPhoto>>;
}

/** One family recipe's photo, as familyBoxPhotos hands it out. jpeg = the image's bytes: the original JPEG, or, when
 * size is set, the server's WebP thumbnail of that size. */
export type FamilyPhoto = { readonly jpeg: Uint8Array; readonly hash: string; readonly size?: ThumbSize } | { readonly url: string };
/** The server hands out at most this many photos a call. */
export const FAMILY_PHOTOS_BATCH = 12;
/** A family recipe's list tile carries this, plus its key, as photoRef: the photo comes through FamilyPhotos, never
 * Storage (Todd, 2026-12-01: the family box showed no photos). Never a real photoRef, so nothing uploads or syncs it. */
export const FAMILY_PHOTO_REF = 'familybox:';

/** The server takes at most 40 a call. */
export const FAMILY_ADD_BATCH = 40;
/** markFamilyBoxTidy takes at most this many recipes a call. */
export const FAMILY_TIDY_BATCH = 200;
/** Photos sent from the phone: at most this many a call (each up to 512 KB, so a call stays well under 10 MB). */
export const FAMILY_PHOTO_BATCH = 8;
/** A pending move whose photo went with it (so the personal copy may go once approved). */
const SENT_PHOTO = '|photo';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function bytesToBase64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=');
  }
  return out;
}

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);
const webPhoto = (p: string | null): boolean => p !== null && /^https?:\/\//.test(p);
const norm = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const FamilyBoxLists = {
  /** One index entry from Firestore data (null when unusable). */
  entryFrom(o: unknown): BoxEntry | null {
    if (o === null || typeof o !== 'object') return null;
    const e = o as Record<string, unknown>;
    if (typeof e['i'] !== 'string' || typeof e['t'] !== 'string' || e['t'].trim() === '') return null;
    return {
      i: e['i'],
      t: e['t'],
      tg: Array.isArray(e['tg']) ? (e['tg'] as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      m: n(e['m']),
      s: n(e['s']),
      ph: e['ph'] === true,
      by: typeof e['by'] === 'string' ? e['by'] : null,
      g: Array.isArray(e['g']) ? (e['g'] as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      a: n(e['a']),
      c: Array.isArray(e['c']) ? (e['c'] as unknown[]).filter((x): x is Course => typeof x === 'string' && (COURSES as readonly string[]).includes(x)) : [],
      e: n(e['e']),
      p: typeof e['p'] === 'string' && e['p'] !== '' ? e['p'] : null,
    };
  },

  /** Every entry in the index docs' data (families/{fid}/familyBoxIndex), one per id. Reads both layouts: the old
   * numbered parts and the v 4 buckets by id prefix (server lib/boxIndex.js; a split bucket's marker has no entries), and
   * an id in both during the one-time switch counts once. Twin of the server's entriesOfDocs and the web's familyBoxItems. */
  entriesOfDocs(docs: readonly unknown[]): BoxEntry[] {
    const out = new Map<string, BoxEntry>();
    for (const d of docs) {
      const es = d !== null && typeof d === 'object' ? (d as Record<string, unknown>)['entries'] : null;
      if (!Array.isArray(es)) continue;
      for (const e of es) {
        const x = FamilyBoxLists.entryFrom(e);
        if (x !== null && !out.has(x.i)) out.set(x.i, x);
      }
    }
    return [...out.values()];
  },

  /** Everything in the family box, newest added first (the Recipes tab's Recent sort keeps this order), then by
   * title, with who added it. */
  items(entries: readonly BoxEntry[], family: Family): FamilyBoxItem[] {
    const names = new Map(family.members.map((m) => [m.uid, m.name]));
    return entries
      .map((entry) => ({ key: entry.i, entry, addedByName: (entry.by !== null ? names.get(entry.by) : undefined) ?? 'a former member' }))
      .sort((a, b) => (b.entry.a ?? 0) - (a.entry.a ?? 0) || a.entry.t.localeCompare(b.entry.t, undefined, { sensitivity: 'base' }) || (a.key < b.key ? -1 : 1));
  },

  members(entries: readonly BoxEntry[], family: Family): FamilyBoxMember[] {
    const counts = new Map<string, number>();
    for (const e of entries) if (e.by !== null) counts.set(e.by, (counts.get(e.by) ?? 0) + 1);
    return family.members.map((m) => ({ uid: m.uid, name: m.name, count: counts.get(m.uid) ?? null }));
  },

  /** A minimal Recipe for the Recipes grid and its search: title, tags and ingredient names (so search by ingredient
   * and the protein filter work as in My box); one with a photo points at it (FAMILY_PHOTO_REF). */
  tileRecipe(item: FamilyBoxItem): Recipe {
    const at = item.entry.a ?? 0;
    return makeRecipe(item.key, item.entry.t, {
      tags: item.entry.tg,
      // Todd (2026-12-01): "the filter sheet says Show 951 recipes, I pick Course > Lunch and it says No recipes match"
      // on the family/group box: the tile used to carry no courses or ease, so those chips matched nothing.
      courses: item.entry.c ?? [],
      easeRating: item.entry.e ?? null,
      protein: item.entry.p ?? null,
      totalMinutes: item.entry.m,
      servings: item.entry.s,
      photoRef: item.entry.ph ? FamilyBoxLists.photoRefOf(item.entry.i) : null,
      ingredients: (item.entry.g ?? []).map((name) => ingredient(name, { name })),
      createdAt: at,
      updatedAt: at,
    });
  },

  photoRefOf: (id: string): string => `${FAMILY_PHOTO_REF}${id}`,

  /** The family recipe id in a FAMILY_PHOTO_REF, or null for any other ref. */
  photoIdOf: (ref: string | null | undefined): string | null =>
    ref != null && ref.startsWith(FAMILY_PHOTO_REF) && /^[0-9a-f]{24}$/.test(ref.slice(FAMILY_PHOTO_REF.length)) ? ref.slice(FAMILY_PHOTO_REF.length) : null,

  /** The person's own recipe as Firestore data for the family box (the server drops their own marks again). */
  fieldsOf(r: Recipe): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of SyncMappers.recipeFields(r)) out[k] = jsonToFirestoreValue(v);
    return out;
  },

  /** A family recipe as one to show (id kept). Null when it doesn't decode. */
  decode(id: string, fields: Readonly<Record<string, unknown>>): Recipe | null {
    try {
      return SyncMappers.decodeRecipe(id, fromFirestore(fields).fields);
    } catch {
      return null;
    }
  },

  /** The pulled copy: a new recipe of the person's own, none of anyone's marks. Everything else is kept as it stands
   * (Todd, 2026-12-02: "keep original, keep changes"): the original steps and the simplified ones, every edit. */
  pulledCopy(r: Recipe, photo: string | null): Recipe {
    return copyRecipe(r, {
      id: '',
      photo: photo ?? (webPhoto(r.photo) ? r.photo : null),
      photoRef: null,
      favorite: false,
      rating: null,
      easeRating: null,
      cookedCount: 0,
      makeSecondsTotal: 0,
      makeTimedCount: 0,
      notes: '',
      boxId: MY_BOX,
      createdAt: 0,
      updatedAt: 0,
    });
  },

  /** The recipe has a photo that only this phone has (no backed-up copy and not a web address). */
  photoOnlyHere: (r: Recipe): boolean => r.photo !== null && r.photo !== '' && !webPhoto(r.photo) && r.photoRef === null,

  /** Same recipe? The server's rule (familyRecipes.js fingerprintOf): title plus source address, else title plus
   * ingredient names. Used to skip ones a person already has when copying all. */
  fingerprint(r: Recipe): string {
    const title = norm(r.title);
    let url = '';
    if (r.sourceUrl !== null && /^https?:\/\//i.test(r.sourceUrl)) {
      const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(r.sourceUrl);
      if (m !== null) url = `${m[1]!.replace(/^www\./i, '')}${m[2]!.replace(/\/+$/, '')}`.toLowerCase();
    }
    if (url !== '') return `u|${title}|${url}`;
    const names = [...new Set(r.ingredients.map((i) => norm(i.name !== '' ? i.name : i.raw.replace(/\b\d+\b/g, ''))).filter((x) => x !== ''))].sort();
    return `i|${title}|${names.join(',')}`;
  },
};

export interface AddSummary {
  readonly added: number;
  readonly updated: number;
  /** Sent to the family's owner for approval. */
  readonly pending: number;
  /** Titles another member had already put in (nothing changed; on a move, the person's own copy is kept). */
  readonly duplicates: readonly string[];
  /** Recipes taken out of the person's own box (a move). */
  readonly moved: number;
  /** A move: titles kept in the person's box because their photo is only on this phone (not backed up yet). */
  readonly photoKept: readonly string[];
  readonly failed: number;
}

export interface FamilyBoxDeps {
  readonly remote: FamilyBoxRemote;
  readonly family: StateFlow<Family | null>;
  readonly uid: StateFlow<string | null>;
  readonly recipes: {
    get(id: string): Recipe | null;
    all(): Recipe[];
    save(r: Recipe): Recipe;
    addNew(rs: Iterable<Recipe>, at: number): void;
    delete(id: string): void;
  };
  /** One database transaction (many deletes wake the recipe watchers once, not once per recipe). */
  readonly transaction?: <R>(block: () => R) => R;
  /** Tidy up's flags on the person's own recipes (Todd, 2026-12-01: a recipe tidied in My box isn't tidied, and paid
   * for, again in the family box). */
  readonly tidyOf?: (id: string) => TidyRecord | null;
  readonly now?: () => number;
  /** Saves a pulled photo on this phone; returns the photo to set on the recipe (null = none). */
  readonly savePhoto?: (jpeg: Uint8Array) => Promise<string | null>;
  /** Tidy up's flags given to a copy in the person's own box (Todd, 2026-12-02: "pulls into or from your own box should
   * pull flags and everything as-is"): merged into the recipe's own and synced (RecipeTidyMarks.adopt). */
  readonly adoptTidy?: (id: string, tidy: TidyRecord) => void;
  readonly pendingMoves?: PendingMoves;
  /** Bug hunt p4 (2026-12-03): which boxes' first-version titles lists ("<familyId>/<uid>") are already gone, kept on
   * the phone (SettingsStore.oldListsRetired), so the take-down runs once per box, not at every start. */
  readonly oldListsRetired?: { has(key: string): boolean; add(key: string): void };
  /** This phone's cooks of recipe [from] (I made this, Cook mode, Cooking lab notes, cook photos) now belong to [to]
   * (Todd, 2026-12-02: "moving to family box should move everything"): a moved recipe's cooks follow it to its id in
   * the box, and come back to the copy when the person leaves with Copy all. */
  readonly moveCooks?: (from: string, to: string) => void;
  /** The plan follows the same way (Todd, 2026-12-02: "plan entries moved to family box should point at family box";
   * plan/planFollow.ts): a moved recipe's plan entries name its box id, called before the person's copy is deleted;
   * Copy all on leaving points the person's own plan at the copies. */
  readonly plan?: {
    moved(ownId: string, boxId: string, boxFamilyId: string): unknown;
    copiedBack(boxId: string, copyId: string): unknown;
  };
  /** A photo that is only on this phone, as a JPEG small enough to send (null when it can't be read). */
  readonly encodePhoto?: (photo: string) => Promise<Uint8Array | null>;
  /** The family recipes this phone opened before (2026-12-02, faster recipe pages): shown at once on the next open
   * while the server's copy is fetched again. Absent: every open waits for the server, as before. */
  readonly recipeCache?: FamilyRecipeCache;
}

/** A family box call refused because the recipe (or the box) is gone for this person, not because the server could not
 * be reached: the remote's error carries the server's code (familyBoxRemote.ts). A copy kept on the phone is then
 * dropped; offline, it is still shown. */
export function familyRecipeGone(e: unknown): boolean {
  const code = String((e as { code?: unknown } | null)?.code ?? '').replace(/^functions\//, '');
  return code === 'not-found' || code === 'permission-denied';
}

export class FamilyBox {
  private readonly itemsFlow = new MutableStateFlow<readonly FamilyBoxItem[]>([]);
  private readonly membersFlow = new MutableStateFlow<readonly FamilyBoxMember[]>([]);
  private readonly loadedFlow = new MutableStateFlow(false);
  private readonly activeFlow = new MutableStateFlow(false);
  private readonly pendingFlow = new MutableStateFlow<readonly PendingFamilyRecipe[]>([]);
  private readonly ownerFlow = new MutableStateFlow(false);
  private readonly moves: PendingMoves;
  private subs: Closeable[] = [];
  private indexSub: Closeable | null = null;
  private listening: string | null = null;
  private entries: BoxEntry[] = [];
  private readonly cleaned = new Set<string>();

  constructor(private readonly d: FamilyBoxDeps) {
    this.moves = d.pendingMoves ?? new PendingMoves();
  }

  /** Waiting for the owner: every one for the owner, the person's own for a member. */
  get pending(): StateFlow<readonly PendingFamilyRecipe[]> {
    return this.pendingFlow;
  }
  /** The signed-in person owns the family (approves what comes in). */
  get isOwner(): StateFlow<boolean> {
    return this.ownerFlow;
  }

  get items(): StateFlow<readonly FamilyBoxItem[]> {
    return this.itemsFlow;
  }
  get members(): StateFlow<readonly FamilyBoxMember[]> {
    return this.membersFlow;
  }
  get loaded(): StateFlow<boolean> {
    return this.loadedFlow;
  }
  /** Signed in and in a family: the family box exists. */
  get active(): StateFlow<boolean> {
    return this.activeFlow;
  }
  get familyId(): string | null {
    return this.listening;
  }

  start(): void {
    if (this.subs.length > 0) return;
    const follow = (): void => this.follow();
    this.subs = [this.d.family.subscribe(follow), this.d.uid.subscribe(follow)];
  }

  close(): void {
    for (const s of this.subs) s.close();
    this.subs = [];
    this.stop();
  }

  private follow(): void {
    const f = this.d.family.value;
    const uid = this.d.uid.value;
    const fid = f === null || uid === null ? null : f.id;
    if (fid !== this.listening) {
      this.stop();
      this.listening = fid;
      if (fid !== null && uid !== null) {
        this.indexSub = this.d.remote.listenIndex(fid, (entries) => {
          if (this.listening !== fid) return;
          this.entries = entries;
          this.loadedFlow.value = true;
          this.refresh();
          void this.refreshPending();
        });
        this.retireOldList(fid, uid);
      }
    }
    this.activeFlow.value = fid !== null;
    this.refresh();
  }

  /** The first version posted a titles list of the person's whole box; it goes (titles only, never a recipe). Once per
   * box and phone (bug hunt p4, 2026-12-03: it used to delete all four parts at every start, and a delete of a part
   * that isn't there is refused by the rules, so each start logged eight PERMISSION_DENIED writes): only the parts
   * still on the server are deleted, and the box is then remembered as done. Can't tell (offline): tried next start. */
  private retireOldList(fid: string, uid: string): void {
    const key = `${fid}/${uid}`;
    if (this.cleaned.has(key) || this.d.oldListsRetired?.has(key) === true) return;
    this.cleaned.add(key);
    void this.retire(fid, uid, key);
  }

  private async retire(fid: string, uid: string, key: string): Promise<void> {
    const r = this.d.remote;
    let parts: readonly number[];
    try {
      parts = r.findOldList === undefined ? [0, 1, 2, 3] : await r.findOldList(fid, uid);
    } catch {
      this.cleaned.delete(key); // offline or refused: the next start tries again
      return;
    }
    // Only a box the person is still in (the family or group changed while reading: nothing to do there now).
    if (this.listening !== fid || this.d.uid.value !== uid) {
      this.cleaned.delete(key);
      return;
    }
    let failed = false;
    for (const p of parts) {
      try {
        await r.deleteOldList(fid, uid, p);
      } catch {
        // A part found on the server is the person's own, so a refusal here is a connection problem: try again later.
        // Without findOldList a refusal means the part isn't there (the rules refuse deleting nothing).
        if (r.findOldList !== undefined) failed = true;
      }
    }
    if (failed) this.cleaned.delete(key);
    else this.d.oldListsRetired?.add(key);
  }

  private refresh(): void {
    const f = this.d.family.value;
    if (f === null || this.listening === null) {
      this.itemsFlow.value = [];
      this.membersFlow.value = [];
      return;
    }
    this.itemsFlow.value = FamilyBoxLists.items(this.entries, f);
    this.membersFlow.value = FamilyBoxLists.members(this.entries, f);
  }

  private stop(): void {
    this.indexSub?.close();
    this.indexSub = null;
    this.listening = null;
    this.entries = [];
    this.loadedFlow.value = false;
    this.pendingFlow.value = [];
    this.ownerFlow.value = false;
  }

  /** Reads what waits for the owner, and settles this phone's moves: approved as the person's own -> their copy
   * leaves their box; no longer waiting and not theirs in the box (declined, or someone else's copy won) -> it stays. */
  async refreshPending(): Promise<void> {
    const fid = this.listening;
    const me = this.d.uid.value;
    if (fid === null || me === null) return;
    let got: { owner: boolean; pending: PendingFamilyRecipe[] };
    try {
      got = await this.d.remote.listPending(fid);
    } catch {
      return; // offline: try again next time
    }
    if (this.listening !== fid) return;
    this.ownerFlow.value = got.owner;
    this.pendingFlow.value = got.pending;
    const moves = { ...this.moves.of(fid) };
    if (Object.keys(moves).length === 0 || !this.loadedFlow.value) return;
    const waiting = new Set(got.pending.map((p) => p.id));
    const mine = new Set(this.entries.filter((e) => e.by === me).map((e) => e.i));
    const gone: [string, string][] = [];
    for (const [boxId, value] of Object.entries(moves)) {
      if (waiting.has(boxId)) continue;
      const photoSent = value.endsWith(SENT_PHOTO);
      const ownId = photoSent ? value.slice(0, -SENT_PHOTO.length) : value;
      const own = this.d.recipes.get(ownId);
      if (mine.has(boxId) && own !== null && (photoSent || !FamilyBoxLists.photoOnlyHere(own))) gone.push([ownId, boxId]);
      delete moves[boxId];
    }
    if (gone.length > 0) {
      const run = this.d.transaction ?? (<R>(b: () => R): R => b());
      run(() => {
        for (const [id, boxId] of gone) {
          this.d.moveCooks?.(id, boxId);
          this.d.plan?.moved(id, boxId, fid);
          this.d.recipes.delete(id);
        }
      });
    }
    this.moves.set(fid, moves);
  }

  /** The owner approves (or declines) some waiting recipes, or all of them. */
  async decide(o: { ids?: readonly string[]; all?: boolean; approve: boolean }): Promise<DecideResult> {
    const fid = this.fid();
    let approved = 0;
    let declined = 0;
    const duplicates: string[] = [];
    if (o.all === true) {
      for (let guard = 0; guard < 100; guard++) {
        const r = await this.d.remote.decide(fid, { all: true, approve: o.approve });
        approved += r.approved;
        declined += r.declined;
        duplicates.push(...r.duplicates);
        if (r.left === 0 || r.approved + r.declined + r.duplicates.length === 0) break;
      }
    } else {
      const ids = [...(o.ids ?? [])];
      for (let at = 0; at < ids.length; at += 150) {
        const r = await this.d.remote.decide(fid, { ids: ids.slice(at, at + 150), approve: o.approve });
        approved += r.approved;
        declined += r.declined;
        duplicates.push(...r.duplicates);
      }
    }
    await this.refreshPending();
    return { approved, declined, duplicates };
  }

  /** Todd (2026-12-02): Accept or Reject on one waiting recipe, from its page. */
  decideOne(id: string, approve: boolean): Promise<DecideResult> {
    return this.decide({ ids: [id], approve });
  }

  /** A waiting recipe (or the proposed version of a change), whole, to look at before deciding. Null when the server
   * can't hand it out (older) or it no longer waits; [photo] asks for its photo too. */
  async openPending(p: PendingFamilyRecipe, photo = false): Promise<{ recipe: Recipe; photoBase64: string | null } | null> {
    const fetchPending = this.d.remote.fetchPending?.bind(this.d.remote);
    if (fetchPending === undefined) return null;
    const got = await fetchPending(this.fid(), p.id, photo && p.ph);
    if (got === null) return null;
    const r = FamilyBoxLists.decode(p.id, got.fields);
    if (r === null) throw new Error("That recipe couldn't be read.");
    return { recipe: r, photoBase64: got.photoBase64 };
  }

  private fid(): string {
    if (this.listening === null) throw new Error("You're not in a family.");
    return this.listening;
  }

  /** Add (or, with move, move) the person's own recipes to the family box, FAMILY_ADD_BATCH at a time. A move takes a
   * recipe out of the person's box only after the server saved the family copy (added or updated); a duplicate of
   * another member's keeps the person's own copy.
   * [imported] (with move; Todd 2026-12-02, "family selected, then browse and import recipe adds to family"): the
   * recipes were only just made in My box on their way to this box, so a duplicate leaves My box too (the box already
   * has that recipe; a second copy in My box would be a stray), unless its photo is only on this phone. */
  async add(ids: readonly string[], o: { move?: boolean; imported?: boolean; onProgress?: (done: number, total: number) => void } = {}): Promise<AddSummary> {
    const fid = this.fid();
    const mine = ids.map((id) => this.d.recipes.get(id)).filter((r): r is Recipe => r !== null);
    let added = 0;
    let updated = 0;
    let pending = 0;
    let moved = 0;
    const waitingMoves: Record<string, string> = { ...this.moves.of(fid) };
    let failed = 0;
    const duplicates: string[] = [];
    const photoKept: string[] = [];
    let at = 0;
    while (at < mine.length) {
      // Recipes whose photo is only on this phone carry it in the call (a JPEG of at most 512 KB), so fewer go at once.
      const batch: { r: Recipe; photo: string | null }[] = [];
      let photos = 0;
      while (at < mine.length && batch.length < FAMILY_ADD_BATCH && photos < FAMILY_PHOTO_BATCH) {
        const r = mine[at++]!;
        let photo: string | null = null;
        if (FamilyBoxLists.photoOnlyHere(r) && this.d.encodePhoto !== undefined) {
          try {
            const bytes = await this.d.encodePhoto(r.photo!);
            if (bytes !== null && bytes.length > 0 && bytes.length <= 512 * 1024) photo = bytesToBase64(bytes);
          } catch {
            photo = null;
          }
        }
        if (photo !== null) photos++;
        batch.push({ r, photo });
      }
      let results: { outcome: AddOutcome; id: string | null }[];
      try {
        results = await this.d.remote.add(
          fid,
          batch.map(({ r, photo }) => {
            const tidy = this.d.tidyOf?.(r.id) ?? null;
            // A move sends the whole recipe, the person's own marks and cook history too (the server keeps those out
            // of the box copy and puts them on their marks for it), and its id here (their Rate answers follow).
            return { fields: FamilyBoxLists.fieldsOf(r), photoRef: r.photoRef, move: o.move === true, ...(photo !== null ? { photoJpeg: photo } : {}), ...(tidy !== null ? { tidy: TidyRecords.toJson(tidy) } : {}), ...(o.move === true ? { ownId: r.id } : {}) };
          }),
        );
      } catch (e) {
        failed += mine.length - (at - batch.length);
        if (added + updated + pending === 0 && duplicates.length === 0) throw e;
        break;
      }
      const gone: string[] = [];
      const cooksTo = new Map<string, string>();
      batch.forEach(({ r, photo }, k) => {
        const res = results[k]?.outcome ?? 'invalid';
        // Safe to take out of the person's box: the photo went with it, or there is none only here.
        const photoSafe = photo !== null || !FamilyBoxLists.photoOnlyHere(r);
        if (res === 'added') added++;
        else if (res === 'updated') updated++;
        else if (res === 'pending') {
          pending++;
          const boxId = results[k]?.id ?? null;
          if (o.move === true && boxId !== null) waitingMoves[boxId] = photoSafe ? `${r.id}${SENT_PHOTO}` : r.id;
        } else if (res === 'duplicate') duplicates.push(r.title);
        else failed++;
        if (o.move === true && (res === 'added' || res === 'updated')) {
          if (photoSafe) {
            gone.push(r.id);
            const boxId = results[k]?.id ?? null;
            if (boxId !== null) cooksTo.set(r.id, boxId);
          } else photoKept.push(r.title);
        } else if (o.move === true && o.imported === true && res === 'duplicate') {
          // The box kept the other copy (and its photo), so a photo only on this phone would be lost: it stays then.
          if (!FamilyBoxLists.photoOnlyHere(r)) gone.push(r.id);
          else photoKept.push(r.title);
        }
      });
      if (gone.length > 0) {
        const run = this.d.transaction ?? (<R>(b: () => R): R => b());
        run(() => {
          for (const id of gone) {
            const to = cooksTo.get(id);
            if (to !== undefined) {
              this.d.moveCooks?.(id, to);
              this.d.plan?.moved(id, to, fid);
            }
            this.d.recipes.delete(id);
          }
        });
        moved += gone.length;
      }
      o.onProgress?.(at, mine.length);
    }
    this.moves.set(fid, waitingMoves);
    if (pending > 0) void this.refreshPending();
    return { added, updated, pending, duplicates, moved, failed, photoKept };
  }

  /** Copy to > Family box from somewhere that isn't the person's own box (a group's recipe): the same addToFamilyBox
   * call as Add, so the server's duplicate check and the owner's approval apply. Only a web photo comes along. */
  /** [from]: the box recipe it is copied from (another family or friend group box), so the server copies its photo. */
  /** [tidy]: the flags it has where it is now (2026-12-02), so the copy is done for the same tools. */
  async addCopy(r: Recipe, from: { familyId: string; id: string } | null = null, tidy: TidyRecord | null = null): Promise<AddOutcome> {
    const fid = this.fid();
    const clean = { ...FamilyBoxLists.pulledCopy(r, null), id: r.id };
    const t = TidyRecords.clean(tidy);
    const res = await this.d.remote.add(fid, [{ fields: FamilyBoxLists.fieldsOf(clean), photoRef: null, move: false, ...(from !== null && from.familyId !== fid ? { fromBox: from } : {}), ...(t !== null ? { tidy: TidyRecords.toJson(t) } : {}) }]);
    const out = res[0]?.outcome ?? 'invalid';
    if (out === 'pending') void this.refreshPending();
    return out;
  }

  async remove(item: FamilyBoxItem): Promise<void> {
    const fid = this.fid();
    await this.d.remote.remove(fid, [item.entry.i]);
    this.d.recipeCache?.drop(fid, item.entry.i);
  }

  /** Todd (2026-12-01: "the family recipe box should function just like the personal one"): the person who added it,
   * or the owner, edits a family recipe in place (same id). The owner's change goes straight in; anyone else's waits
   * for the owner's approval, like an add. Photos aren't changed here. */
  async update(item: FamilyBoxItem, edited: Recipe): Promise<'updated' | 'pending'> {
    const fields = FamilyBoxLists.fieldsOf(copyRecipe(edited, { photoRef: null }));
    const fid = this.fid();
    const out = await this.d.remote.update(fid, item.entry.i, fields);
    if (out === 'pending') void this.refreshPending();
    // Changed in the box: the next open shows the server's copy, not the one kept from before the edit.
    else this.d.recipeCache?.drop(fid, item.entry.i);
    return out;
  }

  /** Saves Tidy up's flags on these family recipes (FAMILY_TIDY_BATCH a call). Throws when the server can't take them
   * (a server from before markFamilyBoxTidy): the flags then last only while this Tidy up is open. */
  async markTidy(marks: readonly (readonly [FamilyBoxItem, TidyRecord])[]): Promise<void> {
    const mark = this.d.remote.markTidy?.bind(this.d.remote);
    if (mark === undefined) throw new Error("This family box can't keep Tidy up's marks yet.");
    const fid = this.fid();
    const list = marks.map(([item, tidy]) => ({ id: item.entry.i, tidy }));
    for (let at = 0; at < list.length; at += FAMILY_TIDY_BATCH) await mark(fid, list.slice(at, at + FAMILY_TIDY_BATCH));
  }

  /** The family recipes this person may change, whole (Tidy up on the family box): every one for the owner, the ones
   * they added for anyone else. Read a page of 200 at a time, the same as copy all. */
  async editable(): Promise<{ item: FamilyBoxItem; recipe: Recipe; tidy: TidyRecord | null }[]> {
    const fid = this.fid();
    const me = this.d.uid.value;
    const owner = this.ownerFlow.value;
    const byId = new Map(this.itemsFlow.value.filter((x) => owner || (me !== null && x.entry.by === me)).map((x) => [x.key, x]));
    const out: { item: FamilyBoxItem; recipe: Recipe; tidy: TidyRecord | null }[] = [];
    if (byId.size === 0) return out;
    let after: string | null = null;
    do {
      const page = await this.d.remote.exportPage(fid, after);
      for (const x of page.recipes) {
        const item = byId.get(x.id);
        const r = item === undefined ? null : FamilyBoxLists.decode(x.id, x.fields);
        if (item !== undefined && r !== null) out.push({ item, recipe: r, tidy: TidyRecords.clean(x.tidy ?? null) });
      }
      after = page.next;
    } while (after !== null);
    return out;
  }

  /** Every recipe in the box, for a group cookbook (Todd, 2026-12-01: groups make cookbooks too): read through the
   * export pages, so a big box is a few calls. Ids are the box's; nothing is saved on the phone. */
  async allRecipes(onProgress?: (read: number) => void): Promise<Recipe[]> {
    const fid = this.fid();
    const out: Recipe[] = [];
    let after: string | null = null;
    do {
      const page = await this.d.remote.exportPage(fid, after);
      for (const x of page.recipes) {
        const r = FamilyBoxLists.decode(x.id, x.fields);
        if (r !== null) out.push(r);
      }
      onProgress?.(out.length);
      after = page.next;
    } while (after !== null);
    return out;
  }

  /** The photos of these box recipes, FAMILY_PHOTOS_BATCH a call (familyBoxPhotos); a recipe left out has none. */
  async photosOf(ids: readonly string[]): Promise<Map<string, FamilyPhoto>> {
    const fid = this.fid();
    const out = new Map<string, FamilyPhoto>();
    const fetchPhotos = this.d.remote.fetchPhotos?.bind(this.d.remote);
    if (fetchPhotos === undefined) return out;
    for (let at = 0; at < ids.length; at += FAMILY_PHOTOS_BATCH) {
      try {
        const got = await fetchPhotos(fid, ids.slice(at, at + FAMILY_PHOTOS_BATCH));
        for (const [id, p] of Object.entries(got)) out.set(id, p);
      } catch {
        // those go without photos
      }
    }
    return out;
  }

  /** One family recipe, to look at before pulling it. */
  async open(item: FamilyBoxItem): Promise<Recipe> {
    return (await this.openWithTidy(item)).recipe;
  }

  /** One family recipe with its Tidy up flags (so Copy to can carry them to another box), from the server (one call,
   * familyBoxRecipe). The copy is kept on this phone for the next open (cachedRecipe). */
  async openWithTidy(item: FamilyBoxItem): Promise<{ recipe: Recipe; tidy: TidyRecord | null }> {
    const fid = this.fid();
    const got = await this.d.remote.fetchRecipe(fid, item.entry.i, false);
    const r = FamilyBoxLists.decode(item.entry.i, got.fields);
    if (r === null) throw new Error("That recipe couldn't be read.");
    const tidy = TidyRecords.clean(got.tidy ?? null);
    this.d.recipeCache?.put(fid, item.entry.i, { fields: got.fields, tidy });
    return { recipe: r, tidy };
  }

  /** Faster recipe pages (Todd, 2026-12-02: "it's taking a long time to load stuff"): the copy of this family recipe
   * kept from the last time this phone opened it, to show at once while openWithTidy fetches it again; null when this
   * phone has none (or it doesn't decode). Never calls the server. */
  cachedRecipe(item: FamilyBoxItem): { recipe: Recipe; tidy: TidyRecord | null } | null {
    if (this.listening === null || this.d.recipeCache === undefined) return null;
    const got = this.d.recipeCache.get(this.listening, item.entry.i);
    const r = got === null ? null : FamilyBoxLists.decode(item.entry.i, got.fields);
    return r === null ? null : { recipe: r, tidy: got!.tidy };
  }

  /** When this phone last fetched this family recipe (ms: an open, or getting today's meals ready, plan/mealPrefetch.ts),
   * or null when no copy with a time is kept. Never calls the server. */
  keptAt(item: FamilyBoxItem): number | null {
    if (this.listening === null || this.d.recipeCache === undefined) return null;
    return this.d.recipeCache.fetchedAt(this.listening, item.entry.i);
  }

  /** The kept copy is no good (the recipe left the box): the next open waits for the server. */
  forget(item: FamilyBoxItem): void {
    if (this.listening !== null) this.d.recipeCache?.drop(this.listening, item.entry.i);
  }

  /** Pull: a copy of a family recipe (and its photo) as a new recipe of the person's own, exactly as it stands (Todd,
   * 2026-12-02: "pull flags and everything as-is (keep original, keep changes)"): every field, the original steps
   * beside the simplified ones, and its Tidy up flags. [marks]: the person's own stars, face, heart and notes on the
   * family's copy (SharedMarks), which become the copy's own, as a group recipe's do. Nobody else's marks come along. */
  async pull(item: FamilyBoxItem, marks: PersonalMarks | null = null): Promise<Recipe> {
    const got = await this.d.remote.fetchRecipe(this.fid(), item.entry.i, item.entry.ph);
    const r = FamilyBoxLists.decode(item.entry.i, got.fields);
    if (r === null) throw new Error("That recipe couldn't be read.");
    let photo: string | null = null;
    if (got.photoJpeg !== null && this.d.savePhoto !== undefined) {
      try {
        photo = await this.d.savePhoto(got.photoJpeg);
      } catch {
        photo = null;
      }
    }
    const copy = FamilyBoxLists.pulledCopy(r, photo);
    const saved = this.d.recipes.save(marks === null ? copy : SharedMarkKeys.apply(copy, marks));
    const tidy = TidyRecords.clean(got.tidy ?? null);
    if (tidy !== null) this.d.adoptTidy?.(saved.id, tidy);
    return saved;
  }

  /** Leaving: every family recipe the person doesn't already have, copied into their box (no photos: a few hundred
   * photo downloads at once would be slow and use the free download allowance). Returns how many were copied. Each
   * copy is the recipe as it stands, with its Tidy up flags and the person's own marks on it ([marksOf], by box id:
   * stars, face, heart, notes and the cook history a move brought), and this phone's cooks of it. */
  async copyAll(onProgress?: (copied: number) => void, marksOf?: (boxId: string) => PersonalMarks | null): Promise<number> {
    const fid = this.fid();
    // fingerprint -> the recipe in My box that has it (one already there, or the copy made here).
    const have = new Map(this.d.recipes.all().map((r) => [FamilyBoxLists.fingerprint(r), r.id] as const));
    let after: string | null = null;
    let copied = 0;
    do {
      const page = await this.d.remote.exportPage(fid, after);
      const fresh: Recipe[] = [];
      const flags: [string, TidyRecord][] = [];
      const cooks: [string, string][] = [];
      // Box recipes My box already has: the person's own plan names that recipe once they leave.
      const already: [string, string][] = [];
      for (const x of page.recipes) {
        const r = FamilyBoxLists.decode(x.id, x.fields);
        if (r === null) continue;
        const fp = FamilyBoxLists.fingerprint(r);
        const kept = have.get(fp);
        if (kept !== undefined) {
          already.push([x.id, kept]);
          continue;
        }
        const marks = marksOf?.(x.id) ?? null;
        const copy = { ...FamilyBoxLists.pulledCopy(r, null), id: newId() };
        fresh.push(marks === null ? copy : SharedMarkKeys.apply(copy, marks));
        const tidy = TidyRecords.clean(x.tidy ?? null);
        if (tidy !== null) flags.push([copy.id, tidy]);
        have.set(fp, copy.id);
        cooks.push([x.id, copy.id]);
      }
      // One transaction a page: 951 recipes are 5 writes to the box, not 951.
      if (fresh.length > 0) {
        const run = this.d.transaction ?? (<R>(b: () => R): R => b());
        run(() => {
          this.d.recipes.addNew(fresh, (this.d.now ?? Date.now)());
          for (const [id, t] of flags) this.d.adoptTidy?.(id, t);
          // The person's cooks of the box recipe (a recipe they moved in, or cooked from the box) come with the copy.
          for (const [from, to] of cooks) {
            this.d.moveCooks?.(from, to);
            // Gone from this box once they leave: their own plan names the copy (plan/planFollow.ts).
            this.d.plan?.copiedBack(from, to);
          }
        });
      }
      if (already.length > 0) {
        const run = this.d.transaction ?? (<R>(b: () => R): R => b());
        run(() => {
          for (const [from, to] of already) this.d.plan?.copiedBack(from, to);
        });
      }
      copied += fresh.length;
      onProgress?.(copied);
      after = page.next;
    } while (after !== null);
    return copied;
  }
}
