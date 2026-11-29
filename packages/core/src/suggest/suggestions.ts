// Port of coquina_flutter lib/domain/suggest/suggestions.dart (Flutter-only; Todd's change 1.0.7: "Give a you might also
// like that suggests recipes that are liked like yours"). Scored on the phone with no AI: how much a candidate looks
// like the recipes you rate highly or cook often (ingredients, tags and cuisine, courses, cook time), plus a nudge when
// people in your groups who liked what you liked also liked it.
//
// Candidates are only recipes you can already see: your own box (not cooked lately, not already a favorite), recipes
// shared into your groups, and the starter recipes you don't have. Never anyone's private box.
import { coerceIn } from '../kotlin/numbers';
import type { Recipe } from '../model/models';

/** Where a suggestion lives, so the screen knows how to open it. */
export type SuggestionSource = 'mine' | 'group' | 'starter';

export interface Suggestion {
  readonly recipe: Recipe;
  readonly source: SuggestionSource;
  readonly score: number;
  /** "Because you liked Shakshuka" */
  readonly reason: string;
  /** Set for 'group'. */
  readonly groupId: string | null;
}

/** The key "Not interested" remembers (stable across boxes: a group copy keeps the recipe's id). */
export const suggestionKey = (s: Suggestion): string => `${s.source}:${s.recipe.id}`;

/** A recipe shared into one of your groups, with who voted what (uid -> stars). */
export interface GroupCandidate {
  readonly groupId: string;
  readonly groupName: string;
  readonly recipe: Recipe;
  readonly votes: Readonly<Record<string, number>>;
}
export const groupCandidate = (groupId: string, groupName: string, r: Recipe, votes: Readonly<Record<string, number>>): GroupCandidate => ({
  groupId,
  groupName,
  recipe: r,
  votes,
});

/** What similarity compares, read once per recipe. */
interface Features {
  readonly ingredients: ReadonlySet<string>;
  readonly tags: ReadonlySet<string>;
  readonly courses: ReadonlySet<string>;
  readonly minutes: number | null;
}

const COOKED_LATELY_MS = 21 * 86400000;
const MINIMUM = 0.18;
const STOP = new Set([
  'salt', 'pepper', 'water', 'oil', 'olive', 'black', 'kosher', 'fresh', 'ground', 'large', 'small', 'cup', 'cups',
  'and', 'or', 'of', 'to', 'taste', 'the', 'a', 'chopped', 'minced', 'diced', 'sliced', 'whole', 'divided',
]);
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim();
const singular = (w: string): string => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.substring(0, w.length - 1) : w);
const titleKey = (r: Recipe): string => norm(r.title).replace(/\s+/g, ' ');

function ingredientWords(r: Recipe): Set<string> {
  const out = new Set<string>();
  for (const i of r.ingredients) for (const w of norm(i.name).split(/\s+/)) if (w.length > 2 && !STOP.has(w)) out.add(singular(w));
  return out;
}

function minutesOf(r: Recipe): number | null {
  if (r.totalMinutes !== null) return r.totalMinutes;
  const sum = (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0);
  return sum === 0 ? null : sum;
}

function features(r: Recipe): Features {
  const tags = new Set(r.tags.map(norm));
  tags.delete('');
  return { ingredients: ingredientWords(r), tags, courses: new Set(r.courses), minutes: minutesOf(r) };
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function similar(a: Features, b: Features): number {
  const ing = jaccard(a.ingredients, b.ingredients);
  const tags = jaccard(a.tags, b.tags);
  const courses = jaccard(a.courses, b.courses);
  const time = a.minutes === null || b.minutes === null ? 0 : 1 - coerceIn(Math.abs(a.minutes - b.minutes) / 60, 0, 1);
  return 0.55 * ing + 0.2 * tags + 0.15 * courses + 0.1 * time;
}

export interface RankArgs {
  readonly mine: readonly Recipe[];
  /** recipe id -> epoch ms. */
  readonly lastCooked: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  readonly now: number;
  readonly group?: readonly GroupCandidate[];
  readonly starters?: readonly Recipe[];
  readonly myUid?: string | null;
  readonly notInterested?: ReadonlySet<string>;
  /** The recipe page's recipe: never suggested, and counts as liked, so the page suggests things like it. */
  readonly seed?: Recipe | null;
  readonly limit?: number;
}

const voteOf = (votes: Readonly<Record<string, number>>, uid: string): number =>
  Object.prototype.hasOwnProperty.call(votes, uid) ? votes[uid]! : 0;

export const Suggestions = {
  COOKED_LATELY_MS,
  MINIMUM,
  ingredientWords,

  /** 0..1: ingredients count most, then tags (cuisine is a tag), courses, and how long it takes. */
  similarity: (a: Recipe, b: Recipe): number => similar(features(a), features(b)),

  /** How much a liked recipe counts: 5 stars > 4 stars > cooked often. */
  likeWeight(r: Recipe): number {
    const stars = r.rating;
    if (stars !== null && stars >= 5) return 1;
    if (stars !== null && stars >= 4) return 0.85;
    return r.cookedCount >= 3 ? 0.7 : 0;
  },

  liked: (r: Recipe): boolean => Suggestions.likeWeight(r) > 0 && (r.rating === null || r.rating >= 4),

  /** The suggestions, best first, at most limit (8). */
  rank(args: RankArgs): readonly Suggestion[] {
    const { mine, now } = args;
    const group = args.group ?? [];
    const starters = args.starters ?? [];
    const myUid = args.myUid ?? null;
    const notInterested = args.notInterested ?? new Set<string>();
    const seed = args.seed ?? null;
    const limit = args.limit ?? 8;
    const lastCooked = (id: string): number | undefined =>
      args.lastCooked instanceof Map ? args.lastCooked.get(id) : (args.lastCooked as Record<string, number>)[id];

    const likedMine = mine.filter(Suggestions.liked);
    const likes = seed !== null && !likedMine.some((r) => r.id === seed.id) ? [...likedMine, seed] : likedMine;
    if (likes.length === 0) return [];
    const myIds = new Set(mine.map((r) => r.id));
    const myTitles = new Set(mine.map(titleKey));
    const likedKeys = new Set([...likes.map((r) => r.id), ...likes.map(titleKey)]);

    // People in my groups whose votes agree with mine: they rated 4+ something I like.
    const kindred = new Set<string>();
    for (const g of group) {
      if (!likedKeys.has(g.recipe.id) && !likedKeys.has(titleKey(g.recipe))) continue;
      for (const [uid, stars] of Object.entries(g.votes)) if (uid !== myUid && stars >= 4) kindred.add(uid);
    }

    // 1.0.12: each recipe's words are worked out ONCE per pass (by identity).
    const cache = new Map<Recipe, Features>();
    const f = (r: Recipe): Features => {
      let x = cache.get(r);
      if (x === undefined) cache.set(r, (x = features(r)));
      return x;
    };
    const likeFeatures = likes.map((l) => [l, f(l), l === seed ? 1 : Suggestions.likeWeight(l)] as const);

    const best = (c: Recipe): [number, string] | null => {
      let top = 0;
      let why: string | null = null;
      const fc = f(c);
      for (const [l, fl, weight] of likeFeatures) {
        if (l.id === c.id || weight === 0) continue;
        const s = similar(fc, fl) * weight;
        if (s > top) {
          top = s;
          why = l === seed ? `Similar to ${l.title}` : `Because you liked ${l.title}`;
        }
      }
      return why === null ? null : [top, why];
    };

    const out = new Map<string, Suggestion>();
    const offer = (s: Suggestion): void => {
      if (notInterested.has(suggestionKey(s)) || s.score < MINIMUM) return;
      const k = titleKey(s.recipe);
      const there = out.get(k);
      if (there === undefined || there.score < s.score) out.set(k, s);
    };

    for (const c of mine) {
      // On the recipe page your own favorites may come up too; on the box they are not "also".
      if (c.id === seed?.id || (seed === null && Suggestions.liked(c)) || (c.rating !== null && c.rating <= 2)) continue;
      const at = lastCooked(c.id);
      if (at !== undefined && now - at < COOKED_LATELY_MS) continue;
      const b = best(c);
      if (b !== null) offer({ recipe: c, source: 'mine', score: b[0], reason: b[1], groupId: null });
    }
    for (const g of group) {
      const c = g.recipe;
      if (myIds.has(c.id) || myTitles.has(titleKey(c)) || c.id === seed?.id) continue;
      const b = best(c);
      let agree = 0;
      for (const uid of kindred) if (voteOf(g.votes, uid) >= 4) agree++;
      const boost = kindred.size === 0 ? 0 : (0.3 * agree) / kindred.size;
      const score = (b?.[0] ?? 0) + boost;
      const reason = b !== null && b[0] >= boost ? b[1] : `Liked in ${g.groupName} by people who like what you like`;
      offer({ recipe: c, source: 'group', score, reason, groupId: g.groupId });
    }
    for (const c of starters) {
      if (myIds.has(c.id) || myTitles.has(titleKey(c)) || c.id === seed?.id) continue;
      const b = best(c);
      if (b !== null) offer({ recipe: c, source: 'starter', score: b[0] * 0.9, reason: b[1], groupId: null });
    }
    const list = [...out.values()].sort((a, b) => {
      if (a.score !== b.score) return b.score < a.score ? -1 : 1;
      const x = a.recipe.title.toLowerCase();
      const y = b.recipe.title.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
    return Object.freeze(list.slice(0, limit));
  },
};
