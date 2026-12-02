// Todd (2026-12-02): "meal plan after a move - plan entries moved to family box should point at family box". A recipe
// moved from the person's own box into the family box or a Friend Group box leaves their box; the plan entries that
// used it now name its id in the box, so the plan opens the box's recipe as it stands (later edits show up) instead of
// a recipe that is gone. Like the cook log (FamilyBox moveCooks), this happens where the move lands on this phone:
// straight away, or, for a family member's move that waits for the owner, when the phone sees it approved
// (FamilyBox.refreshPending). The website does the same (coquina web/src/plan_follow.js).
//
// Which plans:
//   - the person's own plan, wherever it is: in the tables, or in the stash while the tables hold the family's;
//   - the family's shared plan, only for a move into THAT family's box. Its other entries on the recipe (another
//     member's plan of the mover's recipe) follow too, and the moved recipe goes up as the family's snapshot under its
//     box id, so older apps and the website, which open plan entries through the snapshots, still open it. A move into
//     a Friend Group box leaves the family's plan alone: the rest of the family can't open that box, and the snapshot
//     under the old id still serves them.
// Copy all on leaving a box (FamilyBox.copyAll): the person can no longer open that box, so their own plan's entries
// on its recipes name the copies in My box instead. The family's plan is left to the family.
// A recipe later removed from the box: its entries keep their title, as any entry whose recipe is gone always has.
import type { StateFlow } from '../kotlin/stateFlow';
import type { Recipe } from '../model/models';

export interface PlanFollowDeps {
  readonly plan: { repointRecipe(from: string, to: string): readonly unknown[] };
  /** FamilyRoute: which family's plan the tables hold (null = the person's own), and the person's own in the stash. */
  readonly route: { readonly active: StateFlow<string | null>; repointOwnPlan(uid: string, from: string, to: string, now: number): number };
  readonly uid: () => string | null;
  readonly now: () => number;
  readonly recipes: { get(id: string): Recipe | null };
  /** Puts [recipe] up as family [familyId]'s plan snapshot under [id] (FamilyService.shareSnapshotAs). */
  readonly shareSnapshot?: (familyId: string, recipe: Recipe, id: string) => void;
}

/** How many entries followed: in the person's own plan, and in the family's shared plan. */
export interface Followed {
  readonly own: number;
  readonly shared: number;
}

export class PlanFollow {
  constructor(private readonly d: PlanFollowDeps) {}

  /** Recipe [ownId] of the person's box is now [boxId] in box [boxFamilyId] (the family's, or a Friend Group's).
   * Call before the person's copy is deleted (its snapshot goes up from it). */
  moved(ownId: string, boxId: string, boxFamilyId: string): Followed {
    if (ownId === boxId) return { own: 0, shared: 0 };
    const active = this.d.route.active.value;
    if (active === null) return { own: this.d.plan.repointRecipe(ownId, boxId).length, shared: 0 };
    const own = this.ownStashed(ownId, boxId);
    if (active !== boxFamilyId) return { own, shared: 0 };
    const recipe = this.d.recipes.get(ownId);
    const shared = this.d.plan.repointRecipe(ownId, boxId).length;
    if (shared > 0 && recipe !== null) this.d.shareSnapshot?.(active, recipe, boxId);
    return { own, shared };
  }

  /** Leaving a box: its recipe [boxId] was copied into My box as [copyId] (Copy all). The person's own plan only. */
  copiedBack(boxId: string, copyId: string): Followed {
    if (boxId === copyId) return { own: 0, shared: 0 };
    const active = this.d.route.active.value;
    if (active === null) return { own: this.d.plan.repointRecipe(boxId, copyId).length, shared: 0 };
    return { own: this.ownStashed(boxId, copyId), shared: 0 };
  }

  private ownStashed(from: string, to: string): number {
    const uid = this.d.uid();
    return uid === null ? 0 : this.d.route.repointOwnPlan(uid, from, to, this.d.now());
  }
}

/** Pure: the box (the family's, then each Friend Group's, in the order given) whose recipe a plan entry's [recipeId]
 * names, with that recipe's item, or null. The plan opens a box's recipe there, as it stands. */
export function planBoxItemFor<B, I extends { readonly key: string }>(
  recipeId: string,
  boxes: readonly { readonly box: B; readonly items: readonly I[] }[],
): { box: B; item: I } | null {
  for (const b of boxes) {
    const item = b.items.find((it) => it.key === recipeId);
    if (item !== undefined) return { box: b.box, item };
  }
  return null;
}
