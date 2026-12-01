// Nested collections (Todd, 2026-12-01: "Allow collectors to build collections within collections. Italian -> Pasta ->
// Fresh pasta -> Ravioli ... By cookbook, chef, website, or author"; build plan
// https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). Free.
//
// A collection is a tag written as a path: "Italian/Pasta/Fresh pasta". Tags already sync, search, filter, travel in
// the backup and show on the website, so collections need no new field, no rules change and nothing an older app
// can't read (it simply shows the path as a tag). A recipe can sit in several collections; a recipe in
// "Italian/Pasta" counts in "Italian" too. Smart collections (by website and by source) are worked out, not stored.
import type { Recipe } from '../model/models';

export const COLLECTION_SEP = '/';

export interface CollectionNode {
  readonly name: string;
  /** The full path ("Italian/Pasta"); '' for the top. */
  readonly path: string;
  /** Recipes in this collection or any inside it. */
  readonly count: number;
  readonly children: readonly CollectionNode[];
}

export interface SmartGroup {
  readonly name: string;
  readonly recipes: readonly Recipe[];
}

const fold = (s: string): string => s.trim().toLowerCase();

export const Collections = {
  /** "Italian / Pasta/" -> ["Italian", "Pasta"]; a tag without a slash is not a collection (null). */
  parts(tag: string): string[] | null {
    if (!tag.includes(COLLECTION_SEP)) return null;
    const ps = tag.split(COLLECTION_SEP).map((p) => p.trim()).filter((p) => p !== '');
    return ps.length === 0 ? null : ps;
  },
  /** The tidy stored form of a path typed by a person ("italian / pasta " -> "italian/pasta"), or null. */
  normalize(path: string): string | null {
    const ps = path.split(COLLECTION_SEP).map((p) => p.trim()).filter((p) => p !== '');
    return ps.length === 0 ? null : ps.join(COLLECTION_SEP);
  },
  /** "Italian/Pasta" -> "Italian › Pasta". */
  label: (path: string): string => path.split(COLLECTION_SEP).join(' › '),
  isIn(tag: string, path: string): boolean {
    const t = fold(Collections.normalize(tag) ?? '');
    const p = fold(Collections.normalize(path) ?? '');
    if (t === '' || p === '') return false;
    return t === p || t.startsWith(`${p}${COLLECTION_SEP}`);
  },

  /** The tree of every collection in the box. Names keep the first spelling seen; matching ignores case. */
  tree(recipes: readonly Recipe[]): CollectionNode {
    interface Mutable { name: string; path: string; ids: Set<string>; kids: Map<string, Mutable> }
    const root: Mutable = { name: '', path: '', ids: new Set(), kids: new Map() };
    for (const r of recipes) {
      for (const tag of r.tags) {
        const ps = Collections.parts(tag);
        if (ps === null) continue;
        let node = root;
        node.ids.add(r.id);
        for (const p of ps) {
          const k = fold(p);
          let next = node.kids.get(k);
          if (next === undefined) {
            next = { name: p, path: node.path === '' ? p : `${node.path}${COLLECTION_SEP}${p}`, ids: new Set(), kids: new Map() };
            node.kids.set(k, next);
          }
          next.ids.add(r.id);
          node = next;
        }
      }
    }
    const freeze = (m: Mutable): CollectionNode => ({
      name: m.name,
      path: m.path,
      count: m.ids.size,
      children: [...m.kids.values()].map(freeze).sort((a, b) => a.name.localeCompare(b.name)),
    });
    return freeze(root);
  },

  /** The node at path, or null. */
  find(tree: CollectionNode, path: string): CollectionNode | null {
    if (path === '') return tree;
    let node: CollectionNode | undefined = tree;
    for (const p of path.split(COLLECTION_SEP)) {
      node = node?.children.find((c) => fold(c.name) === fold(p));
      if (node === undefined) return null;
    }
    return node;
  },

  /** Recipes in the collection or any inside it, by title. */
  recipesIn(recipes: readonly Recipe[], path: string): Recipe[] {
    return recipes.filter((r) => r.tags.some((t) => Collections.parts(t) !== null && Collections.isIn(t, path))).sort((a, b) => a.title.localeCompare(b.title));
  },

  /** The tags after putting a recipe into path (no repeat, ignoring case). */
  withPath(tags: readonly string[], path: string): string[] {
    const p = Collections.normalize(path);
    if (p === null || tags.some((t) => fold(t) === fold(p))) return [...tags];
    return [...tags, p];
  },
  /** The tags after taking a recipe out of path and everything inside it. */
  withoutPath: (tags: readonly string[], path: string): string[] => tags.filter((t) => Collections.parts(t) === null || !Collections.isIn(t, path)),

  /** Renaming or moving a collection (and everything inside it): each changed recipe's new tags. */
  renamed(recipes: readonly Recipe[], from: string, to: string): { readonly id: string; readonly tags: string[] }[] {
    const target = Collections.normalize(to);
    if (target === null) return [];
    const out: { id: string; tags: string[] }[] = [];
    for (const r of recipes) {
      let changed = false;
      const next: string[] = [];
      for (const t of r.tags) {
        if (Collections.parts(t) !== null && Collections.isIn(t, from)) {
          const rest = Collections.normalize(t)!.slice(Collections.normalize(from)!.length);
          const moved = `${target}${rest}`;
          if (!next.some((x) => fold(x) === fold(moved))) next.push(moved);
          changed = true;
        } else if (!next.some((x) => fold(x) === fold(t))) next.push(t);
      }
      if (changed) out.push({ id: r.id, tags: next });
    }
    return out;
  },

  /** Smart collections: by website (the link's host) and by source name, groups of two or more, biggest first. */
  smart(recipes: readonly Recipe[]): { readonly websites: readonly SmartGroup[]; readonly sources: readonly SmartGroup[] } {
    const sites = new Map<string, Recipe[]>();
    const sources = new Map<string, { name: string; list: Recipe[] }>();
    for (const r of recipes) {
      const host = hostOf(r.sourceUrl);
      if (host !== null) sites.set(host, [...(sites.get(host) ?? []), r]);
      const s = (r.sourceName ?? '').trim();
      if (s !== '' && hostOf(s) === null) {
        const k = fold(s);
        const e = sources.get(k) ?? { name: s, list: [] };
        e.list.push(r);
        sources.set(k, e);
      }
    }
    const order = (a: SmartGroup, b: SmartGroup): number => b.recipes.length - a.recipes.length || a.name.localeCompare(b.name);
    return {
      websites: [...sites].filter(([, l]) => l.length >= 2).map(([name, l]) => ({ name, recipes: l })).sort(order),
      sources: [...sources.values()].filter((e) => e.list.length >= 2).map((e) => ({ name: e.name, recipes: e.list })).sort(order),
    };
  },
};

/** "https://www.seriouseats.com/x" -> "seriouseats.com"; null for anything that isn't a web link. */
export function hostOf(url: string | null): string | null {
  if (url === null) return null;
  const m = /^https?:\/\/([^/?#:]+)/i.exec(url.trim());
  if (m === null) return null;
  const h = m[1]!.toLowerCase().replace(/^www\./, '');
  return h.includes('.') ? h : null;
}
