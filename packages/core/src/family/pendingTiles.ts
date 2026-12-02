// Waiting recipes as tiles in the family box (Todd, 2026-12-02: "ideally it should come up in the top left of the
// family box (in my view) and be lighter colored, I click into it and hit accept or reject"). Each recipe a member
// sent that waits for the owner's approval (and each change a member made to a family recipe) is a faded tile at the
// very start of the grid, whatever the sort; opened, it shows the recipe with Accept and Reject. The owner sees every
// one; a member sees their own, labelled "Waiting for approval", with nothing to decide. The "N waiting for your
// approval" line and the + menu's bulk list stay as they were (Todd: "keep your method"); the tiles are one more way.
//
// Filters: the tiles stay on top while filters are on (Course, Ease, Favorites, Have everything and the rest read
// fields a waiting recipe's tile doesn't carry, so they would hide every one, and the owner should always see what
// waits). Typed search text is the exception: it narrows them by title like any recipe, so a search for "soup"
// doesn't show an unrelated waiting "Pie".
import type { Recipe } from '../model/models';
import { copyRecipe, recipe as makeRecipe } from '../model/models';
import { SearchText } from '../search/dietTags';
import { FamilyBoxLists, type FamilyBoxItem, type PendingFamilyRecipe } from './familyBox';

/** A waiting tile's id in the grid: apart from every family recipe id (a change waits under its recipe's own id). */
export const PENDING_TILE_PREFIX = 'pending:';

export interface PendingTile {
  /** PENDING_TILE_PREFIX + the waiting id. */
  readonly key: string;
  readonly pending: PendingFamilyRecipe;
  /** What the tile draws (id = key): the waiting title, minutes and servings; a change keeps its recipe's photo. */
  readonly recipe: Recipe;
  /** The badge on the tile. */
  readonly badge: string;
  /** The line under the title (who sent it). */
  readonly byline: string;
  /** A change: the recipe as the family box has it now (null for a new recipe, or one gone from the box). */
  readonly current: FamilyBoxItem | null;
}

const pos = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : null);

export const PendingTiles = {
  keyOf: (id: string): string => `${PENDING_TILE_PREFIX}${id}`,
  /** The waiting id in a tile key, or null for any other id. */
  idOf: (key: string): string | null => (key.startsWith(PENDING_TILE_PREFIX) ? key.slice(PENDING_TILE_PREFIX.length) : null),

  /** "Waiting" / "Changes waiting" for the owner; "Waiting for approval" on a member's own. */
  badge(p: PendingFamilyRecipe, owner: boolean): string {
    if (!owner) return 'Waiting for approval';
    return p.edit === true ? 'Changes waiting' : 'Waiting';
  },

  byline(p: PendingFamilyRecipe, owner: boolean): string {
    if (!owner) return p.edit === true ? 'Your change' : 'Added by you';
    return p.edit === true ? `Changed by ${p.submittedByName}` : `From ${p.submittedByName}`;
  },

  /** Every waiting recipe as a tile, in the order the server lists them (oldest sent first). [items] is the box now,
   * so a change shows its recipe's photo and opens beside the current version. */
  tiles(pending: readonly PendingFamilyRecipe[], items: readonly FamilyBoxItem[], owner: boolean): PendingTile[] {
    const byKey = new Map(items.map((x) => [x.key, x]));
    const seen = new Set<string>();
    const out: PendingTile[] = [];
    for (const p of pending) {
      if (seen.has(p.id) || p.title.trim() === '') continue;
      seen.add(p.id);
      const key = PendingTiles.keyOf(p.id);
      const current = p.edit === true ? (byKey.get(p.id) ?? null) : null;
      const base = current !== null ? FamilyBoxLists.tileRecipe(current) : null;
      const recipe =
        base !== null
          ? copyRecipe(base, { id: key, title: p.title, totalMinutes: pos(p.m) ?? base.totalMinutes, servings: pos(p.s) ?? base.servings })
          : makeRecipe(key, p.title, { totalMinutes: pos(p.m), servings: pos(p.s) });
      out.push({ key, pending: p, recipe, badge: PendingTiles.badge(p, owner), byline: PendingTiles.byline(p, owner), current });
    }
    return out;
  },

  /** The tiles a search leaves: all of them with no search text, else those whose title has every word typed. */
  matching(tiles: readonly PendingTile[], searchText: string): PendingTile[] {
    const words = SearchText.words(searchText);
    if (words.length === 0) return [...tiles];
    return tiles.filter((x) => {
      const title = ` ${SearchText.fold(x.pending.title)} `;
      return words.every((w) => title.includes(w));
    });
  },

  /** The grid: the waiting tiles first (top left), then the box as sorted and filtered. */
  arrange(tiles: readonly PendingTile[], shown: readonly Recipe[], searchText: string): Recipe[] {
    return [...PendingTiles.matching(tiles, searchText).map((x) => x.recipe), ...shown];
  },

  /** What a waiting change does to the recipe, in a few short lines (empty when nothing visible changed). */
  changes(current: Recipe, proposed: Recipe): string[] {
    const out: string[] = [];
    if (current.title.trim() !== proposed.title.trim()) out.push(`Title: “${current.title.trim()}” → “${proposed.title.trim()}”`);
    if (current.description.trim() !== proposed.description.trim()) out.push('Description changed');
    const ing = (r: Recipe): string[] => r.ingredients.map((i) => SearchText.fold(i.raw)).filter((x) => x !== '');
    const before = ing(current);
    const after = ing(proposed);
    const added = after.filter((x) => !before.includes(x)).length;
    const removed = before.filter((x) => !after.includes(x)).length;
    if (added > 0 || removed > 0) {
      const bits: string[] = [];
      if (added > 0) bits.push(`${added} added`);
      if (removed > 0) bits.push(`${removed} removed`);
      out.push(`Ingredients: ${bits.join(', ')}`);
    } else if (before.join('\n') !== after.join('\n')) out.push('Ingredients reordered');
    const steps = (r: Recipe): string => r.steps.map((x) => x.text.trim()).join('\n');
    if (steps(current) !== steps(proposed)) {
      const a = current.steps.length;
      const b = proposed.steps.length;
      out.push(a === b ? 'Steps reworded' : `Steps: ${a} → ${b}`);
    }
    const num = (label: string, a: number | null, b: number | null, unit = ''): void => {
      if ((a ?? null) !== (b ?? null)) out.push(`${label}: ${a === null ? 'none' : `${a}${unit}`} → ${b === null ? 'none' : `${b}${unit}`}`);
    };
    num('Servings', current.servings, proposed.servings);
    num('Prep', current.prepMinutes, proposed.prepMinutes, ' min');
    num('Cook', current.cookMinutes, proposed.cookMinutes, ' min');
    num('Total time', current.totalMinutes, proposed.totalMinutes, ' min');
    const tags = (r: Recipe): string => [...r.tags].map((x) => x.trim().toLowerCase()).sort().join('|');
    if (tags(current) !== tags(proposed)) out.push('Tags changed');
    return out;
  },
};
