// The Pantry tab (Flutter features/pantry/pantry_screen.dart + can_make_screen.dart; Kotlin ui/pantry/PantryScreen.kt):
// the pantry by category with level gauges (tap = one bar used, hold = more options), search, "You can make" and its
// list, "Probably low", the starter card, Undo on remove, the add / edit dialog with the duplicate warning and the
// package size, and the barcode scanner button. The logic is the core's pantry/pantryScreen.ts.
//
// Deviations: the category in the dialog is a row of chips instead of a drop-down menu (a menu inside a Modal is
// awkward on React Native); the hold menu is a bottom sheet (as on the List tab); "You can make" opens over the tab
// with a back bar instead of as a route.
import {
  CanMakeRunner,
  editedPantryItem,
  missingGroceryItems,
  missingLine,
  newPantryItem,
  PANTRY_CATEGORY_LABELS,
  PANTRY_AMOUNTS,
  PANTRY_BARS,
  PantryPackage,
  pantryAmountLabel,
  pantryBars,
  pantryBarsGlyphs,
  pantryCategoryLabel,
  pantryDuplicateOf,
  pantryGroceryItem,
  pantryView,
  proposedCategoryMoves,
  FixCategoriesWords,
  WhatCanIMakeRunner,
  type CategoryMove,
  type DataContainer,
  type PantryCategory,
  type PantryItem,
  type PantryMatch,
  type Recipe,
} from '@coquina/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../typography';
import { BackBar, Button, Chip, RecipeTile, TabBar } from '../components';
import { Icon } from '../icons';
import { useObserved, useScreenVisible, useStateFlow } from '../hooks';
import { ON_BRAND, radius, space, useTheme } from '../theme';
import { MenuSheet, type MenuOption } from './GroceryScreens';
import { FixCategoriesSheet } from '../FixCategoriesSheet';
import { RowList } from '../rowList';

const CANT_SAVE = "Couldn't save that. Please try again.";

interface Snack {
  readonly text: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
  readonly n: number;
}

function SnackLine({ snack, onClose }: { snack: Snack | null; onClose: () => void }) {
  const t = useTheme();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (snack === null) return;
    const h = setTimeout(() => close.current(), snack.action === null ? 3000 : 5000);
    return () => clearTimeout(h);
  }, [snack]);
  if (snack === null) return null;
  return (
    <View style={[styles.snack, { backgroundColor: t.onSurface }]} accessibilityLiveRegion="polite">
      <Text style={{ color: t.surface, flex: 1 }}>{snack.text}</Text>
      {snack.action !== null && (
        <Pressable
          onPress={() => {
            snack.action?.run();
            onClose();
          }}
          accessibilityRole="button"
          style={{ padding: space.sm }}
        >
          <Text style={{ color: t.primaryContainer, fontWeight: '700' }}>{snack.action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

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

/** A counted item (cans, boxes, bottles): "×3" with - and +. Nested presses stop the row's own tap. */
export function CountControl({ item, onChange }: { item: PantryItem; onChange: (count: number) => void }) {
  const t = useTheme();
  const n = item.count ?? 0;
  const button = (label: string, a11y: string, next: number, disabled: boolean) => (
    <Pressable
      onPress={() => onChange(next)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      hitSlop={6}
      style={[styles.countButton, { borderColor: t.outlineVariant, opacity: disabled ? 0.4 : 1 }]}
    >
      <Text style={{ color: t.primary, fontSize: 18, fontWeight: '700', lineHeight: 20 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.count}>
      {button('−', `One less ${item.name}`, n - 1, n <= 0)}
      <Text style={{ color: n === 0 ? t.error : t.onSurface, fontSize: 16, fontWeight: '700', minWidth: 34, textAlign: 'center' }}>{`×${n}`}</Text>
      {button('+', `One more ${item.name}`, n + 1, false)}
    </View>
  );
}

/** Todd (2026-12-01): "give the option to switch between bars, and cans". On every row, under the name. */
function BarsCansSwitch({ item, onPick }: { item: PantryItem; onPick: (cans: boolean) => void }) {
  const t = useTheme();
  const cans = item.count !== null;
  const pill = (label: string, on: boolean, pick: boolean) => (
    <Pressable
      key={label}
      onPress={() => (on ? undefined : onPick(pick))}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}: ${label}`}
      accessibilityState={{ selected: on }}
      hitSlop={4}
      style={[styles.typePill, { borderColor: on ? t.primary : t.outlineVariant, backgroundColor: on ? t.primaryContainer : 'transparent' }]}
    >
      <Text style={{ color: on ? t.onPrimaryContainer : t.onSurfaceVariant, fontSize: 12, fontWeight: on ? '700' : '500' }}>{label}</Text>
    </Pressable>
  );
  return <View style={styles.typeSwitch}>{[pill('Bars', !cans, false), pill('Cans / boxes', cans, true)]}</View>;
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

export function PantryScreen({ data, onOpenStarter, onScan, onOpenRecipe }: { data: DataContainer; onOpenStarter: () => void; onScan?: () => void; onOpenRecipe?: (id: string) => void }) {
  const t = useTheme();
  const items = useObserved<PantryItem[] | null>((cb) => data.pantry.observe(cb), null, [data]);
  const recipes = useObserved<Recipe[] | null>((cb) => data.recipes.observeAll(cb), null, [data]);
  const starterDone = useStateFlow(data.settings.starterDone);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<ReadonlySet<PantryCategory>>(new Set());
  const seenIn = useRef<Map<string, PantryCategory> | null>(null);
  const [canMake, setCanMake] = useState<Recipe[]>([]);
  const [showCanMake, setShowCanMake] = useState(false);
  const [snack, setSnack] = useState<Snack | null>(null);
  const [menu, setMenu] = useState<{ title: string; options: MenuOption[] } | null>(null);
  const [dialog, setDialog] = useState<{ editing: PantryItem | null } | null>(null);
  const [fixing, setFixing] = useState<CategoryMove[] | null>(null);
  const serial = useRef(0);
  const say = (text: string, action: Snack['action'] = null): void => setSnack({ text, action, n: ++serial.current });
  const act = (f: () => void): void => {
    try {
      f();
    } catch {
      say(CANT_SAVE);
    }
  };

  const runner = useMemo(() => new CanMakeRunner(setCanMake), []);
  useEffect(() => () => runner.stop(), [runner]);
  useEffect(() => {
    if (items !== null && recipes !== null) runner.update(recipes, items);
  }, [items, recipes, runner]);

  const view = useMemo(() => pantryView(items ?? [], query), [items, query]);
  const searchingNow = query.trim() !== '';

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

  if (showCanMake) return <CanMakeScreen data={data} onBack={() => setShowCanMake(false)} onOpenRecipe={onOpenRecipe} />;

  const addToList = (item: PantryItem): void =>
    act(() => {
      data.grocery.addItems([pantryGroceryItem(item)]);
      say(`Added ${item.name} to your list.`);
    });
  const cycle = (item: PantryItem): void =>
    act(() => {
      if (data.pantry.tap(item) === 'OUT') say(`${item.name} is out.`, { label: 'Add to grocery list', run: () => addToList(item) });
    });
  const remove = (item: PantryItem): void =>
    act(() => {
      data.pantry.delete(item.id);
      say(`Removed ${item.name}.`, { label: 'Undo', run: () => act(() => data.pantry.upsert([item])) });
    });
  const setCount = (item: PantryItem, count: number): void =>
    act(() => {
      data.pantry.setCount(item, count);
      if (count <= 0 && (item.count ?? 0) > 0) say(`${item.name} is out.`, { label: 'Add to grocery list', run: () => addToList(item) });
    });
  const holdMenu = (item: PantryItem): void =>
    setMenu({
      title: item.name,
      options: [
        ...(item.count !== null
          ? [{ label: 'Use bars instead of a count', onPick: () => act(() => data.pantry.setCounted(item, false)) }]
          : [
              ...PANTRY_AMOUNTS.map(([bars, label]) => ({
                label: `${pantryBarsGlyphs(bars)}  ${label}`,
                onPick: () => act(() => data.pantry.setBars(item, bars)),
              })),
              { label: 'Count it (cans, boxes)', onPick: () => act(() => data.pantry.setCounted(item, true)) },
            ]),
        { label: 'Rename', onPick: () => setDialog({ editing: item }) },
        { label: 'Change category', onPick: () => setDialog({ editing: item }) },
        { label: 'Remove', onPick: () => remove(item) },
      ],
    });
  const toggleSearch = (): void => {
    if (searching) setQuery('');
    setSearching(!searching);
  };

  const body = (): React.ReactNode => {
    if (items === null) return null;
    if (items.length === 0 && !starterDone) {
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
      if (canMake.length > 0) {
        const n = canMake.length;
        rows.push(
          <NoteCard key="can" bold={`You can make ${n} recipe${n === 1 ? '' : 's'}`} text={`with what's home, like ${canMake[0]!.title}.`} action="See them" onAction={() => setShowCanMake(true)} />,
        );
      } else {
        rows.push(<NoteCard key="can" bold="What can I make?" text="See the recipes your pantry almost covers." action="See" onAction={() => setShowCanMake(true)} />);
      }
      if (view.probablyLow.length > 0) {
        const low = view.probablyLow;
        rows.push(
          <NoteCard
            key="low"
            warn
            bold="Probably low:"
            text={`${low.map((it) => it.name.toLowerCase()).join(', ')}. Add to list?`}
            action="Add"
            onAction={() =>
              act(() => {
                data.grocery.addItems(low.map(pantryGroceryItem));
                say(`Added ${low.length} to your list.`);
              })
            }
          />,
        );
      }
    }
    rows.push(
      <Text key="hint" style={{ color: t.onSurfaceVariant, fontSize: 12, marginBottom: space.sm }}>
        Each time you make a meal, the pantry empties a bit of what it used. Tap an item as you use it up: each tap empties a bar. Hold it for more options.
      </Text>,
    );
    if (view.groups.length === 0) rows.push(<Text key="none" style={[styles.muted, { color: t.onSurfaceVariant }]}>{`Nothing in the pantry matches "${query}".`}</Text>);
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
      for (const item of list) {
        rows.push(
          <Pressable
            key={item.id}
            onPress={() => cycle(item)}
            onLongPress={() => holdMenu(item)}
            accessibilityRole="button"
            accessibilityLabel={
              item.count !== null
                ? `${item.name}, ${item.count} left`
                : `${item.name}, ${pantryAmountLabel(pantryBars(item))}, ${pantryBars(item)} of ${PANTRY_BARS} bars`
            }
            accessibilityHint={item.count !== null ? 'Tap to use one. Hold for more options.' : 'Tap to use a bar. Hold for more options.'}
            style={[styles.pantryRow, { borderBottomColor: t.outlineVariant }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{item.name}</Text>
              {item.note !== null && item.note.trim() !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{item.note}</Text>}
              <BarsCansSwitch item={item} onPick={(cans) => act(() => data.pantry.setCounted(item, cans))} />
            </View>
            {item.count !== null ? <CountControl item={item} onChange={(n) => setCount(item, n)} /> : <LevelGauge item={item} />}
          </Pressable>,
        );
      }
    }
    return rows;
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Pantry"
        right={
          <View style={{ flexDirection: 'row' }}>
            <Pressable onPress={toggleSearch} accessibilityRole="button" accessibilityLabel={searching ? 'Close search' : 'Search the pantry'} style={styles.barIcon}>
              <Icon name={searching ? 'close_rounded' : 'search_rounded'} size={28} color={ON_BRAND} />
            </Pressable>
            <Pressable onPress={onOpenStarter} accessibilityRole="button" accessibilityLabel="Quick-add staples" style={styles.barIcon}>
              <Icon name="kitchen_outlined" size={28} color={ON_BRAND} />
            </Pressable>
            <Pressable onPress={() => setDialog({ editing: null })} accessibilityRole="button" accessibilityLabel="Add to the pantry" style={styles.barIcon}>
              <Icon name="add_rounded" size={30} color={ON_BRAND} />
            </Pressable>
            <Pressable
              onPress={() => setMenu({ title: 'Pantry', options: [{ label: FixCategoriesWords.menu, onPick: () => setFixing(proposedCategoryMoves(items ?? [])) }] })}
              accessibilityRole="button"
              accessibilityLabel="More pantry options"
              style={styles.barIcon}
            >
              <Icon name="more_vert_rounded" size={28} color={ON_BRAND} />
            </Pressable>
          </View>
        }
      />
      {searching && (
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.md }}>
          <TextInput
            autoFocus
            value={query}
            onChangeText={setQuery}
            placeholder="Search the pantry"
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
          />
        </View>
      )}
      {/* Only the rows near the screen are built (rowList.tsx): a big pantry no longer lays out every item at once. */}
      <RowList contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: 96, gap: 2 }}>{body()}</RowList>
      {onScan !== undefined && (
        <Pressable onPress={onScan} accessibilityRole="button" accessibilityLabel="Scan into the pantry" style={[styles.fab, { backgroundColor: t.primary }]}>
          <Icon name="qr_code_scanner_rounded" size={28} color={t.onPrimary} />
        </Pressable>
      )}
      <SnackLine snack={snack} onClose={() => setSnack(null)} />
      {menu !== null && <MenuSheet title={menu.title} options={menu.options} onClose={() => setMenu(null)} />}
      {fixing !== null && (
        <FixCategoriesSheet
          moves={fixing}
          onClose={() => setFixing(null)}
          onMove={(picked) => {
            setFixing(null);
            // The normal pantry upsert, so it syncs as any edit does.
            act(() => {
              data.pantry.upsert(picked.map((m) => ({ ...m.item, category: m.to })));
              say(FixCategoriesWords.done(picked.length));
            });
          }}
        />
      )}
      {dialog !== null && (
        <PantryItemDialog
          editing={dialog.editing}
          duplicateOf={(name, c) => pantryDuplicateOf(items ?? [], name, c, dialog.editing?.id)}
          onClose={() => setDialog(null)}
          onSave={(name, c, bars, pack) =>
            act(() => {
              const editing = dialog.editing;
              if (editing === null) {
                const it = newPantryItem(name, c, bars, pack);
                if (it !== null) data.pantry.upsert([it]);
              } else {
                const current = data.pantry.all().find((p) => p.id === editing.id) ?? editing;
                const it = editedPantryItem(current, name, c, pack);
                if (it !== null) data.pantry.upsert([it]);
              }
            })
          }
        />
      )}
    </View>
  );
}

/** Add to the pantry, or edit one (name, category, package size; "Save"). Warns when the name is already there. */
function PantryItemDialog({
  editing,
  duplicateOf,
  onSave,
  onClose,
}: {
  editing: PantryItem | null;
  duplicateOf: (name: string, c: PantryCategory) => PantryItem | null;
  onSave: (name: string, c: PantryCategory, bars: number, pack: PantryPackage | null) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [name, setName] = useState(editing?.name ?? '');
  const [category, setCategory] = useState<PantryCategory>(editing?.category ?? 'OTHER');
  const [bars, setBars] = useState<number>(PANTRY_BARS);
  const [packText, setPackText] = useState(PantryPackage.inNote(editing?.note ?? null)?.amountText ?? '');
  const dup = duplicateOf(name, category);
  const pack = PantryPackage.typed(packText);
  const packBad = packText.trim() !== '' && pack === null;
  const before = PantryPackage.inNote(editing?.note ?? null);
  const samePack = pack === null || before === null ? pack === before : pack.amount === before.amount && pack.unit === before.unit;
  const changed = editing === null || name.trim() !== editing.name || category !== editing.category || !samePack;
  const ok = name.trim() !== '' && changed && !packBad;
  const confirm = editing !== null ? (dup === null ? 'Save' : 'Save anyway') : dup === null ? 'Add' : 'Add anyway';
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'center', padding: space.xl, backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <ScrollView style={{ flexGrow: 0, backgroundColor: t.surface, borderRadius: 24 }} contentContainerStyle={{ padding: space.xl, gap: space.md }} keyboardShouldPersistTaps="handled">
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
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>Category</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
            {PANTRY_CATEGORY_LABELS.map(([c, label]) => (
              <Chip key={c} label={label} selected={c === category} onPress={() => setCategory(c)} />
            ))}
          </View>
          <TextInput
            value={packText}
            onChangeText={setPackText}
            placeholder="Package size (optional), like 500 g"
            accessibilityLabel="Package size (optional)"
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={t.onSurfaceVariant}
            style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface, borderWidth: packBad ? 1 : 0, borderColor: t.error }]}
          />
          <Text style={{ color: packBad ? t.error : t.onSurfaceVariant, fontSize: 12 }}>{packBad ? 'Like 500 g, 1 l or 16 oz' : 'Cooking takes what each recipe uses from it.'}</Text>
          {editing === null && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
              {PANTRY_AMOUNTS.map(([b, label]) => (
                <Chip key={b} label={label} selected={b === bars} onPress={() => setBars(b)} />
              ))}
            </View>
          )}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
            <Pressable onPress={onClose} accessibilityRole="button" style={{ padding: space.sm }}>
              <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
            </Pressable>
            <Pressable
              disabled={!ok}
              onPress={() => {
                onSave(name, category, bars, pack);
                onClose();
              }}
              accessibilityRole="button"
              accessibilityState={{ disabled: !ok }}
              style={{ padding: space.sm }}
            >
              <Text style={{ color: ok ? t.primary : t.outlineVariant, fontWeight: '600' }}>{confirm}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

/** "You can make": ready to cook first, then recipes one or two things short, saying what, with Add to list. */
export function CanMakeScreen({ data, onBack, onOpenRecipe }: { data: DataContainer; onBack: () => void; onOpenRecipe?: (id: string) => void }) {
  const t = useTheme();
  const pantry = useObserved<PantryItem[] | null>((cb) => data.pantry.observe(cb), null, [data]);
  const recipes = useObserved<Recipe[] | null>((cb) => data.recipes.observeAll(cb), null, [data]);
  const [state, setState] = useState<{ matches: PantryMatch[]; pantryEmpty: boolean } | null>(null);
  const [said, setSaid] = useState<Snack | null>(null);
  const runner = useMemo(() => new WhatCanIMakeRunner((matches, pantryEmpty) => setState({ matches, pantryEmpty })), []);
  useEffect(() => () => runner.stop(), [runner]);
  useEffect(() => {
    if (pantry !== null && recipes !== null) runner.update(recipes, pantry);
  }, [pantry, recipes, runner]);
  // Only while on show: under a recipe opened from here, back closes the recipe first.
  const visible = useScreenVisible();
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack, visible]);

  const addMissing = (m: PantryMatch): void => {
    let text: string;
    try {
      const items = missingGroceryItems(m);
      data.grocery.addItems(items);
      text = items.length === 1 ? `Added ${m.missing[0]!.toLowerCase()} to your list` : `Added ${items.length} to your list`;
    } catch {
      text = "Couldn't add that. Please try again.";
    }
    setSaid({ text, action: null, n: Date.now() });
  };

  const row = (m: PantryMatch, almost: boolean): React.ReactNode => {
    const r = m.recipe;
    const sub = !almost ? (m.low.length === 0 ? null : `Running low on ${m.low.map((s) => s.toLowerCase()).join(', ')}`) : missingLine(m.missing);
    return (
      <View key={`${almost ? 'a' : 'r'}-${r.id}`} style={[styles.matchRow, { borderBottomColor: t.outlineVariant }]}>
        <Pressable onPress={() => onOpenRecipe?.(r.id)} accessibilityRole="button" style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <RecipeTile recipe={r} size={52} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }} numberOfLines={2}>
              {r.title}
            </Text>
            {sub !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{sub}</Text>}
          </View>
        </Pressable>
        {almost && (
          <Pressable onPress={() => addMissing(m)} accessibilityRole="button" accessibilityLabel={`Add what ${r.title} needs to the list`} style={{ padding: space.sm }}>
            <Icon name="add_shopping_cart_rounded" size={24} color={t.primary} />
          </Pressable>
        )}
      </View>
    );
  };

  let content: React.ReactNode;
  if (state === null) content = <Text style={[styles.muted, { color: t.onSurfaceVariant }]}>Looking through your recipes…</Text>;
  else if (state.pantryEmpty) content = <Text style={[styles.muted, { color: t.onSurfaceVariant }]}>Add what's in your kitchen to the pantry, and the recipes you can make show here.</Text>;
  else if (state.matches.length === 0) content = <Text style={[styles.muted, { color: t.onSurfaceVariant }]}>Nothing yet: every recipe needs more than two things the pantry is missing.</Text>;
  else {
    const ready = state.matches.filter((m) => m.missing.length === 0);
    const almost = state.matches.filter((m) => m.missing.length > 0);
    content = (
      <>
        {ready.length > 0 && <Text style={[styles.header, { color: t.onSurfaceVariant }]}>{`READY TO COOK · ${ready.length}`}</Text>}
        {ready.map((m) => row(m, false))}
        {almost.length > 0 && <Text style={[styles.header, { color: t.onSurfaceVariant, marginTop: ready.length > 0 ? space.lg : 0 }]}>{`ONE OR TWO THINGS SHORT · ${almost.length}`}</Text>}
        {almost.map((m) => row(m, true))}
      </>
    );
  }
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title="You can make" onBack={onBack} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xl }}>{content}</ScrollView>
      <SnackLine snack={said} onClose={() => setSaid(null)} />
    </View>
  );
}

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
  typeSwitch: { flexDirection: 'row', gap: 6, marginTop: 4 },
  typePill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2 },
  countButton: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  barIcon: { paddingHorizontal: 10, paddingVertical: 6 },
  barIconText: { color: '#FFFFFF', fontSize: 20 },
  fab: { position: 'absolute', right: space.lg, bottom: space.lg, width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  snack: { position: 'absolute', left: space.lg, right: space.lg, bottom: 84, borderRadius: 12, flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg, paddingRight: space.sm, minHeight: 48, elevation: 4 },
  header: { fontSize: 13, fontWeight: '700', paddingVertical: space.sm },
  matchRow: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
});
