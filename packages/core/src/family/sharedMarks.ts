// Your own marks on a recipe that isn't yours (Todd, 2026-12-01: family and group recipes should look identical to
// your own): your Taste stars, Ease face, favorite heart and notes on a family box recipe or a group's recipe. The
// shared copy carries nobody's marks, so each person keeps their own here, against the box and the recipe:
// users/{uid}/sharedMarks/{key}, the person's own folder (the existing users/{uid} rule: only they read or write it,
// and it isn't held back by the cloud sync gate, which covers recipes, plan, pantry and grocery only).
//
// A group recipe's stars are the group vote (one per member, which the group sees as its average), so for groups only
// the face, the heart and notes live here; the caller routes the stars to GroupsRepository.vote.
import type { Closeable } from '../cooktogether/cookTogether';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { copyRecipe, type Recipe } from '../model/models';

export interface PersonalMarks {
  readonly rating: number | null;
  readonly easeRating: number | null;
  readonly favorite: boolean;
  readonly notes: string;
  /** Cook history the person brought with a recipe they moved into the box (Todd, 2026-12-02: "moving to family box
   * should move everything"): how often they cooked it and their make-time average. Written by the server when the
   * move lands (familyRecipes.js addToFamilyBox, lib/moveCarry.js). Since 2026-12-06 the person writes their own
   * make-time too (Your Avg, the after-cook sheet: SharedMarksRemote.put withTime); cookedCount stays server-only.
   * Absent = none. */
  readonly cookedCount?: number;
  readonly makeSecondsTotal?: number;
  readonly makeTimedCount?: number;
}

export const NO_MARKS: PersonalMarks = { rating: null, easeRating: null, favorite: false, notes: '' };

export interface SharedMarksRemote {
  /** Every mark doc of the person; called again on each change (an empty map when there are none or it fails). */
  listen(uid: string, onMarks: (marks: Map<string, PersonalMarks>) => void): Closeable;
  /** Writes one (null = delete it: nothing left to keep). Writes rating, easeRating, favorite, notes and at, merged
   * into the doc (firestore.rules sharedMarkOk), so the cook history the server put there stays; with [withTime] also
   * your time to make it, makeSecondsTotal and makeTimedCount (Todd, 2026-12-06: edit cook times on family and group
   * recipes; 0 and 0 clear it). cookedCount is never written. */
  put(uid: string, key: string, marks: PersonalMarks | null, withTime?: boolean): Promise<void>;
}

const star = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? v : null);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
/** firestore.rules sharedMarkOk: notes up to 100000 characters (a moved recipe's notes come whole). */
export const SHARED_NOTES_MAX = 100_000;

export const SharedMarkKeys = {
  family: (familyId: string, recipeId: string): string => `f_${familyId}_${recipeId}`,
  group: (groupId: string, recipeId: string): string => `g_${groupId}_${recipeId}`,

  /** A mark doc from Firestore data (anything unusable reads as no mark). */
  from(o: unknown): PersonalMarks {
    if (o === null || typeof o !== 'object') return NO_MARKS;
    const d = o as Record<string, unknown>;
    const marks: PersonalMarks = {
      rating: star(d['rating']),
      easeRating: star(d['easeRating']),
      favorite: d['favorite'] === true,
      notes: typeof d['notes'] === 'string' ? d['notes'].slice(0, SHARED_NOTES_MAX) : '',
    };
    const cooked = count(d['cookedCount']);
    const secs = count(d['makeSecondsTotal']);
    const timed = count(d['makeTimedCount']);
    return { ...marks, ...(cooked > 0 ? { cookedCount: cooked } : {}), ...(secs > 0 && timed > 0 ? { makeSecondsTotal: secs, makeTimedCount: timed } : {}) };
  },

  /** Nothing to keep: no stars, face, heart or notes, and no cook history. */
  isEmpty: (m: PersonalMarks): boolean =>
    m.rating === null && m.easeRating === null && !m.favorite && m.notes.trim() === '' && count(m.cookedCount) === 0 && count(m.makeTimedCount) === 0,

  /** The shared recipe as you see it: your marks on it, and your cook history on it when you brought some. */
  apply: (r: Recipe, m: PersonalMarks): Recipe =>
    copyRecipe(r, {
      rating: m.rating,
      easeRating: m.easeRating,
      favorite: m.favorite,
      notes: m.notes,
      ...(count(m.cookedCount) > 0 ? { cookedCount: count(m.cookedCount) } : {}),
      ...(count(m.makeTimedCount) > 0 && count(m.makeSecondsTotal) > 0 ? { makeSecondsTotal: count(m.makeSecondsTotal), makeTimedCount: count(m.makeTimedCount) } : {}),
    }),
};

export class SharedMarks {
  private readonly flow = new MutableStateFlow<ReadonlyMap<string, PersonalMarks>>(new Map());
  private sub: Closeable | null = null;
  private listening: string | null = null;
  private uidSub: Closeable | null = null;

  constructor(
    private readonly remote: SharedMarksRemote,
    private readonly uid: StateFlow<string | null>,
  ) {}

  get marks(): StateFlow<ReadonlyMap<string, PersonalMarks>> {
    return this.flow;
  }

  start(): void {
    if (this.uidSub !== null) return;
    this.uidSub = this.uid.subscribe((u) => {
      if (u === this.listening) return;
      this.sub?.close();
      this.sub = null;
      this.listening = u;
      this.flow.value = new Map();
      if (u !== null) this.sub = this.remote.listen(u, (m) => {
        if (this.listening === u) this.flow.value = m;
      });
    });
  }

  close(): void {
    this.uidSub?.close();
    this.uidSub = null;
    this.sub?.close();
    this.sub = null;
    this.listening = null;
  }

  get(key: string): PersonalMarks {
    return this.flow.value.get(key) ?? NO_MARKS;
  }

  /** Changes some of your marks on one shared recipe: shown at once, saved in the background. */
  set(key: string, patch: Partial<PersonalMarks>): Promise<void> {
    const uid = this.listening;
    if (uid === null) return Promise.reject(new Error('Sign in to keep your own marks.'));
    const next: PersonalMarks = { ...this.get(key), ...patch };
    const m = new Map(this.flow.value);
    if (SharedMarkKeys.isEmpty(next)) m.delete(key);
    else m.set(key, next);
    this.flow.value = m;
    return this.remote.put(uid, key, SharedMarkKeys.isEmpty(next) ? null : next, 'makeSecondsTotal' in patch || 'makeTimedCount' in patch);
  }
}
