// Rate (Todd, 2026-12-01; first built as Food "Court"): short summaries of recipes, one at a time; swipe up if it sounds
// good, down if not; 15 votes a day each. The cards are "the next 15 things that don't have a star rating" in the box
// showing on the Recipes tab (My box, the family box or a group's), in that tab's order.
//
// What a vote records:
// - Every vote: users/{uid}/foodCourt/{yyyy-mm-dd}.votes.{cardKey} = 'up' | 'down' (the person's own folder, which
//   the existing users/{uid} rule lets only them read and write). That day's doc is the day's count, so two phones of
//   the same person share the 15 (writes merge, one field per card), and a judged card stays out of the deck.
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

/** Todd: "limited to 15 votes a day per person". */
export const FOOD_COURT_DAILY_VOTES = 15;
/** How far back a verdict keeps a card out of the deck (a recipe judged longer ago than this gets another look). */
export const FOOD_COURT_MEMORY_DAYS = 90;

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

export class FoodCourtLimitError extends Error {
  constructor() {
    super(`That's your ${FOOD_COURT_DAILY_VOTES} votes for today. Come back tomorrow for more.`);
    this.name = 'FoodCourtLimitError';
  }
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

  /** The next ones to rate, in the order given: no star rating, not voted on lately, one per key, at most `limit`. */
  deck(cards: readonly CourtCard[], judged: ReadonlySet<string>, limit: number): CourtCard[] {
    const out: CourtCard[] = [];
    const seen = new Set<string>();
    for (const c of cards) {
      if (out.length >= limit) break;
      if (c.recipe.rating !== null || judged.has(c.key) || seen.has(c.key)) continue;
      seen.add(c.key);
      out.push(c);
    }
    return out;
  },
};

export const CourtDays = {
  idOf: (epochDay: number): string => LocalDate.ofEpochDay(epochDay).toString(),

  /** The oldest day doc that still counts (ids sort as dates). */
  sinceId: (epochDay: number): string => LocalDate.ofEpochDay(epochDay - FOOD_COURT_MEMORY_DAYS + 1).toString(),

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

  votesOn(days: readonly CourtDay[], epochDay: number): number {
    const id = CourtDays.idOf(epochDay);
    return days.find((d) => d.day === id)?.votes.size ?? 0;
  },

  left: (days: readonly CourtDay[], epochDay: number): number => Math.max(0, FOOD_COURT_DAILY_VOTES - CourtDays.votesOn(days, epochDay)),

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

/** The person's verdicts, listened to only while the Food court is open. */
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
          this.sub = this.remote.listen(u, CourtDays.sinceId(this.today()), (days) => {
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

  /** Votes left today. */
  left(): number {
    return CourtDays.left(this.daysFlow.value, this.today());
  }

  /** The next ones to rate out of these cards: as many as today's votes left (Todd: "the next 15"). */
  deck(cards: readonly CourtCard[]): CourtCard[] {
    const day = this.today();
    return FoodCourtCards.deck(cards, CourtDays.judged(this.daysFlow.value, day), CourtDays.left(this.daysFlow.value, day));
  }

  /** Records a vote: shown at once, saved in the background. Throws FoodCourtLimitError past today's 15. */
  vote(key: string, verdict: Verdict): { day: string; saved: Promise<void> } {
    const uid = this.listening;
    if (uid === null) throw new Error('Sign in to rate recipes.');
    const day = this.today();
    const id = CourtDays.idOf(day);
    const votes = this.daysFlow.value.find((d) => d.day === id)?.votes;
    if (votes?.has(key) !== true && CourtDays.left(this.daysFlow.value, day) <= 0) throw new FoodCourtLimitError();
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
