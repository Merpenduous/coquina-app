// Todd's ask (2026-12-07): "recently searched" under the Recipes search box. Focus the empty box and the last few
// searches show, newest first; tap one to run it again. Kept on this phone only (a setting, never synced: syncing it
// would cost server reads and writes, and anything that costs is a paid feature). The website keeps its own copy of
// these rules in the browser (web/src/recent_searches.js).

/** How many searches are kept. */
export const RECENT_SEARCHES_MAX = 8;
/** Shorter than this is a half-typed word, not a search worth offering again. */
export const RECENT_SEARCH_MIN_LENGTH = 2;

export const RecentSearches = {
  /** The list with [text] added on top: trimmed, inner spaces folded, an earlier copy (any case) taken out, cut to the max. */
  add(list: readonly string[], text: string): string[] {
    const term = text.trim().replace(/\s+/g, ' ');
    if (term.length < RECENT_SEARCH_MIN_LENGTH) return [...list];
    const key = term.toLowerCase();
    return [term, ...list.filter((s) => s.toLowerCase() !== key)].slice(0, RECENT_SEARCHES_MAX);
  },
  /** One search taken out (any case). */
  remove(list: readonly string[], text: string): string[] {
    const key = text.trim().toLowerCase();
    return list.filter((s) => s.toLowerCase() !== key);
  },
  /** Stored as a JSON array of strings; anything else reads as empty. */
  decode(saved: string | null): string[] {
    if (saved === null || saved === '') return [];
    try {
      const v: unknown = JSON.parse(saved);
      return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '').slice(0, RECENT_SEARCHES_MAX) : [];
    } catch {
      return [];
    }
  },
  encode(list: readonly string[]): string {
    return JSON.stringify(list.slice(0, RECENT_SEARCHES_MAX));
  },
};
