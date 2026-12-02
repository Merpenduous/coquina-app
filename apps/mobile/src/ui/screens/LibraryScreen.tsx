// The Recipes tab (Flutter features/library): the recipe box, searched and filtered with the core's RecipeFinder and
// sorted as the settings say. Signed in with groups, a row of boxes switches between My box and each group's shared
// box (the group's copies open on the group recipe page). In a family, a Family chip shows every other member's
// recipes (titles only, from their lists; core family/familyBox.ts); one opens on the family box page to pull it in.
import {
  box as makeBox,
  FamilyBoxLists,
  GroupRecipes,
  Groups,
  type Group,
  NO_MARKS,
  SharedMarkKeys,
  type PersonalMarks,
  type SharedMarks,
  type FamilyBox,
  type FamilyBoxItem,
  type FamilyBoxMember,
  type AddSummary,
  type CourtCard,
  FoodCourtCards,
  type PendingFamilyRecipe,
  PendingTiles,
  type PendingTile,
  GroupsRepository,
  HaveEverything,
  HaveEverythingRunner,
  LIBRARY_SORTS,
  LibrarySorts,
  type LibrarySort,
  MutableStateFlow,
  MY_BOX,
  RecipeFinder,
  RecipeSearchIndex,
  RecipeSearchQueries,
  sortRecipes,
  EASE_LEVELS,
  EaseLevels,
  ProteinGuess,
  RecipeFilters,
  SEARCH_FIELDS,
  searchFieldLabel,
  TIME_BUCKETS,
  TimeBuckets,
  type Box,
  type BoxRef,
  type DataContainer,
  type FilterChipUi,
  type PantryItem,
  type Recipe,
  type RecipeFilter,
  type RecipeSearchQuery,
  type RecipeSearchResult,
  SoundsGood,
  type CourtDay,
  type Family,
  type FamilyService,
  type FoodCourt,
  type MealWish,
  type SoundsGoodPerson,
  type StateFlow,
} from '@coquina/core';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Dimensions, Easing, FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { display, Text, TextInput } from '../typography';
import { Chip, Empty, RecipeTile, TabBar } from '../components';
import { Checkbox, PickMenu } from '../faces';
import { useObserved, useStateFlow } from '../hooks';
import { Icon } from '../icons';
import { BRAND, navBarInset, ON_BRAND, shortScreen, space, useTheme } from '../theme';
import { friendBoxId, useGroupRecipes } from './GroupsScreens';
import { showingBox, type FriendGroup, type FriendGroupsService } from '../../services/friendGroups';
import { boxRefOf, showBox } from '../boxChoice';
import { useHidden } from './ExperienceScreen';
import { PendingRecipeSheet } from './PendingRecipeScreen';

/** Narrower than 360 dp (a 320 dp phone, or Display size turned up). */
const narrowScreen = Dimensions.get('window').width < 360;
const ONLY_MY_BOX = new MutableStateFlow<readonly Box[]>([GroupsRepository.myBoxEntry]);
const NO_CLASSES = new MutableStateFlow<readonly Group[]>([]);
const NO_BOX_REQUEST = new MutableStateFlow<string | null>(null);
const NO_FAMILY_ITEMS = new MutableStateFlow<readonly FamilyBoxItem[]>([]);
const NO_FAMILY_MEMBERS = new MutableStateFlow<readonly FamilyBoxMember[]>([]);
const NOT_ACTIVE = new MutableStateFlow(false);
const NO_FRIENDS = new MutableStateFlow<readonly FriendGroup[]>([]);
const NO_DAYS = new MutableStateFlow<readonly CourtDay[]>([]);
const NO_WISHES = new MutableStateFlow<readonly MealWish[]>([]);
const NO_FAMILY = new MutableStateFlow<Family | null>(null);
const NO_BLOCKED = new MutableStateFlow<ReadonlyMap<string, string>>(new Map());
const NO_WHO: ReadonlyMap<string, ReadonlySet<string>> = new Map();
/** The Family chip's box id: not a group id and not a recipe box id. */
const FAMILY_BOX_ID = '__family_box__';
const FAMILY_BOX = makeBox(FAMILY_BOX_ID, 'Family', false);
/** Settings > Default recipe box ('' = My box, 'family', or a group id) as a box id here. */
const defaultBoxId = (v: string): string => (v === '' ? MY_BOX : v === 'family' ? FAMILY_BOX_ID : v);
/** Stands in for the hook's fixed call order when there is no Firebase; it is never asked for a group. */
const NO_GROUPS = { recipesNow: () => [], observeRecipes: () => ({ close: () => {} }) } as unknown as GroupsRepository;

const minutes = (r: Recipe): string | null => {
  const m = r.totalMinutes ?? (r.prepMinutes !== null || r.cookMinutes !== null ? (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) : null);
  return m === null || m <= 0 ? null : m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 > 0 ? ` ${m % 60} min` : ''}` : `${m} min`;
};

export function LibraryScreen({
  data,
  onOpen,
  onAdd,
  onAccount,
  onTidyUp,
  groups,
  onOpenGroupRecipe,
  familyBox = null,
  onOpenFamilyBoxRecipe,
  friendGroups = null,
  sharedMarks = null,
  myUid = null,
  onGroupAdd,
  onFoodCourt,
  onCollection,
  court = null,
  family = null,
  blocked = null,
}: {
  /** Rate's answers: your thumbs up are your Sounds good (the Filters sheet's Sounds good section). */
  court?: FoodCourt | null;
  /** The family's Sounds good (and a friend group's, listened to while the filter needs it). */
  family?: FamilyService | null;
  /** People the signed-in person blocked: never offered in the Sounds good filter, and their marks don't count. */
  blocked?: StateFlow<ReadonlyMap<string, string>> | null;
  /** My collection (Todd, 2026-12-01): the dashboard and the time machine of My box. */
  onCollection?: () => void;
  /** Rate (Todd 2026-12-01, first built as Food "Court"): beside the sort. Hands over the box showing, in the tab's
   * order, as cards; the Rate screen takes "the next 15 things that don't have a star rating". */
  onFoodCourt?: (cards: readonly CourtCard[], boxName: string) => void;
  /** Your own marks on family and group recipes (the tiles show your stars and heart, as in My box). */
  sharedMarks?: SharedMarks | null;
  myUid?: string | null;
  /** The + on a Cooking Class group's box: add a recipe (it goes there), or share some from My box. */
  onGroupAdd?: (groupId: string, name: string) => void;
  data: DataContainer;
  onOpen: (id: string) => void;
  /** The + (Todd, 2026-12-02): a new recipe goes into the box showing ('' = My box, 'family', 'friends:<fid>', or a
   * Cooking Class group's id). */
  onAdd: (box: BoxRef) => void;
  onAccount: () => void;
  /** Tidy up on the box showing: My box (no target), the family box or a group's (Todd, 2026-12-01). */
  onTidyUp: (target?: { kind: 'family' } | { kind: 'group'; id: string; name: string }) => void;
  /** Not shown any more (the name circle went, 2026-12-01). */
  signedInName?: string | null;
  /** Null without Firebase: only My box. */
  groups: GroupsRepository | null;
  onOpenGroupRecipe: (groupId: string, recipeId: string) => void;
  /** Null without Firebase. */
  familyBox?: FamilyBox | null;
  /** [box]: the family's box, or the friend group's it was opened from. */
  onOpenFamilyBoxRecipe?: (item: FamilyBoxItem, box: FamilyBox) => void;
  /** Friend Groups (2026-12-01): each one's shared box is a chip after Family. */
  friendGroups?: FriendGroupsService | null;
}) {
  const t = useTheme();
  const own = useObserved<Recipe[] | null>((cb) => data.recipes.observe(cb), null, [data]);
  const groupBoxes = useStateFlow(groups?.boxes ?? ONLY_MY_BOX);
  // Who teaches each class (only the teacher adds to one; a Make owner changes who): redraws when that changes.
  useStateFlow(groups?.groups ?? NO_CLASSES);
  const familyActive = useStateFlow(familyBox?.active ?? NOT_ACTIVE);
  const friends = useStateFlow(friendGroups?.groups ?? NO_FRIENDS);
  // The Family chip (the family's own box) sits right after My box whenever the person is in a family, then one chip
  // per friend group (2026-12-01), then the Cooking Class groups.
  const boxes = useMemo((): readonly Box[] => {
    const friendBoxes = friends.map((g) => makeBox(friendBoxId(g.id), g.family.name, false));
    return [groupBoxes[0]!, ...(familyActive ? [FAMILY_BOX] : []), ...friendBoxes, ...groupBoxes.slice(1)];
  }, [groupBoxes, familyActive, friends]);
  const [boxId, setPickedBox] = useState<string>(MY_BOX);
  // Todd (2026-12-01): Settings > Default recipe box. The tab opens on it as soon as that box is known (the family and
  // the groups load a moment after start); a box the person picks first wins, and a box they've left stays My box.
  const defaultBox = useStateFlow(data.settings.defaultBox);
  const userPicked = useRef(false);
  // The box showing is the one the person is in (picked, or the default box once it is there), not the stand-in My box
  // the tab shows while the default box loads: only then is it remembered as the last box (Settings last_box).
  const [settled, setSettled] = useState(false);
  const setBoxId = useCallback((id: string) => {
    userPicked.current = true;
    setSettled(true);
    setPickedBox(id);
  }, []);
  useEffect(() => {
    if (userPicked.current) return;
    const want = defaultBoxId(defaultBox);
    if (boxes.some((b) => b.id === want)) {
      setPickedBox(want);
      setSettled(true);
    }
  }, [defaultBox, boxes]);
  // After joining a group, Groups asks for its box; switch once the box is listed (it can arrive a moment later).
  const wantedBox = useStateFlow(groups?.requestedBox ?? NO_BOX_REQUEST);
  useEffect(() => {
    if (wantedBox === null || !boxes.some((b) => b.id === wantedBox)) return;
    setBoxId(wantedBox);
    groups?.showBox(null);
  }, [wantedBox, boxes, groups, setBoxId]);
  const box = boxes.find((b) => b.id === boxId) ?? boxes[0]!;
  // A family box or a friend group's box: the same kind of box (FamilyBox), shown the same way.
  const friend = friends.find((g) => friendBoxId(g.id) === box.id) ?? null;
  const activeBox: FamilyBox | null = box.id === FAMILY_BOX_ID ? familyBox : (friend?.box ?? null);
  const isFamily = activeBox !== null;
  const boxLabel = friend !== null ? friend.family.name : 'the family box';
  const familyMembers = useStateFlow(activeBox?.members ?? NO_FAMILY_MEMBERS);
  // Every way of adding a recipe goes to the box showing (Todd, 2026-12-02); remembered on the phone too, for a recipe
  // shared in while Coquina was closed.
  useEffect(() => {
    showBox(boxRefOf(box.id, FAMILY_BOX_ID), data.settings, box.name, settled);
    showingBox.value = activeBox;
  }, [box.id, box.name, activeBox, data, settled]);
  const sharedBoxes = useMemo(() => boxes.filter((b) => b.id !== MY_BOX), [boxes]);
  const onShared = box.id !== MY_BOX;
  // The Me | Group button goes back to the shared box last looked at.
  const [lastShared, setLastShared] = useState<string | null>(null);
  useEffect(() => {
    if (onShared) setLastShared(box.id);
  }, [onShared, box.id]);
  const shared = useGroupRecipes(groups ?? NO_GROUPS, groups !== null && box.isGroup ? box.id : null);
  const familyItems = useStateFlow(activeBox !== null ? activeBox.items : NO_FAMILY_ITEMS);
  const familyByKey = useMemo(() => new Map(familyItems.map((x) => [x.key, x])), [familyItems]);
  // Todd (2026-12-01): family and group recipes look identical to your own, so their tiles carry your own marks
  // (stars, heart): the favorites filter and the stars sort work on them too. A group recipe's stars are your vote.
  const marks = useStateFlow(sharedMarks?.marks ?? NO_SHARED_MARKS);
  const fid = activeBox?.familyId ?? '';
  const familyRecipes = useMemo(
    () => familyItems.map((it) => SharedMarkKeys.apply(FamilyBoxLists.tileRecipe(it), marks.get(SharedMarkKeys.family(fid, it.key)) ?? NO_MARKS)),
    [familyItems, marks, fid],
  );
  const groupRecipes = useMemo(
    () => (box.isGroup ? shared.map((g) => SharedMarkKeys.apply(g.recipe, { ...(marks.get(SharedMarkKeys.group(box.id, g.recipe.id)) ?? NO_MARKS), rating: GroupRecipes.myVote(g, myUid) })) : []),
    [box.isGroup, box.id, shared, marks, myUid],
  );
  const recipes = useMemo((): Recipe[] | null => (isFamily ? familyRecipes : box.isGroup ? groupRecipes : own), [isFamily, familyRecipes, box.isGroup, groupRecipes, own]);
  const sort = useStateFlow(data.settings.librarySort);
  const [query, setQuery] = useState<RecipeSearchQuery>(RecipeSearchQueries.empty);
  const index = useMemo(() => new RecipeSearchIndex(), []);
  const finder = useMemo(() => new RecipeFinder(index), [index]);
  // Todd (2026-12-02): "sounds good filter by people in family or group". Who said Sounds good on each recipe of the box
  // showing (core plan/soundsGood.ts whoInBox): your Rate thumbs up on that box's cards, the family's or friend group's
  // Sounds good, a Cooking Class's from its vote copy. Rate's answers (and a friend group's wishes) are listened to only
  // while the Filters sheet is open or a Sounds good filter is on.
  const [sheetOpen, setSheetOpen] = useState(false);
  const soundsGoodOn = query.filters.some((f) => f.kind === 'SoundsGood');
  const needSoundsGood = (sheetOpen || soundsGoodOn) && myUid !== null;
  useEffect(() => {
    if (!needSoundsGood || court === null) return;
    const h = court.open();
    return () => h.close();
  }, [needSoundsGood, court]);
  const courtDays = useStateFlow(court?.days ?? NO_DAYS);
  const courtLoaded = useStateFlow(court?.loaded ?? NOT_ACTIVE);
  const familyNow = useStateFlow(family?.family ?? NO_FAMILY);
  const familyWishes = useStateFlow(family?.wishes ?? NO_WISHES);
  const blockedMap = useStateFlow(blocked ?? NO_BLOCKED);
  const friendId = friend?.id ?? null;
  const [friendWishes, setFriendWishes] = useState<readonly MealWish[]>([]);
  useEffect(() => {
    setFriendWishes([]);
    if (!needSoundsGood || friendId === null || family === null) return;
    const h = family.listenWishesOf(friendId, setFriendWishes);
    return () => h.close();
  }, [needSoundsGood, friendId, family]);
  const boxWishes = friend !== null ? friendWishes : isFamily ? (familyNow !== null && familyNow.id === fid ? familyWishes : []) : familyWishes;
  const who = useMemo((): ReadonlyMap<string, ReadonlySet<string>> => {
    if (!needSoundsGood) return NO_WHO;
    const blockedSet = new Set(blockedMap.keys());
    const raw = box.isGroup
      ? SoundsGood.whoInBox({ kind: 'group', groupId: box.id }, { me: myUid, days: courtDays, groupMarks: new Map(shared.flatMap((g) => (g.soundsGood !== undefined ? [[g.recipe.id, g.soundsGood] as const] : []))) })
      : SoundsGood.whoInBox(isFamily ? { kind: 'family', familyId: fid } : { kind: 'own' }, { me: myUid, days: courtDays, wishes: boxWishes });
    return SoundsGood.withoutBlocked(raw, blockedSet);
  }, [needSoundsGood, blockedMap, box.isGroup, box.id, myUid, courtDays, shared, isFamily, fid, boxWishes]);
  const soundsGoodPeople = useMemo((): SoundsGoodPerson[] => {
    if (!sheetOpen) return [];
    const names = new Map<string, string>();
    for (const w of boxWishes) if (w.wishedByName !== '') names.set(w.wishedBy, w.wishedByName);
    const members = friend !== null ? friend.family.members : box.isGroup ? (groups?.group(box.id)?.members ?? []) : (familyNow?.members ?? []);
    for (const m of members) if (m.name.trim() !== '') names.set(m.uid, m.name);
    return SoundsGood.people(who, myUid, names, new Set(blockedMap.keys()));
  }, [sheetOpen, boxWishes, friend, box.isGroup, box.id, groups, familyNow, who, myUid, blockedMap]);
  // The people belong to the box they were picked in: switching box drops them.
  useEffect(() => {
    setQuery((q) => (q.filters.some((f) => f.kind === 'SoundsGood') ? { ...q, filters: q.filters.filter((f) => f.kind !== 'SoundsGood') } : q));
  }, [box.id]);
  const result = useMemo(() => finder.find(recipes, query, who), [finder, recipes, query, who]);
  // The search text of every recipe (each step folded) is not needed to draw the list, and working it out for a big
  // box held the first draw up for half a second. It is made a few recipes at a time once the list is up, so the
  // first letter typed into the search box still answers at once. A search before it is finished makes the rest.
  useEffect(() => {
    if (recipes === null) return;
    let at = 0;
    let timer: ReturnType<typeof setTimeout>;
    const step = (): void => {
      at = index.warmFrom(recipes, at, WARM_PER_STEP);
      if (at < recipes.length) timer = setTimeout(step, WARM_GAP_MS);
    };
    timer = setTimeout(step, WARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, [index, recipes]);
  // Todd (2026-12-01): "in recipes, add a filter at the top for recipes where you have everything you need to make it".
  // Not offered with an empty pantry or with the Pantry feature hidden (Settings > Experience); not remembered, like
  // the other filters here. Worked out apart from the list (a big box froze an old "You can make"), only while it is on.
  // Family pantry (Todd 2026-12-01): the pantry the Pantry tab's Me | Family switch shows is the kitchen you cook in,
  // so Have everything checks that one (pantry/familyPantry.ts PantryPlaces).
  const pantrySide = useStateFlow(data.pantryPlaces.place).side;
  const pantryInUse = data.pantryPlaces.pantryFor(pantrySide);
  const pantry = useObserved<PantryItem[] | null>((cb) => pantryInUse.observe(cb), null, [pantryInUse]);
  const pantryHidden = useHidden(data).has('pantry');
  const haveEverythingOffered = !pantryHidden && pantry !== null && pantry.length > 0;
  const [haveEverythingOn, setHaveEverythingOn] = useState(false);
  const haveEverything = haveEverythingOn && haveEverythingOffered;
  const [ready, setReady] = useState<ReadonlySet<string> | null>(null);
  const runner = useMemo(() => new HaveEverythingRunner(setReady), []);
  useEffect(() => () => runner.stop(), [runner]);
  useEffect(() => {
    if (haveEverything && recipes !== null && pantry !== null) {
      setReady(null);
      runner.update(recipes, pantry);
    } else runner.stop();
  }, [haveEverything, recipes, pantry, runner]);
  const checking = haveEverything && ready === null;
  const shown = useMemo(
    () => sortRecipes(haveEverything ? (ready === null ? [] : HaveEverything.only(result.visible, ready)) : result.visible, sort),
    [result.visible, sort, haveEverything, ready],
  );
  // Todd (2026-12-02): what waits for the owner's approval comes first in the family box (top left), as faded tiles
  // that open with Accept / Reject; a member sees their own. On top whatever the sort and filters; typed search text
  // narrows them by title (core family/pendingTiles.ts). The banner line and the + menu's list stay as they were.
  const waitingList = useStateFlow(activeBox?.pending ?? NO_PENDING);
  const waitingOwner = useStateFlow(activeBox?.isOwner ?? NOT_ACTIVE);
  const waitingTiles = useMemo(() => (activeBox === null ? [] : PendingTiles.tiles(waitingList, familyItems, waitingOwner)), [activeBox, waitingList, familyItems, waitingOwner]);
  const waitingByKey = useMemo(() => new Map(waitingTiles.map((x) => [x.key, x])), [waitingTiles]);
  const grid = useMemo(() => PendingTiles.arrange(waitingTiles, shown, query.text), [waitingTiles, shown, query.text]);
  const [openWaiting, setOpenWaiting] = useState<PendingTile | null>(null);
  const openWaitingTile = useCallback((key: string) => setOpenWaiting(waitingByKey.get(key) ?? null), [waitingByKey]);

  const [width, setWidth] = useState(0);
  const cardWidth = (width - space.lg * 2 - GRID_GAP) / 2;
  const groupId = box.isGroup ? box.id : null;
  const open = useCallback(
    (id: string) => {
      if (isFamily) {
        const item = familyByKey.get(id);
        if (item !== undefined && activeBox !== null) onOpenFamilyBoxRecipe?.(item, activeBox);
      } else if (groupId !== null) onOpenGroupRecipe(groupId, id);
      else onOpen(id);
    },
    [isFamily, familyByKey, onOpenFamilyBoxRecipe, activeBox, groupId, onOpenGroupRecipe, onOpen],
  );
  // Todd (2026-12-01): Select on My box, then Select all / Add to family recipes / Move to family recipes.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState<string | null>(null);
  // Where picked recipes can go: the family box, then each friend group's box.
  const targets = useMemo(
    () => [
      ...(familyActive && familyBox !== null ? [{ box: familyBox, short: 'family', label: 'family recipes', title: 'the family box' }] : []),
      ...friends.map((g) => ({ box: g.box, short: g.family.name, label: g.family.name, title: g.family.name })),
    ],
    [familyActive, familyBox, friends],
  );
  const canSelect = targets.length > 0 && box.id === MY_BOX;
  const [sendPick, setSendPick] = useState<{ move: boolean } | null>(null);
  useEffect(() => {
    if (!canSelect) {
      setSelecting(false);
      setPicked(new Set());
    }
  }, [canSelect]);
  const toggle = useCallback((id: string) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  }), []);
  const send = (move: boolean, chosen: (typeof targets)[number] | null = null): void => {
    if (picked.size === 0 || sending !== null || targets.length === 0) return;
    // More than one place to send (the family and friend groups): a list to pick from (an Android alert holds 3).
    if (chosen === null && targets.length > 1) return setSendPick({ move });
    const target = chosen ?? targets[0]!;
    const ids = [...picked];
    const go = (): void => {
      setSending(`Sending 0 of ${ids.length}…`);
      target.box.add(ids, { move, onProgress: (done, total) => setSending(`Sending ${done} of ${total}…`) }).then(
        (sum) => {
          setSending(null);
          setSelecting(false);
          setPicked(new Set());
          Alert.alert(move ? `Moved to ${target.label}` : `Added to ${target.label}`, familySummary(sum, move, target.title));
        },
        (e: unknown) => {
          setSending(null);
          Alert.alert("Couldn't send them", e instanceof Error ? e.message : "That didn't work. Try again.");
        },
      );
    };
    if (!move) return go();
    Alert.alert(
      `Move ${ids.length} ${ids.length === 1 ? 'recipe' : 'recipes'} to ${target.label}?`,
      `They go into ${target.title} and leave your own box once its copy is saved. Any it already has stay in your box. You can pull them back any time.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Move', onPress: go },
      ],
    );
  };
  const renderItem = useCallback(
    ({ item }: { item: Recipe }) => {
      const w = waitingByKey.get(item.id);
      if (w !== undefined) return <RecipeCard recipe={item} width={cardWidth} onOpen={openWaitingTile} byline={w.byline} waiting={w.badge} />;
      return (
        <RecipeCard
          recipe={item}
          width={cardWidth}
          onOpen={selecting ? toggle : open}
          byline={isFamily ? familyByKey.get(item.id)?.addedByName : undefined}
          selected={selecting ? picked.has(item.id) : undefined}
        />
      );
    },
    [cardWidth, open, isFamily, familyByKey, selecting, picked, toggle, waitingByKey, openWaitingTile],
  );
  const [sortMenu, setSortMenu] = useState(false);
  // Todd (2026-12-01): "for Rate, just put the next 15 things in that don't have a star rating": the box showing, in
  // the order shown (so a search or filter narrows it too). The tiles already carry the person's own stars.
  const rateBoxName = isFamily ? boxLabel : box.isGroup ? box.name : 'My box';
  const openRate = (): void => {
    if (onFoodCourt === undefined) return;
    const byId = new Map(shared.map((g) => [g.recipe.id, g]));
    const cards: CourtCard[] = [];
    for (const r of shown) {
      if (isFamily) {
        const item = familyByKey.get(r.id);
        if (item !== undefined) cards.push(FoodCourtCards.family(fid, item, r));
      } else if (box.isGroup) {
        const g = byId.get(r.id);
        if (g !== undefined) cards.push(FoodCourtCards.group(box.id, box.name, g, r));
      } else cards.push(FoodCourtCards.own(r));
    }
    onFoodCourt(cards, rateBoxName);
  };
  // Todd (2026-12-01): "add remove and owner approval to the plus sign". On the family box the owner's + also offers
  // what waits for approval; everyone else's (and the owner's with nothing waiting) goes straight to adding.
  const familyOwner = useStateFlow(activeBox?.isOwner ?? NOT_ACTIVE);
  const familyPending = useStateFlow(activeBox?.pending ?? NO_PENDING);
  const [approvals, setApprovals] = useState(false);
  const plus = (): void => {
    // Only a class's teacher adds to it (Todd, 2026-12-02): anyone else's + adds a recipe to My box, and the add
    // screen says why ("Only the teacher adds recipes to <class>. It goes in My recipes instead.").
    if (box.isGroup) return groups?.canAddTo(box.id) === true && onGroupAdd !== undefined ? onGroupAdd(box.id, box.name) : onAdd(box.id);
    // A friend group's box: a new recipe goes straight in (Todd, 2026-12-02), or pick some from My box (Select, Add).
    if (friend !== null) {
      return Alert.alert(`Add to ${friend.family.name}`, undefined, [
        { text: 'Add a recipe', onPress: () => onAdd(boxRefOf(box.id, FAMILY_BOX_ID)) },
        { text: 'Pick from My box', onPress: () => (setBoxId(MY_BOX), setSelecting(true)) },
        { text: 'Cancel', style: 'cancel' },
      ]);
    }
    if (!isFamily || !familyOwner || familyPending.length === 0) return onAdd(isFamily ? 'family' : '');
    Alert.alert('Family box', undefined, [
      { text: 'Add a recipe', onPress: () => onAdd('family') },
      { text: `Waiting for approval (${familyPending.length})`, onPress: () => setApprovals(true) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };
  // Todd (2026-12-01): "long press the group button in the top should pull up a list of groups". A tap still
  // switches Me <-> Group; a long press lists My box, the family box and every group's box to jump straight to one.
  const [boxMenu, setBoxMenu] = useState(false);

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Recipes"
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginRight: space.sm }}>
            {onCollection !== undefined && boxId === MY_BOX && (
              <Pressable onPress={onCollection} accessibilityRole="button" accessibilityLabel="My collection: dashboard and time machine" hitSlop={8} style={styles.barIcon}>
                <Icon name="insights_rounded" size={28} color={ON_BRAND} />
              </Pressable>
            )}
            <Pressable onPress={onAccount} accessibilityRole="button" accessibilityLabel="Settings" hitSlop={8} style={styles.barIcon}>
              <Icon name="settings_outlined" size={28} color={ON_BRAND} />
            </Pressable>
            {/* Todd (2026-12-01): the name circle went (it only opened Settings, like the gear); in its place one
                button switches between your own recipes (Me) and the shared ones (Group: the family box and each
                group's box, picked by a long press on this button). */}
            {sharedBoxes.length > 0 && (
              <Pressable
                onPress={() => setBoxId(onShared ? MY_BOX : (lastShared !== null && sharedBoxes.some((b) => b.id === lastShared) ? lastShared : sharedBoxes[0]!.id))}
                onLongPress={() => setBoxMenu(true)}
                accessibilityRole="button"
                accessibilityLabel={onShared ? 'Showing group recipes. Tap to show your own.' : 'Showing your recipes. Tap to show group recipes.'}
                accessibilityHint="Long press to pick a group"
                accessibilityActions={[{ name: 'longpress', label: 'Pick a group' }]}
                onAccessibilityAction={(e) => e.nativeEvent.actionName === 'longpress' && setBoxMenu(true)}
                hitSlop={8}
                style={[styles.mePill, { backgroundColor: 'rgba(0,0,0,0.18)' }]}
              >
                <Icon name={onShared ? 'groups_rounded' : 'person_rounded'} size={22} color={ON_BRAND} />
                <Text style={{ color: ON_BRAND, fontWeight: '800', fontSize: 16 }}>{onShared ? 'Group' : 'Me'}</Text>
              </Pressable>
            )}
          </View>
        }
      />
      <SearchControls
        result={result}
        query={query}
        setQuery={setQuery}
        shownCount={shown.length}
        haveEverything={haveEverythingOffered ? { on: haveEverythingOn, toggle: () => setHaveEverythingOn(!haveEverythingOn) } : null}
        soundsGood={myUid === null ? null : { people: soundsGoodPeople, loading: court !== null && !courtLoaded }}
        onSheet={setSheetOpen}
      />
      {/* Rate made this row one item longer: a 320 dp phone gets tighter gaps so it still fits. */}
      <View style={[styles.sortRow, narrowScreen && { gap: space.sm }]}>
        <Text style={{ color: t.onSurfaceVariant, flex: 1 }} numberOfLines={1}>
          {checking ? 'Checking your pantry…' : `${shown.length} ${shown.length === 1 ? 'recipe' : 'recipes'}`}
        </Text>
        {/* Todd's ask (2026-11-30): a real button for the sort, which opens the choices instead of cycling them. */}
        <Pressable onPress={() => setSortMenu(true)} accessibilityRole="button" accessibilityLabel={`Sort: ${LibrarySorts.label(sort)}. Tap to change.`} hitSlop={8} style={styles.sortButton}>
          <Icon name="swap_vert_rounded" size={18} color={t.primary} />
          <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>
            {SORT_SHORT[sort]}
          </Text>
        </Pressable>
        {/* Todd (2026-12-01): "drop the icon, and put it in line with recent and just call it 'Rate'": thumbs up or
            down on recipes from your box, family and groups, about 15 a round (Todd, same day: thumbs only, no swipes). */}
        {onFoodCourt !== undefined && !selecting && (
          <Pressable onPress={openRate} accessibilityRole="button" accessibilityLabel={`Rate recipes in ${rateBoxName} that have no stars yet`} hitSlop={8} style={styles.sortButton}>
            <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>Rate</Text>
          </Pressable>
        )}
        {canSelect && !selecting && (
          <Pressable onPress={() => setSelecting(true)} accessibilityRole="button" hitSlop={8}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Icon name="check_circle_rounded" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontWeight: '700' }}>Select</Text>
            </View>
          </Pressable>
        )}
        {/* Tidy up works on the box showing (Todd, 2026-12-01: "tidy up doesn't seem to work in family/group"). Not on a
            friend group's box yet. */}
        {friend === null && (
        <Pressable
          onPress={() => onTidyUp(isFamily ? { kind: 'family' } : box.isGroup ? { kind: 'group', id: box.id, name: box.name } : undefined)}
          accessibilityRole="button"
          accessibilityLabel={isFamily ? 'Tidy up the family box' : box.isGroup ? `Tidy up your recipes in ${box.name}` : 'Tidy up'}
          hitSlop={8}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Icon name="auto_fix_high_rounded" size={18} color={t.primary} />
            <Text style={{ color: t.primary, fontWeight: '700' }}>Tidy up</Text>
          </View>
        </Pressable>
        )}
      </View>
      {isFamily && <FamilyBoxNote members={familyMembers} />}
      {activeBox !== null && <FamilyPendingRow familyBox={activeBox} />}
      {recipes !== null && recipes.length === 0 && grid.length === 0 ? (
        friend !== null ? (
          <Empty title={`Nothing in ${friend.family.name} yet`} body={`Open My box, tap Select, pick recipes (or Select all) and tap Add to ${friend.family.name}.`} />
        ) : isFamily ? (
          <Empty title="Nothing in the family box yet" body="Open My box, tap Select, pick recipes (or Select all) and tap Add to family." />
        ) : box.isGroup ? (
          <Empty
            title={`Nothing in ${box.name} yet`}
            body={groups?.canAddTo(box.id) === true ? 'No recipes shared yet. Open the group in Groups and tap Share recipes to add some of yours.' : `No recipes yet. ${Groups.TEACHER_ONLY}`}
          />
        ) : (
          <Empty title="Your recipe box is empty" body="Recipes you add or import show up here." />
        )
      ) : (
        <FlatList
          data={grid}
          keyExtractor={(r) => r.id}
          numColumns={2}
          columnWrapperStyle={{ gap: GRID_GAP, paddingHorizontal: space.lg }}
          contentContainerStyle={{ paddingBottom: 96, gap: space.lg }}
          // Hidden under another screen it lays out at width 0: keep the last real width, or every card re-renders.
          onLayout={(e) => {
            const w = e.nativeEvent.layout.width;
            if (w > 0) setWidth(w);
          }}
          renderItem={renderItem}
          initialNumToRender={8}
          maxToRenderPerBatch={6}
          windowSize={7}
          removeClippedSubviews
        />
      )}
      {selecting ? (
        <View style={[styles.selectBar, { backgroundColor: t.surfaceContainer, borderTopColor: t.outlineVariant, paddingBottom: navBarInset + space.sm }]}>
          {sending !== null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 }}>
              <ActivityIndicator color={t.primary} />
              <Text style={{ color: t.onSurface }}>{sending}</Text>
            </View>
          ) : (
            <>
              <Text style={{ color: t.onSurface, fontWeight: '700' }}>{picked.size} picked</Text>
              <View style={styles.selectRow}>
                <SelectButton label={picked.size === shown.length && shown.length > 0 ? 'Clear' : `Select all (${shown.length})`} onPress={() => setPicked(picked.size === shown.length ? new Set() : new Set(shown.map((r) => r.id)))} />
                <SelectButton label={targets.length === 1 ? `Add to ${targets[0]!.short}` : 'Add to…'} primary disabled={picked.size === 0} onPress={() => send(false)} />
                <SelectButton label={targets.length === 1 ? `Move to ${targets[0]!.short}` : 'Move to…'} disabled={picked.size === 0} onPress={() => send(true)} />
                <SelectButton label="Done" onPress={() => { setSelecting(false); setPicked(new Set()); }} />
              </View>
            </>
          )}
        </View>
      ) : (
        <Pressable onPress={plus} accessibilityRole="button" accessibilityLabel={isFamily ? `Add a recipe to ${boxLabel}` : 'Add a recipe'} style={[styles.fab, { backgroundColor: t.primary }]}>
          <Icon name="add_rounded" size={shortScreen ? 30 : 34} color={t.onPrimary} />
        </Pressable>
      )}
      {activeBox !== null && familyOwner && <FamilyPendingSheet visible={approvals} familyBox={activeBox} pending={familyPending} onClose={() => setApprovals(false)} />}
      <PendingRecipeSheet tile={openWaiting} familyBox={activeBox} owner={waitingOwner} data={data} onClose={() => setOpenWaiting(null)} />
      <PickMenu
        visible={sendPick !== null}
        title={sendPick?.move === true ? 'Move them to' : 'Add them to'}
        options={targets.map((x, i) => ({ value: String(i), label: x.label }))}
        selected={null}
        onPick={(i) => {
          const move = sendPick?.move === true;
          const x = targets[Number(i)];
          setSendPick(null);
          if (x !== undefined) send(move, x);
        }}
        onClose={() => setSendPick(null)}
      />
      <PickMenu
        visible={sortMenu}
        title="Sort by"
        options={LIBRARY_SORTS.map((s) => ({ value: s, label: LibrarySorts.label(s) }))}
        selected={sort}
        onPick={(s) => data.settings.setLibrarySort(s)}
        onClose={() => setSortMenu(false)}
      />
      <PickMenu
        visible={boxMenu}
        title="Show recipes from"
        options={boxes.map((b) => ({ value: b.id, label: b.id === MY_BOX ? 'Me (my recipes)' : b.name }))}
        selected={box.id}
        onPick={(id) => setBoxId(id)}
        onClose={() => setBoxMenu(false)}
      />
    </View>
  );
}

/** The sort button's own words; the menu uses LibrarySorts.label in full. */
const SORT_SHORT: Record<LibrarySort, string> = { recent: 'Recent', alphabetical: 'A–Z', stars: 'Rating', cookTime: 'Cook time' };

const GRID_GAP = space.lg;
/** Warming the search index: a short wait for the first draw, then a few recipes between frames. */
const WARM_AFTER_MS = 400;
const WARM_PER_STEP = 12;
const WARM_GAP_MS = 24;
const MAX_INGREDIENT_CHIPS = 40;

/** Todd's ask (2026-11-30, second pass): the Filters button and the Favorites heart sit either side of the search box,
 * and the "Ingredients" / "Meal name" ticks stay out of the way until someone taps into search. They slide down under
 * the box then, and stay while the box has text. The hint says which field a lone tick limits the search to. Every
 * other filter is in the Filters sheet; the sort is the button on the count line below. */
function SearchControls({
  result,
  query,
  setQuery,
  shownCount,
  haveEverything,
  soundsGood,
  onSheet,
}: {
  result: RecipeSearchResult;
  query: RecipeSearchQuery;
  setQuery: (q: RecipeSearchQuery) => void;
  shownCount: number;
  /** The one-tap "Have everything" chip under the search box; null hides it (empty pantry, or Pantry hidden). */
  haveEverything: { on: boolean; toggle: () => void } | null;
  /** The Filters sheet's Sounds good section (null while signed out: no section). */
  soundsGood: SoundsGoodSection | null;
  /** The sheet opened or closed (Recipes listens for who said Sounds good only while it is open). */
  onSheet?: (open: boolean) => void;
}) {
  const t = useTheme();
  const [sheet, setSheetState] = useState(false);
  const setSheet = (open: boolean): void => {
    setSheetState(open);
    onSheet?.(open);
  };
  const [focused, setFocused] = useState(false);
  // Guessing every recipe's protein reads all their ingredients: only while the Filters sheet is open, not again for
  // every recipe saved or synced while the list is merely on screen (or kept alive under another screen).
  const proteins = useMemo(() => {
    if (!sheet) return [];
    const present = new Set((result.all ?? []).map((r) => ProteinGuess.of(r)));
    return ProteinGuess.names.filter((n) => present.has(n));
  }, [sheet, result.all]);
  const favorites = RecipeSearchQueries.has(query, RecipeFilters.favorites);
  const count = RecipeSearchQueries.filterCount(query);
  const hint = query.fields.length === 1 ? (query.fields[0] === 'INGREDIENTS' ? 'Search by ingredient' : 'Search by meal name') : 'Search recipes';

  const showTicks = focused || query.text !== '';
  const [reveal] = useState(() => new Animated.Value(showTicks ? 1 : 0));
  useEffect(() => {
    // Height can't use the native driver; at 180 ms over one short row it stays smooth and the list glides, not jumps.
    Animated.timing(reveal, { toValue: showTicks ? 1 : 0, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
  }, [showTicks, reveal]);

  return (
    <>
      <View style={styles.searchRow}>
        <Pressable
          onPress={() => setSheet(true)}
          accessibilityRole="button"
          accessibilityLabel={count === 0 ? 'Filters' : `Filters, ${count} on`}
          style={[styles.squareButton, { borderColor: count > 0 ? t.primary : t.outline, backgroundColor: count > 0 ? t.primaryContainer : 'transparent' }]}
        >
          <Icon name="tune_rounded" size={24} color={count > 0 ? t.onPrimaryContainer : t.onSurfaceVariant} />
          {count > 0 && (
            <View style={[styles.badge, { backgroundColor: t.primary }]}>
              <Text style={{ color: t.onPrimary, fontSize: 11, fontWeight: '800' }}>{count}</Text>
            </View>
          )}
        </Pressable>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <View style={styles.searchIcon} pointerEvents="none">
            <Icon name="search_rounded" size={22} color={t.onSurfaceVariant} />
          </View>
          <TextInput
            value={query.text}
            onChangeText={(text) => setQuery({ ...query, text })}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={hint}
            placeholderTextColor={t.onSurfaceVariant}
            accessibilityLabel={hint}
            style={[styles.search, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
            returnKeyType="search"
          />
        </View>
        <Pressable
          onPress={() => setQuery(RecipeSearchQueries.toggle(query, RecipeFilters.favorites))}
          accessibilityRole="button"
          accessibilityLabel={favorites ? 'Showing favorites only. Tap to show all.' : 'Show favorites only'}
          accessibilityState={{ selected: favorites }}
          hitSlop={6}
          style={styles.heartButton}
        >
          <Icon name={favorites ? 'favorite_rounded' : 'favorite_border_rounded'} size={28} color={favorites ? BRAND : t.onSurfaceVariant} />
        </Pressable>
      </View>
      {haveEverything !== null && (
        <View style={styles.readyRow}>
          <Pressable
            onPress={haveEverything.toggle}
            accessibilityRole="button"
            accessibilityLabel={haveEverything.on ? 'Showing only recipes you have everything for. Tap to show all.' : 'Show only recipes you have everything for'}
            accessibilityState={{ selected: haveEverything.on }}
            style={[styles.readyChip, { borderColor: haveEverything.on ? t.primary : t.outlineVariant, backgroundColor: haveEverything.on ? t.primaryContainer : t.surface }]}
          >
            <Icon name="check_circle_rounded" size={18} color={haveEverything.on ? t.onPrimaryContainer : t.onSurfaceVariant} />
            <Text style={{ color: haveEverything.on ? t.onPrimaryContainer : t.onSurface, fontSize: 14 }}>Have everything</Text>
          </Pressable>
        </View>
      )}
      <Animated.View
        style={{ height: reveal.interpolate({ inputRange: [0, 1], outputRange: [0, TICKS_HEIGHT] }), opacity: reveal, overflow: 'hidden' }}
        pointerEvents={showTicks ? 'auto' : 'none'}
        accessibilityElementsHidden={!showTicks}
        importantForAccessibility={showTicks ? 'auto' : 'no-hide-descendants'}
      >
        <View style={styles.ticks}>
          {SEARCH_FIELDS.map((f) => {
            const on = query.fields.includes(f);
            return (
              <Pressable key={f} onPress={() => setQuery(RecipeSearchQueries.toggleField(query, f))} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.tick}>
                <Checkbox checked={on} />
                <Text style={{ color: t.onSurface, fontSize: 16 }} numberOfLines={1}>
                  {searchFieldLabel(f)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Animated.View>
      <FiltersSheet visible={sheet} result={result} query={query} setQuery={setQuery} shownCount={shownCount} proteins={proteins} soundsGood={soundsGood} onClose={() => setSheet(false)} />
    </>
  );
}

const TICKS_HEIGHT = 48;

/** The people the Sounds good section offers (Anyone, You, then everyone else who said Sounds good in the box). */
interface SoundsGoodSection {
  readonly people: readonly SoundsGoodPerson[];
  /** Your Rate answers are still on their way. */
  readonly loading: boolean;
}

/** Flutter's filters_panel.dart, in Todd's order (2026-11-30): Course, Ease, Time, Protein, Lifestyle, Ingredient
 * (with its own search) and Tags, the last two folded shut until tapped. "Clear all" keeps only Favorites (the heart
 * on the main row), and the button says how many recipes match. Ease and Time hold one choice each (tap again to take
 * it off); Protein can be several at once, meaning any of them. */
function FiltersSheet({ visible, result, query, setQuery, shownCount, proteins, soundsGood, onClose }: { visible: boolean; result: RecipeSearchResult; query: RecipeSearchQuery; setQuery: (q: RecipeSearchQuery) => void; shownCount: number; proteins: readonly string[]; soundsGood: SoundsGoodSection | null; onClose: () => void }) {
  const t = useTheme();
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({ Ingredient: false, Tags: false });
  const isOpen = (title: string): boolean => open[title] ?? true;
  const toggle = (f: RecipeFilter): void => setQuery(RecipeSearchQueries.toggle(query, f));
  // Todd (2026-12-01): Clear all also empties the search box and closes the sheet. Favorites (the heart on the main
  // row, not in this sheet) stays as it was.
  const clearAll = (): void => {
    setQuery({ ...query, text: '', filters: query.filters.filter((f) => f.kind === 'Favorites') });
    onClose();
  };
  const one = (f: RecipeFilter): FilterChipUi => ({ filter: f, label: '', selected: RecipeSearchQueries.has(query, f) });
  const easeChips: FilterChipUi[] = [...EASE_LEVELS].reverse().map((l) => ({ ...one(RecipeFilters.ease(l)), label: EaseLevels.label(l) }));
  const timeChips: FilterChipUi[] = TIME_BUCKETS.map((b) => ({ ...one(RecipeFilters.time(b)), label: `${TimeBuckets.label(b)} (${TimeBuckets.note(b).toLowerCase()})` }));
  const pickOne = (c: FilterChipUi): void => setQuery(RecipeSearchQueries.setOne(query, c.filter.kind, c.selected ? null : c.filter));
  const pickedProteins = query.filters.flatMap((f) => (f.kind === 'Protein' ? [f.name] : []));
  const proteinChips: FilterChipUi[] = [...proteins, ...pickedProteins.filter((n) => !proteins.includes(n))].map((n) => ({
    filter: RecipeFilters.protein(n),
    label: n,
    selected: pickedProteins.includes(n),
  }));
  const needle = find.trim().toLowerCase();
  const ingredients = result.ingredientChips.filter((c) => c.selected || needle === '' || c.label.toLowerCase().includes(needle));
  const shownIngredients = [...ingredients.filter((c) => c.selected), ...ingredients.filter((c) => !c.selected)].slice(0, MAX_INGREDIENT_CHIPS);
  const tags = result.chips.filter((c) => c.filter.kind !== 'Favorites');
  // Todd (2026-12-02): "sounds good filter by people in family or group". Several people mean any of them.
  const pickedPeople = query.filters.flatMap((f) => (f.kind === 'SoundsGood' ? [f] : []));
  const peopleChips: FilterChipUi[] = soundsGood === null ? [] : [
    ...soundsGood.people.map((p) => ({ ...one(RecipeFilters.soundsGood(p.uid, p.name)), label: p.name })),
    ...pickedPeople.filter((f) => f.kind === 'SoundsGood' && !soundsGood.people.some((p) => p.uid === f.uid)).map((f) => ({ filter: f, label: f.kind === 'SoundsGood' ? f.name : '', selected: true })),
  ];
  /** A section's heading folds it open or shut; shut, it still says how many of its choices are on. */
  const heading = (title: string, on: number) => {
    const shown = isOpen(title);
    return (
      <Pressable
        onPress={() => setOpen({ ...open, [title]: !shown })}
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }}
        accessibilityLabel={`${title}${on > 0 ? `, ${on} on` : ''}`}
        style={styles.sectionHead}
      >
        <Text style={[display.section, { color: t.onSurface, flex: 1 }]}>
          {title.toUpperCase()}
          {on > 0 ? ` · ${on}` : ''}
        </Text>
        <Icon name={shown ? 'expand_less_rounded' : 'expand_more_rounded'} size={26} color={t.onSurfaceVariant} />
      </Pressable>
    );
  };
  const section = (title: string, chips: readonly FilterChipUi[], empty?: string, onPick: (c: FilterChipUi) => void = (c) => toggle(c.filter)) => (
    <View style={{ gap: space.sm, marginTop: space.lg }}>
      {heading(title, chips.filter((c) => c.selected).length)}
      {!isOpen(title) ? null : chips.length === 0 && empty !== undefined ? (
        <Text style={{ color: t.onSurfaceVariant }}>{empty}</Text>
      ) : (
        <View style={styles.wrap}>
          {chips.map((c) => (
            <Chip key={`${RecipeFilters.toString(c.filter)}:${c.label}`} label={c.label} selected={c.selected} onPress={() => onPick(c)} />
          ))}
        </View>
      )}
    </View>
  );
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: t.surface }]}>
        <View style={styles.sheetHead}>
          <Text style={[display.sheetTitle, { color: t.onSurface, flex: 1 }]}>FILTERS</Text>
          <Pressable onPress={clearAll} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary, fontWeight: '700', fontSize: 16 }}>Clear all</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
          {section('Course', result.courseChips)}
          {soundsGood !== null && section('Sounds good', peopleChips, soundsGood.loading ? 'Checking…' : 'Nobody has said Sounds good on these yet. Thumbs up in Rate adds yours.')}
          {section('Ease', easeChips, undefined, pickOne)}
          {section('Time', timeChips, undefined, pickOne)}
          {section('Protein', proteinChips, 'No recipes in your box yet')}
          {section('Lifestyle', result.dietChips)}
          <View style={{ gap: space.sm, marginTop: space.lg }}>
            {heading('Ingredient', result.ingredientChips.filter((c) => c.selected).length)}
            {!isOpen('Ingredient') ? null : result.ingredientChips.length === 0 ? (
              <Text style={{ color: t.onSurfaceVariant }}>No ingredients in your recipes yet</Text>
            ) : (
              <>
                <TextInput value={find} onChangeText={setFind} placeholder="Find an ingredient" placeholderTextColor={t.onSurfaceVariant} accessibilityLabel="Find an ingredient" style={[styles.find, { backgroundColor: t.surfaceContainer, color: t.onSurface }]} />
                {shownIngredients.length === 0 ? (
                  <Text style={{ color: t.onSurfaceVariant }}>None of your recipes use that</Text>
                ) : (
                  <View style={styles.wrap}>
                    {shownIngredients.map((c) => (
                      <Chip key={c.label} label={c.label} selected={c.selected} onPress={() => toggle(c.filter)} />
                    ))}
                  </View>
                )}
              </>
            )}
          </View>
          {section('Tags', tags)}
        </ScrollView>
        <View style={{ padding: space.lg }}>
          <Pressable onPress={onClose} accessibilityRole="button" style={[styles.showButton, { backgroundColor: t.primary }]}>
            <Text style={{ color: t.onPrimary, fontWeight: '800', fontSize: 17 }}>{shownCount === 0 ? 'No recipes match' : `Show ${shownCount} ${shownCount === 1 ? 'recipe' : 'recipes'}`}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** Flutter's library card (lib/features/library): the photo (or letter tile) square with 14 pt corners, the stars on
 * a white pill over its bottom-left corner, then the title in extra-bold and "55 min · Serves 4" under a clock. */
/** Under the Family chip: what to do with the family box. Who added how many is on the group's page, not here (Todd,
 * 2026-12-02: "on recipes page don't show how many recipes everyone has added, I just mean in the groups page"). */
function FamilyBoxNote({ members }: { members: readonly FamilyBoxMember[] }) {
  const t = useTheme();
  const text = members.some((m) => m.count !== null)
    ? 'Tap a recipe to look, then pull a copy into your box.'
    : 'The family\'s own recipe box. Add recipes from My box with Select.';
  return <Text style={{ color: t.onSurfaceVariant, paddingHorizontal: space.lg, paddingBottom: space.sm }}>{text}</Text>;
}

const NO_PENDING = new MutableStateFlow<readonly PendingFamilyRecipe[]>([]);
const NO_SHARED_MARKS = new MutableStateFlow<ReadonlyMap<string, PersonalMarks>>(new Map());

/** Todd (2026-12-01): the owner approves everything that comes in. The owner sees "N waiting for your approval" and opens
 * the list (approve or decline some or all); a member sees how many of theirs wait. */
function FamilyPendingRow({ familyBox }: { familyBox: FamilyBox }) {
  const t = useTheme();
  const pending = useStateFlow(familyBox.pending ?? NO_PENDING);
  const owner = useStateFlow(familyBox.isOwner);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void familyBox.refreshPending();
  }, [familyBox]);
  if (pending.length === 0) return null;
  if (!owner) {
    return (
      <Text style={{ color: t.onSurfaceVariant, paddingHorizontal: space.lg, paddingBottom: space.sm }}>
        {pending.length} of yours {pending.length === 1 ? 'is' : 'are'} waiting for the family owner&apos;s approval.
      </Text>
    );
  }
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" style={[styles.pendingRow, { backgroundColor: t.primaryContainer }]}>
        <Icon name="check_circle_rounded" size={20} color={t.onPrimaryContainer} />
        <Text style={{ color: t.onPrimaryContainer, fontWeight: '700', flex: 1 }}>
          {pending.length} waiting for your approval
        </Text>
        <Text style={{ color: t.onPrimaryContainer, fontWeight: '700' }}>Review</Text>
      </Pressable>
      <FamilyPendingSheet visible={open} familyBox={familyBox} pending={pending} onClose={() => setOpen(false)} />
    </>
  );
}

export function FamilyPendingSheet({ visible, familyBox, pending, onClose }: { visible: boolean; familyBox: FamilyBox; pending: readonly PendingFamilyRecipe[]; onClose: () => void }) {
  const t = useTheme();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const go = (approve: boolean, all: boolean): void => {
    if (busy || (!all && picked.size === 0)) return;
    setBusy(true);
    familyBox.decide(all ? { all: true, approve } : { ids: [...picked], approve }).then(
      (r) => {
        setBusy(false);
        setPicked(new Set());
        const bits: string[] = [];
        if (r.approved > 0) bits.push(`${r.approved} added to the family box.`);
        if (r.declined > 0) bits.push(`${r.declined} declined.`);
        if (r.duplicates.length > 0) bits.push(`Already in the family box, so not added again: ${r.duplicates.slice(0, 3).join(', ')}${r.duplicates.length > 3 ? ` and ${r.duplicates.length - 3} more` : ''}.`);
        Alert.alert(approve ? 'Approved' : 'Declined', bits.join(' ') || 'Done.');
      },
      (e: unknown) => {
        setBusy(false);
        Alert.alert("Couldn't do that", e instanceof Error ? e.message : "That didn't work. Try again.");
      },
    );
  };
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: t.background }}>
        <View style={[styles.pendingHead, { borderBottomColor: t.outlineVariant }]}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800', flex: 1 }}>Waiting for approval ({pending.length})</Text>
          <Pressable onPress={onClose} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: t.primary, fontWeight: '700' }}>Close</Text>
          </Pressable>
        </View>
        <FlatList
          data={pending as PendingFamilyRecipe[]}
          keyExtractor={(p) => p.id}
          contentContainerStyle={{ paddingBottom: 160 }}
          renderItem={({ item }) => {
            const on = picked.has(item.id);
            return (
              <Pressable
                onPress={() => setPicked((p) => {
                  const n = new Set(p);
                  if (n.has(item.id)) n.delete(item.id);
                  else n.add(item.id);
                  return n;
                })}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                style={[styles.pendingItem, { borderBottomColor: t.outlineVariant }]}
              >
                <Checkbox checked={on} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurface, fontWeight: '700' }}>{item.title}</Text>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                    {item.edit === true ? 'A change from ' : 'From '}{item.submittedByName}{item.move ? ' (moving it out of their box)' : ''}{item.ph ? ' · with photo' : ''}
                  </Text>
                </View>
              </Pressable>
            );
          }}
        />
        <View style={[styles.selectBar, { backgroundColor: t.surfaceContainer, borderTopColor: t.outlineVariant, paddingBottom: navBarInset + space.sm }]}>
          {busy ? (
            <ActivityIndicator color={t.primary} />
          ) : (
            <View style={styles.selectRow}>
              <SelectButton label={`Approve (${picked.size})`} primary disabled={picked.size === 0} onPress={() => go(true, false)} />
              <SelectButton label={`Decline (${picked.size})`} disabled={picked.size === 0} onPress={() => go(false, false)} />
              <SelectButton label="Approve all" onPress={() => go(true, true)} />
              <SelectButton label="Decline all" onPress={() => Alert.alert('Decline all?', `${pending.length} recipes won't go into the family box. They stay in their senders' boxes.`, [{ text: 'Cancel', style: 'cancel' }, { text: 'Decline all', style: 'destructive', onPress: () => go(false, true) }])} />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

/** What an add or move did, in a sentence or two. */
function familySummary(sum: AddSummary, move: boolean, where = 'the family box'): string {
  const parts: string[] = [];
  const n = (k: number, w: string): string => `${k} ${k === 1 ? 'recipe' : 'recipes'} ${w}`;
  if (sum.added > 0) parts.push(n(sum.added, `added to ${where}.`));
  if (sum.updated > 0) parts.push(n(sum.updated, `updated in ${where} (you'd added them before).`));
  // Todd (2026-12-02): "moving to family box should move everything": the mover's own part goes along (server
  // functions/lib/moveCarry.js), so say so.
  if (sum.pending > 0) parts.push(`${n(sum.pending, "sent to the family's owner for approval.")}${move ? ' They leave your box once approved, with your stars, notes and cook history.' : ''}`);
  if (move && sum.moved > 0) parts.push(`${n(sum.moved, 'moved out of your box.')} Your stars, notes and cook history went with ${sum.moved === 1 ? 'it' : 'them'}.`);
  if (move && sum.photoKept.length > 0) {
    parts.push(`${n(sum.photoKept.length, 'stayed in your box too')} because their photos aren't backed up yet (Account, Photo backup). Move them again once it finishes.`);
  }
  if (sum.duplicates.length > 0) {
    const shown = sum.duplicates.slice(0, 3).join(', ');
    const more = sum.duplicates.length > 3 ? ` and ${sum.duplicates.length - 3} more` : '';
    parts.push(`Already in ${where} from someone else, so skipped${move ? ' and kept in your box' : ''}: ${shown}${more}.`);
  }
  if (sum.failed > 0) parts.push(`${sum.failed} didn't go. Try those again.`);
  return parts.join(' ') || 'Nothing to send.';
}

function SelectButton({ label, onPress, primary = false, disabled = false }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[styles.selectButton, { backgroundColor: primary ? t.primary : 'transparent', borderColor: primary ? t.primary : t.outline, opacity: disabled ? 0.45 : 1 }]}
    >
      <Text style={{ color: primary ? t.onPrimary : t.onSurface, fontWeight: '700' }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** [waiting]: the badge of a recipe waiting for the owner's approval (Todd, 2026-12-02: "lighter colored"); the tile is
 * faded and the badge sits over its top-left corner. */
const RecipeCard = memo(function RecipeCard({ recipe, width, onOpen, byline, selected, waiting }: { recipe: Recipe; width: number; onOpen: (id: string) => void; byline?: string | undefined; selected?: boolean | undefined; waiting?: string | undefined }) {
  const onPress = (): void => onOpen(recipe.id);
  const t = useTheme();
  const time = minutes(recipe);
  const meta = [time, recipe.servings !== null && recipe.servings > 0 ? `Serves ${recipe.servings}` : null].filter((x) => x !== null).join(' · ');
  if (width <= 0) return <View style={{ flex: 1 }} />;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={waiting !== undefined ? `${recipe.title}, ${waiting}` : recipe.title} style={({ pressed }) => ({ width, opacity: pressed ? 0.85 : 1 })}>
      <View>
        <View style={waiting !== undefined ? styles.faded : undefined}>
          <RecipeTile recipe={recipe} size={width} />
        </View>
        {waiting !== undefined && (
          <View style={[styles.waiting, { backgroundColor: t.surface, borderColor: t.primary }]}>
            <Icon name="schedule_rounded" size={15} color={t.primary} />
            <Text style={{ color: t.primary, fontSize: 13, fontWeight: '800' }} numberOfLines={1}>
              {waiting}
            </Text>
          </View>
        )}
        {selected !== undefined && (
          <View style={[styles.pick, { backgroundColor: selected ? t.primary : 'rgba(255,255,255,0.92)', borderColor: t.primary }]} accessibilityLabel={selected ? 'Picked' : 'Not picked'}>
            {selected && <Icon name="check_rounded" size={22} color={t.onPrimary} />}
          </View>
        )}
        {recipe.favorite && (
          <View style={[styles.heart, { backgroundColor: 'rgba(255,255,255,0.92)' }]}>
            <Icon name="favorite_rounded" size={18} color={BRAND} />
          </View>
        )}
        {recipe.rating !== null && recipe.rating > 0 && (
          <View style={[styles.stars, { backgroundColor: 'rgba(255,255,255,0.92)' }]} accessibilityLabel={`${recipe.rating} stars`}>
            {Array.from({ length: recipe.rating }, (_, i) => (
              <Icon key={i} name="star_rounded" size={17} color={BRAND} />
            ))}
          </View>
        )}
      </View>
      <Text style={[styles.title, { color: waiting !== undefined ? t.onSurfaceVariant : t.onSurface }]} numberOfLines={2}>
        {recipe.title}
      </Text>
      {byline !== undefined && (
        <Text style={{ color: t.primary, fontSize: 14, fontWeight: '700' }} numberOfLines={1}>
          {byline}
        </Text>
      )}
      {meta !== '' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {time !== null && <Icon name="schedule_rounded" size={16} color={t.onSurfaceVariant} />}
          {/* flexShrink: ends in "..." inside its own card on a narrow phone or with large text, instead of running into
              the card beside it. */}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 15, flexShrink: 1 }} numberOfLines={1}>
            {meta}
          </Text>
        </View>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pendingRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginHorizontal: space.lg, marginBottom: space.sm, padding: space.md, borderRadius: 12 },
  pendingItem: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1 },
  pendingHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingTop: space.xl * 2, paddingBottom: space.md, borderBottomWidth: 1 },
  selectBar: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: 1, paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm },
  selectRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  selectButton: { minHeight: 40, paddingHorizontal: 14, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  faded: { opacity: 0.45 },
  waiting: { position: 'absolute', top: 8, left: 8, maxWidth: '88%', flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1.5, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  pick: { position: 'absolute', top: 10, right: 10, width: 32, height: 32, borderRadius: 16, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  // 56 on a short phone (theme shortScreen), 64 everywhere else.
  fab: { position: 'absolute', right: space.lg, bottom: space.lg, width: shortScreen ? 56 : 64, height: shortScreen ? 56 : 64, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 4 },
  mePill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 14, borderRadius: 20 },
  barIcon: { padding: 4 },
  searchRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm, gap: space.sm },
  readyRow: { flexDirection: 'row', paddingHorizontal: space.lg, paddingBottom: space.sm },
  readyChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6 },
  searchIcon: { position: 'absolute', left: space.md + 2, top: 0, bottom: 0, justifyContent: 'center', zIndex: 1 },
  search: { borderRadius: 999, paddingLeft: 44, paddingRight: space.md, height: 46, paddingVertical: 0, fontSize: 17 },
  heart: { position: 'absolute', top: 10, right: 10, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  stars: { position: 'absolute', left: 10, bottom: 10, flexDirection: 'row', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  ticks: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', height: TICKS_HEIGHT, paddingHorizontal: space.lg, gap: space.xl },
  tick: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, flexShrink: 1 },
  squareButton: { width: 46, height: 46, borderWidth: 1.5, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -6, right: -6, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  heartButton: { width: 40, height: 46, alignItems: 'center', justifyContent: 'center' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: space.lg, paddingBottom: navBarInset },
  sheetHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg },
  find: { borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 10, fontSize: 16 },
  showButton: { borderRadius: 999, height: 52, alignItems: 'center', justifyContent: 'center' },
  sortRow: { paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: 'row', alignItems: 'center', gap: space.lg },
  sortButton: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  rowText: { flex: 1, gap: 2 },
  title: { fontSize: 18, fontWeight: '800', lineHeight: 23, marginTop: space.sm },
});
