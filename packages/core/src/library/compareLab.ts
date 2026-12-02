// Comparison lab and "File these for me" (Todd, 2026-12-01, collector build plan
// https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1).
//
// Comparison lab (free): versions of the same dish found on the phone by their titles, shown side by side: the
// ingredients every version shares, the ones only some have, oven temperatures and times read from the steps. The AI
// part, "What makes each one different?" (kind COMPARE, 1 action), is an advanced feature.
//
// File these for me (advanced; kind FILE_COLLECTIONS, 3 actions per 20 recipes, like Organize): suggests a nested
// collection for recipes that aren't in one; the person approves each before anything is filed.
import { ACTION_COST_DEFAULTS } from '../cloud/cloudContracts';
import type { Recipe } from '../model/models';
import { SearchText } from '../search/dietTags';
import { Collections } from './collections';
import { ingredientKey } from './collectionStats';

// ------------------------------------------------------------------------------------------------ versions of a dish

/** Words a title often carries that don't name the dish. */
const FILLER = new Set([
  'the', 'a', 'an', 'my', 'our', 'best', 'easy', 'easiest', 'simple', 'quick', 'classic', 'homemade', 'perfect', 'ultimate', 'favorite',
  'favourite', 'recipe', 'famous', 'grandma', 'grandmas', 'moms', 'mom', 'nanas', 'world', 'worlds', 'really', 'good', 'amazing', 'of', 'and',
  'with', 'style', 'old', 'fashioned', 'fashion', 'traditional', 'authentic', 'copycat', 'i', 'ii', 'iii', 'version', 'new',
]);

/** "The Best Chocolate Chip Cookies II" -> "chip chocolate cookies"; '' when nothing names the dish. */
export function dishKey(title: string): string {
  const words = SearchText.fold(title)
    .split(' ')
    .filter((w) => w !== '' && !FILLER.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return [...new Set(words)].sort().join(' ');
}

export interface DishGroup {
  /** A readable name: the shortest title in the group. */
  readonly name: string;
  readonly recipes: readonly Recipe[];
}

export const CompareLab = {
  /** Groups of two or more recipes that are versions of the same dish (same title words, filler aside), biggest first. */
  groups(recipes: readonly Recipe[]): DishGroup[] {
    const by = new Map<string, Recipe[]>();
    for (const r of recipes) {
      const k = dishKey(r.title);
      if (k === '') continue;
      const list = by.get(k);
      if (list === undefined) by.set(k, [r]);
      else list.push(r);
    }
    return [...by.values()]
      .filter((l) => l.length >= 2)
      .map((l) => ({ name: [...l].sort((a, b) => a.title.length - b.title.length)[0]!.title, recipes: l }))
      .sort((a, b) => b.recipes.length - a.recipes.length || a.name.localeCompare(b.name));
  },

  /** Up to five versions side by side: what every version shares, and for each version what only some have. */
  columns(versions: readonly Recipe[]): { readonly shared: readonly string[]; readonly columns: readonly CompareColumn[] } {
    const list = versions.slice(0, 5);
    const keysOf = list.map((r) => new Set(r.ingredients.map((i) => ingredientKey(i.name)).filter((k): k is string => k !== null)));
    const shared = [...(keysOf[0] ?? new Set<string>())].filter((k) => keysOf.every((s) => s.has(k))).sort();
    const sharedSet = new Set(shared);
    return {
      shared,
      columns: list.map((r) => ({
        recipe: r,
        ingredients: r.ingredients.map((i) => {
          const k = ingredientKey(i.name);
          return { line: i.raw.trim() === '' ? i.name : i.raw, sharedByAll: k === null || sharedSet.has(k) };
        }),
        temperatures: temperaturesIn(r),
        minutes: r.totalMinutes ?? (r.prepMinutes !== null || r.cookMinutes !== null ? (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) : null),
        steps: r.steps.length,
      })),
    };
  },

  /** The COMPARE request: each version labelled "Version 1".. so the answer can name them. */
  payload: (versions: readonly Recipe[]): string =>
    JSON.stringify({
      recipes: versions.slice(0, 5).map((r, i) => ({
        label: `Version ${i + 1}`,
        title: r.title,
        ingredients: r.ingredients.map((x) => x.raw),
        steps: r.steps.map((s) => s.text),
      })),
    }),

  /** The answer, or null when it can't be read (or is the server's stand-in). */
  parse(text: string): CompareAnswer | null {
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      if (o['stub'] === true || typeof o['summary'] !== 'string' || o['summary'].trim() === '') return null;
      const diffs = Array.isArray(o['differences']) ? (o['differences'] as Record<string, unknown>[]) : [];
      return {
        summary: o['summary'],
        differences: diffs
          .filter((d) => d !== null && typeof d === 'object' && typeof d['point'] === 'string' && typeof d['detail'] === 'string')
          .map((d) => ({ point: d['point'] as string, detail: d['detail'] as string }))
          .slice(0, 8),
      };
    } catch {
      return null;
    }
  },
};

export interface CompareColumn {
  readonly recipe: Recipe;
  readonly ingredients: readonly { readonly line: string; readonly sharedByAll: boolean }[];
  /** Oven temperatures the steps mention, as written ("350°F", "180°C"), first seen first. */
  readonly temperatures: readonly string[];
  readonly minutes: number | null;
  readonly steps: number;
}

export interface CompareAnswer {
  readonly summary: string;
  readonly differences: readonly { readonly point: string; readonly detail: string }[];
}

const TEMP = /(\d{2,3})\s*(?:°|º|degrees?)\s*([FC])\b/gi;

function temperaturesIn(r: Recipe): string[] {
  const out: string[] = [];
  for (const s of r.steps) {
    for (const m of s.text.matchAll(TEMP)) {
      const t = `${m[1]}°${m[2]!.toUpperCase()}`;
      if (!out.includes(t)) out.push(t);
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ file these for me

export const FILE_BATCH = 20;
/** At most this many recipes in one run (5 batches, 15 actions), so one tap can't spend a whole pack. */
export const FILE_RUN_MAX = 100;

export interface FileSuggestion {
  readonly id: string;
  readonly path: string;
}

export const FileCollections = {
  /** Recipes not in any collection yet, oldest first. */
  unfiled: (recipes: readonly Recipe[]): Recipe[] =>
    recipes.filter((r) => !r.tags.some((t) => Collections.parts(t) !== null)).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)),

  /** Actions a run of n recipes costs: [perGroup] (the server's price, getQuota `costs.filecollections`; 3) per started 20. */
  cost: (n: number, perGroup: number = ACTION_COST_DEFAULTS.filecollections): number => Math.ceil(Math.min(n, FILE_RUN_MAX) / FILE_BATCH) * perGroup,

  /** One FILE_COLLECTIONS request for up to 20 recipes. */
  payload(batch: readonly Recipe[], existing: readonly string[]): string {
    return JSON.stringify({
      collections: existing.slice(0, 200),
      recipes: batch.slice(0, FILE_BATCH).map((r) => ({
        id: r.id,
        title: r.title,
        ingredients: r.ingredients.slice(0, 15).map((i) => i.name),
        tags: r.tags.filter((t) => Collections.parts(t) === null).slice(0, 8),
        source: r.sourceName ?? '',
      })),
    });
  },

  /** The suggestions for the recipes that were sent; anything else (or the stand-in) is dropped. */
  parse(text: string, sent: readonly Recipe[]): FileSuggestion[] | null {
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      if (o['stub'] === true || !Array.isArray(o['recipes'])) return null;
      const ids = new Set(sent.map((r) => r.id));
      const out: FileSuggestion[] = [];
      for (const it of o['recipes'] as Record<string, unknown>[]) {
        if (it === null || typeof it !== 'object' || typeof it['id'] !== 'string' || !ids.has(it['id']) || typeof it['path'] !== 'string') continue;
        const p = Collections.normalize(it['path']);
        if (p !== null) out.push({ id: it['id'], path: p });
      }
      return out;
    } catch {
      return null;
    }
  },

  /** Every existing collection path, for the request (so the answer reuses them). */
  existing(recipes: readonly Recipe[]): string[] {
    const seen = new Map<string, string>();
    for (const r of recipes) for (const t of r.tags) if (Collections.parts(t) !== null) {
      const p = Collections.normalize(t)!;
      if (!seen.has(p.toLowerCase())) seen.set(p.toLowerCase(), p);
    }
    return [...seen.values()].sort();
  },
};
