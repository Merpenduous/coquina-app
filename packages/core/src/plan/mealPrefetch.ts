// Get today's meals ready (Todd, 2026-12-03: "since we've added the recipe to the day is there any way to load it from
// cache when it's ready to cook one?", then approved prefetching). When the app starts or comes back to the front, and
// after the plan changes, every recipe planned for today and tomorrow is quietly made ready on this phone, so its page
// and Cook mode open at once, offline too:
//   - a family or Friend Group box recipe is fetched into the family recipe cache (FamilyRecipeCache, the one the
//     recipe page already reads), through the same one call an open makes (familyBoxRecipe), and its photo (medium,
//     the page's size) into the family box photo cache (FamilyPhotos);
//   - a recipe of the person's own is already on the phone: only a backed-up photo that is not here yet (CloudPhotos,
//     medium) is downloaded.
// Which plans: the place picked's (the tables), and the person's own when the tables hold the family's (the stash).
//
// Frugal, by design: at most one call per recipe per day (a copy fetched today, by an open or by this, is skipped, and
// a call that failed is not tried again that day while the app runs), at most PREFETCH_MAX recipes a run, photos only
// on an unmetered network (Wi-Fi or Ethernet; on a network the phone can't name, the recipes only, a few KB each;
// nothing on a metered or no network), nothing at all while signed out, no AI and no new kind of read. A run stops as
// soon as the app goes to the background (cancel). The recipe page opened within PREFETCH_OPEN_FRESH_MS of a fetch
// shows that copy without asking the server again (FamilyParts.tsx), so a meal opened right after costs nothing more.
//
// The pure half (what to get ready) is MealPrefetch.plan; MealPrefetcher runs it over the boxes and caches. The website
// keeps nothing between visits, so it has no prefetch (each visit would read the recipes again whether opened or not).
import { FamilyBoxLists, type FamilyBox, type FamilyBoxItem } from '../family/familyBox';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { MealSlot, Recipe } from '../model/models';
import { FetchTicket } from '../photo/cloudPhotos';
import type { PhotoSize } from '../photo/photoSizes';
import { RecipePhotos } from '../tidy/duplicates';
import { Mealtime, type MealtimeEntry } from './mealtime';

/** Today and tomorrow. */
export const PREFETCH_DAYS = 2;
/** At most this many recipes are made ready in one run. */
export const PREFETCH_MAX = 10;
/** A box recipe's page opened within this long of its last fetch shows that copy and makes no call (15 minutes). */
export const PREFETCH_OPEN_FRESH_MS = 15 * 60 * 1000;
/** The photo size the recipe page and Cook mode show (photoSizes.ts PHOTO_SIZE_FOR_USE.page). */
export const PREFETCH_PHOTO: PhotoSize = 'medium';

/** What the phone is on: 'unmetered' (Wi-Fi, Ethernet) gets recipes and photos; 'unknown' (the phone can't tell) the
 * recipes only; 'metered' (mobile data) and 'offline' nothing. */
export type PrefetchNetwork = 'unmetered' | 'unknown' | 'metered' | 'offline';

/** Where a planned recipe is, as the Plan tab would open it. [T]: the caller's handle on a box recipe. */
export type PrefetchSpot<T> =
  /** The person's own (already on the phone). [photoRef]: a backed-up photo the page would download, else null. */
  | { readonly kind: 'own'; readonly photoRef: string | null }
  /** A family or Friend Group box recipe: box [fid], recipe [id] there. */
  | { readonly kind: 'box'; readonly ref: T; readonly fid: string; readonly id: string; readonly hasPhoto: boolean };

export interface PrefetchJob<T> {
  readonly recipeId: string;
  readonly spot: PrefetchSpot<T>;
  /** Fetch the recipe (a box recipe with no copy fetched today). */
  readonly recipe: boolean;
  /** Download the page's photo. */
  readonly photo: boolean;
}

export interface PrefetchAsk<T> {
  /** Today, local (epoch day). */
  readonly today: number;
  /** The plans, most important first (the place picked's, then the person's own). Any days; only today's and
   * tomorrow's are looked at. */
  readonly plans: readonly (readonly MealtimeEntry[])[];
  /** Where a planned recipe is; null = nowhere this phone can get it from (a meal by name, a box not loaded yet, a
   * family snapshot, which is already here). */
  readonly where: (recipeId: string) => PrefetchSpot<T> | null;
  /** When a box recipe's kept copy was fetched (ms), or null when none is kept. */
  readonly keptAt: (spot: PrefetchSpot<T> & { kind: 'box' }) => number | null;
  /** The page's photo (or a larger one) is already on the phone. */
  readonly photoHere: (spot: PrefetchSpot<T>) => boolean;
  readonly network: PrefetchNetwork;
  /** Tried already today (MealPrefetch.recipeKey / photoKey): not again. */
  readonly tried?: (key: string) => boolean;
  /** The local day of a time (ms). Default: this device's time zone. */
  readonly dayOf?: (ms: number) => number;
  readonly max?: number;
  readonly days?: number;
}

const SLOT_ORDER: readonly MealSlot[] = ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK'];

export const MealPrefetch = {
  /** The local day (epoch day) of [ms], in this device's time zone. */
  dayOf: (ms: number): number => Mealtime.localNow(new Date(ms)).epochDay,

  recipeKey: (day: number, fid: string, id: string): string => `${day}|recipe|${fid}/${id}`,
  photoKey: (day: number, what: string): string => `${day}|photo|${what}`,

  /** The recipes planned for today and tomorrow, once each: today first, each day by meal (breakfast, lunch, dinner,
   * snack) and then plan order, the place picked's plan before the person's own. Meals by name and leftovers have none. */
  plannedIds(today: number, plans: readonly (readonly MealtimeEntry[])[], days = PREFETCH_DAYS): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (let d = today; d < today + days; d++) {
      for (const plan of plans) {
        const day = plan
          .map((e, i) => ({ e, i }))
          .filter(({ e }) => e.epochDay === d && e.isDeleted !== true && Mealtime.isRecipe(e))
          .sort((a, b) => SLOT_ORDER.indexOf(Mealtime.defaultSlotOf(a.e)) - SLOT_ORDER.indexOf(Mealtime.defaultSlotOf(b.e)) || a.i - b.i);
        for (const { e } of day) {
          const id = e.recipeId!.trim();
          if (seen.has(id)) continue;
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  },

  /** What to get ready now: one job per planned recipe that needs something, most urgent first, at most [max]. A box
   * recipe fetched today and a photo already here are skipped (and don't count); the same box recipe planned twice
   * (or in both plans) is one job. */
  plan<T>(a: PrefetchAsk<T>): PrefetchJob<T>[] {
    if (a.network === 'metered' || a.network === 'offline') return [];
    const photos = a.network === 'unmetered';
    const dayOf = a.dayOf ?? MealPrefetch.dayOf;
    const tried = a.tried ?? (() => false);
    const max = a.max ?? PREFETCH_MAX;
    const jobs: PrefetchJob<T>[] = [];
    const boxSeen = new Set<string>();
    for (const recipeId of MealPrefetch.plannedIds(a.today, a.plans, a.days ?? PREFETCH_DAYS)) {
      if (jobs.length >= max) break;
      const spot = a.where(recipeId);
      if (spot === null) continue;
      if (spot.kind === 'own') {
        const ref = spot.photoRef;
        const photo = photos && ref !== null && !tried(MealPrefetch.photoKey(a.today, ref)) && !a.photoHere(spot);
        if (photo) jobs.push({ recipeId, spot, recipe: false, photo });
        continue;
      }
      const k = `${spot.fid}/${spot.id}`;
      if (boxSeen.has(k)) continue;
      boxSeen.add(k);
      const at = a.keptAt(spot);
      const recipe = !(at !== null && dayOf(at) === a.today) && !tried(MealPrefetch.recipeKey(a.today, spot.fid, spot.id));
      const photo = photos && spot.hasPhoto && !tried(MealPrefetch.photoKey(a.today, k)) && !a.photoHere(spot);
      if (recipe || photo) jobs.push({ recipeId, spot, recipe, photo });
    }
    return jobs;
  },

  /** The recipe page may show the kept copy without a call: it was fetched less than PREFETCH_OPEN_FRESH_MS ago. */
  freshForOpen(keptAt: number | null, now: number): boolean {
    return keptAt !== null && now >= keptAt && now - keptAt < PREFETCH_OPEN_FRESH_MS;
  },
} as const;

/** A family box photo cache (FamilyPhotos), for a named box. */
export interface PrefetchFamilyPhotos {
  cached(id: string, size: PhotoSize, box: string): string | null;
  fetch(id: string, size: PhotoSize, box: string): Promise<string | null>;
}

/** The backed-up photo cache (CloudPhotos). */
export interface PrefetchCloudPhotos {
  cached(ref: string, size: PhotoSize): string | null;
  fetch(ref: string, ticket: FetchTicket, size: PhotoSize): Promise<string | null>;
}

export interface MealPrefetcherDeps {
  /** The plans of days [fromDay, toDay], most important first: the place picked's (the tables), then the person's own
   * when the tables hold the family's. */
  readonly plans: (fromDay: number, toDay: number) => readonly (readonly MealtimeEntry[])[];
  /** A recipe of the person's own, or null. */
  readonly ownRecipe: (id: string) => Pick<Recipe, 'photo' | 'photoRef'> | null;
  /** The boxes a planned recipe can be in, the family's first, then each Friend Group's (as the Plan tab looks). */
  readonly boxes: () => readonly { readonly box: FamilyBox; readonly items: readonly FamilyBoxItem[] }[];
  readonly signedIn: () => boolean;
  readonly network: () => Promise<PrefetchNetwork>;
  readonly familyPhotos?: PrefetchFamilyPhotos | null;
  readonly cloudPhotos?: PrefetchCloudPhotos | null;
  readonly now?: () => number;
  readonly dayOf?: (ms: number) => number;
  readonly max?: number;
}

/** What one run did. */
export interface PrefetchRun {
  /** Recipes fetched (one call each). */
  readonly recipes: number;
  /** Photos now on the phone. */
  readonly photos: number;
  readonly failed: number;
  readonly cancelled: boolean;
  /** Why nothing was asked for, if so. */
  readonly skipped: 'running' | 'signedOut' | 'network' | 'nothing' | null;
}

interface BoxRef {
  readonly box: FamilyBox;
  readonly item: FamilyBoxItem;
}

export class MealPrefetcher {
  private readonly tried = new Set<string>();
  private readonly readyFlow = new MutableStateFlow<ReadonlySet<string>>(new Set());
  private running = false;
  private stop: { cancelled: boolean; tickets: FetchTicket[] } | null = null;

  constructor(private readonly d: MealPrefetcherDeps) {}

  /** The planned box recipes (by the plan's recipe id) whose copy is on this phone: the Plan tab's "Ready offline". */
  get ready(): StateFlow<ReadonlySet<string>> {
    return this.readyFlow;
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private dayOf(ms: number): number {
    return (this.d.dayOf ?? MealPrefetch.dayOf)(ms);
  }

  private where(id: string): PrefetchSpot<BoxRef> | null {
    const own = this.d.ownRecipe(id);
    if (own !== null) {
      // A photo on this phone (or a website's) shows as it is; only a backed-up one (CloudPhotos) is downloaded.
      const ref = RecipePhotos.usable(own.photo) === null && own.photoRef !== null && FamilyBoxLists.photoIdOf(own.photoRef) === null ? own.photoRef : null;
      return { kind: 'own', photoRef: ref };
    }
    for (const b of this.d.boxes()) {
      const item = b.items.find((it) => it.key === id);
      const fid = b.box.familyId;
      if (item !== undefined && fid !== null) return { kind: 'box', ref: { box: b.box, item }, fid, id: item.entry.i, hasPhoto: item.entry.ph };
    }
    return null;
  }

  private photoHere(spot: PrefetchSpot<BoxRef>): boolean {
    try {
      if (spot.kind === 'own') return spot.photoRef === null || this.d.cloudPhotos == null || this.d.cloudPhotos.cached(spot.photoRef, PREFETCH_PHOTO) !== null;
      return this.d.familyPhotos == null || this.d.familyPhotos.cached(spot.id, PREFETCH_PHOTO, spot.fid) !== null;
    } catch {
      return true; // can't tell: leave it to the page
    }
  }

  /** Works out "Ready offline" again from what the phone keeps (no call). */
  refreshReady(): void {
    const today = this.dayOf(this.now());
    const ready = new Set<string>();
    for (const id of MealPrefetch.plannedIds(today, this.d.plans(today, today + PREFETCH_DAYS - 1))) {
      const s = this.where(id);
      if (s?.kind === 'box' && s.ref.box.keptAt(s.ref.item) !== null) ready.add(id);
    }
    const was = this.readyFlow.value;
    if (was.size !== ready.size || [...ready].some((x) => !was.has(x))) this.readyFlow.value = ready;
  }

  /** The app went to the background: a run under way stops before its next call, and photos still downloading are let go. */
  cancel(): void {
    if (this.stop === null) return;
    this.stop.cancelled = true;
    for (const t of this.stop.tickets) t.cancel();
  }

  /** One quiet run. Never throws. */
  async run(): Promise<PrefetchRun> {
    const none = (skipped: PrefetchRun['skipped'], cancelled = false): PrefetchRun => ({ recipes: 0, photos: 0, failed: 0, cancelled, skipped });
    if (this.running) return none('running');
    this.running = true;
    const stop = { cancelled: false, tickets: [] as FetchTicket[] };
    this.stop = stop;
    try {
      try {
        this.refreshReady();
      } catch {
        // the check marks wait for the next run
      }
      if (!this.d.signedIn()) return none('signedOut');
      let network: PrefetchNetwork;
      try {
        network = await this.d.network();
      } catch {
        network = 'unknown';
      }
      if (stop.cancelled) return none(null, true);
      if (network === 'metered' || network === 'offline') return none('network');
      const today = this.dayOf(this.now());
      const jobs = MealPrefetch.plan<BoxRef>({
        today,
        plans: this.d.plans(today, today + PREFETCH_DAYS - 1),
        where: (id) => this.where(id),
        keptAt: (s) => s.ref.box.keptAt(s.ref.item),
        photoHere: (s) => this.photoHere(s),
        network,
        tried: (k) => this.tried.has(k),
        dayOf: (ms) => this.dayOf(ms),
        max: this.d.max,
      });
      if (jobs.length === 0) return none('nothing');
      let recipes = 0;
      let photos = 0;
      let failed = 0;
      // The recipes one after another (the box's own one call each), so a trip to the background stops the rest.
      for (const j of jobs) {
        if (stop.cancelled) break;
        if (!j.recipe || j.spot.kind !== 'box') continue;
        this.tried.add(MealPrefetch.recipeKey(today, j.spot.fid, j.spot.id));
        try {
          await j.spot.ref.box.openWithTidy(j.spot.ref.item);
          recipes++;
        } catch {
          failed++;
        }
      }
      // The photos together: the family box photo cache sends one call per box for up to 12 of them.
      if (!stop.cancelled) {
        const warm: Promise<string | null>[] = [];
        for (const j of jobs) {
          if (!j.photo) continue;
          const s = j.spot;
          if (s.kind === 'box') {
            if (this.d.familyPhotos == null) continue;
            this.tried.add(MealPrefetch.photoKey(today, `${s.fid}/${s.id}`));
            warm.push(this.d.familyPhotos.fetch(s.id, PREFETCH_PHOTO, s.fid));
          } else if (s.photoRef !== null && this.d.cloudPhotos != null) {
            this.tried.add(MealPrefetch.photoKey(today, s.photoRef));
            const ticket = new FetchTicket();
            stop.tickets.push(ticket);
            warm.push(this.d.cloudPhotos.fetch(s.photoRef, ticket, PREFETCH_PHOTO));
          }
        }
        for (const got of await Promise.allSettled(warm)) {
          if (got.status === 'fulfilled' && got.value !== null) photos++;
          else failed++;
        }
      }
      try {
        this.refreshReady();
      } catch {
        // as above
      }
      return { recipes, photos, failed, cancelled: stop.cancelled, skipped: null };
    } finally {
      this.running = false;
      if (this.stop === stop) this.stop = null;
    }
  }
}
