// "Adding to: Family" on the import screens (Todd, 2026-12-02: every way of adding a recipe goes to the box the Recipes
// tab shows). The box comes from the tab (or, for a share that opened Coquina, the box last shown); Change picks
// another before saving. A box the person can't add to now falls back to My box and says why. The rules and the
// sending are the core's (library/importDestination.ts).
import {
  BOX_WAIT_MS,
  BoxRefs,
  ImportDestinations,
  MutableStateFlow,
  sendImported,
  type Box,
  type BoxRef,
  type DataContainer,
  type FamilyBox,
  type Group,
  type GroupsRepository,
  type ImportBoxes,
  type ImportDelivery,
  type ImportDestination,
  type ImportTarget,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { FriendGroup, FriendGroupsService } from '../services/friendGroups';
import { PickMenu } from './faces';
import { useStateFlow } from './hooks';
import { Icon } from './icons';
import { radius, space, useTheme } from './theme';
import { Text } from './typography';

/** What the import screens need to know where a recipe can go. */
export interface ImportTo {
  /** The box asked for: the Recipes tab's, or the last one shown for a share that opened the app. */
  readonly wanted: BoxRef;
  /** Its name as last shown (Settings last_box_name), for a share that opened the app before the groups load. */
  readonly wantedName?: string | null;
  readonly signedIn: boolean;
  readonly familyBox: FamilyBox | null;
  readonly friendGroups: FriendGroupsService | null;
  readonly groups: GroupsRepository | null;
}

export interface DestinationPick {
  readonly destination: ImportDestination;
  readonly target: ImportTarget;
  readonly options: readonly ImportTarget[];
  readonly pick: (t: ImportTarget) => void;
  /** The family's owner (a member's family adds wait for approval). */
  readonly familyOwner: boolean;
  /** Sends recipes just saved in My box on to the destination (nothing for My box). Never throws. */
  readonly deliver: (ids: readonly string[], onProgress?: (done: number, total: number) => void) => Promise<ImportDelivery>;
}

const NOT_ACTIVE = new MutableStateFlow(false);
const NO_FRIENDS = new MutableStateFlow<readonly FriendGroup[]>([]);
const NO_GROUPS = new MutableStateFlow<readonly Box[]>([]);
const NO_CLASSES = new MutableStateFlow<readonly Group[]>([]);
export const ONLY_MY_BOX: ImportTo = { wanted: '', signedIn: false, familyBox: null, friendGroups: null, groups: null };

/** The destination, live: a family or group that loads a moment after start is picked up once it is there. Right
 * after a start (a share that opened Coquina), the box remembered from last time is shown by its remembered name and
 * waited for, up to BOX_WAIT_MS, before it counts as gone (Todd 2026-12-02: a share opens in the last box you used). */
export function useImportDestination(to: ImportTo | null, data: DataContainer): DestinationPick {
  const t = to ?? ONLY_MY_BOX;
  const [wanted, setWanted] = useState<BoxRef>(t.wanted);
  const inFamily = useStateFlow(t.familyBox?.active ?? NOT_ACTIVE);
  const familyOwner = useStateFlow(t.familyBox?.isOwner ?? NOT_ACTIVE);
  const friends = useStateFlow(t.friendGroups?.groups ?? NO_FRIENDS);
  const groupBoxes = useStateFlow(t.groups?.boxes ?? NO_GROUPS);
  // Who runs each class (a Make owner changes it): only the teacher adds to a Cooking Class.
  const classes = useStateFlow(t.groups?.groups ?? NO_CLASSES);
  const teaches = useMemo(() => new Set(classes.filter((g) => t.groups?.canAddTo(g.id) === true).map((g) => g.id)), [classes, t.groups]);
  // The family and groups arrive a moment after a start; until then (or BOX_WAIT_MS) a box not listed is not gone.
  const [patient, setPatient] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setPatient(false), BOX_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const boxes = useMemo(
    (): ImportBoxes => ({
      signedIn: t.signedIn,
      family: inFamily && t.familyBox !== null,
      friends: friends.map((g) => ({ id: g.id, name: g.family.name })),
      classes: groupBoxes.filter((b) => b.isGroup).map((b) => ({ id: b.id, name: b.name, canAdd: teaches.has(b.id) })),
      loaded: !patient,
    }),
    [t.signedIn, t.familyBox, inFamily, friends, groupBoxes, teaches, patient],
  );
  const destination = useMemo(() => ImportDestinations.resolve(wanted, boxes, wanted === t.wanted ? (t.wantedName ?? null) : null), [wanted, boxes, t.wanted, t.wantedName]);
  const options = useMemo(() => ImportDestinations.options(boxes), [boxes]);
  const target = destination.target;
  // The latest, for a save made while the box is still loading (it waits for it, then goes where it really can).
  const latest = useRef({ destination, friends });
  latest.current = { destination, friends };
  const deliver = async (ids: readonly string[], onProgress?: (done: number, total: number) => void): Promise<ImportDelivery> => {
    for (let waited = 0; latest.current.destination.waiting === true && waited < BOX_WAIT_MS; waited += 250) await new Promise((r) => setTimeout(r, 250));
    const now = latest.current.destination;
    // Still not there: it is in My box, and says why.
    if (now.waiting === true) return { text: `It's in My recipes: ${ImportDestinations.label(now.target)} isn't available right now.`, inMyBox: ids };
    if (now.target.kind === 'me') return { text: now.fallback ?? '', inMyBox: ids };
    const fr = latest.current.friends;
    return sendImported(
      now.target,
      ids,
      {
        box: (x) => (x.kind === 'family' ? t.familyBox : (fr.find((g) => g.id === x.id)?.box ?? null)),
        shareWithGroup: (gid, r) => (t.groups === null ? Promise.resolve({ kind: 'NeedsSignIn' }) : t.groups.shareRecipe(gid, r)),
        recipe: (id) => data.recipes.get(id),
      },
      onProgress,
    );
  };
  return { destination, target, options, pick: (x) => setWanted(BoxRefs.of(x)), familyOwner, deliver };
}

/** "Adding to: Family" with Change (when there is more than one box), what happens there, and why not, on a fallback. */
export function DestinationRow({ pick, verb = 'Adding to' }: { pick: DestinationPick; verb?: string }) {
  const t = useTheme();
  const [menu, setMenu] = useState(false);
  const label = ImportDestinations.label(pick.target);
  const canChange = pick.options.length > 1;
  const note = ImportDestinations.note(pick.target, pick.familyOwner);
  return (
    <View style={{ gap: space.xs }}>
      <Pressable
        onPress={canChange ? () => setMenu(true) : undefined}
        disabled={!canChange}
        accessibilityRole={canChange ? 'button' : 'text'}
        accessibilityLabel={`${verb}: ${label}.${canChange ? ' Tap to change.' : ''}`}
        style={[styles.row, { borderColor: pick.destination.fallback !== null ? t.outline : t.primary }]}
      >
        <Icon name={pick.target.kind === 'me' ? 'person_rounded' : 'groups_rounded'} size={20} color={t.primary} />
        <Text style={{ color: t.onSurfaceVariant }}>{verb}:</Text>
        <Text style={{ color: t.primary, fontWeight: '800', flex: 1 }} numberOfLines={1}>
          {label}
        </Text>
        {canChange && <Text style={{ color: t.primary, fontWeight: '700' }}>Change</Text>}
      </Pressable>
      {pick.destination.waiting === true && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>The box you last used. Finding your family and groups…</Text>}
      {pick.destination.fallback !== null && (
        <View style={[styles.note, { backgroundColor: t.tertiaryContainer }]}>
          <Text style={{ color: t.onSurface, fontSize: 13 }}>{pick.destination.fallback}</Text>
        </View>
      )}
      {note !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{note}</Text>}
      <PickMenu
        visible={menu}
        title="Add recipes to"
        options={pick.options.map((o) => ({ value: BoxRefs.of(o), label: ImportDestinations.label(o) }))}
        selected={BoxRefs.of(pick.target)}
        onPick={(v) => {
          const o = pick.options.find((x) => BoxRefs.of(x) === v);
          if (o !== undefined) pick.pick(o);
        }}
        onClose={() => setMenu(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1.5, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 48 },
  note: { borderRadius: radius.md, padding: space.sm },
});
