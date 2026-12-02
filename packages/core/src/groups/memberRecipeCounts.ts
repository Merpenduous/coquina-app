// How many recipes each member added to a group (Todd, 2026-12-01: "on the group tab where it lists members, show the
// number of recipes they added to the group"). Pure counting; the screens pass in who added each recipe that is
// listed in the group right now.
//
// What is counted, per kind of group:
//   Family / Friend Group: the entries of the box index (families/{fid}/familyBoxIndex), by `by` (who added it). The
//     index holds only recipes that are in the box, so deleted ones are gone and ones still waiting for the family
//     owner's approval are not in it (they sit in a separate pending list).
//   Cooking Class: the recipes shared into the group (groups/{gid}/recipes), by `ownerUid` (who shared it). An unshared
//     recipe is deleted, so it is not listed.
// A recipe with no adder (an older index entry) counts for nobody.

/** Recipes per uid; a member who added none is absent. */
export function countByAdder(adders: readonly (string | null | undefined)[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const a of adders) if (typeof a === 'string' && a !== '') counts.set(a, (counts.get(a) ?? 0) + 1);
  return counts;
}

/** The muted line beside a member's name: "12 recipes", "1 recipe", "No recipes yet". */
export function memberRecipeCountText(count: number): string {
  return count <= 0 ? 'No recipes yet' : count === 1 ? '1 recipe' : `${count} recipes`;
}

/** The text for one member, or null where counts are not known (pass `counts` null: nothing is shown rather than a guess). */
export function memberRecipeCountFor(counts: ReadonlyMap<string, number> | null, uid: string): string | null {
  return counts === null ? null : memberRecipeCountText(counts.get(uid) ?? 0);
}
