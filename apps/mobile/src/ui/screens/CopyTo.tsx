// Todd (2026-12-01): "Pull into my box" became "Copy to…", which asks where: My box, the family box and each of your
// groups, leaving out the box you're looking at. It is always a copy, never a move. A box that already has the recipe
// (the family box's own rule: same title and source address, else same title and ingredient names) is skipped, and
// says so. The family box goes through the same addToFamilyBox call as Add, so the owner still approves what a member
// sends. A group gets a copy shared by you, with only a web photo (as when you share your own recipe).
import { FamilyBoxLists, MutableStateFlow, newId, type AddOutcome, type DataContainer, type FamilyBox, type Group, type GroupsRepository, type Recipe } from '@coquina/core';
import { useStateFlow } from '../hooks';
import type { PickOption } from '../faces';

/** The + menu's Copy to: where it can go (never empty when shown) and what to do with a pick (what to tell the person). */
export interface CopyTo {
  readonly options: readonly PickOption<string>[];
  readonly run: (key: string) => Promise<string>;
}

/** The box being looked at: left out of the list. */
export type CopyHere = 'mine' | 'family' | { readonly group: string };

const MINE = 'mine';
const FAMILY = 'family';
const GROUP = 'group:';

export function copyOptions(here: CopyHere, familyActive: boolean, groups: readonly Group[]): PickOption<string>[] {
  const out: PickOption<string>[] = [];
  if (here !== 'mine') out.push({ value: MINE, label: 'My box' });
  if (familyActive && here !== 'family') out.push({ value: FAMILY, label: 'Family box' });
  for (const g of groups) if (typeof here === 'string' || here.group !== g.id) out.push({ value: GROUP + g.id, label: g.name });
  return out;
}

const NO_GROUPS = new MutableStateFlow<readonly Group[]>([]);
const NOT_ACTIVE = new MutableStateFlow(false);

/** The destinations, live (groups joined or left, family joined or left). */
export function useCopyOptions(here: CopyHere, familyBox: FamilyBox | null, groups: GroupsRepository | null): PickOption<string>[] {
  const list = useStateFlow(groups?.groups ?? NO_GROUPS);
  const active = useStateFlow(familyBox?.active ?? NOT_ACTIVE);
  return copyOptions(here, active, list);
}

export function familyOutcomeText(o: AddOutcome): string {
  switch (o) {
    case 'added':
      return 'Copied to the family box.';
    case 'updated':
      return "Updated the family's copy.";
    case 'pending':
      return "Sent to the family's owner for approval.";
    case 'duplicate':
      return 'The family box already has this recipe, so it was skipped.';
    default:
      return "That didn't work. Try again.";
  }
}

const errText = (e: unknown): string => (e instanceof Error && e.message !== '' ? e.message : "That didn't work. Try again.");

/**
 * Copies [recipe] to the picked box. [own] = it is one of the person's own recipes (a group share keeps its id, so
 * editing it shares it again, as Share with a group always did; the family box gets it through Add). [toMine] makes
 * the My box copy (a family recipe brings its photo); [onOpenOwn] opens that copy.
 */
export async function copyRecipeTo(
  key: string,
  o: {
    data: DataContainer;
    familyBox: FamilyBox | null;
    groups: GroupsRepository | null;
    recipe: Recipe;
    own: boolean;
    toMine?: () => Promise<Recipe>;
    onOpenOwn?: (id: string) => void;
  },
): Promise<string> {
  const fp = FamilyBoxLists.fingerprint(o.recipe);
  try {
    if (key === MINE) {
      if (o.data.recipes.all().some((r) => FamilyBoxLists.fingerprint(r) === fp)) return 'My box already has this recipe, so it was skipped.';
      if (o.toMine === undefined) return "That didn't work. Try again.";
      const saved = await o.toMine();
      o.onOpenOwn?.(saved.id);
      return 'Copied to My box.';
    }
    if (key === FAMILY) {
      if (o.familyBox === null) return "You're not in a family.";
      if (o.own) {
        const s = await o.familyBox.add([o.recipe.id]);
        return familyOutcomeText(s.added > 0 ? 'added' : s.updated > 0 ? 'updated' : s.pending > 0 ? 'pending' : s.duplicates.length > 0 ? 'duplicate' : 'invalid');
      }
      return familyOutcomeText(await o.familyBox.addCopy(o.recipe));
    }
    if (key.startsWith(GROUP) && o.groups !== null) {
      const gid = key.slice(GROUP.length);
      const name = o.groups.group(gid)?.name ?? 'the group';
      const there = await o.groups.recipesFresh(gid);
      // Your own recipe already shared there is shared again (an update), not a duplicate.
      if (there.some((g) => !(o.own && g.recipe.id === o.recipe.id) && FamilyBoxLists.fingerprint(g.recipe) === fp)) return `${name} already has this recipe, so it was skipped.`;
      const copy = o.own ? o.recipe : { ...FamilyBoxLists.pulledCopy(o.recipe, null), id: newId() };
      const res = await o.groups.shareRecipe(gid, copy);
      if (res.kind === 'Ok') return `Copied to ${name}.`;
      return res.kind === 'Failed' ? res.message : 'Sign in (Settings) to use groups.';
    }
    return "That didn't work. Try again.";
  } catch (e) {
    return errText(e);
  }
}
