// One place switcher for Recipes, Plan and Pantry (Todd, 2026-12-02: "recipes, plan, and pantry should all behave
// identically (just different locations) when toggling between me and groups"). The Recipes tab's box button is the
// model: the same header button (Todd 2026-12-07, "simplify" #8: no hidden long press; a tap lists every place, or with
// only Me and one other place just switches), the
// same sheet, labels and order (Me, Family, then the groups). The place picked is ONE choice for the three tabs
// (boxChoice.ts currentBox, remembered as Settings last_box); each tab lists only the places that have that thing
// (core library/places.ts) and shows Me, with a quiet note, for a place it doesn't have, leaving the choice as it is.
import {
  MutableStateFlow,
  MY_BOX,
  Places,
  FamilyException,
  type Box,
  type BoxRef,
  type DataContainer,
  type FamilyBox,
  type FamilyChoice,
  type FamilyService,
  type GroupsRepository,
  type BoxPlace,
  type PlaceSources,
  type PlaceTab,
  type ShownPlace,
  type Family,
} from '@coquina/core';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { PickMenu } from './faces';
import { useStateFlow } from './hooks';
import { Icon } from './icons';
import { ON_BRAND, space, useTheme } from './theme';
import { currentBox, showBox } from './boxChoice';
import type { FriendGroup, FriendGroupsService } from '../services/friendGroups';

const NOT_ACTIVE = new MutableStateFlow(false);
const NO_FRIENDS = new MutableStateFlow<readonly FriendGroup[]>([]);
const ONLY_MY_BOX = new MutableStateFlow<readonly Box[]>([]);
const NO_FAMILY = new MutableStateFlow<Family | null>(null);
const NO_CHOICES = new MutableStateFlow<readonly FamilyChoice[]>([]);
const NO_FAMILY_ID = new MutableStateFlow<string | null>(null);

/** The shared place shown last on any of the three tabs: the header button's tap goes back to it from Me. */
const lastShared = new MutableStateFlow<BoxRef | null>(null);

export interface PlaceDeps {
  data: DataContainer;
  familyBox?: FamilyBox | null;
  family?: FamilyService | null;
  friendGroups?: FriendGroupsService | null;
  groups?: GroupsRepository | null;
}

export interface Placed {
  /** The places this tab lists. */
  readonly list: readonly BoxPlace[];
  /** The shared choice. */
  readonly chosen: BoxRef;
  /** What this tab shows for it, and the quiet note when that is Me instead. */
  readonly shown: ShownPlace;
  /** Picks [ref] for all three tabs. */
  readonly pick: (ref: BoxRef) => void;
}

/** The places of [tab], the shared choice and what this tab shows for it. */
export function usePlaces(tab: PlaceTab, d: PlaceDeps): Placed {
  const chosen = useStateFlow(currentBox);
  const familyActive = useStateFlow(d.familyBox?.active ?? NOT_ACTIVE);
  // The family shares a plan, list and pantry while it syncs (the family pantry's family id is set only then).
  const sharesWith = useStateFlow(d.data.pantryPlaces.familyId ?? NO_FAMILY_ID);
  const current = useStateFlow(d.family?.family ?? NO_FAMILY);
  const choices = useStateFlow(d.family?.choices ?? NO_CHOICES);
  const friends = useStateFlow(d.friendGroups?.groups ?? NO_FRIENDS);
  const groupBoxes = useStateFlow(d.groups?.boxes ?? ONLY_MY_BOX);
  const sources = useMemo(
    (): PlaceSources => ({
      family: familyActive,
      familyShares: sharesWith !== null,
      familyAway: d.family != null && current === null && choices.length > 0,
      friends: friends.map((g) => ({ id: g.id, name: g.family.name })),
      classes: groupBoxes.filter((b) => b.id !== MY_BOX).map((b) => ({ id: b.id, name: b.name })),
    }),
    [familyActive, sharesWith, current, choices, friends, groupBoxes, d.family],
  );
  const list = useMemo(() => Places.list(tab, sources), [tab, sources]);
  const shown = useMemo(() => Places.shown(tab, chosen, sources), [tab, chosen, sources]);
  useEffect(() => {
    if (shown.place.ref !== '') lastShared.value = shown.place.ref;
  }, [shown.place.ref]);
  const pick = (ref: BoxRef): void => {
    const place = list.find((p) => p.ref === ref);
    // A family that isn't current any more: make it current again (the account's current family, as Settings >
    // Family does), then show it.
    if (ref === 'family' && sources.familyAway === true && !sources.family && d.family != null) {
      const f = d.family;
      const id = choices.find((c) => c.id === f.lastFamilyId)?.id ?? choices[0]?.id ?? null;
      if (id !== null) {
        f.switchTo(id).catch((e: unknown) => Alert.alert('Family', e instanceof FamilyException ? e.message : "That didn't work. Try again."));
      }
    }
    showBox(ref, d.data.settings, place?.kind === 'friends' || place?.kind === 'class' ? place.label : '');
  };
  return { list, chosen, shown, pick };
}

const SHEET_TITLE: Record<PlaceTab, string> = { recipes: 'Show recipes from', plan: 'Show the plan from', pantry: 'Show the pantry from', list: 'Show the list from' };
const THING: Record<PlaceTab, string> = { recipes: 'recipes', plan: 'plan', pantry: 'pantry', list: 'list' };

/** The header button: "Me" or the shared place's name. A tap lists every place (Me, Family, each group); with only Me
 * and one other place it just switches. Nothing when the tab has only Me. */
export function PlaceButton({ tab, placed }: { tab: PlaceTab; placed: Placed }) {
  const [sheet, setSheet] = useState(false);
  const { list, shown, pick } = placed;
  if (list.length <= 1) return null;
  const onShared = shown.place.ref !== '';
  const what = THING[tab];
  return (
    <>
      <Pressable
        onPress={() => {
          if (list.length > 2) return setSheet(true);
          const next = Places.toggle(list, shown.place.ref, lastShared.value);
          if (next !== null) pick(next);
        }}
        // A long press still lists them, for anyone who learned it.
        onLongPress={() => setSheet(true)}
        accessibilityRole="button"
        accessibilityLabel={`Showing ${onShared ? (shown.place.label === 'Family' ? 'the family' : shown.place.label) : 'your'} ${what}. ${list.length > 2 ? 'Tap to pick whose.' : onShared ? 'Tap to show your own.' : `Tap to show ${list.find((p) => p.ref !== '')?.label ?? 'group'} ${what}.`}`}
        hitSlop={8}
        style={[styles.pill, { backgroundColor: 'rgba(0,0,0,0.18)' }]}
        testID={`place-button-${tab}`}
      >
        <Icon name={onShared ? 'groups_rounded' : 'person_rounded'} size={22} color={ON_BRAND} />
        <Text style={{ color: ON_BRAND, fontWeight: '800', fontSize: 16, maxWidth: 120 }} numberOfLines={1}>{onShared ? shown.place.label : 'Me'}</Text>
        {list.length > 2 && <Icon name="arrow_drop_down_rounded" size={22} color={ON_BRAND} />}
      </Pressable>
      <PickMenu
        visible={sheet}
        title={SHEET_TITLE[tab]}
        options={list.map((p) => ({ value: p.ref, label: p.label }))}
        selected={shown.place.ref}
        onPick={(ref) => pick(ref)}
        onClose={() => setSheet(false)}
      />
    </>
  );
}

/** The quiet line under the header when the tab shows Me for a place it doesn't have. */
export function PlaceNote({ note }: { note: string | null }) {
  const t = useTheme();
  if (note === null) return null;
  return (
    <View style={styles.note} accessibilityLiveRegion="polite">
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13, flex: 1 }}>{note}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 14, borderRadius: 20 },
  note: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.lg, paddingTop: space.sm },
});
