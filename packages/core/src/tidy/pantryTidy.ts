// Port of coquina_flutter lib/domain/tidy/pantry_tidy.dart (Kotlin PantryTidy.kt): "Tidy pantry" (on the phone,
// free), which merges pantry rows that are the same thing. keyOf runs NFD on the lower-cased name and then drops every
// `\p{M}` run, so "Jalapeño" and "jalapeno" meet. JS's Unicode tables are newer than JDK 21's (15.0): a mark, letter or
// digit assigned later could count differently.
import { GroceryMerger } from '../grocery/merger';
import { kotlinDoubleCompare } from '../kotlin/numbers';
import { kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import { pantryItemToString, withCount, type PantryCategory, type PantryItem } from '../model/models';
import { amountsOf, withContainers } from '../pantry/containers';
import { reconciled } from '../pantry/draw';
import { STARTER_ID_PREFIX } from '../pantry/logic';
import { compareStrings, sortedNatural } from './duplicates';

/** Pantry rows that are the same thing: items as they are now; merged is what stays (one of their ids). */
export interface PantryMerge {
  readonly items: readonly PantryItem[];
  readonly merged: PantryItem;
}

export const pantryMergeRemoved = (m: PantryMerge): PantryItem[] => m.items.filter((it) => it.id !== m.merged.id);
export const pantryMergeKey = (m: PantryMerge): string => sortedNatural(m.items.map((it) => it.id)).join('|');
export const pantryMergeToString = (m: PantryMerge): string =>
  `PantryMerge(items=[${m.items.map(pantryItemToString).join(', ')}], merged=${pantryItemToString(m.merged)})`;

const MARKS = /\p{M}+/gu;
const NOT_WORD = /[^\p{L}\p{N}]+/u;

/** Fresh, frozen and shelf versions of one word ("Ginger") are different things. OTHER says nothing. */
const place = (c: PantryCategory): number | null =>
  c === 'PRODUCE' ? 1 : c === 'FRIDGE' ? 2 : c === 'FREEZER' ? 3 : c === 'OTHER' ? null : 0;

function merge(group: readonly PantryItem[]): PantryItem {
  const fullest = group
    .map(reconciled)
    .sort((a, b) => kotlinDoubleCompare(b.fraction, a.fraction) || a.usesSinceRestock - b.usesSinceRestock)[0]!;
  // The starter's fixed id wins, so two phones end up on the same synced row.
  const keep = group.find((it) => it.id.startsWith(STARTER_ID_PREFIX)) ?? fullest;
  const withKeep = [keep, ...group];
  // The kept row's note first, then the other rows' parts it doesn't have yet, joined with " · " (as older scans joined
  // the package size and the brand, "8 oz pack · Lawry's"), so the same words aren't there twice (2026-12-01). Since the
  // brand and quantity fields a note is the person's own words; brand and size are merged below.
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const it of withKeep) {
    const n = it.note === null ? '' : kotlinTrim(it.note);
    if (n === '' || seen.has(kotlinLowercase(n))) continue;
    const parts = n.split('·').map((x) => kotlinTrim(x)).filter((x) => x !== '');
    const fresh = notes.length === 0 ? [n] : parts.filter((x) => !seen.has(kotlinLowercase(x)));
    seen.add(kotlinLowercase(n));
    for (const x of parts) seen.add(kotlinLowercase(x));
    notes.push(...fresh);
  }
  const base = {
    ...keep,
    category: withKeep.map((it) => it.category).find((c) => c !== 'OTHER') ?? keep.category,
    note: notes.length === 0 ? null : notes.join(' · '),
    usesSinceRestock: fullest.usesSinceRestock,
    // The brand field (2026-12-01): the kept row's, or when it has none the first other row's, so a lone brand is never
    // dropped. Other brands are not kept; the preview names them (pantryMergeSummary).
    brand: withKeep.map((it) => it.brand).find((b) => b !== null) ?? null,
    // The package size (2026-12-01), the same way.
    quantity: withKeep.map((it) => it.quantity).find((q) => q !== null) ?? null,
  };
  // Counted (2026-11-30): two rows of beans, 2 cans and 1, are 3 cans; a bars row with some left counts as one.
  if (group.some((it) => it.count !== null)) {
    const total = group.map(reconciled).reduce((n, it) => n + (it.count ?? (it.level === 'OUT' ? 0 : 1)), 0);
    return withCount(base, total);
  }
  // Todd (2026-12-01): "on the tidy pantry, do not merge duplicate items, because we added something to measure them".
  // Rows on bars become one item with a container per row, each keeping its own amount (and every container a row
  // already had); a row that is out adds none. Deviation from Kotlin/Flutter, which kept only the fullest row's level.
  return withContainers(base, group.map(reconciled).flatMap(amountsOf));
}

/** The distinct brands of a merge's rows, as first written (case ignored), the kept one first. */
export function pantryMergeBrands(m: PantryMerge): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const b of [m.merged.brand, ...m.items.map((it) => it.brand)]) {
    if (b === null || b.trim() === '' || seen.has(kotlinLowercase(b.trim()))) continue;
    seen.add(kotlinLowercase(b.trim()));
    out.push(b.trim());
  }
  return out;
}

/** The Tidy preview's line for a merge: "Black pepper ×2 → one item with 2 containers", and when the rows had different
 * brands, which ones (only the first is kept): "Seasoned salt ×2 → one item with 2 containers · brands: Lawry's, Great Value". */
export function pantryMergeSummary(m: PantryMerge): string {
  const brands = pantryMergeBrands(m);
  const tail = brands.length >= 2 ? ` · brands: ${brands.join(', ')}` : '';
  const head = `${m.merged.name} ×${m.items.length} → one item`;
  if (m.merged.count !== null) return `${head}, ×${m.merged.count} (cans / boxes)${tail}`;
  const n = amountsOf(m.merged).length;
  if (n >= 2) return `${head} with ${n} containers${tail}`;
  return (n === 1 ? `${head} with 1 container` : `${head} (out)`) + tail;
}

/** "Tidy pantry": only plurals, capitals, accents, punctuation and word order are ignored ("Paprika (smoked)" =
 * "smoked paprika"). Every word counts, so smoked and sweet paprika never merge. */
export const PantryTidy = {
  /** Kotlin `internal`. */
  keyOf(name: string): string {
    const words = kotlinLowercase(name)
      .normalize('NFD')
      .replace(MARKS, '')
      .replaceAll("'", '')
      .replaceAll('’', '')
      .split(NOT_WORD)
      .filter((it) => it !== '')
      .map(GroceryMerger.singular);
    return sortedNatural(words).join(' ');
  },

  merges(items: readonly PantryItem[]): PantryMerge[] {
    const byKey = new Map<string, PantryItem[]>();
    for (const it of items) {
      const k = PantryTidy.keyOf(it.name);
      const list = byKey.get(k);
      if (list === undefined) byKey.set(k, [it]);
      else list.push(it);
    }
    const sets: PantryItem[][] = [];
    for (const [key, same] of byKey) {
      if (key === '') continue;
      const places = [...new Set(same.flatMap((it) => {
        const p = place(it.category);
        return p === null ? [] : [p];
      }))];
      if (places.length <= 1) sets.push(same);
      // An OTHER row could be either: left alone.
      else for (const p of places) sets.push(same.filter((it) => place(it.category) === p));
    }
    const out = sets.filter((g) => g.length > 1).map((g) => ({ items: g, merged: merge(g) }));
    return out
      .map((m) => [kotlinLowercase(m.merged.name), m] as const)
      .sort((a, b) => compareStrings(a[0], b[0]))
      .map(([, m]) => m);
  },
};
