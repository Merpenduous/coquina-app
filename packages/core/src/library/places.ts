// One place switcher for Recipes, Plan, Pantry and the List (Todd, 2026-12-02: "recipes, plan, and pantry should all behave
// identically (just different locations) when toggling between me and groups"). The place picked is ONE choice shared
// by the three tabs (a BoxRef, as Settings last_box keeps it: '' = Me, 'family', 'friends:<fid>' or a Cooking Class
// group's id). Each tab lists only the places that have that thing, in the Recipes tab's order (Me, Family, then the
// groups): every place has recipes; only the family has a shared plan and a shared pantry (Friend Groups and Cooking
// Classes share only recipes). A tab whose list lacks the shared choice shows Me, says so quietly, and leaves the
// shared choice as it is, so the next tab that has it still opens on it.
import type { BoxRef } from './importDestination';

/** The List follows the plan's place (the phone holds one plan and list at a time: FamilyService.planSide). */
export type PlaceTab = 'recipes' | 'plan' | 'pantry' | 'list';

export interface BoxPlace {
  /** The shared choice this place stands for ('' = Me). */
  readonly ref: BoxRef;
  /** The header button's sheet line ("Me (my recipes)", "Family", a group's name). */
  readonly label: string;
  readonly kind: 'me' | 'family' | 'friends' | 'class';
}

/** What the person is in right now. */
export interface PlaceSources {
  /** In a family (its recipe box is there). */
  readonly family: boolean;
  /** That family shares a plan, a grocery list and a pantry (it syncs: a member has a pack). */
  readonly familyShares: boolean;
  readonly friends: readonly { readonly id: string; readonly name: string }[];
  readonly classes: readonly { readonly id: string; readonly name: string }[];
  /** In a family that isn't the account's current one ("Your own plan and list" in Settings > Family, or the old Plan
   * toggle's Me): Family is still offered on every tab, and picking it makes that family current again. */
  readonly familyAway?: boolean;
  /** The family and the groups have loaded (absent = loaded). Before that, a choice not listed yet gets no note. */
  readonly loaded?: boolean;
}

/** The place a tab shows for the shared choice, and the quiet note when that is not the choice. */
export interface ShownPlace {
  readonly place: BoxPlace;
  /** "Book Club has no shared plan. Showing yours." Null when the tab shows the choice (or the boxes still load). */
  readonly note: string | null;
}

const FRIENDS = 'friends:';
const THING: Record<PlaceTab, string> = { recipes: 'recipes', plan: 'plan', pantry: 'pantry', list: 'list' };

export const Places = {
  ME: '' as BoxRef,
  FAMILY: 'family' as BoxRef,
  friendRef: (fid: string): BoxRef => `${FRIENDS}${fid}`,

  /** The places [tab] lists, in the Recipes tab's order: Me, Family, then each Friend Group, then each Cooking Class. */
  list(tab: PlaceTab, s: PlaceSources): BoxPlace[] {
    const me: BoxPlace = { ref: '', label: `Me (my ${THING[tab]})`, kind: 'me' };
    const family: BoxPlace = { ref: 'family', label: 'Family', kind: 'family' };
    const away = s.familyAway === true && !s.family;
    if (tab !== 'recipes') return (s.family && s.familyShares) || away ? [me, family] : [me];
    return [
      me,
      ...(s.family || away ? [family] : []),
      ...s.friends.map((g): BoxPlace => ({ ref: `${FRIENDS}${g.id}`, label: g.name, kind: 'friends' })),
      ...s.classes.map((g): BoxPlace => ({ ref: g.id, label: g.name, kind: 'class' })),
    ];
  },

  /** True when [ref] is a shared place (anything but Me). */
  shared: (ref: BoxRef): boolean => ref !== '',

  /** Where [tab] is for the shared choice [chosen]: that place when the tab lists it, else Me with a note naming what
   * was chosen (when it is known: a group still loading gets no note). */
  shown(tab: PlaceTab, chosen: BoxRef, s: PlaceSources): ShownPlace {
    const list = Places.list(tab, s);
    const hit = list.find((p) => p.ref === chosen);
    if (hit !== undefined) return { place: hit, note: null };
    const me = list[0]!;
    if (chosen === '') return { place: me, note: null };
    const name = Places.nameOf(chosen, s);
    if (name === null) return { place: me, note: null };
    return { place: me, note: Places.note(tab, name) };
  },

  /** The chosen place's name when the person is in it ('Family' for the family), else null. */
  nameOf(ref: BoxRef, s: PlaceSources): string | null {
    if (ref === 'family') return s.family || s.familyAway === true ? 'Family' : null;
    if (ref.startsWith(FRIENDS)) return s.friends.find((g) => `${FRIENDS}${g.id}` === ref)?.name ?? null;
    return s.classes.find((g) => g.id === ref)?.name ?? null;
  },

  /** The quiet line under a tab's header when it shows Me for a place it doesn't have. */
  note(tab: PlaceTab, name: string): string {
    if (tab === 'recipes') return `${name} isn't here any more. Showing your recipes.`;
    if (name === 'Family') return `The family's ${THING[tab]} is shared once a pack turns family sharing on. Showing yours.`;
    return `${name} has no shared ${THING[tab]}. Showing yours.`;
  },

  /** The header button's tap: Me <-> the shared place last shown in [list] (else its first shared place); null when the
   * list has only Me. */
  toggle(list: readonly BoxPlace[], shownRef: BoxRef, lastShared: BoxRef | null): BoxRef | null {
    const shared = list.filter((p) => p.ref !== '');
    if (shared.length === 0) return null;
    if (shownRef !== '') return '';
    return lastShared !== null && shared.some((p) => p.ref === lastShared) ? lastShared : shared[0]!.ref;
  },

  /** The plan and list the phone's tables hold for [chosen]: the family's only for the family (when it shares them). */
  planSide: (chosen: BoxRef): 'me' | 'family' => (chosen === 'family' ? 'family' : 'me'),
} as const;

/** Recipe box on startup (Settings default_box): not chosen = where the person left off (Settings last_box). */
export const StartPlaces = {
  /** The place the three tabs open on at a cold start: the startup box when one was chosen, else the last one used. */
  atStart: (chosen: BoxRef | null, last: BoxRef): BoxRef => chosen ?? last,
  /** The startup setting's choices: "Last used" first (the default), then My box, Family box and each Cooking Class. */
  LAST: 'last',
  LAST_LABEL: 'Last used',
} as const;
