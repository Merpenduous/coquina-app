// Where a new recipe goes (Todd, 2026-12-02: "when importing recipes, it should go to whatever you have currently
// selected... family selected, then browse and import recipe adds to family"). Every way in (a link, Browse, the share
// sheet, Snap, Write my own, a file from another app) lands in the box the Recipes tab shows: My box, the family box,
// a Friend Group's box or a Cooking Class group.
//
// How it gets there is the path that box already has:
//   - family and Friend Group boxes: the recipe is saved in My box first, then sent with the same call as Select >
//     Move to family (FamilyBox.add with move, the server's addToFamilyBox: duplicate check, the owner's approval of a
//     member's recipe, addedBy, the index, tidy flags, a photo only on this phone carried along). It leaves My box as
//     soon as the server keeps the box copy, so nothing is left behind twice; it stays in My box only while it waits
//     for the owner, when its photo can't go, or when the box couldn't be reached (then it says so).
//   - a Cooking Class group: saved in My box and shared there (GroupsRepository.shareRecipe), the same as the group's
//     "Add a recipe and share it here". Only the class's teacher adds to it (Todd, 2026-12-02): for anyone else it
//     is not offered, and the recipe goes in My box with "Only the teacher adds recipes to <class>."
// If the box isn't one the person can add to now (not signed in, no longer in that family or group), the recipe goes
// in My box and the screen says why.
import type { AddSummary, FamilyBox } from '../family/familyBox';
import type { GroupResult } from '../groups/groups';
import type { Recipe } from '../model/models';

/** A box as Settings keeps it (default_box, last_box): '' = My box, 'family', 'friends:<fid>', or a Cooking Class
 * group's id. */
export type BoxRef = string;

export type ImportTarget =
  | { readonly kind: 'me' }
  | { readonly kind: 'family'; readonly name: string }
  | { readonly kind: 'friends'; readonly id: string; readonly name: string }
  | { readonly kind: 'class'; readonly id: string; readonly name: string };

/** What the person can add to right now. */
export interface ImportBoxes {
  readonly signedIn: boolean;
  /** In a family (its box is there). */
  readonly family: boolean;
  readonly friends: readonly { readonly id: string; readonly name: string }[];
  /** Cooking Class groups; canAdd false = the person isn't its teacher, and only the teacher adds (Groups.canAdd,
   * Todd 2026-12-02): it isn't offered, and a recipe meant for it goes to My box and says why. */
  readonly classes: readonly { readonly id: string; readonly name: string; readonly canAdd?: boolean }[];
  /** The family and the groups are known (false right after a start: they arrive a moment later, and a box not listed
   * yet is not one the person has left). Absent = known. */
  readonly loaded?: boolean;
}

export interface ImportDestination {
  /** Where it goes. */
  readonly target: ImportTarget;
  /** The box asked for. */
  readonly wanted: BoxRef;
  /** Why it goes to My box instead of [wanted]; null when it goes where asked. */
  readonly fallback: string | null;
  /** The boxes are still loading and [wanted] isn't listed yet: [target] is it as remembered (its name from
   * Settings last_box_name when known), until the boxes say whether it is there. */
  readonly waiting?: boolean;
}

/** How long a recipe saved right after a start waits for the box it is going to to be listed (then: My box, and why). */
export const BOX_WAIT_MS = 10_000;

const FRIENDS = 'friends:';
const ME: ImportTarget = { kind: 'me' };

export const BoxRefs = {
  ME: '' as BoxRef,
  FAMILY: 'family' as BoxRef,
  friends: (fid: string): BoxRef => `${FRIENDS}${fid}`,
  /** The friend group's id in a 'friends:<fid>' ref, else null. */
  friendsId: (ref: BoxRef): string | null => (ref.startsWith(FRIENDS) && ref.length > FRIENDS.length ? ref.slice(FRIENDS.length) : null),
  of(t: ImportTarget): BoxRef {
    switch (t.kind) {
      case 'me':
        return '';
      case 'family':
        return 'family';
      case 'friends':
        return `${FRIENDS}${t.id}`;
      case 'class':
        return t.id;
    }
  },
};

export const ImportDestinations = {
  ME,
  FAMILY_NAME: 'Family',

  /** The boxes to pick from: My box first, then the family, each Friend Group and each Cooking Class one may add to. */
  options(b: ImportBoxes): ImportTarget[] {
    if (!b.signedIn) return [ME];
    return [
      ME,
      ...(b.family ? [{ kind: 'family', name: ImportDestinations.FAMILY_NAME } as const] : []),
      ...b.friends.map((g) => ({ kind: 'friends', id: g.id, name: g.name }) as const),
      ...b.classes.filter((g) => g.canAdd !== false).map((g) => ({ kind: 'class', id: g.id, name: g.name }) as const),
    ];
  },

  /** Where a recipe asked to go to [wanted] lands, and why not there when it can't. While the boxes are still loading
   * ([b].loaded false), a box not listed yet is kept as remembered ([name]: its name as last shown), waiting. */
  resolve(wanted: BoxRef, b: ImportBoxes, name: string | null = null): ImportDestination {
    const to = (target: ImportTarget): ImportDestination => ({ target, wanted, fallback: null });
    const instead = (why: string): ImportDestination => ({ target: ME, wanted, fallback: `${why} It goes in My recipes instead.` });
    const waiting = (): ImportDestination | null => {
      if (b.loaded !== false || !b.signedIn) return null;
      const t = ImportDestinations.remembered(wanted, name);
      return t === null ? null : { target: t, wanted, fallback: null, waiting: true };
    };
    if (wanted === '') return to(ME);
    if (!b.signedIn) return instead('Sign in to add to a shared box.');
    if (wanted === 'family') return b.family ? to({ kind: 'family', name: ImportDestinations.FAMILY_NAME }) : (waiting() ?? instead("You're not in a family right now."));
    const fid = BoxRefs.friendsId(wanted);
    if (fid !== null) {
      const g = b.friends.find((x) => x.id === fid);
      return g !== undefined ? to({ kind: 'friends', id: g.id, name: g.name }) : (waiting() ?? instead("You're not in that group any more."));
    }
    const c = b.classes.find((x) => x.id === wanted);
    if (c === undefined) return waiting() ?? instead("You're not in that group any more.");
    if (c.canAdd === false) return instead(`Only the teacher adds recipes to ${c.name}.`);
    return to({ kind: 'class', id: c.id, name: c.name });
  },

  /** The box [ref] as remembered (Settings last_box, last_box_name), before the boxes have loaded: the family by its
   * word, a group by the name it had ("your group" when none was kept). Null for My box or a ref that names nothing. */
  remembered(ref: BoxRef, name: string | null): ImportTarget | null {
    const n = name !== null && name.trim() !== '' ? name.trim() : 'your group';
    if (ref === '') return null;
    if (ref === 'family') return { kind: 'family', name: ImportDestinations.FAMILY_NAME };
    const fid = BoxRefs.friendsId(ref);
    if (fid !== null) return { kind: 'friends', id: fid, name: n };
    if (ref.startsWith(FRIENDS)) return null;
    return { kind: 'class', id: ref, name: n };
  },

  /** "My recipes", "Family" or the group's name. */
  label(t: ImportTarget): string {
    return t.kind === 'me' ? 'My recipes' : t.name;
  },

  /** The destination line on the import screens: "Adding to: Family". */
  adding(t: ImportTarget): string {
    return `Adding to: ${ImportDestinations.label(t)}`;
  },

  /** The save button. */
  saveLabel(t: ImportTarget): string {
    return t.kind === 'me' ? 'Save to my box' : `Save to ${ImportDestinations.label(t)}`;
  },

  /** A short line under the destination about what happens there; null for My box. */
  note(t: ImportTarget, familyOwner: boolean): string | null {
    switch (t.kind) {
      case 'me':
        return null;
      case 'family':
        return familyOwner
          ? 'It goes straight into the family box, not into My box.'
          : "It goes to the family box once the family's owner approves it; until then it waits in My box.";
      case 'friends':
        return `It goes straight into ${t.name}'s box, not into My box.`;
      case 'class':
        return `It's saved in My box and shared with ${t.name}.`;
    }
  },
};

const plural = (n: number): string => (n === 1 ? '1 recipe' : `${n} recipes`);

/** What happened, in a sentence or two, after [n] imported recipes were sent to a family or Friend Group box. */
export function sentToBoxText(t: ImportTarget, s: AddSummary, n: number): string {
  const where = t.kind === 'family' ? 'the family box' : ImportDestinations.label(t);
  const one = n === 1;
  const bits: string[] = [];
  if (s.added + s.updated > 0) bits.push(one ? `Added to ${where}.` : `${plural(s.added + s.updated)} added to ${where}.`);
  if (s.pending > 0)
    bits.push(one ? "Sent to the family's owner for approval. It waits in My recipes until then." : `${plural(s.pending)} sent to the family's owner for approval; they wait in My recipes until then.`);
  if (s.duplicates.length > 0) bits.push(one ? `${where[0]!.toUpperCase()}${where.slice(1)} already has this recipe.` : `${plural(s.duplicates.length)} already in ${where}.`);
  if (s.photoKept.length > 0) bits.push(one ? 'It stayed in My recipes too: its photo is only on this phone.' : `${plural(s.photoKept.length)} stayed in My recipes too: their photos are only on this phone.`);
  if (s.failed > 0) bits.push(one ? `It's in My recipes: ${where} couldn't take it.` : `${plural(s.failed)} didn't go; they're in My recipes. Use Select, Move to try again.`);
  return bits.join(' ') || 'Done.';
}

/** Where the recipes come from and go to (the app hands over its own). */
export interface ImportSinks {
  /** The family's box, or a Friend Group's. Null when it isn't there any more. */
  box(t: Extract<ImportTarget, { kind: 'family' | 'friends' }>): FamilyBox | null;
  /** Shares one of the person's recipes with a Cooking Class group. */
  shareWithGroup(groupId: string, r: Recipe): Promise<GroupResult>;
  recipe(id: string): Recipe | null;
}

export interface ImportDelivery {
  readonly text: string;
  /** The ids still in My box afterwards (a Cooking Class share keeps it there; a move removes it). */
  readonly inMyBox: readonly string[];
}

/** Sends recipes just saved in My box ([ids]) on to [t]. Never throws: what didn't go stays in My box, and says so. */
export async function sendImported(t: ImportTarget, ids: readonly string[], sinks: ImportSinks, onProgress?: (done: number, total: number) => void): Promise<ImportDelivery> {
  if (t.kind === 'me' || ids.length === 0) return { text: '', inMyBox: ids };
  const label = ImportDestinations.label(t);
  if (t.kind === 'class') {
    let shared = 0;
    let failed = 0;
    for (const id of ids) {
      const r = sinks.recipe(id);
      if (r === null) continue;
      let res: GroupResult;
      try {
        res = await sinks.shareWithGroup(t.id, r);
      } catch {
        res = { kind: 'Failed', message: '' };
      }
      if (res.kind === 'Ok') shared++;
      else failed++;
      onProgress?.(shared + failed, ids.length);
    }
    const one = ids.length === 1;
    const text =
      failed === 0
        ? one ? `Saved in My recipes and shared with ${label}.` : `${plural(shared)} saved in My recipes and shared with ${label}.`
        : shared === 0
          ? `It's in My recipes: sharing with ${label} didn't work. Share it from the recipe page later.`
          : `${plural(shared)} shared with ${label}; ${plural(failed)} only in My recipes.`;
    return { text, inMyBox: ids };
  }
  const box = sinks.box(t);
  if (box === null) return { text: `It's in My recipes: ${label} isn't available right now.`, inMyBox: ids };
  try {
    const sum = await box.add(ids, { move: true, imported: true, onProgress });
    return { text: sentToBoxText(t, sum, ids.length), inMyBox: ids.filter((id) => sinks.recipe(id) !== null) };
  } catch (e) {
    const why = e instanceof Error && e.message !== '' ? e.message : `${label} couldn't be reached`;
    return { text: `It's in My recipes: ${why.replace(/\.$/, '')}. Use Select, Move to try again later.`, inMyBox: ids };
  }
}
