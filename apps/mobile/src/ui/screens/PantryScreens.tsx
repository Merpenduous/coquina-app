// The Pantry tab (Flutter features/pantry/pantry_screen.dart; Kotlin ui/pantry/PantryScreen.kt): the pantry by
// category with level gauges (tap = one bar used, hold = more options), several containers of one thing with a gauge
// each (pantry/containers.ts), search, "Probably low", the starter card, Undo on remove, the add / edit dialog with the
// duplicate warning and the package size, and the barcode scanner button. The logic is the core's
// pantry/pantryScreen.ts. "You can make" and its list were removed (Todd 2026-12-01: "make 'You can make' go away").
//
// Deviations: the category in the dialog is a row of chips instead of a drop-down menu (a menu inside a Modal is
// awkward on React Native); the hold menu is a bottom sheet (as on the List tab).
import {
  addPantryItemsToList,
  amountsOf,
  FamilyPantryWords,
  PantryMoves,
  containerBars,
  ContainerWords,
  editedPantryItem,
  newPantryItem,
  newPantryItems,
  PastedLines,
  PANTRY_CATEGORY_LABELS,
  PANTRY_AMOUNTS,
  PANTRY_BARS,
  PantryPackage,
  pantryAmountLabel,
  pantryBars,
  pantryBarsGlyphs,
  pantryCategoryLabel,
  pantryAddCategory,
  pantryDuplicateOf,
  pantryGroceryItem,
  pantryAZ,
  pantryByBrand,
  pantryDetailLine,
  pantryView,
  filterPantryByCategory,
  pantryCategoriesOffered,
  pantrySortLabel,
  togglePantryCategory,
  ControlWords,
  PANTRY_SORTS,
  PantryControlWords,
  applyPantryCleanUpOn,
  PantryCleanUpWords,
  type DataContainer,
  type FamilyBox,
  type FamilyService,
  type GroupsRepository,
  type PantryCategory,
  type PantryItem,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { Button, Chip, TabBar } from '../components';
import { Icon } from '../icons';
import { useObserved, useStateFlow } from '../hooks';
import { ON_BRAND, radius, space, useTheme } from '../theme';
import { MenuSheet, type MenuOption } from './GroceryScreens';
import { PantryCleanUpSheet } from '../PantryCleanUpSheet';
import { RowList } from '../rowList';
import { SnackLine, type Snack } from '../snackLine';
import { useHidden } from './ExperienceScreen';
import { PlaceButton, PlaceNote, usePlaces } from '../PlaceSwitcher';
import { ChoiceMenu, CountLine, FilterChips, FiltersButton, FilterSection, FilterSheet, ListControls, useFolds } from '../listControls';
import type { FriendGroupsService } from '../../services/friendGroups';

const CANT_SAVE = "Couldn't save that. Please try again.";

/** Five bars from the amount left (core PANTRY_BARS), so a recipe's draw-down shows before a whole level goes. */
export function LevelGauge({ item }: { item: Pick<PantryItem, 'level' | 'fraction'> }) {
  const t = useTheme();
  const bars = pantryBars(item);
  return (
    <View style={styles.gauge}>
      {Array.from({ length: PANTRY_BARS }, (_, b) => b).map((b) => (
        <View key={b} style={[styles.bar, { backgroundColor: b < bars ? t.primary : t.outlineVariant }]} />
      ))}
    </View>
  );
}

/**
 * Several containers of one thing (Todd 2026-12-01: "add something that allows for multiple copies of something, with
 * bars for each item. (say I have two containers of pepper, etc)"): "×2" and one small gauge per container, stacked.
 * A bar sets that container to that many; the row's own tap still uses a bar of the one in use.
 */
export function ContainerGauges({ item, onSet }: { item: PantryItem; onSet: (i: number, bars: number) => void }) {
  const t = useTheme();
  const amounts = amountsOf(item);
  return (
    <View style={styles.containers}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '700' }}>{ContainerWords.times(amounts.length)}</Text>
      <View>
        {amounts.map((a, i) => {
          const bars = containerBars(a);
          return (
            // Each bar is a press target the height of its gauge row (bar plus padding), so stacked rows don't overlap.
            <View key={i} style={{ flexDirection: 'row' }} accessibilityLabel={`${ContainerWords.container(i)}: ${pantryAmountLabel(bars)}`}>
              {Array.from({ length: PANTRY_BARS }, (_, b) => b).map((b) => (
                <Pressable
                  key={b}
                  onPress={() => onSet(i, b + 1)}
                  accessibilityRole="button"
                  accessibilityLabel={ContainerWords.setBars(i, b + 1)}
                  style={styles.containerBarHit}
                >
                  <View style={[styles.containerBar, { backgroundColor: b < bars ? t.primary : t.outlineVariant }]} />
                </Pressable>
              ))}
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** A counted item (cans, boxes, bottles): "×3" with big - and + (Todd 2026-12-01: "give plus and minus buttons to easily
 * add another of something"). Nested presses stop the row's own tap. Never below none. */
export function CountControl({ item, onChange }: { item: PantryItem; onChange: (count: number) => void }) {
  const t = useTheme();
  const n = item.count ?? 0;
  const button = (label: string, a11y: string, next: number, disabled: boolean) => (
    <Pressable
      onPress={() => onChange(next)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      hitSlop={4}
      style={[styles.countButton, { borderColor: t.outlineVariant, opacity: disabled ? 0.4 : 1 }]}
    >
      <Text style={{ color: t.primary, fontSize: 22, fontWeight: '700', lineHeight: 24 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.count}>
      {button('−', `One less ${item.name}`, Math.max(0, n - 1), n <= 0)}
      <Text style={{ color: n === 0 ? t.error : t.onSurface, fontSize: 16, fontWeight: '700', minWidth: 34, textAlign: 'center' }}>{`×${n}`}</Text>
      {button('+', `One more ${item.name}`, n + 1, false)}
    </View>
  );
}

function NoteCard({ bold, text, action, onAction, warn = false }: { bold: string; text: string; action?: string; onAction?: () => void; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: warn ? t.tertiaryContainer : t.surfaceContainer }]}>
      <Text style={{ color: t.onSurface, flex: 1 }}>
        <Text style={{ fontWeight: '700' }}>{bold} </Text>
        {text}
      </Text>
      {action !== undefined && onAction !== undefined && (
        <Pressable onPress={onAction} accessibilityRole="button" style={{ padding: space.sm }}>
          <Text style={{ color: t.primary, fontWeight: '700' }}>{action}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function PantryScreen({
  data,
  onOpenStarter,
  onScan,
  familyBox = null,
  family = null,
  friendGroups = null,
  groups = null,
}: {
  data: DataContainer;
  onOpenStarter: () => void;
  onScan?: () => void;
  /** The place switcher's sources (PlaceSwitcher.tsx): the family, Friend Groups and Cooking Classes. */
  familyBox?: FamilyBox | null;
  family?: FamilyService | null;
  friendGroups?: FriendGroupsService | null;
  groups?: GroupsRepository | null;
}) {
  const t = useTheme();
  // Todd (2026-12-01): "family should share a pantry (you should switch between 'Me' and 'Family' in pantry)". Everything
  // here works on the pantry the switch shows (the family's only while the current family syncs). Since 2026-12-02 the
  // switch is the place switcher Recipes and Plan have (Todd: "recipes, plan, and pantry should all behave identically
  // (just different locations)"): the place picked on any of them; the family's pantry for Family, else your own
  // (App follows the choice with pantryPlaces.show). +, Quick-add, the scanner and the starter use that pantry.
  const placed = usePlaces('pantry', { data, familyBox, family, friendGroups, groups });
  const place = useStateFlow(data.pantryPlaces.place);
  const pantry = data.pantryPlaces.pantryFor(place.side);
  const onFamily = place.side === 'family';
  const other = place.familyId === null ? null : data.pantryPlaces.pantryFor(onFamily ? 'me' : 'family');
  const items = useObserved<PantryItem[] | null>((cb) => pantry.observe(cb), null, [pantry]);
  const mineCount = useObserved<number>((cb) => data.pantry.observe((l) => cb(l.length)), 0, [data]);
  const starterDone = useStateFlow(data.settings.starterDone);
  // Todd (2026-12-01): "give a toggle for herb and spice starter to be hidden." Hidden: no card, no quick-add icon.
  const starterHidden = useHidden(data).has('starter');
  const sort = useStateFlow(data.settings.pantrySort);
  const [query, setQuery] = useState('');
  // Todd (2026-12-02): "recipes, plan, and pantry should all behave identically": the sort pills went into the Sort
  // menu on the count line and the categories into a Filters sheet, the control Recipes has (listControls.tsx). The
  // category filter lasts the visit, as Recipes' filters do; the sort stays the saved setting (pantrySort).
  const [cats, setCats] = useState<ReadonlySet<PantryCategory>>(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortMenu, setSortMenu] = useState(false);
  const folds = useFolds();
  const [open, setOpen] = useState<ReadonlySet<PantryCategory>>(new Set());
  const seenIn = useRef<Map<string, PantryCategory> | null>(null);
  const [snack, setSnack] = useState<Snack | null>(null);
  const [menu, setMenu] = useState<{ title: string; subtitle?: string; options: MenuOption[] } | null>(null);
  const [dialog, setDialog] = useState<{ editing: PantryItem | null } | null>(null);
  // Clean up pantry (2026-12-02; was Fix categories): open with an optional note (the plan was stale, shown again).
  const [cleaning, setCleaning] = useState<{ note?: string } | null>(null);
  const serial = useRef(0);
  const say = (text: string, action: Snack['action'] = null): void => setSnack({ text, action, n: ++serial.current });
  const act = (f: () => void): void => {
    try {
      f();
    } catch {
      say(CANT_SAVE);
    }
  };

  const filtered = useMemo(() => filterPantryByCategory(items ?? [], cats), [items, cats]);
  const view = useMemo(() => pantryView(filtered, query), [filtered, query]);
  const shownCount = view.groups.reduce((n, [, list]) => n + list.length, 0);
  // A search or a category filter shows every matching section open, as a search always has.
  const searchingNow = query.trim() !== '' || cats.size > 0;
  // Another place picked: a fresh search and folds, as the old Me | Family toggle did.
  const shownSide = useRef(place.side);
  useEffect(() => {
    if (shownSide.current === place.side) return;
    shownSide.current = place.side;
    setQuery('');
    setCats(new Set());
    setOpen(new Set());
    seenIn.current = null;
  }, [place.side]);

  // An item added, brought back by Undo or moved opens its section, so what you just did is never folded away.
  useEffect(() => {
    if (items === null || searchingNow) return;
    const now = new Map<string, PantryCategory>();
    for (const [c, list] of view.groups) for (const it of list) now.set(it.id, c);
    const before = seenIn.current;
    if (before !== null) {
      const add: PantryCategory[] = [];
      now.forEach((c, id) => {
        if (before.get(id) !== c) add.push(c);
      });
      if (add.length > 0) setOpen((o) => new Set([...o, ...add]));
    }
    seenIn.current = now;
  }, [view, items, searchingNow]);

  // Family pantry items go on the family list, your own on your own list (pantry/familyPantry.ts addPantryItemsToList).
  const addToList = (item: PantryItem): void =>
    act(() => say(FamilyPantryWords.addedTo(item.name, addPantryItemsToList(data, place.side, [pantryGroceryItem(item)]))));
  const move = (item: PantryItem): void =>
    act(() => {
      if (other === null) return;
      const to = onFamily ? 'me' : 'family';
      const m = PantryMoves.move(pantry, other, item);
      say(m.placed === null ? FamilyPantryWords.alreadyThere(item.name, to) : FamilyPantryWords.moved(item.name, to), {
        label: 'Undo',
        run: () => act(() => PantryMoves.undo(pantry, other, m)),
      });
    });
  const copyMine = (): void => {
    const n = PantryMoves.toCopy(data.pantry.all(), data.familyPantry.all()).length;
    Alert.alert(FamilyPantryWords.copyMine, FamilyPantryWords.copyConfirm(n), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Copy', onPress: () => act(() => say(FamilyPantryWords.copied(PantryMoves.copyAll(data.pantry, data.familyPantry)))) },
    ]);
  };
  // Todd (2026-12-02): "Move my pantry to the family pantry": the whole pantry, after a confirm that says how many;
  // what the family pantry already has is combined with it as Tidy pantry combines duplicates (core PantryMoves.moveAll);
  // Undo puts everything back.
  const moveMine = (): void => {
    const mine = data.pantry.all();
    if (mine.length === 0) return;
    const plan = PantryMoves.planMoveAll(mine, data.familyPantry.all());
    Alert.alert(FamilyPantryWords.moveAllTitle, FamilyPantryWords.moveAllConfirm(mine.length, plan.combined.length), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: FamilyPantryWords.moveAllButton,
        onPress: () =>
          act(() => {
            const m = PantryMoves.moveAll(data.pantry, data.familyPantry);
            say(FamilyPantryWords.movedAll(m.moved.length), { label: 'Undo', run: () => act(() => PantryMoves.undoAll(data.pantry, data.familyPantry, m)) });
          }),
      },
    ]);
  };
  const cycle = (item: PantryItem): void =>
    act(() => {
      if (pantry.tap(item) === 'OUT') outSay(item);
    });
  const remove = (item: PantryItem): void =>
    act(() => {
      // The item as stored (not the row's copy) comes back on Undo (core PantryRepository.remove / restore).
      const gone = pantry.remove(item.id);
      if (gone === null) return;
      say(`Removed ${gone.name}.`, { label: 'Undo', run: () => act(() => pantry.restore(gone)) });
    });
  const outSay = (item: PantryItem): void => say(`${item.name} is out.`, { label: 'Add to grocery list', run: () => addToList(item) });
  const setContainer = (item: PantryItem, i: number, bars: number): void =>
    act(() => {
      if (pantry.setContainerBars(item, i, bars) === 'OUT') outSay(item);
    });
  const usedUp = (item: PantryItem, i: number): void =>
    act(() => {
      if (pantry.usedUpContainer(item, i) === 'OUT') outSay(item);
    });
  const setCount = (item: PantryItem, count: number): void =>
    act(() => {
      pantry.setCount(item, count);
      if (count <= 0 && (item.count ?? 0) > 0) say(`${item.name} is out.`, { label: 'Add to grocery list', run: () => addToList(item) });
    });
  const holdMenu = (item: PantryItem): void =>
    setMenu({
      title: item.name,
      // Todd (2026-12-01): brand, size and note apart; the note shows here, not on the row.
      subtitle: [pantryDetailLine(item), item.note ?? ''].filter((s) => s.trim() !== '').join('\n'),
      options: [
        ...(item.count !== null
          ? [{ label: 'Use bars instead of a count', onPick: () => act(() => pantry.setCounted(item, false)) }]
          : [
              // One container: the whole item's amount, as before. Several: each one's "Used up" (bars set on the row).
              ...(item.containers === null
                ? PANTRY_AMOUNTS.map(([bars, label]) => ({
                    label: `${pantryBarsGlyphs(bars)}  ${label}`,
                    onPick: () => act(() => pantry.setBars(item, bars)),
                  }))
                : amountsOf(item).map((a, i) => ({ label: ContainerWords.usedUp(i, containerBars(a)), onPick: () => usedUp(item, i) }))),
              { label: ContainerWords.addAnother, onPick: () => act(() => pantry.addContainer(item)) },
              { label: 'Count it (cans, boxes)', onPick: () => act(() => pantry.setCounted(item, true)) },
            ]),
        { label: 'Edit (name, brand, size, note)', onPick: () => setDialog({ editing: item }) },
        { label: 'Change category', onPick: () => setDialog({ editing: item }) },
        ...(other !== null ? [{ label: onFamily ? FamilyPantryWords.moveToMine : FamilyPantryWords.moveToFamily, onPick: () => move(item) }] : []),
        { label: 'Remove', onPick: () => remove(item) },
      ],
    });

  const itemRow = (item: PantryItem): React.ReactNode => (
    <Pressable
      key={item.id}
      onPress={() => cycle(item)}
      onLongPress={() => holdMenu(item)}
      accessibilityRole="button"
      accessibilityLabel={
        item.count !== null
          ? `${item.name}, ${item.count} left`
          : item.containers !== null
            ? ContainerWords.rowLabel(item.name, amountsOf(item).map(containerBars))
            : `${item.name}, ${pantryAmountLabel(pantryBars(item))}, ${pantryBars(item)} of ${PANTRY_BARS} bars`
      }
      accessibilityHint={
        item.count !== null ? 'Tap to use one. Hold for more options.' : item.containers !== null ? ContainerWords.rowHint : 'Tap to use a bar. Hold for more options.'
      }
      style={[styles.pantryRow, { borderBottomColor: t.outlineVariant }]}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.onSurface, fontSize: 16 }}>{item.name}</Text>
        {/* Todd (2026-12-01): the brand (and size) small under the name, from their own fields; the note is in the hold menu. */}
        {pantryDetailLine(item) !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{pantryDetailLine(item)}</Text>}
      </View>
      {item.count !== null ? (
        <CountControl item={item} onChange={(n) => setCount(item, n)} />
      ) : item.containers !== null ? (
        <ContainerGauges item={item} onSet={(i, bars) => setContainer(item, i, bars)} />
      ) : (
        <LevelGauge item={item} />
      )}
    </Pressable>
  );

  const body = (): React.ReactNode => {
    if (items === null) return null;
    // An empty family pantry: start from yours (a copy, with a confirm), or add things with +.
    if (items.length === 0 && onFamily) {
      return (
        <View style={[styles.starterCard, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800', textAlign: 'center' }} accessibilityRole="header">
            {FamilyPantryWords.emptyTitle}
          </Text>
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>{FamilyPantryWords.emptyText}</Text>
          {mineCount > 0 && <Button label={FamilyPantryWords.copyMine} onPress={copyMine} />}
          <Pressable onPress={() => setDialog({ editing: null })} accessibilityRole="button" style={{ alignSelf: 'center', padding: 8 }}>
            <Text style={{ color: t.primary }}>Add things myself</Text>
          </Pressable>
        </View>
      );
    }
    if (items.length === 0 && !starterDone && !starterHidden) {
      return (
        <View style={[styles.starterCard, { backgroundColor: t.surface, borderColor: t.outlineVariant }]}>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800', textAlign: 'center' }} accessibilityRole="header">
            STOCK YOUR SPICE RACK IN A MINUTE
          </Text>
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>
            Tap what's already in your kitchen from a ready-made list. Recipes can then tell you what you have.
          </Text>
          <Button label="Start" onPress={onOpenStarter} />
          <Pressable
            onPress={() => {
              act(() => data.settings.setStarterDone(true));
              setDialog({ editing: null });
            }}
            accessibilityRole="button"
            style={{ alignSelf: 'center', padding: 8 }}
          >
            <Text style={{ color: t.primary }}>Add things myself</Text>
          </Pressable>
        </View>
      );
    }
    if (items.length === 0) {
      return <Text style={[styles.muted, { color: t.onSurfaceVariant }]}>Your pantry is empty. Add what's in your kitchen with +.</Text>;
    }
    const rows: React.ReactNode[] = [];
    if (!searchingNow) {
      if (view.probablyLow.length > 0) {
        const low = view.probablyLow;
        rows.push(
          <NoteCard
            key="low"
            warn
            bold="Probably low:"
            text={`${low.map((it) => it.name.toLowerCase()).join(', ')}. Add to list?`}
            action="Add"
            onAction={() => act(() => say(FamilyPantryWords.addedTo(String(low.length), addPantryItemsToList(data, place.side, low.map(pantryGroceryItem)))))}
          />,
        );
      }
    }
    rows.push(
      <Text key="hint" style={{ color: t.onSurfaceVariant, fontSize: 12, marginBottom: space.sm }}>
        Each time you make a meal, the pantry empties a bit of what it used. Tap an item as you use it up: each tap empties a bar. Hold it for more options.
      </Text>,
    );
    // Todd (2026-12-01): "sort alphabetically ... (for help putting everything away)": one A-Z list, no headings. The
    // choice is the Sort button on the count line (2026-12-02; it was a row of pills here).
    // Todd (2026-12-01, "filter/sort by brand"): grouped by brand, items without one last under "No brand".
    if (sort === 'brand') {
      const groups = pantryByBrand(filtered, query);
      if (groups.length === 0) rows.push(<Text key="none" style={[styles.muted, { color: t.onSurfaceVariant }]}>{PantryControlWords.noMatch(query)}</Text>);
      for (const [brand, list] of groups) {
        rows.push(
          <View key={`b-${brand}`} style={styles.sectionRow} accessibilityRole="header">
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '700', flex: 1 }}>{`${brand.toUpperCase()} · ${list.length}`}</Text>
          </View>,
        );
        for (const item of list) rows.push(itemRow(item));
      }
      return rows;
    }
    if (sort === 'az') {
      const az = pantryAZ(filtered, query);
      if (az.length === 0) rows.push(<Text key="none" style={[styles.muted, { color: t.onSurfaceVariant }]}>{PantryControlWords.noMatch(query)}</Text>);
      for (const item of az) rows.push(itemRow(item));
      return rows;
    }
    if (view.groups.length === 0) rows.push(<Text key="none" style={[styles.muted, { color: t.onSurfaceVariant }]}>{PantryControlWords.noMatch(query)}</Text>);
    for (const [category, list] of view.groups) {
      const isOpen = searchingNow || open.has(category);
      const label = pantryCategoryLabel(category);
      rows.push(
        <Pressable
          key={`h-${category}`}
          disabled={searchingNow}
          onPress={() =>
            setOpen((o) => {
              const n = new Set(o);
              if (n.has(category)) n.delete(category);
              else n.add(category);
              return n;
            })
          }
          accessibilityRole="header"
          accessibilityLabel={`${label}, ${list.length}. ${isOpen ? `Hide ${label}` : `Show ${label}`}`}
          style={styles.sectionRow}
        >
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '700', flex: 1 }}>{`${label.toUpperCase()} · ${list.length}`}</Text>
          {!searchingNow && <Icon name={isOpen ? 'expand_less_rounded' : 'expand_more_rounded'} size={24} color={t.onSurfaceVariant} />}
        </Pressable>,
      );
      if (!isOpen) continue;
      for (const item of list) rows.push(itemRow(item));
    }
    return rows;
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Pantry"
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {starterHidden ? null : (
              <Pressable onPress={onOpenStarter} accessibilityRole="button" accessibilityLabel="Quick-add staples" style={styles.barIcon}>
                <Icon name="kitchen_outlined" size={28} color={ON_BRAND} />
              </Pressable>
            )}
            <Pressable onPress={() => setDialog({ editing: null })} accessibilityRole="button" accessibilityLabel="Add to the pantry" style={styles.barIcon}>
              <Icon name="add_rounded" size={30} color={ON_BRAND} />
            </Pressable>
            <Pressable
              onPress={() =>
                setMenu({
                  title: 'Pantry',
                  options: [
                    { label: PantryCleanUpWords.menu, onPick: () => setCleaning({}) },
                    ...(place.familyId !== null && mineCount > 0 ? [{ label: FamilyPantryWords.moveAllMenu, onPick: moveMine }] : []),
                  ],
                })
              }
              accessibilityRole="button"
              accessibilityLabel="More pantry options"
              style={styles.barIcon}
            >
              <Icon name="more_vert_rounded" size={28} color={ON_BRAND} />
            </Pressable>
            <View style={{ marginRight: space.sm }}>
              <PlaceButton tab="pantry" placed={placed} />
            </View>
          </View>
        }
      />
      <PlaceNote note={placed.shown.note} />
      {/* The control Recipes has, in the same place under the header (Todd 2026-12-02): Filters (categories), the
          search, and the count line with the Sort button. */}
      <ListControls
        lead={<FiltersButton count={cats.size} onPress={() => setFiltersOpen(true)} />}
        field={{ value: query, onChange: setQuery, placeholder: PantryControlWords.search }}
        trailing={
          query !== '' ? (
            <Pressable onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear the search" hitSlop={8} style={{ padding: 4 }}>
              <Icon name="close_rounded" size={24} color={t.onSurfaceVariant} />
            </Pressable>
          ) : null
        }
      />
      {items !== null && items.length > 0 && (
        <CountLine
          text={PantryControlWords.count(shownCount, items.length)}
          sort={{ short: pantrySortLabel(sort), label: pantrySortLabel(sort), onPress: () => setSortMenu(true) }}
        />
      )}
      {/* Only the rows near the screen are built (rowList.tsx): a big pantry no longer lays out every item at once. */}
      <RowList contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: 96, gap: 2 }}>{body()}</RowList>
      {onScan !== undefined && (
        <Pressable onPress={onScan} accessibilityRole="button" accessibilityLabel="Scan into the pantry" style={[styles.fab, { backgroundColor: t.primary }]}>
          <Icon name="qr_code_scanner_rounded" size={28} color={t.onPrimary} />
        </Pressable>
      )}
      <SnackLine snack={snack} onClose={() => setSnack(null)} />
      <ChoiceMenu
        visible={sortMenu}
        title={ControlWords.sortBy}
        options={PANTRY_SORTS}
        selected={sort}
        onPick={(s) => act(() => data.settings.setPantrySort(s))}
        onClose={() => setSortMenu(false)}
      />
      <FilterSheet
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        // As on Recipes: Clear all also empties the search box; the sheet stays open (bug hunt 2026-12-03, #16).
        onClearAll={() => {
          setCats(new Set());
          setQuery('');
        }}
        showLabel={PantryControlWords.show(shownCount)}
      >
        <FilterSection title={PantryControlWords.category} on={cats.size} open={folds.isOpen(PantryControlWords.category)} onToggle={() => folds.toggle(PantryControlWords.category)}>
          <FilterChips
            chips={pantryCategoriesOffered(items ?? [], cats).map((c) => ({ key: c, label: pantryCategoryLabel(c), selected: cats.has(c), onPress: () => setCats(togglePantryCategory(cats, c)) }))}
            empty={PantryControlWords.noCategories}
          />
        </FilterSection>
      </FilterSheet>
      {menu !== null && <MenuSheet title={menu.title} subtitle={menu.subtitle} options={menu.options} onClose={() => setMenu(null)} />}
      {cleaning !== null && (
        <PantryCleanUpSheet
          pantry={items ?? []}
          note={cleaning.note}
          onClose={() => setCleaning(null)}
          onApply={(plan, off) => {
            setCleaning(null);
            // The pantry's own upsert / delete, so every change syncs as any edit does. Your own pantry goes through
            // Tidy (one batch: Undo here or in Tidy up's Recent changes); the family's has its own Undo.
            // The same apply as Tidy up > Tidy pantry and Tidy everything's pantry step (core tidy/tidyPantry.ts).
            act(() => {
              const r = applyPantryCleanUpOn(data, place.side, plan, off);
              if (r.stale) {
                setCleaning({ note: PantryCleanUpWords.stale });
                return;
              }
              if (r.changes.length === 0) return;
              say(PantryCleanUpWords.applied(r.edited + r.merged), { label: PantryCleanUpWords.undo, run: () => act(() => void r.undo()) });
            });
          }}
        />
      )}
      {dialog !== null && (
        <PantryItemDialog
          editing={dialog.editing}
          duplicateOf={(name, c) => pantryDuplicateOf(items ?? [], name, c, dialog.editing?.id)}
          onClose={() => setDialog(null)}
          onSaveMany={(text, picked, bars) =>
            act(() => {
              const got = newPantryItems(text, picked, bars, (name, c) => pantryDuplicateOf(items ?? [], name, c) !== null);
              if (got.items.length > 0) pantry.upsert(got.items);
              say(PantryPasteWords.added(got.items.length, got.already));
            })
          }
          onSave={(name, c, bars, pack, brand, note, counted) =>
            act(() => {
              const editing = dialog.editing;
              if (editing === null) {
                const fresh = newPantryItem(name, c, bars, pack);
                const it = fresh === null ? null : editedPantryItem(fresh, fresh.name, c, pack, brand, note) ?? fresh;
                if (it !== null) pantry.upsert([it]);
              } else {
                const current = pantry.all().find((p) => p.id === editing.id) ?? editing;
                const it = editedPantryItem(current, name, c, pack, brand, note);
                if (it !== null) pantry.upsert([it]);
                // Bars or Cans / boxes: chosen here (and in the hold menu), no longer on every row.
                if (counted !== (editing.count !== null)) pantry.setCounted(it ?? current, counted);
              }
            })
          }
        />
      )}
    </View>
  );
}

/** Add to the pantry, or edit one (name, category, brand, package size, note; "Save"). Warns when the name is already
 * there. Todd (2026-12-01): "have a field for quantity and another for note": Brand, Size and Note are separate boxes.
 * Bug hunt 2026-12-03: adding, the category follows the name as it is typed until one is tapped (#22, core
 * pantryAddCategory: Butter goes to Fridge); Cancel and Add sit under the boxes, above the keyboard, not at the end of
 * the scroll under it (#22); editing, Bars or Cans / boxes is chosen here (#23: it was on every row, Eggs and Milk
 * included; the website has it in its Edit dialog too). */
function PantryItemDialog({
  editing,
  duplicateOf,
  onSave,
  onSaveMany,
  onClose,
}: {
  editing: PantryItem | null;
  duplicateOf: (name: string, c: PantryCategory) => PantryItem | null;
  onSave: (name: string, c: PantryCategory, bars: number, pack: PantryPackage | null, brand: string, note: string, counted: boolean) => void;
  /** A pasted list in the name box (bug hunt p4): one item per line, each on its own guessed shelf unless picked. */
  onSaveMany: (text: string, picked: PantryCategory | null, bars: number) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [name, setName] = useState(editing?.name ?? '');
  // Adding, a pasted list (several lines) adds one item per line (bug hunt p4); the button says how many.
  const lines = editing === null ? PastedLines.split(name) : [];
  const many = lines.length > 1;
  // Picked by hand (or the item's own, editing); null: the guess from the name.
  const [picked, setPicked] = useState<PantryCategory | null>(editing?.category ?? null);
  const category = pantryAddCategory(name, picked);
  const [counted, setCounted] = useState(editing !== null && editing.count !== null);
  const [bars, setBars] = useState<number>(PANTRY_BARS);
  const [packText, setPackText] = useState(editing === null ? '' : (editing.quantity ?? PantryPackage.ofItem(editing)?.amountText ?? ''));
  const [brand, setBrand] = useState(editing?.brand ?? '');
  // An older note that still starts with the size shows without it (the size has its own box).
  const [note, setNote] = useState(editing === null ? '' : editing.quantity === null ? (PantryPackage.noteWithout(editing.note) ?? '') : (editing.note ?? ''));
  const dup = many ? null : duplicateOf(name, category);
  const pack = PantryPackage.typed(packText);
  const packBad = packText.trim() !== '' && pack === null;
  const before = editing === null ? null : PantryPackage.ofItem(editing);
  const samePack = pack === null || before === null ? pack === before : pack.amount === before.amount && pack.unit === before.unit;
  const changed =
    editing === null ||
    name.trim() !== editing.name ||
    category !== editing.category ||
    !samePack ||
    brand.trim() !== (editing.brand ?? '') ||
    note.trim() !== (editing.note ?? '') ||
    counted !== (editing.count !== null);
  const ok = name.trim() !== '' && changed && !packBad;
  const confirm = many ? PastedLines.confirmButton(lines.length) : editing !== null ? (dup === null ? 'Save' : 'Save anyway') : dup === null ? 'Add' : 'Add anyway';
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {/* The card shrinks to the room above the keyboard (by as much as the keyboard covers, so a window the phone
          already resized loses nothing); its boxes scroll, its buttons stay at its foot. */}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'center', padding: space.xl, backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <View style={{ flexShrink: 1, backgroundColor: t.surface, borderRadius: 24, overflow: 'hidden' }}>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: space.xl, paddingBottom: space.sm, gap: space.md }} keyboardShouldPersistTaps="handled">
          <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{editing !== null ? `Edit ${editing.name}` : 'Add to the pantry'}</Text>
          <TextInput
            autoFocus
            value={name}
            onChangeText={setName}
            placeholder="Brown sugar"
            accessibilityLabel="Name"
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
          />
          {dup !== null && <Text style={{ color: t.tertiary, fontSize: 13 }}>{`You already have ${dup.name} in ${pantryCategoryLabel(dup.category)}.`}</Text>}
          {many && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{PantryPasteWords.hint(lines.length, PastedLines.confirmBody(lines))}</Text>}
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Category</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
            {PANTRY_CATEGORY_LABELS.map(([c, label]) => (
              <Chip key={c} label={label} selected={c === category} onPress={() => setPicked(c)} />
            ))}
          </View>
          <TextInput
            value={brand}
            onChangeText={setBrand}
            placeholder="Brand (optional), like Lawry's"
            accessibilityLabel="Brand (optional)"
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
          />
          <TextInput
            value={packText}
            onChangeText={setPackText}
            placeholder="Size (optional), like 500 g"
            accessibilityLabel="Size (optional)"
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface, borderWidth: packBad ? 1 : 0, borderColor: t.error }]}
          />
          <Text style={{ color: packBad ? t.error : t.onSurfaceVariant, fontSize: 12 }}>{packBad ? 'Like 500 g, 1 l or 16 oz' : 'Cooking takes what each recipe uses from it.'}</Text>
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="Note (optional)"
            accessibilityLabel="Note (optional)"
            multiline
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
          />
          {editing === null && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
              {PANTRY_AMOUNTS.map(([b, label]) => (
                <Chip key={b} label={label} selected={b === bars} onPress={() => setBars(b)} />
              ))}
            </View>
          )}
          {editing !== null && (
            <>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>How it's tracked</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }} accessibilityRole="radiogroup" accessibilityLabel="How it's tracked">
                <Chip label="Bars" selected={!counted} onPress={() => setCounted(false)} />
                <Chip label="Cans / boxes" selected={counted} onPress={() => setCounted(true)} />
              </View>
            </>
          )}
        </ScrollView>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md, paddingHorizontal: space.xl, paddingTop: space.xs, paddingBottom: space.lg }}>
            <Pressable onPress={onClose} accessibilityRole="button" style={{ padding: space.sm }}>
              <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
            </Pressable>
            <Pressable
              disabled={!ok}
              onPress={() => {
                if (many) onSaveMany(name, picked, bars);
                else onSave(name, category, bars, pack, brand, note, counted);
                onClose();
              }}
              accessibilityRole="button"
              accessibilityState={{ disabled: !ok }}
              style={{ padding: space.sm }}
            >
              <Text style={{ color: ok ? t.primary : t.outlineVariant, fontWeight: '600' }}>{confirm}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A pasted list in the pantry's Add (bug hunt p4, 2026-12-03). */
const PantryPasteWords = {
  hint: (n: number, first: string): string => `${n} items, one per line: ${first}. Each goes on its own shelf unless you pick one; brand, size and note are left out.`,
  added: (n: number, already: number): string =>
    `Added ${n} to the pantry${already > 0 ? `. ${already} ${already === 1 ? 'was' : 'were'} already there` : ''}.`,
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  starterCard: { borderWidth: 1, borderRadius: 16, padding: 24, gap: 12 },
  input: { borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  muted: { textAlign: 'center', paddingVertical: space.xl, fontSize: 15 },
  note: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, paddingLeft: space.md, paddingVertical: space.xs, marginBottom: space.sm },
  sectionRow: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  pantryRow: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, gap: 10 },
  gauge: { flexDirection: 'row', gap: 3 },
  bar: { width: 9, height: 10, borderRadius: 2 },
  count: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  // 44 dp plus a 4 dp hitSlop each side: a 52 dp target.
  countButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  containers: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  containerBarHit: { paddingVertical: 6, paddingHorizontal: 3 },
  containerBar: { width: 13, height: 14, borderRadius: 2 },
  barIcon: { paddingHorizontal: 10, paddingVertical: 6 },
  barIconText: { color: '#FFFFFF', fontSize: 20 },
  fab: { position: 'absolute', right: space.lg, bottom: space.lg, width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 3 },
});
