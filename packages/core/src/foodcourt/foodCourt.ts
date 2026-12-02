// Rate (Todd, 2026-12-01; first built as Food "Court"): short summaries of recipes, one at a time; thumbs up if it sounds
// good, thumbs down if not. The cards are "the next 15 things that don't have a star rating" in the box showing on the
// Recipes tab (My box, the family box or a group's), in that tab's order.
// Todd (2026-12-01): "drop swipes, and go thumbs up, thumbs down only... don't put a hard limit of 15... just something
// around there." So a round is about 15 (FoodCourtRound below), with "Rate a few more" after it; no daily limit here
// (the server rule keeps only a generous anti-abuse ceiling).
// Todd (2026-12-02): "intermittently throws in recipes that don't have photos, but rarely". A round is dealt from the
// deck by FoodCourtRound.deal: the recipes with photos in the tab's order, now and then (FOOD_COURT_NO_PHOTO_RATE, at
// most one a round) one without, and the photo-less ones fill the round only once the photos run out.
//
// What a vote records:
// - Every vote: users/{uid}/foodCourt/{yyyy-mm-dd}.votes.{cardKey} = 'up' | 'down' (the person's own folder, which
//   the existing users/{uid} rule lets only them read and write). That day's doc is the day's count, so two phones of
//   the same person share the day (writes merge, one field per card), and a judged card stays out of the deck.
// - Up, in a family: also the family's existing "Sounds good" vote (FamilyService.wish, one per person per recipe).
//   The app does that part; this file only keeps the verdicts.
//
// Summaries come from data already on the phone (title, photo, time, servings, tags, ingredient names): no AI call.
// A swipe doesn't set stars (those stay "how was it once made"); the day doc's verdict keeps a voted card out instead.
import type { Closeable } from '../cooktogether/cookTogether';
import type { FamilyBoxItem } from '../family/familyBox';
import { FamilyBoxLists } from '../family/familyBox';
import { SharedMarkKeys } from '../family/sharedMarks';
import type { GroupRecipe } from '../groups/groups';
import { LocalDate } from '../kotlin/time';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { Recipe } from '../model/models';

/** Todd (2026-12-01): "don't put a hard limit of 15... just something around there". About this many per round. */
export const FOOD_COURT_ROUND_SIZE = 15;
/** When this few or fewer are left once a round reaches its size, the round carries on to finish them (so 15 to 18). */
export const FOOD_COURT_ROUND_TAIL = 3;
/** How far back a verdict keeps a card out of the deck (a recipe judged longer ago than this gets another look). Only the
 * deck: a thumbs up stays on the Sounds good list however old (Todd, 2026-12-02 round 4: "Sounds good stays until the
 * person changes it"), so FoodCourt reads every answer (CourtDays.ALL) and a newer answer on the card replaces it. */
export const FOOD_COURT_MEMORY_DAYS = 90;
/** Todd (2026-12-02): "intermittently throws in recipes that don't have photos, but rarely". The chance that a card in
 * a round is one without a photo (about 1 in 15, so about one a round at most), while recipes with photos are left to
 * fill it. See FoodCourtRound.deal. */
export const FOOD_COURT_NO_PHOTO_RATE = 1 / 15;
/** The most recipes without a photo a round takes, unless there aren't enough with photos to fill it. */
export const FOOD_COURT_NO_PHOTO_MAX = 1;

export type Verdict = 'up' | 'down';

export type CourtSource =
  | { readonly kind: 'own' }
  | { readonly kind: 'family'; readonly item: FamilyBoxItem }
  | { readonly kind: 'group'; readonly groupId: string; readonly shared: GroupRecipe };

export interface CourtCard {
  /** m_<id> for your own, else the shared-marks key of the recipe in its box (f_<family>_<id> or g_<group>_<id>). */
  readonly key: string;
  /** What the card shows (for the family box, the titles-list recipe: no steps or amounts). */
  readonly recipe: Recipe;
  /** Which box it is from: "Family box" or the group's name. */
  readonly from: string;
  /** Who put it there, when known. */
  readonly by: string | null;
  readonly source: CourtSource;
}

/** One day's votes, from users/{uid}/foodCourt/{day}. */
export interface CourtDay {
  readonly day: string;
  readonly votes: ReadonlyMap<string, Verdict>;
}

const minutesOf = (r: Recipe): number | null => {
  const m = r.totalMinutes ?? (r.prepMinutes !== null || r.cookMinutes !== null ? (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) : null);
  return m === null || m <= 0 ? null : m;
};

export const FoodCourtCards = {
  // Todd (2026-12-01): "for Rate, just put the next 15 things in that don't have a star rating". The cards are the box
  // showing on the Recipes tab, in its order; `shown` is the recipe as the tab shows it, carrying the person's own stars
  // (their own rating, their marks on a family recipe, their vote on a group's), which is what "no star rating" reads.

  /** One of the person's own recipes. */
  own: (r: Recipe): CourtCard => ({ key: `m_${r.id}`, recipe: r, from: 'My box', by: null, source: { kind: 'own' } }),

  /** A family box recipe (shown: its tile, with the person's own marks; defaults to the plain tile). */
  family: (familyId: string, item: FamilyBoxItem, shown: Recipe = FamilyBoxLists.tileRecipe(item)): CourtCard => ({
    key: SharedMarkKeys.family(familyId, item.key),
    recipe: shown,
    from: 'Family box',
    by: item.addedByName,
    source: { kind: 'family', item },
  }),

  /** A group's recipe (shown: with the person's own vote as its stars; defaults to the shared copy). */
  group: (groupId: string, groupName: string, g: GroupRecipe, shown: Recipe = g.recipe): CourtCard => ({
    key: SharedMarkKeys.group(groupId, g.recipe.id),
    recipe: shown,
    from: groupName,
    by: g.ownerName,
    source: { kind: 'group', groupId, shared: g },
  }),

  /** The short facts under the title: time, servings, up to two tags. */
  facts(r: Recipe): string[] {
    const out: string[] = [];
    const m = minutesOf(r);
    if (m !== null) out.push(m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 > 0 ? ` ${m % 60} min` : ''}` : `${m} min`);
    if (r.servings !== null && r.servings > 0) out.push(`Serves ${r.servings}`);
    for (const tag of r.tags) {
      const t = tag.trim();
      if (t !== '' && out.length < 4) out.push(t);
    }
    return out;
  },

  /** "Chicken, rice, lime and 6 more", or null with no ingredient names. */
  ingredientLine(r: Recipe, shown = 4): string | null {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const i of r.ingredients) {
      const n = i.name.trim();
      const k = n.toLowerCase();
      if (n === '' || seen.has(k)) continue;
      seen.add(k);
      names.push(n);
    }
    if (names.length === 0) return null;
    const head = names.slice(0, shown);
    const rest = names.length - head.length;
    const first = head[0]!;
    const line = [first.charAt(0).toUpperCase() + first.slice(1), ...head.slice(1)].join(', ');
    return rest > 0 ? `${line} and ${rest} more` : line;
  },

  /** The ones to rate, in the order given: no star rating, not voted on lately, one per key. */
  deck(cards: readonly CourtCard[], judged: ReadonlySet<string>): CourtCard[] {
    const out: CourtCard[] = [];
    const seen = new Set<string>();
    for (const c of cards) {
      if (c.recipe.rating !== null || judged.has(c.key) || seen.has(c.key)) continue;
      seen.add(c.key);
      out.push(c);
    }
    return out;
  },
};

/** Whether a recipe has a photo to show (its own, or a stored one: a family box photo or a backed-up cloud photo). */
export const hasCourtPhoto = (r: Pick<Recipe, 'photo' | 'photoRef'>): boolean => (r.photo ?? '').trim() !== '' || (r.photoRef ?? '').trim() !== '';

/** Todd (2026-12-01): about 15 a round, not a hard 15. */
export const FoodCourtRound = {
  /** Whether this round is over: `done` rated so far, `remaining` still in the deck. 15 done ends it, unless only a few (3) are left, which it finishes. */
  over: (done: number, remaining: number): boolean => remaining <= 0 || (done >= FOOD_COURT_ROUND_SIZE && remaining > FOOD_COURT_ROUND_TAIL),

  /** How many cards a round deals from a deck this big: 15, or all of them when only up to 3 more would be left. */
  size: (deck: number): number => (deck <= FOOD_COURT_ROUND_SIZE + FOOD_COURT_ROUND_TAIL ? Math.max(0, deck) : FOOD_COURT_ROUND_SIZE),

  /**
   * One round's cards, dealt once when the round starts (the screen keeps them, so a vote doesn't reshuffle).
   * Todd (2026-12-02): "intermittently throws in recipes that don't have photos, but rarely". The recipes with photos
   * come in the deck's order; each slot has a FOOD_COURT_NO_PHOTO_RATE chance of being a recipe without one instead
   * (picked at random from those), and a round takes at most FOOD_COURT_NO_PHOTO_MAX of them. Only when the recipes
   * with photos run out do the rest fill the round (in the deck's order), so a box of mostly photo-less recipes still
   * gets full rounds and every recipe can be reached. `random` is in [0, 1) (Math.random, or a seeded one in tests).
   */
  deal(deck: readonly CourtCard[], random: () => number = Math.random): CourtCard[] {
    const size = FoodCourtRound.size(deck.length);
    const photos = deck.filter((c) => hasCourtPhoto(c.recipe));
    const plain = deck.filter((c) => !hasCourtPhoto(c.recipe));
    const out: CourtCard[] = [];
    let next = 0;
    let thrownIn = 0;
    while (out.length < size) {
      if (next >= photos.length) {
        // No photos left: the rest fill the round.
        const c = plain.shift();
        if (c === undefined) break;
        out.push(c);
      } else if (plain.length > 0 && thrownIn < FOOD_COURT_NO_PHOTO_MAX && random() < FOOD_COURT_NO_PHOTO_RATE) {
        const i = Math.min(plain.length - 1, Math.floor(random() * plain.length));
        out.push(plain.splice(i, 1)[0]!);
        thrownIn++;
      } else {
        out.push(photos[next++]!);
      }
    }
    return out;
  },
};

/** Which kind of box Rate is rating: My box, the family box, a friend group's box or a Cooking Class's. */
export type RateBoxKind = 'own' | 'family' | 'friends' | 'group';

/** Rate's words that depend on the box (FoodCourtScreen, the website's Rate). */
export const FoodCourtWords = {
  /** What the chevron opens: what a thumbs up does and who sees it (Todd, 2026-12-02 round 4: Sounds good stays until
   * the person changes it, and a friend group or a Cooking Class sees who said it in the Sounds good filter). */
  more(kind: RateBoxKind, inFamily: boolean, boxName: string): string {
    const head =
      'Thumbs up adds a recipe to your Sounds good list: ones you’d be interested in making sometime. It doesn’t plan it for this week, and it doesn’t change or rate the recipe. It stays on your list until you change your answer. ';
    const plan = 'Plan my meals can include Sounds good recipes when you plan a week or month.';
    if (kind === 'friends' || kind === 'group') {
      return `${head}Everyone in ${boxName} can see your Sounds good (the Sounds good filter on Recipes). Thumbs down stays private. ${plan}`;
    }
    return inFamily
      ? `${head}Your family sees your Sounds good on the Plan tab and in the Sounds good filter. Thumbs down stays private. ${plan}`
      : `${head}Nobody else sees your answers. ${plan}`;
  },
};

export const CourtDays = {
  idOf: (epochDay: number): string => LocalDate.ofEpochDay(epochDay).toString(),

  /** The oldest day doc that still keeps a card out of the deck (ids sort as dates). */
  sinceId: (epochDay: number): string => LocalDate.ofEpochDay(epochDay - FOOD_COURT_MEMORY_DAYS + 1).toString(),

  /** Listen from here: every day doc (each id is a yyyy-mm-dd date, so all sort after it). Sounds good never expires. */
  ALL: '0000-01-01',

  /** A day doc from Firestore data (anything unusable is skipped). */
  from(id: string, data: unknown): CourtDay | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(id)) return null;
    const votes = new Map<string, Verdict>();
    const v = data !== null && typeof data === 'object' ? (data as Record<string, unknown>)['votes'] : null;
    if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (x === 'up' || x === 'down') votes.set(k, x);
    }
    return { day: id, votes };
  },

  judged(days: readonly CourtDay[], epochDay: number): Set<string> {
    const since = CourtDays.sinceId(epochDay);
    const out = new Set<string>();
    for (const d of days) if (d.day >= since) for (const k of d.votes.keys()) out.add(k);
    return out;
  },

  /** days with one vote set (null = taken back). */
  with(days: readonly CourtDay[], dayId: string, key: string, verdict: Verdict | null): CourtDay[] {
    const out = days.filter((d) => d.day !== dayId);
    const votes = new Map(days.find((d) => d.day === dayId)?.votes ?? []);
    if (verdict === null) votes.delete(key);
    else votes.set(key, verdict);
    out.push({ day: dayId, votes });
    return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  },
};

export interface FoodCourtRemote {
  /** The person's day docs from sinceId on; called again on each change (empty when none, or on failure). */
  listen(uid: string, sinceId: string, onDays: (days: CourtDay[]) => void): Closeable;
  /** Sets (or, with null, takes back) one card's vote on one day, merged into that day's doc. */
  put(uid: string, dayId: string, key: string, verdict: Verdict | null): Promise<void>;
}

/** The person's verdicts, listened to only while Rate is open. */
export class FoodCourt {
  private readonly daysFlow = new MutableStateFlow<readonly CourtDay[]>([]);
  private readonly loadedFlow = new MutableStateFlow(false);
  private sub: Closeable | null = null;
  private uidSub: Closeable | null = null;
  private listening: string | null = null;
  private opens = 0;

  constructor(
    private readonly remote: FoodCourtRemote,
    private readonly uid: StateFlow<string | null>,
    private readonly today: () => number = () => LocalDate.now().toEpochDay(),
  ) {}

  get days(): StateFlow<readonly CourtDay[]> {
    return this.daysFlow;
  }

  get loaded(): StateFlow<boolean> {
    return this.loadedFlow;
  }

  get signedIn(): boolean {
    return this.listening !== null;
  }

  /** Starts listening (for the account signed in, following sign-in changes); close the result when done. */
  open(): Closeable {
    this.opens++;
    if (this.opens === 1) {
      this.uidSub = this.uid.subscribe((u) => {
        if (u === this.listening && this.sub !== null) return;
        this.sub?.close();
        this.sub = null;
        this.listening = u;
        this.daysFlow.value = [];
        this.loadedFlow.value = u === null;
        if (u !== null) {
          // Every answer, however old: a thumbs up stays Sounds good (the deck keeps its own 90 days, judged()).
          this.sub = this.remote.listen(u, CourtDays.ALL, (days) => {
            if (this.listening !== u) return;
            this.daysFlow.value = days;
            this.loadedFlow.value = true;
          });
        }
      });
    }
    let closed = false;
    return {
      close: () => {
        if (closed) return;
        closed = true;
        this.opens--;
        if (this.opens > 0) return;
        this.uidSub?.close();
        this.uidSub = null;
        this.sub?.close();
        this.sub = null;
        this.listening = null;
        this.loadedFlow.value = false;
      },
    };
  }

  /** The ones to rate out of these cards (the screen deals about 15 at a time). */
  deck(cards: readonly CourtCard[]): CourtCard[] {
    return FoodCourtCards.deck(cards, CourtDays.judged(this.daysFlow.value, this.today()));
  }

  /** Records a vote: shown at once, saved in the background. */
  vote(key: string, verdict: Verdict): { day: string; saved: Promise<void> } {
    const uid = this.listening;
    if (uid === null) throw new Error('Sign in to rate recipes.');
    const day = this.today();
    const id = CourtDays.idOf(day);
    this.daysFlow.value = CourtDays.with(this.daysFlow.value, id, key, verdict);
    return { day: id, saved: this.remote.put(uid, id, key, verdict) };
  }

  /** Takes a vote back (the day it was cast), which gives the vote back too. */
  undo(key: string, dayId: string): Promise<void> {
    const uid = this.listening;
    if (uid === null) return Promise.resolve();
    this.daysFlow.value = CourtDays.with(this.daysFlow.value, dayId, key, null);
    return this.remote.put(uid, dayId, key, null);
  }
}
