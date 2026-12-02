// Todd (2026-12-01): "Pull into my box" became "Copy to…", which asks where: My box, the family box and each of your
// groups, leaving out the box you're looking at. It is always a copy, never a move. A box that already has the recipe
// (the family box's own rule: same title and source address, else same title and ingredient names) is skipped, and
// says so. The family box goes through the same addToFamilyBox call as Add, so the owner still approves what a member
// sends. A group gets a copy shared by you, with only a web photo (as when you share your own recipe).
// Todd (2026-12-02): "pulls into or from your own box should pull flags and everything as-is (keep original, keep
// changes)": every copy is the recipe as it stands (every field, the original steps beside the simplified ones) and
// brings its Tidy up flags, in every direction. Anyone's own marks stay theirs.
import { FamilyBoxLists, MutableStateFlow, newId, type AddOutcome, type DataContainer, type FamilyBox, type Group, type GroupsRepository, type Recipe, type TidyRecord } from '@coquina/core';
import { useStateFlow } from '../hooks';
import type { PickOption } from '../faces';
import { friendGroupsNow, type FriendGroup } from '../../services/friendGroups';

/** The + menu's Copy to: where it can go (never empty when shown) and what to do with a pick (what to tell the person). */
export interface CopyTo {
  readonly options: readonly PickOption<string>[];
  readonly run: (key: string) => Promise<string>;
}

/** The box being looked at: left out of the list. A friend group's box is { friends: its id } (2026-12-01). */
export type CopyHere = 'mine' | 'family' | { readonly group: string } | { readonly friends: string };

const MINE = 'mine';
const FAMILY = 'family';
const GROUP = 'group:';
const FRIENDS = 'friends:';

export function copyOptions(here: CopyHere, familyActive: boolean, groups: readonly Group[], friends: readonly FriendGroup[] = friendGroupsNow.value): PickOption<string>[] {
  const out: PickOption<string>[] = [];
  if (here !== 'mine') out.push({ value: MINE, label: 'My box' });
  if (familyActive && here !== 'family') out.push({ value: FAMILY, label: 'Family box' });
  for (const f of friends) if (typeof here === 'string' || !('friends' in here) || here.friends !== f.id) out.push({ value: FRIENDS + f.id, label: f.family.name });
  for (const g of groups) if (typeof here === 'string' || !('group' in here) || here.group !== g.id) out.push({ value: GROUP + g.id, label: g.name });
  return out;
}

const NO_GROUPS = new MutableStateFlow<readonly Group[]>([]);

/** The classes [list] the signed-in person may copy into: the ones they teach (Groups.canAdd). */
export function classesICanAddTo(list: readonly Group[], groups: GroupsRepository | null): Group[] {
  return groups === null ? [] : list.filter((g) => groups.canAddTo(g.id));
}
const NOT_ACTIVE = new MutableStateFlow(false);

/** The destinations, live (groups joined or left, family joined or left). */
export function useCopyOptions(here: CopyHere, familyBox: FamilyBox | null, groups: GroupsRepository | null): PickOption<string>[] {
  const list = useStateFlow(groups?.groups ?? NO_GROUPS);
  const active = useStateFlow(familyBox?.active ?? NOT_ACTIVE);
  const friends = useStateFlow(friendGroupsNow);
  // A Cooking Class only for its teacher (Todd, 2026-12-02: adding to a class is teacher only).
  return copyOptions(here, active, classesICanAddTo(list, groups), friends);
}

export function familyOutcomeText(o: AddOutcome, where = 'the family box'): string {
  switch (o) {
    case 'added':
      return `Copied to ${where}.`;
    case 'updated':
      return where === 'the family box' ? "Updated the family's copy." : `Updated ${where}'s copy.`;
    case 'pending':
      return "Sent to the family's owner for approval.";
    case 'duplicate':
      return `${where === 'the family box' ? 'The family box' : where} already has this recipe, so it was skipped.`;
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
    /** A family or friend group box recipe being copied: where it is, so its photo comes along to another box. */
    from?: { familyId: string; id: string };
    /** Its Tidy up flags where it is now (a shared box's or a group's copy); an own recipe's are read from this phone. */
    tidy?: TidyRecord | null;
    toMine?: () => Promise<Recipe>;
    onOpenOwn?: (id: string) => void;
  },
): Promise<string> {
  const fp = FamilyBoxLists.fingerprint(o.recipe);
  const tidy = o.own ? o.data.tidyMarks.get(o.recipe.id) : (o.tidy ?? null);
  try {
    if (key === MINE) {
      if (o.data.recipes.all().some((r) => FamilyBoxLists.fingerprint(r) === fp)) return 'My box already has this recipe, so it was skipped.';
      if (o.toMine === undefined) return "That didn't work. Try again.";
      const saved = await o.toMine();
      o.onOpenOwn?.(saved.id);
      return 'Copied to My box.';
    }
    // The family box, or a friend group's box (2026-12-01): the same kind of box, the same Add.
    const friend = key.startsWith(FRIENDS) ? (friendGroupsNow.value.find((f) => f.id === key.slice(FRIENDS.length)) ?? null) : null;
    if (key === FAMILY || friend !== null) {
      const box = friend !== null ? friend.box : o.familyBox;
      const where = friend !== null ? friend.family.name : 'the family box';
      if (box === null) return "You're not in a family.";
      if (o.own) {
        const s = await box.add([o.recipe.id]);
        return familyOutcomeText(s.added > 0 ? 'added' : s.updated > 0 ? 'updated' : s.pending > 0 ? 'pending' : s.duplicates.length > 0 ? 'duplicate' : 'invalid', where);
      }
      return familyOutcomeText(await box.addCopy(o.recipe, o.from ?? null, tidy), where);
    }
    if (key.startsWith(GROUP) && o.groups !== null) {
      const gid = key.slice(GROUP.length);
      const name = o.groups.group(gid)?.name ?? 'the group';
      const there = await o.groups.recipesFresh(gid);
      // Your own recipe already shared there is shared again (an update), not a duplicate.
      if (there.some((g) => !(o.own && g.recipe.id === o.recipe.id) && FamilyBoxLists.fingerprint(g.recipe) === fp)) return `${name} already has this recipe, so it was skipped.`;
      const copy = o.own ? o.recipe : { ...FamilyBoxLists.pulledCopy(o.recipe, null), id: newId() };
      const res = await o.groups.shareRecipe(gid, copy, tidy);
      if (res.kind === 'Ok') return `Copied to ${name}.`;
      return res.kind === 'Failed' ? res.message : 'Sign in (Settings) to use groups.';
    }
    return "That didn't work. Try again.";
  } catch (e) {
    return errText(e);
  }
}
