// Family recipe box (Todd, 2026-12-01: "every family member's recipes visible in one family box, from which each person
// can pull a recipe into their own box").
//
// Each member's phone keeps a short LIST of its own box at families/{fid}/boxes/{uid}_{part}: titles, tags and times,
// never the recipes themselves, so a family box of thousands of recipes is a few small documents and nothing is copied
// onto anyone's phone until they pull it. Opening or pulling one recipe asks the familyRecipe callable, which checks
// that both people are current members and that the owner lists it (Merpenduous/coquina firebase/functions/familyBox.js).
//
// Only recipes that sync to the cloud can be fetched, so a member lists their box only while their own data syncs
// (CloudSyncGate.personalAllowed: a pack or the family allowlist).
import type { Closeable } from '../cooktogether/cookTogether';
import { SyncMappers } from '../data/syncOutboxWriter';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { copyRecipe, MY_BOX, recipe as makeRecipe, type Recipe } from '../model/models';
import { fromFirestore } from '../sync/firestoreValues';
import type { Family } from './family';

/** One recipe in a member's list. Short keys: a list of a thousand recipes stays well under Firestore's 1 MB. */
export interface BoxEntry {
  /** The recipe's id in its owner's box. */
  readonly i: string;
  readonly t: string;
  readonly tg: readonly string[];
  /** Total minutes, when known. */
  readonly m: number | null;
  readonly s: number | null;
  /** A photo can come along when pulled. */
  readonly ph: boolean;
}

/** families/{fid}/boxes/{owner}_{part}. */
export interface BoxList {
  readonly owner: string;
  readonly part: number;
  readonly parts: number;
  readonly entries: readonly BoxEntry[];
  readonly at: number;
}

/** A recipe in the family box: another member's entry and who it belongs to. */
export interface FamilyBoxItem {
  /** owner + ':' + recipe id: unique across the family box. */
  readonly key: string;
  readonly owner: string;
  readonly ownerName: string;
  readonly entry: BoxEntry;
}

/** A member as the family box sees them: null count = no list (their recipes stay on their phone, or not opened yet). */
export interface FamilyBoxMember {
  readonly uid: string;
  readonly name: string;
  readonly count: number | null;
}

export interface FetchedFamilyRecipe {
  /** The owner's synced doc minus their own bookkeeping (Firestore data, as the callable sends it). */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly photoJpeg: Uint8Array | null;
}

export interface FamilyBoxRemote {
  listenLists(familyId: string, onLists: (lists: BoxList[]) => void): Closeable;
  putList(familyId: string, list: BoxList): Promise<void>;
  deleteList(familyId: string, owner: string, part: number): Promise<void>;
  fetchRecipe(familyId: string, owner: string, recipeId: string, photo: boolean): Promise<FetchedFamilyRecipe>;
}

/** The rule allows 1000 entries a list; 800 leaves room for long titles. */
export const BOX_PART_SIZE = 800;
const MAX_TITLE = 140;
const MAX_TAGS = 8;
const MAX_TAG = 40;
const ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
const webPhoto = (p: string | null): boolean => p !== null && /^https?:\/\//.test(p);

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);

export const FamilyBoxLists = {
  entryOf(r: Recipe): BoxEntry {
    const m = r.totalMinutes ?? (r.prepMinutes !== null || r.cookMinutes !== null ? (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) : null);
    return {
      i: r.id,
      t: r.title.trim().slice(0, MAX_TITLE),
      tg: r.tags.slice(0, MAX_TAGS).map((x) => x.slice(0, MAX_TAG)),
      m: m !== null && m > 0 ? m : null,
      s: r.servings !== null && r.servings > 0 ? r.servings : null,
      // Only a backed-up photo (or a web address) can reach someone else.
      ph: r.photoRef !== null || webPhoto(r.photo),
    };
  },

  /** The person's box as list parts, in id order so one new recipe moves as few entries as possible. */
  build(recipes: readonly Recipe[], hidden: ReadonlySet<string> = new Set()): BoxEntry[][] {
    const entries = recipes
      .filter((r) => !hidden.has(r.id) && r.boxId === MY_BOX && r.title.trim() !== '' && ID_SHAPE.test(r.id))
      .map(FamilyBoxLists.entryOf)
      .sort((a, b) => (a.i < b.i ? -1 : a.i > b.i ? 1 : 0));
    const parts: BoxEntry[][] = [];
    for (let at = 0; at < entries.length; at += BOX_PART_SIZE) parts.push(entries.slice(at, at + BOX_PART_SIZE));
    return parts;
  },

  docId: (owner: string, part: number): string => `${owner}_${part}`,

  toDoc(l: BoxList): Record<string, unknown> {
    return {
      owner: l.owner,
      part: l.part,
      parts: l.parts,
      at: l.at,
      entries: l.entries.map((e) => {
        const o: Record<string, unknown> = { i: e.i, t: e.t };
        if (e.tg.length > 0) o['tg'] = [...e.tg];
        if (e.m !== null) o['m'] = e.m;
        if (e.s !== null) o['s'] = e.s;
        if (e.ph) o['ph'] = true;
        return o;
      }),
    };
  },

  /** Null unless the doc id names the same owner as the doc (a list is only ever its owner's). */
  fromDoc(id: string, d: Readonly<Record<string, unknown>>): BoxList | null {
    const owner = d['owner'];
    const part = n(d['part']);
    if (typeof owner !== 'string' || part === null || id !== FamilyBoxLists.docId(owner, part)) return null;
    const raw = Array.isArray(d['entries']) ? (d['entries'] as unknown[]) : [];
    const entries: BoxEntry[] = [];
    for (const x of raw) {
      if (x === null || typeof x !== 'object') continue;
      const o = x as Record<string, unknown>;
      if (typeof o['i'] !== 'string' || typeof o['t'] !== 'string' || o['t'].trim() === '') continue;
      entries.push({
        i: o['i'],
        t: o['t'],
        tg: Array.isArray(o['tg']) ? (o['tg'] as unknown[]).filter((s): s is string => typeof s === 'string') : [],
        m: n(o['m']),
        s: n(o['s']),
        ph: o['ph'] === true,
      });
    }
    return { owner, part, parts: n(d['parts']) ?? 1, entries, at: n(d['at']) ?? 0 };
  },

  sameEntries(a: readonly BoxEntry[], b: readonly BoxEntry[]): boolean {
    if (a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) {
      const x = a[k]!;
      const y = b[k]!;
      if (x.i !== y.i || x.t !== y.t || x.m !== y.m || x.s !== y.s || x.ph !== y.ph || x.tg.length !== y.tg.length || x.tg.some((v, j) => v !== y.tg[j])) return false;
    }
    return true;
  },

  /** Every OTHER current member's entries, sorted by title; lists of people no longer in the family are left out.
   * While the family box is one member's (family.boxOwnerUid), only theirs, for everyone, them included. */
  items(lists: readonly BoxList[], family: Family, me: string | null): FamilyBoxItem[] {
    const names = new Map(family.members.map((m) => [m.uid, m.name]));
    const only = family.boxOwnerUid;
    const out: FamilyBoxItem[] = [];
    const seen = new Set<string>();
    for (const l of lists) {
      if (only !== null ? l.owner !== only : l.owner === me) continue;
      const ownerName = names.get(l.owner);
      if (ownerName === undefined) continue;
      for (const e of l.entries) {
        const key = `${l.owner}:${e.i}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, owner: l.owner, ownerName, entry: e });
      }
    }
    return out.sort((a, b) => a.entry.t.localeCompare(b.entry.t, undefined, { sensitivity: 'base' }) || (a.key < b.key ? -1 : 1));
  },

  members(lists: readonly BoxList[], family: Family, me: string | null): FamilyBoxMember[] {
    const counts = new Map<string, number>();
    for (const l of lists) counts.set(l.owner, (counts.get(l.owner) ?? 0) + l.entries.length);
    const only = family.boxOwnerUid;
    return family.members
      .filter((m) => (only !== null ? m.uid === only : m.uid !== me))
      .map((m) => ({ uid: m.uid, name: m.name, count: counts.get(m.uid) ?? null }));
  },

  /** A minimal Recipe for the Recipes grid and its search (title, tags, time, servings; no photo). */
  tileRecipe(item: FamilyBoxItem): Recipe {
    return makeRecipe(item.key, item.entry.t, { tags: item.entry.tg, totalMinutes: item.entry.m, servings: item.entry.s });
  },

  /** The fetched recipe as one to show (id kept). Null when it doesn't decode. */
  decode(recipeId: string, fields: Readonly<Record<string, unknown>>): Recipe | null {
    try {
      return SyncMappers.decodeRecipe(recipeId, fromFirestore(fields).fields);
    } catch {
      return null;
    }
  },

  /** The pulled copy: the person's own new recipe (save gives it an id), none of the owner's own marks. */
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
};

export interface FamilyBoxDeps {
  readonly remote: FamilyBoxRemote;
  readonly family: StateFlow<Family | null>;
  readonly uid: StateFlow<string | null>;
  /** The person's own recipes sync to the cloud (only then can anyone fetch them). */
  readonly personalSyncs: StateFlow<boolean>;
  readonly recipes: {
    observe(onValue: (rs: Recipe[]) => void): Closeable;
    save(r: Recipe): Recipe;
  };
  /** Saves a pulled photo on this phone; returns the photo to set on the recipe (null = none). */
  readonly savePhoto?: (jpeg: Uint8Array) => Promise<string | null>;
  /** Recipes the person keeps out of the family box. */
  readonly hidden?: () => ReadonlySet<string>;
  readonly now?: () => number;
  /** How long the box must be quiet before the list goes up (a sync of hundreds of recipes is one write). */
  readonly settleMs?: number;
  readonly timers?: { set: (f: () => void, ms: number) => unknown; clear: (h: unknown) => void };
}

export class FamilyBox {
  private readonly itemsFlow = new MutableStateFlow<readonly FamilyBoxItem[]>([]);
  private readonly membersFlow = new MutableStateFlow<readonly FamilyBoxMember[]>([]);
  private readonly loadedFlow = new MutableStateFlow(false);
  private subs: Closeable[] = [];
  private listsSub: Closeable | null = null;
  private recipesSub: Closeable | null = null;
  /** Set before observing, as the observer calls back at once. */
  private watching = false;
  private listening: string | null = null;
  private lists: BoxList[] = [];
  private latest: readonly Recipe[] | null = null;
  private timer: unknown = null;
  private publishing = false;
  private again = false;

  constructor(private readonly d: FamilyBoxDeps) {}

  /** Other members' recipes, by title. */
  get items(): StateFlow<readonly FamilyBoxItem[]> {
    return this.itemsFlow;
  }
  /** Other members and how many recipes each lists. */
  get members(): StateFlow<readonly FamilyBoxMember[]> {
    return this.membersFlow;
  }
  /** The family's lists have been read at least once. */
  get loaded(): StateFlow<boolean> {
    return this.loadedFlow;
  }

  start(): void {
    if (this.subs.length > 0) return;
    const follow = (): void => this.follow();
    this.subs = [this.d.family.subscribe(follow), this.d.uid.subscribe(follow), this.d.personalSyncs.subscribe(follow)];
  }

  close(): void {
    for (const s of this.subs) s.close();
    this.subs = [];
    this.stopLists();
    this.stopPublishing();
  }

  private follow(): void {
    const f = this.d.family.value;
    const uid = this.d.uid.value;
    const fid = f === null || uid === null ? null : f.id;
    if (fid !== this.listening) {
      this.stopLists();
      this.stopPublishing();
      this.listening = fid;
      if (fid !== null) {
        this.listsSub = this.d.remote.listenLists(fid, (lists) => {
          if (this.listening !== fid) return;
          this.lists = lists;
          this.loadedFlow.value = true;
          this.refresh();
          this.schedule();
          const only = this.d.family.value?.boxOwnerUid ?? null;
          if (only !== null && only !== this.d.uid.value) this.dropMine();
        });
      }
    }
    this.refresh();
    // While the family box is one member's, only that member lists their recipes.
    const only = f?.boxOwnerUid ?? null;
    if (fid !== null && this.d.personalSyncs.value && (only === null || only === uid)) this.startPublishing();
    else {
      this.stopPublishing();
      if (fid !== null && only !== null && only !== uid) this.dropMine();
    }
  }

  private refresh(): void {
    const f = this.d.family.value;
    const me = this.d.uid.value;
    if (f === null || this.listening === null) {
      this.itemsFlow.value = [];
      this.membersFlow.value = [];
      return;
    }
    this.itemsFlow.value = FamilyBoxLists.items(this.lists, f, me);
    this.membersFlow.value = FamilyBoxLists.members(this.lists, f, me);
  }

  private stopLists(): void {
    this.listsSub?.close();
    this.listsSub = null;
    this.listening = null;
    this.lists = [];
    this.loadedFlow.value = false;
  }

  private startPublishing(): void {
    if (this.watching) return;
    this.watching = true;
    this.recipesSub = this.d.recipes.observe((rs) => {
      this.latest = rs;
      this.schedule();
    });
  }

  private get timers(): { set: (f: () => void, ms: number) => unknown; clear: (h: unknown) => void } {
    return this.d.timers ?? { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
  }

  private stopPublishing(): void {
    this.recipesSub?.close();
    this.recipesSub = null;
    this.watching = false;
    this.latest = null;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  /** The box changed (or the family's lists arrived): the person's list goes up once things are quiet. */
  private schedule(): void {
    if (!this.watching || this.latest === null || !this.loadedFlow.value) return;
    const t = this.timers;
    if (this.timer !== null) t.clear(this.timer);
    this.timer = t.set(() => {
      this.timer = null;
      void this.publish();
    }, this.d.settleMs ?? 8000);
  }

  /** Writes only the parts that differ from what the family already has, and drops parts no longer needed. */
  async publish(): Promise<void> {
    if (this.publishing) {
      this.again = true;
      return;
    }
    const fid = this.listening;
    const uid = this.d.uid.value;
    const recipes = this.latest;
    if (fid === null || uid === null || recipes === null || !this.d.personalSyncs.value) return;
    this.publishing = true;
    try {
      const parts = FamilyBoxLists.build(recipes, this.d.hidden?.() ?? new Set());
      const mine = new Map(this.lists.filter((l) => l.owner === uid).map((l) => [l.part, l]));
      const at = (this.d.now ?? Date.now)();
      for (let p = 0; p < parts.length; p++) {
        const have = mine.get(p);
        if (have !== undefined && have.parts === parts.length && FamilyBoxLists.sameEntries(have.entries, parts[p]!)) continue;
        await this.d.remote.putList(fid, { owner: uid, part: p, parts: parts.length, entries: parts[p]!, at });
      }
      for (const p of mine.keys()) if (p >= parts.length) await this.d.remote.deleteList(fid, uid, p);
    } catch {
      // Offline (Firestore queues it) or refused (left the family meanwhile): the next change tries again.
    } finally {
      this.publishing = false;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
    }
  }

  /** The family box is someone else's now: this person's own lists come down (their recipes are untouched). */
  private dropMine(): void {
    const fid = this.listening;
    const uid = this.d.uid.value;
    if (fid === null || uid === null || !this.loadedFlow.value) return;
    for (const l of this.lists) if (l.owner === uid) this.d.remote.deleteList(fid, uid, l.part).catch(() => {});
  }

  /** One recipe of another member, to look at before pulling it (id kept). */
  async open(item: FamilyBoxItem): Promise<Recipe> {
    const fid = this.listening;
    if (fid === null) throw new Error("You're not in a family.");
    const got = await this.d.remote.fetchRecipe(fid, item.owner, item.entry.i, false);
    const r = FamilyBoxLists.decode(item.entry.i, got.fields);
    if (r === null) throw new Error("That recipe couldn't be read.");
    return r;
  }

  /** Pull: a copy of another member's recipe (and its photo) as a new recipe of the person's own. */
  async pull(item: FamilyBoxItem): Promise<Recipe> {
    const fid = this.listening;
    if (fid === null) throw new Error("You're not in a family.");
    const got = await this.d.remote.fetchRecipe(fid, item.owner, item.entry.i, item.entry.ph);
    const r = FamilyBoxLists.decode(item.entry.i, got.fields);
    if (r === null) throw new Error("That recipe couldn't be read.");
    let photo: string | null = null;
    if (got.photoJpeg !== null && this.d.savePhoto !== undefined) {
      try {
        photo = await this.d.savePhoto(got.photoJpeg);
      } catch {
        photo = null; // the recipe still comes, without its photo
      }
    }
    return this.d.recipes.save(FamilyBoxLists.pulledCopy(r, photo));
  }
}
