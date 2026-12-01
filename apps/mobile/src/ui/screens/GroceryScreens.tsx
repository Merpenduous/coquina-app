// The List tab (Flutter features/grocery/grocery_screen.dart, shop_stores_screen.dart and barcode_scan_screen.dart, app
// 1.0.44), over core GroceryController. "All" is the master list: one add box (amounts read: "2 lb chicken"; earlier items
// offered as you type), items by aisle under headings that fold, each with a store chip. On All the checkbox selects
// ("Add N to store"); in a store's list it marks the item bought, which takes it off All, fills the pantry and teaches
// the store's path. Hold a row for more (put in a store, search at Kroger/Meijer, remove), hold a store for rename /
// move / delete. Every change says what it did, with Undo.
//
// Deviations: no swipes (React Native has no Dismissible without a gesture library; the chip and the hold menu do the
// same two things), and a store's own order is fixed with Move up / Move down in the hold menu instead of a drag.
import {
  AdvancedFeatures,
  AISLE_LABELS,
  ALL_STORES,
  GroceryController,
  GroceryUi,
  OpenFoodFactsLookup,
  RememberingLookup,
  SHOP_THE_LIST,
  STORE_SORTS,
  ScanDebounce,
  ScanWords,
  STEP_SHOP_SITES,
  ShopStores,
  StoreBook,
  isStepShopChain,
  isProductBarcode,
  LabelRead,
  spokenNameSuggestions,
  VoicePack,
  renameGroceryScan,
  renamePantryScan,
  scanIntoGrocery,
  scanIntoPantry,
  setScannedAmount,
  undoGroceryScan,
  undoPantryScan,
  storeChainOf,
  WalmartSearch,
  type DataContainer,
  type FamilyService,
  type GroceryItem,
  type GroceryRow,
  type GroceryScan,
  type GroceryUiState,
  type PantryScan,
  type SayTrouble,
  type ScanTarget,
  type StepShopChain,
  type StoreBookFile,
} from '@coquina/core';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { File } from 'expo-file-system';
import { Fragment, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { RowList } from '../rowList';
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Switch, View, type TextInput as RNTextInput } from 'react-native';
import { Text, TextInput } from '../typography';
import { storeBook } from '../../services/storeBook';
import {
  OWN_BEEP_MAX_MS,
  barcodeNames,
  canRecordBeep,
  deleteOwnBeep,
  dropBeepTake,
  keepBeepTake,
  listenForName,
  playBeepTake,
  playScanBeep,
  recordBeepTake,
  sayReady,
  stopBeepSounds,
  stopBeepTake,
  stopListeningForName,
  type SayReady,
} from '../../services/scanner';
import { voicePack } from '../../services/voice';
import { aiNow } from '../../services/cloud';
import { Intake } from '../../../modules/coquina-intake';
import { expoFiles } from '../../data/expoFiles';
import { phonePaths } from '../../data/phonePaths';
import { AboveNavBar, BackBar, Button, TabBar } from '../components';
import { useStateFlow } from '../hooks';
import { navBarInset, radius, space, useTheme } from '../theme';
import { Icon } from '../icons';
import { FamilyToggle } from './FamilyParts';
import { StepShopScreen } from './StepShopScreen';

/** What the List needs to offer "Send to Kroger cart" on a Kroger store's list (null = not for this account). */
export interface KrogerCartLink {
  readonly enabled: boolean;
  open(items: readonly GroceryItem[], onSent: (sent: readonly GroceryItem[]) => void): void;
}

// A name the person gave an unknown code first (files/barcode-names.json), then Open Food Facts.
const lookup = new RememberingLookup(barcodeNames(), new OpenFoodFactsLookup());
const plainPath = (uri: string): string => decodeURI(uri.replace(/^file:\/\//, ''));

// ------------------------------------------------------------------------------------------------ small parts

interface Snack {
  readonly text: string;
  readonly undo: readonly GroceryItem[] | null;
  readonly n: number;
}

function SnackBar({ snack, onUndo, onClose }: { snack: Snack | null; onUndo: () => void; onClose: () => void }) {
  const t = useTheme();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (snack === null) return;
    const h = setTimeout(() => close.current(), snack.undo === null ? 3000 : 5000);
    return () => clearTimeout(h);
  }, [snack]);
  if (snack === null) return null;
  return (
    <View style={[styles.snack, { backgroundColor: t.onSurface }]} accessibilityLiveRegion="polite">
      <Text style={{ color: t.surface, flex: 1 }}>{snack.text}</Text>
      {snack.undo !== null && (
        <Pressable onPress={onUndo} accessibilityRole="button" style={{ padding: space.sm }}>
          <Text style={{ color: t.primaryContainer, fontWeight: '700' }}>Undo</Text>
        </Pressable>
      )}
    </View>
  );
}

export interface MenuOption {
  readonly label: string;
  readonly detail?: string;
  readonly onPick: () => void;
}

/** A bottom sheet of choices (Flutter's showModalBottomSheet of ListTiles). */
export function MenuSheet({ title, options, onClose }: { title: string; options: readonly MenuOption[]; onClose: () => void }) {
  const t = useTheme();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
        <View style={{ backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: space.md, paddingBottom: space.md + navBarInset, maxHeight: '80%' }}>
          <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700', paddingHorizontal: space.xl, paddingBottom: space.sm }}>{title}</Text>
          <ScrollView>
            {options.map((o) => (
              <Pressable
                key={o.label}
                onPress={() => {
                  onClose();
                  o.onPick();
                }}
                accessibilityRole="button"
                style={{ paddingHorizontal: space.xl, paddingVertical: space.md, minHeight: 48, justifyContent: 'center' }}
              >
                <Text style={{ color: t.onSurface, fontSize: 16 }}>{o.label}</Text>
                {o.detail !== undefined && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{o.detail}</Text>}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** Store name: Meijer, Costco, Aldi... (Flutter _NameDialog). Used for New store and Rename.
 *
 * The field takes its own style, not styles.input: that one carries flex: 1 for the add row, and in this column it
 * collapsed the field to its padding on iOS (a thin pill with the hint clipped away). iOS also drops autoFocus inside a
 * fading Modal, so the field is focused once the Modal has shown, and the card rides above the keyboard. */
function NameDialog({ title, initial, confirm, onDone }: { title: string; initial: string; confirm: string; onDone: (name: string | null) => void }) {
  const t = useTheme();
  const [text, setText] = useState(initial);
  const field = useRef<ComponentRef<typeof RNTextInput>>(null);
  const ok = StoreBook.clean(text) !== null;
  const focus = (): void => {
    setTimeout(() => field.current?.focus(), Platform.OS === 'ios' ? 50 : 0);
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onDone(null)} onShow={focus}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable onPress={() => onDone(null)} accessible={false} style={{ flex: 1, justifyContent: 'center', padding: space.xl, backgroundColor: 'rgba(0,0,0,0.32)' }}>
          <Pressable onPress={() => undefined} accessible={false} style={{ backgroundColor: t.surface, borderRadius: 24, padding: space.xl, gap: space.md }}>
            <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{title}</Text>
            <TextInput
              ref={field}
              value={text}
              onChangeText={setText}
              autoFocus
              selectTextOnFocus={initial !== ''}
              autoCapitalize="words"
              placeholder="Store name, like Meijer or Aldi"
              placeholderTextColor={t.onSurfaceVariant}
              accessibilityLabel="Store name"
              returnKeyType="done"
              onSubmitEditing={() => ok && onDone(text)}
              style={[styles.dialogInput, { backgroundColor: t.surfaceContainer, color: t.onSurface, borderColor: t.outlineVariant }]}
            />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.lg }}>
              <Pressable onPress={() => onDone(null)} accessibilityRole="button" style={{ padding: space.sm }}>
                <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
              </Pressable>
              <Pressable onPress={() => ok && onDone(text)} disabled={!ok} accessibilityRole="button" accessibilityState={{ disabled: !ok }} style={{ padding: space.sm }}>
                <Text style={{ color: ok ? t.primary : t.onSurfaceVariant, fontWeight: '600' }}>{confirm}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Check({ on, round = false }: { on: boolean; round?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.box, { borderRadius: round ? 12 : 6, borderColor: on ? t.primary : t.outline, backgroundColor: on ? t.primary : 'transparent' }]}>
      {on && <Icon name="check_rounded" size={16} color={t.onPrimary} />}
    </View>
  );
}

function AddItemRow({ onAdd, suggest, hint = 'Add an item' }: { onAdd: (t: string) => void; suggest: (typed: string) => string[]; hint?: string }) {
  const t = useTheme();
  const [text, setText] = useState('');
  const offers = suggest(text);
  const submit = (v?: string): void => {
    const s = (v ?? text).trim();
    if (s === '') return;
    onAdd(s);
    setText('');
  };
  return (
    <View style={{ paddingTop: space.xs, gap: space.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <TextInput
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => submit()}
          returnKeyType="done"
          placeholder={hint}
          placeholderTextColor={t.onSurfaceVariant}
          style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
        />
        <Pressable onPress={() => submit()} disabled={text.trim() === ''} accessibilityRole="button" accessibilityLabel="Add to the list" style={{ padding: space.sm }}>
          <Icon name="add_rounded" size={30} color={text.trim() === '' ? t.outlineVariant : t.primary} />
        </Pressable>
      </View>
      {offers.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
          {offers.map((o) => (
            <Pressable key={o} onPress={() => submit(o)} accessibilityRole="button" style={[styles.pill, { borderColor: t.outline }]}>
              <Text style={{ color: t.onSurface }}>{o}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {text.trim() !== '' && offers.length === 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 12, marginLeft: space.xs }}>Amounts work too: "2 lb chicken"</Text>}
    </View>
  );
}

function Tab({ label, selected, onPress, onLongPress, outlined = false }: { label: string; selected: boolean; onPress: () => void; onLongPress?: () => void; outlined?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityHint={onLongPress === undefined ? undefined : 'Hold to rename, move or delete'}
      style={[
        styles.tab,
        { backgroundColor: selected ? t.primary : outlined ? 'transparent' : t.surfaceContainerHigh, borderColor: outlined ? t.outline : 'transparent' },
      ]}
    >
      <Text style={{ color: selected ? t.onPrimary : t.onSurface, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------ the List tab

export function ListScreen({
  data,
  family,
  kroger = null,
  onScan,
}: {
  data: DataContainer;
  family?: FamilyService | null;
  kroger?: KrogerCartLink | null;
  onScan?: () => void;
}) {
  const t = useTheme();
  const stores = storeBook();
  const vm = useMemo(() => new GroceryController(data, stores), [data, stores]);
  useEffect(() => () => vm.dispose(), [vm]);
  const state = useStateFlow(vm.state);
  useStateFlow(stores.history); // re-render the offers as names are typed
  const [snack, setSnack] = useState<Snack | null>(null);
  const serial = useRef(0);
  const [menu, setMenu] = useState<{ title: string; options: MenuOption[] } | null>(null);
  const [ask, setAsk] = useState<{ title: string; initial: string; confirm: string; then: (name: string) => void } | null>(null);
  const [shopping, setShopping] = useState(false);
  /** Step-through shopping on the retailer's own site (Meijer / Walmart store lists). */
  const [stepShop, setStepShop] = useState<{ chain: StepShopChain; items: readonly GroceryItem[] } | null>(null);

  const say = (text: string, undo: readonly GroceryItem[] | null = null): void => setSnack({ text, undo, n: ++serial.current });
  const open = (url: string, failure: string): void => void Linking.openURL(url).catch(() => say(failure));

  // ---- stores
  const newStore = (thenPush?: readonly GroceryItem[]): void =>
    setAsk({
      title: 'New store',
      initial: '',
      confirm: 'Add',
      then: (name) => {
        if (!vm.addStore(name)) {
          say(StoreBook.clean(name) === null ? 'Give the store a short name.' : `You already have ${name.trim()}.`);
          return;
        }
        if (thenPush !== undefined && thenPush.length > 0) pushTo(thenPush, StoreBook.clean(name));
      },
    });

  const storeMenu = (store: string): void =>
    setMenu({
      title: store,
      options: [
        {
          label: 'Rename',
          onPick: () =>
            setAsk({ title: `Rename ${store}`, initial: store, confirm: 'Rename', then: (to) => !vm.renameStore(store, to) && say("Couldn't rename it: pick another name.") }),
        },
        { label: 'Move left', onPick: () => vm.moveStore(store, -1) },
        { label: 'Move right', onPick: () => vm.moveStore(store, 1) },
        {
          label: 'Delete store',
          detail: 'Its items go back to All.',
          onPick: () => {
            vm.deleteStore(store);
            say(`Deleted ${store}. Its items are back on All.`);
          },
        },
      ],
    });

  const pushTo = (items: readonly GroceryItem[], store: string | null): void => {
    const before = vm.snapshot();
    vm.push(items, store);
    const what = items.length === 1 ? items[0]!.name : `${items.length} items`;
    say(store === null ? `${what} back on All` : `Put ${what} in ${store}`, before);
  };

  /** Which store? Suggested one first, then every store, a new one, and (for items in a store) back to All. */
  const pickStore = (items: readonly GroceryItem[]): void => {
    if (items.length === 0) return;
    const b = vm.book;
    const suggested = items.length === 1 ? b.suggest(items[0]!) : null;
    const anyInStore = items.some((it) => it.store !== null);
    const options: MenuOption[] = [];
    if (suggested !== null) options.push({ label: suggested, detail: 'Where it went last time', onPick: () => pushTo(items, suggested) });
    for (const s of b.stores) if (s !== suggested) options.push({ label: s, onPick: () => pushTo(items, s) });
    options.push({ label: 'New store…', onPick: () => newStore(items) });
    if (anyInStore) options.push({ label: 'Back to All', onPick: () => pushTo(items, null) });
    setMenu({ title: items.length === 1 ? `Put ${items[0]!.name} in…` : `Put ${items.length} items in…`, options });
  };

  const check = (item: GroceryItem, checked: boolean): void => {
    const before = vm.snapshot();
    vm.setChecked(item, checked);
    if (checked) say(`Bought ${item.name}`, before);
  };

  const removeAll = (items: readonly GroceryItem[]): void => {
    if (items.length === 0) return;
    const before = vm.snapshot();
    vm.removeAll(items);
    say(items.length === 1 ? `Removed ${items[0]!.name}` : `Removed ${items.length} items`, before);
  };

  const remove = (item: GroceryItem): void => {
    const before = vm.snapshot();
    vm.remove(item);
    say(`Removed ${item.name}`, before);
  };

  const clearAll = (view: string | null): void => {
    const items = vm.clearAllTargets();
    if (items.length === 0) {
      say(view === null ? 'All is already empty.' : `${view} is already empty.`);
      return;
    }
    const count = items.length === 1 ? '1 item' : `${items.length} items`;
    Alert.alert(view === null ? 'Clear All?' : `Clear ${view}?`, view === null ? `Takes ${count} off the list. Items in your stores stay.` : `Takes ${count} off the ${view} list.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Clear ${count}`,
        onPress: () => {
          const before = vm.snapshot();
          vm.removeAll(items);
          say(`Cleared ${count}`, before);
        },
      },
    ]);
  };

  const rowMenu = (row: GroceryRow, index: number): void => {
    const item = row.item;
    const store = vm.book.find(item.store);
    const chain = store === null ? 'other' : storeChainOf(store);
    const isKroger = chain === 'kroger' || (chain === 'other' && state.store === 'KROGER');
    const searchName = chain === 'walmart' ? 'Walmart' : isKroger ? 'Kroger' : 'Meijer';
    const searchUrl = chain === 'walmart' ? WalmartSearch.urlForItem(item) : isKroger ? vm.krogerUrl(item) : vm.meijerUrl(item);
    const options: MenuOption[] = [{ label: 'Put in a store…', onPick: () => pickStore([item]) }];
    if (state.view !== null) {
      options.push({ label: 'Select', onPick: () => vm.select(item) });
      if (index > 0) options.push({ label: 'Move up', onPick: () => vm.reorder(index, index - 1) });
      if (index >= 0 && index < state.storeRows.length - 1) options.push({ label: 'Move down', onPick: () => vm.reorder(index, index + 1) });
    }
    options.push({ label: `Search at ${searchName}`, onPick: () => open(searchUrl, `No app on this phone can open ${searchName}.`) });
    options.push({ label: 'Remove from the list', onPick: () => remove(item) });
    setMenu({ title: item.name, options });
  };

  const share = (): void => {
    if (state.toBuy.length === 0) say('Nothing left to send.');
    else void Share.share({ title: 'Grocery list', message: vm.shareText() });
  };

  const onAll = state.view === null;
  const selecting = GroceryUi.selecting(state);

  const renderRow = (row: GroceryRow, index: number, muted = false): ReactNode => {
    const item = row.item;
    const picked = state.selected.has(item.id);
    const tap = (): void => (onAll || selecting ? vm.select(item) : check(item, !item.checked));
    return (
      <Pressable
        key={`grocery-${item.id}`}
        onPress={tap}
        onLongPress={() => (selecting && !onAll ? vm.select(item) : rowMenu(row, index))}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: onAll || selecting ? picked : item.checked }}
        accessibilityHint={`Hold for more for ${item.name}`}
        style={styles.listRow}
      >
        {onAll || !selecting ? <Check on={onAll || selecting ? picked : item.checked} /> : <Check on={picked} round />}
        <View style={{ flex: 1 }}>
          <Text style={{ color: muted ? t.onSurfaceVariant : t.onSurface, fontSize: 16, textDecorationLine: muted ? 'line-through' : 'none' }}>{row.text}</Text>
          {!muted && row.detail !== null && row.detail.trim() !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{row.detail}</Text>}
        </View>
        {onAll && !muted && (
          <Pressable
            onPress={() => pickStore([item])}
            accessibilityRole="button"
            accessibilityLabel={item.store === null ? `Put ${item.name} in a store` : `Move ${item.name}`}
            style={item.store === null ? { padding: space.sm } : [styles.chip, { borderColor: t.outline }]}
          >
            {item.store === null ? <Icon name="shopping_cart_rounded" size={20} color={t.onSurfaceVariant} /> : <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{item.store}</Text>}
          </Pressable>
        )}
      </Pressable>
    );
  };

  const checkedSection = (): ReactNode =>
    state.checked.length === 0 ? null : (
      // A fragment, not a View: each checked row is its own row of the list (rowList.tsx).
      <>
        <View key="checked-head" style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={() => vm.toggleChecked()} accessibilityRole="button" style={{ flex: 1, minHeight: 48, justifyContent: 'center' }}>
            <Text style={[styles.heading, { color: t.onSurfaceVariant }]}>
              CHECKED · {state.checked.length} <Icon name={state.showChecked ? 'expand_less_rounded' : 'expand_more_rounded'} size={16} color={t.onSurfaceVariant} />
            </Text>
          </Pressable>
          <Pressable onPress={() => vm.clearChecked()} accessibilityRole="button" style={{ padding: space.sm }}>
            <Text style={{ color: t.primary, fontWeight: '600' }}>Clear checked</Text>
          </Pressable>
        </View>
        {state.showChecked && state.checked.map((r) => renderRow(r, -1, true))}
      </>
    );

  const master = (): ReactNode => {
    const skipped = state.skipped.length;
    return (
      <>
        {family != null && <FamilyToggle family={family} />}
        <AddItemRow onAdd={(s) => vm.addManual(s)} suggest={(s) => stores.suggestions(s)} />
        {state.loaded && GroceryUi.isEmpty(state) && (
          <View style={{ alignItems: 'center', paddingVertical: space.xl * 2, gap: space.sm }}>
            <Icon name="shopping_basket_rounded" size={56} color={t.onSurfaceVariant} />
            <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800' }}>YOUR LIST IS EMPTY</Text>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>Type above to add something, add a recipe from its page, or tap Make list on your plan.</Text>
          </View>
        )}
        {state.loaded && !GroceryUi.isEmpty(state) && state.groups.length === 0 && (
          <Text style={{ color: t.onSurfaceVariant, paddingVertical: space.lg }}>Everything is in a store. Tap a store above to see its list.</Text>
        )}
        {skipped > 0 && (
          <Pressable onPress={() => vm.toggleSkipped()} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center' }}>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
              <Icon name="home_rounded" size={14} color={t.onSurfaceVariant} /> Skipped {skipped} thing{skipped === 1 ? '' : 's'} you have at home · {state.showSkipped ? 'Hide' : 'Show'}
            </Text>
          </Pressable>
        )}
        {state.groups.length > 0 && state.stores.length === 0 && !selecting && (
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13, paddingTop: space.xs }}>Tip: check items, then Add to store. Hold one for more.</Text>
        )}
        {state.groups.map(([aisle, rows]) => (
          <Fragment key={aisle}>
            <Pressable key="head" onPress={() => vm.toggleAisle(aisle)} accessibilityRole="button" accessibilityLabel={`${AISLE_LABELS[aisle]}, ${rows.length}. ${state.collapsed.has(aisle) ? 'Show' : 'Hide'}`} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={[styles.heading, { color: t.onSurfaceVariant }]}>
                {AISLE_LABELS[aisle].toUpperCase()} · {rows.length} <Icon name={state.collapsed.has(aisle) ? 'expand_more_rounded' : 'expand_less_rounded'} size={16} color={t.onSurfaceVariant} />
              </Text>
            </Pressable>
            {!state.collapsed.has(aisle) && rows.map((r) => renderRow(r, -1))}
          </Fragment>
        ))}
        {checkedSection()}
        {state.showSkipped && state.skipped.length > 0 && (
          <>
            <Text key="home-head" style={[styles.heading, { color: t.onSurfaceVariant, paddingVertical: space.sm }]}>AT HOME</Text>
            {state.skipped.map((r) => (
              <View key={`skipped-${r.item.id}`} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurfaceVariant }}>{r.text}</Text>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{r.item.fromRecipes.length > 0 ? `You have this at home · ${r.item.fromRecipes.join(', ')}` : 'You have this at home'}</Text>
                </View>
                <Pressable onPress={() => vm.addAnyway(r.item)} accessibilityRole="button" style={{ padding: space.sm }}>
                  <Text style={{ color: t.primary, fontWeight: '600' }}>Add anyway</Text>
                </Pressable>
              </View>
            ))}
          </>
        )}
      </>
    );
  };

  const storeView = (): ReactNode => {
    const store = state.view!;
    const sortLabel = STORE_SORTS.find((s) => s.wire === state.sort)?.label ?? '';
    return (
      <>
        <AddItemRow onAdd={(s) => vm.addManual(s)} suggest={(s) => stores.suggestions(s)} hint={`Add to ${store}`} />
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={{ flex: 1, color: t.onSurfaceVariant, fontSize: 13 }}>
            {state.sort === 'path' ? (state.learned ? 'Sorted by your usual path · hold to move one' : 'Sorted by aisle until it learns your path') : `Sorted ${sortLabel}`}
          </Text>
          <Pressable
            onPress={() => setMenu({ title: `Sort ${store}`, options: STORE_SORTS.map((s) => ({ label: s.wire === state.sort ? `${s.label} ✓` : s.label, onPick: () => vm.sortBy(s.wire) })) })}
            accessibilityRole="button"
            accessibilityLabel={`Sort ${store}`}
            style={{ padding: space.sm }}
          >
            <Icon name="sort_rounded" size={22} color={t.onSurfaceVariant} />
          </Pressable>
        </View>
        {state.storeRows.length > 0 ? (
          <Text style={{ color: t.onSurfaceVariant, fontWeight: '600' }}>{state.storeRows.length} left to buy</Text>
        ) : (
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', paddingVertical: space.xl }}>
            {state.checked.length > 0 ? `All done at ${store}. Everything here is bought.` : `Nothing in ${store} yet. On All, check items and tap Add to store.`}
          </Text>
        )}
        {state.storeRows.map((r, i) => renderRow(r, i))}
        {checkedSection()}
      </>
    );
  };

  // ---- the bottom buttons
  const krogerHere = kroger !== null && kroger.enabled && state.view !== null && storeChainOf(state.view) === 'kroger';
  const viewChain = state.view === null ? 'other' : storeChainOf(state.view);
  let actions: ReactNode = null;
  if (selecting) {
    const picked = state.toBuy.filter((it) => state.selected.has(it.id));
    actions = (
      <>
        <Pressable onPress={() => vm.clearSelection()} accessibilityRole="button" accessibilityLabel="Cancel" style={{ padding: space.sm }}>
          <Icon name="close_rounded" size={24} color={t.onSurface} />
        </Pressable>
        <Pressable onPress={() => removeAll(picked)} accessibilityRole="button" accessibilityLabel={`Remove ${picked.length}`} style={{ padding: space.sm }}>
          <Icon name="delete_outline_rounded" size={24} color={t.onSurface} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Button label={onAll ? `Add ${picked.length} to store` : `Put ${picked.length} in…`} onPress={() => pickStore(picked)} />
        </View>
      </>
    );
  } else if (!state.loaded || GroceryUi.isEmpty(state)) {
    actions = null;
  } else if (onAll && GroceryUi.unpushed(state) > 0) {
    const unpushed = state.onAll;
    actions = (
      <>
        <View style={{ flex: 1 }}>
          <Button label={state.stores.length === 0 ? 'Add store' : 'Put all in…'} kind="outlined" onPress={() => (state.stores.length === 0 ? newStore(unpushed) : pickStore(unpushed))} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label={SHOP_THE_LIST} onPress={() => setShopping(true)} />
        </View>
      </>
    );
  } else if (krogerHere) {
    const items = state.storeRows.map((r) => r.item);
    actions = (
      <>
        <View style={{ flex: 1 }}>
          <Button label={SHOP_THE_LIST} kind="outlined" onPress={() => setShopping(true)} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label="Send to Kroger cart"
            onPress={() => (items.length === 0 ? say('Nothing left to send.') : kroger!.open(items, (sent) => sent.forEach((g) => vm.setChecked(g, true))))}
          />
        </View>
      </>
    );
  } else if (!onAll && isStepShopChain(viewChain)) {
    const items = state.storeRows.map((r) => r.item);
    const chain = viewChain;
    actions = (
      <>
        <View style={{ flex: 1 }}>
          <Button label={SHOP_THE_LIST} kind="outlined" onPress={() => setShopping(true)} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label={`Shop on ${STEP_SHOP_SITES[chain].site}`}
            onPress={() => (items.length === 0 ? say('Nothing left to shop for.') : setStepShop({ chain, items }))}
          />
        </View>
      </>
    );
  } else {
    actions = (
      <View style={{ flex: 1 }}>
        <Button label={SHOP_THE_LIST} onPress={() => setShopping(true)} />
      </View>
    );
  }

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <TabBar
        title="Grocery list"
        right={
          <View style={{ flexDirection: 'row' }}>
            {state.loaded && !GroceryUi.isEmpty(state) && (
              <Pressable onPress={() => clearAll(state.view)} accessibilityRole="button" accessibilityLabel="Clear all" style={{ padding: space.sm }}>
                <Icon name="delete_sweep_rounded" size={26} color="#FFFFFF" />
              </Pressable>
            )}
            <Pressable onPress={share} accessibilityRole="button" accessibilityLabel="Text the list" style={{ padding: space.sm }}>
              <Icon name="ios_share_rounded" size={26} color="#FFFFFF" />
            </Pressable>
          </View>
        }
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.xs }}>
        <Tab label={state.onAll.length === 0 ? ALL_STORES : `${ALL_STORES} · ${state.onAll.length}`} selected={onAll} onPress={() => vm.show(null)} />
        {state.stores.map((s) => {
          const n = state.counts.get(s) ?? 0;
          return <Tab key={`tab-${s}`} label={n === 0 ? s : `${s} · ${n}`} selected={state.view === s} onPress={() => vm.show(s)} onLongPress={() => storeMenu(s)} />;
        })}
        <Tab label="+ Store" selected={false} outlined onPress={() => newStore()} />
      </ScrollView>
      {/* Only the rows near the screen are built (rowList.tsx): a long list no longer lays out every item at once. */}
      <RowList contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: 96 }}>{onAll ? master() : storeView()}</RowList>
      {onScan !== undefined && (
        <Pressable onPress={onScan} accessibilityRole="button" accessibilityLabel="Scan a barcode" style={[styles.fab, { backgroundColor: t.primary, bottom: actions === null ? space.lg : 80 }]}>
          <Icon name="qr_code_scanner_rounded" size={28} color={t.onPrimary} />
        </Pressable>
      )}
      <SnackBar snack={snack} onClose={() => setSnack(null)} onUndo={() => {
        if (snack?.undo != null) vm.restore(snack.undo);
        setSnack(null);
      }} />
      {actions !== null && <View style={[styles.actions, { borderTopColor: t.outlineVariant, backgroundColor: t.background }]}>{actions}</View>}
      {menu !== null && <MenuSheet title={menu.title} options={menu.options} onClose={() => setMenu(null)} />}
      {ask !== null && (
        <NameDialog
          title={ask.title}
          initial={ask.initial}
          confirm={ask.confirm}
          onDone={(name) => {
            const then = ask.then;
            setAsk(null);
            if (name !== null) then(name);
          }}
        />
      )}
      {stepShop !== null && (
        <Modal visible animationType="slide" onRequestClose={() => setStepShop(null)}>
          <AboveNavBar>
          <StepShopScreen
            chain={stepShop.chain}
            items={stepShop.items}
            onClose={() => setStepShop(null)}
            onMarkBought={(bought) => {
              const before = vm.snapshot();
              bought.forEach((g) => vm.setChecked(g, true));
              say(bought.length === 1 ? `Bought ${bought[0]!.name}` : `Marked ${bought.length} items bought`, before);
            }}
          />
          </AboveNavBar>
        </Modal>
      )}
      {shopping && (
        <Modal visible animationType="slide" onRequestClose={() => setShopping(false)}>
          <AboveNavBar>
          <ShopStoresScreen
            state={state}
            onBack={() => setShopping(false)}
            onOpen={(s) => {
              setShopping(false);
              vm.show(s);
            }}
          />
          </AboveNavBar>
        </Modal>
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ Shop the list

function ShopStoresScreen({ state, onBack, onOpen }: { state: GroceryUiState; onBack: () => void; onOpen: (store: string) => void }) {
  const t = useTheme();
  const unpushed = ShopStores.notInStore(GroceryUi.unpushed(state));
  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={SHOP_THE_LIST} onBack={onBack} />
      {state.stores.length === 0 ? (
        <View style={{ flex: 1, justifyContent: 'center', padding: space.xl, gap: space.md }}>
          <View style={{ alignItems: 'center' }}><Icon name="storefront_rounded" size={56} color={t.onSurfaceVariant} /></View>
          <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800', textAlign: 'center' }}>NO STORES YET</Text>
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>On the list, check the things you want and tap Add to store.</Text>
          <Button label="Back to the list" onPress={onBack} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.sm }}>
          <Text style={{ color: t.onSurfaceVariant, fontWeight: '600' }}>Pick a store to shop</Text>
          {state.stores.map((s) => {
            const left = state.counts.get(s) ?? 0;
            return (
              <Pressable key={`shop-store-${s}`} onPress={() => onOpen(s)} accessibilityRole="button" style={[styles.storeRow, { backgroundColor: t.surfaceContainerHigh }]}>
                <Icon name={left === 0 ? 'check_circle_rounded' : 'storefront_rounded'} size={26} color={t.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurface, fontSize: 17, fontWeight: '600' }}>{s}</Text>
                  <Text style={{ color: t.onSurfaceVariant }}>{ShopStores.line(left)}</Text>
                </View>
                <Icon name="chevron_right_rounded" size={26} color={t.onSurfaceVariant} />
              </Pressable>
            );
          })}
          {unpushed !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{unpushed}</Text>}
        </ScrollView>
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------ barcode scanner

/** Say it's trouble as one plain line (which step failed; no error codes). */
function sayTroubleLine(t: SayTrouble): string {
  switch (t) {
    case 'mic':
      return ScanWords.micDenied;
    case 'packBroken':
      return ScanWords.packBroken;
    case 'noRecognizer':
      return ScanWords.cantListen;
    case 'systemFailed':
      return ScanWords.systemFailed;
    case 'offlineFailed':
      return ScanWords.offlineFailed;
    case 'nothingHeard':
      return ScanWords.nothingHeard;
  }
}

/**
 * The own-beep easter egg (Todd 2026-12-01: "as an easter egg, long press 'Beep on scan' lets you record your voice for
 * a beep"). Record (up to 2 s, tap again to stop), Play the take, Use this, Reset to beep, Cancel. The recording stays
 * on this phone. Shown only where the native recorder exists (canRecordBeep).
 */
function OwnBeepSheet({ custom, onUse, onReset, onClose }: { custom: boolean; onUse: () => void; onReset: () => void; onClose: () => void }) {
  const t = useTheme();
  const [recording, setRecording] = useState(false);
  const [left, setLeft] = useState(OWN_BEEP_MAX_MS);
  const [hasTake, setHasTake] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      void stopBeepSounds().then(dropBeepTake);
    };
  }, []);
  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    setLeft(OWN_BEEP_MAX_MS);
    const tick = setInterval(() => setLeft(OWN_BEEP_MAX_MS - (Date.now() - started)), 100);
    return () => clearInterval(tick);
  }, [recording]);

  const record = async (): Promise<void> => {
    if (recording) {
      await stopBeepTake();
      return;
    }
    setNote(null);
    setHasTake(false);
    setRecording(true);
    const take = await recordBeepTake();
    if (!live.current) return;
    setRecording(false);
    if ('ms' in take) setHasTake(true);
    else setNote(take.trouble === 'mic' ? ScanWords.beepMicDenied : ScanWords.beepRecordFailed);
  };

  const action = (label: string, onPress: () => void, enabled = true, strong = false): ReactNode => (
    <Pressable
      key={label}
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      style={({ pressed }) => [
        { minHeight: 44, paddingHorizontal: space.md, borderRadius: 999, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
        { borderColor: t.primary, backgroundColor: strong ? t.primary : 'transparent', opacity: !enabled ? 0.4 : pressed ? 0.8 : 1 },
      ]}
    >
      <Text style={{ color: strong ? t.onPrimary : t.primary, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );

  const progress = recording ? Math.min(1, Math.max(0, 1 - left / OWN_BEEP_MAX_MS)) : 0;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel={ScanWords.cancel} />
        <View style={{ backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: space.xl, paddingBottom: space.xl + navBarInset, gap: space.md }}>
          <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }}>{ScanWords.ownBeepTitle}</Text>
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{recording ? ScanWords.recordingLeft(left) : ScanWords.ownBeepNote}</Text>
          <View style={{ height: 6, borderRadius: 999, backgroundColor: t.surfaceContainerHigh, overflow: 'hidden' }}>
            <View style={{ height: 6, width: `${Math.round(progress * 100)}%`, backgroundColor: t.primary }} />
          </View>
          {note !== null && <Text style={{ color: t.onSurface }}>{note}</Text>}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {action(recording ? ScanWords.stop : hasTake ? ScanWords.recordAgain : ScanWords.record, () => void record(), true, !hasTake || recording)}
            {action(ScanWords.playTake, () => void playBeepTake(), hasTake && !recording)}
            {action(ScanWords.useTake, onUse, hasTake && !recording, hasTake && !recording)}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {action(ScanWords.resetBeep, onReset, custom && !recording)}
            {action(ScanWords.cancel, onClose)}
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The barcode scanner (List and Pantry, and the starter's "Stock your spice rack"). Todd's change (2026-11-30):
 * "Continuous scan", remembered on the phone. On, the camera keeps going: "scan scan scan" for the list (each one added,
 * with Undo for the last), and "scan, mark amount, scan" for the pantry (after each scan it waits for how much is
 * there, then takes the next). Off, it takes one code and waits for "Scan another". One hold is one scan (ScanDebounce).
 *
 * Todd's change (2026-12-01, Pantry): "scan once, then name, then tap amount, then done, then scan next... I'm getting
 * some things scanning three times before I move the item off screen". On the Pantry each item is one step at a time:
 * a scan stops the camera taking codes; an unknown code asks for its name; then how much is there (the bars, starting
 * full, or "count instead"; a can that was just counted up needs no bars); one Done saves the name and the amount and
 * goes on. "Continuous scan" on the Pantry now only means the camera is live again after Done (off: it also waits for
 * "Scan another"). The List keeps "scan scan scan". A package held in view is never taken twice: its wait restarts on
 * every sighting, so it scans again only after it has been out of view for 2 s.
 *
 * Todd's change (2026-12-01): "if a name doesn't show up ... allow typing the name. Clicking done saves the name and
 * moves to the next item." An unknown code (or one whose name is only numbers) still goes on as "Item <code>", and the
 * scanner stops taking codes (continuous too) until it is named or skipped. Two ways to name it (Todd: "add say it"):
 * "Say it" listens once (the phone's recognizer, else the offline voice pack; free-form, on the phone; a recognizer
 * that fails is not tried again this run, and the pack download is offered: services/scanner.ts) and core
 * spokenNameSuggestions fills the box; or type. Other guesses show as chips, and the box stays editable. The phone's
 * own reading of a label photo went (Todd 2026-12-01: "OCR is useless, dump it completely"); in its place (Todd: "add
 * that in place of the OCR we had") "Read the label" takes one photo with the live camera on the person's tap and
 * sends it to the server's `label` kind (advanced features, 0 actions, under the Snap switch; shown only when advanced
 * features can be used here), which answers the name for the box. A late answer after the person typed, named or
 * skipped is dropped. On the List, "Done" (or the keyboard's done key)
 * renames the item, remembers the name for that barcode (files/barcode-names.json, so the next scan of it finds the
 * item) and goes on to the next scan; on the Pantry the one Done under the amount does that. "Skip" leaves
 * "Item <code>". The screen's own close button is "Finish". Also Todd (2026-12-01): "when you scan a barcode, can you
 * make a 'checkout' beep?": one beep per accepted code (not per camera frame), with a "Beep on scan" switch, on unless
 * turned off.
 */
export function BarcodeScanScreen({ data, target, onBack, stores = storeBook() }: { data: DataContainer; target: ScanTarget; onBack: () => void; stores?: StoreBookFile }) {
  const t = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const debounce = useRef(new ScanDebounce());
  const [added, setAdded] = useState<string[]>([]);
  // The last scan, for Undo (and, on the Pantry, how much is there).
  const [last, setLast] = useState<{ pantry: PantryScan } | { grocery: GroceryScan } | null>(null);
  // An unknown code waiting for a name, and its code.
  const [toName, setToName] = useState<{ code: string; scan: { pantry: PantryScan } | { grocery: GroceryScan } } | null>(null);
  const [nameText, setNameText] = useState('');
  const [listening, setListening] = useState(false);
  const [readingLabel, setReadingLabel] = useState(false);
  const camera = useRef<CameraView>(null);
  const nameTextRef = useRef('');
  const [canSay, setCanSay] = useState<SayReady | null>(null);
  const [labelNote, setLabelNote] = useState<string | null>(null);
  const [moreNames, setMoreNames] = useState<string[]>([]);
  const toNameRef = useRef(toName);
  toNameRef.current = toName;
  nameTextRef.current = nameText;
  // Read the label: as Snap decides whether a photo may go to advanced features.
  const advancedOn = useStateFlow(data.settings.advancedFeaturesEnabled);
  const advancedOff = AdvancedFeatures.parse(useStateFlow(data.settings.advancedOff));
  const labelAi = advancedOn && !advancedOff.has('snap') ? aiNow() : null;
  const [bars, setBars] = useState(5);
  const [needsAmount, setNeedsAmount] = useState(false);
  const [held, setHeld] = useState(false); // one-at-a-time: a code was taken; waits for "Scan another"
  // Pantry: the item just scanned is still being named / marked; the camera waits for its Done.
  const [pending, setPending] = useState(false);
  const toMaster = useStateFlow(stores.scansToMaster);
  const continuous = useStateFlow(stores.continuousScan);
  const beep = useStateFlow(stores.scanBeep);
  const beepRef = useRef(beep);
  beepRef.current = beep;
  const ownBeep = useStateFlow(stores.scanBeepCustom);
  const ownBeepRef = useRef(ownBeep);
  ownBeepRef.current = ownBeep;
  const [beepSheet, setBeepSheet] = useState(false);
  // Todd (2026-11-30, iPhone): "continuous scan isn't continuous". With the switch on the List takes the next code
  // straight away; the Pantry waits for its item's Done (Todd 2026-12-01: "scan once, then name, then tap amount, then
  // done, then scan next"), then the camera is live again without "Scan another".
  // An unknown code waiting for its name (or being said) holds the camera in both modes, so scans don't
  // pile up behind the name box.
  const waiting = (!continuous && held) || toName !== null || listening || readingLabel || pending;
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current !== null) clearTimeout(flashTimer.current);
  }, []);
  const showFlash = (line: string): void => {
    setFlash(line);
    if (flashTimer.current !== null) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1600);
  };
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;

  useEffect(() => stores.load(), [stores]);
  // "Say it": whether this phone can listen (recognizer or offline voice pack); asked once when a name is first needed.
  const needName = toName !== null;
  useEffect(() => {
    if (!needName || canSay !== null) return;
    let live = true;
    void sayReady().then((r) => live && setCanSay(r));
    return () => {
      live = false;
    };
  }, [needName, canSay]);
  useEffect(() => () => {
    void stopListeningForName();
  }, []);
  useEffect(() => {
    if (permission !== null && !permission.granted && permission.canAskAgain) void requestPermission();
  }, [permission, requestPermission]);

  const lineOf = (s: { pantry: PantryScan } | { grocery: GroceryScan }): string => ('pantry' in s ? s.pantry.line : s.grocery.line);

  const onCode = async (raw: string | undefined): Promise<void> => {
    const code = (raw ?? '').trim();
    if (!isProductBarcode(code)) return;
    const now = Date.now();
    if (busyRef.current || waitingRef.current) {
      debounce.current.touch(code, now);
      return;
    }
    if (!debounce.current.accept(code, now)) return;
    if (beepRef.current) playScanBeep(ownBeepRef.current);
    busyRef.current = true;
    setBusy(true);
    try {
      let scan: { pantry: PantryScan } | { grocery: GroceryScan };
      let known: boolean;
      if (target === 'pantry') {
        const r = await scanIntoPantry(data, lookup, code);
        scan = { pantry: r };
        known = r.known;
        setBars(5);
        // A counted item (a can, a box) was one more: no amount to ask, only Done.
        setNeedsAmount(!r.counted);
        setPending(true);
      } else {
        const r = await scanIntoGrocery(data, lookup, code, stores);
        scan = { grocery: r };
        known = r.known;
      }
      setAdded((a) => [lineOf(scan), ...a]);
      setLast(scan);
      showFlash(lineOf(scan));
      if (!known) {
        setToName({ code, scan });
        toNameRef.current = { code, scan };
        setNameText('');
        setLabelNote(null);
        setMoreNames([]);
      }
      setHeld(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const markAmount = (n: number): void => {
    if (last === null || !('pantry' in last)) return;
    setBars(n);
    setScannedAmount(data, last.pantry.id, n);
    setNeedsAmount(false);
  };

  const undoLast = (): void => {
    if (last === null) return;
    if ('pantry' in last) undoPantryScan(data, last.pantry);
    else undoGroceryScan(data, last.grocery);
    const line = lineOf(last);
    setAdded((a) => {
      const i = a.indexOf(line);
      return i < 0 ? a : [...a.slice(0, i), ...a.slice(i + 1)];
    });
    if (toName !== null && lineOf(toName.scan) === line) clearNaming();
    setLast(null);
    setNeedsAmount(false);
    setPending(false);
    setHeld(false);
  };

  /** Closes the name box (named or skipped). */
  const dropNaming = (): void => {
    if (listening) void stopListeningForName();
    setToName(null);
    toNameRef.current = null;
    setNameText('');
    setLabelNote(null);
    setMoreNames([]);
  };

  /** The name box is finished with (named or skipped): on to the next scan. */
  const clearNaming = (): void => {
    dropNaming();
    if (!continuous) setHeld(false);
  };

  /** Renames the item to the typed name and remembers it for its barcode. Blank leaves "Item <code>". */
  const applyName = (): void => {
    if (toName === null) return;
    const typed = nameText.trim();
    if (typed === '') return;
    // The pantry item as it is now ("count instead" may have changed its line since the scan).
    const s = 'pantry' in toName.scan && last !== null && 'pantry' in last && last.pantry.id === toName.scan.pantry.id ? last : toName.scan;
    const renamed: { pantry: PantryScan } | { grocery: GroceryScan } | null =
      'pantry' in s
        ? (() => { const r = renamePantryScan(data, s.pantry, typed); return r === null ? null : { pantry: r }; })()
        : (() => { const r = renameGroceryScan(data, s.grocery, typed, stores); return r === null ? null : { grocery: r }; })();
    if (renamed !== null) {
      barcodeNames().remember(toName.code, typed);
      const before = lineOf(s);
      setAdded((a) => a.map((l) => (l === before ? lineOf(renamed) : l)));
      if (last !== null && lineOf(last) === before) setLast(renamed);
    }
  };

  /** List: "Done" in the name box renames the item and goes on to the next scan. */
  const saveName = (): void => {
    applyName();
    Keyboard.dismiss();
    clearNaming();
  };

  /** Pantry: the one Done for the item. Saves the name (if typed; the amount was set as the bars were tapped) and goes on. */
  const finishPantryItem = (): void => {
    applyName();
    Keyboard.dismiss();
    dropNaming();
    setPending(false);
    setNeedsAmount(false);
    // Continuous: the camera is live again; off: it waits for "Scan another".
    setHeld(!continuous);
  };

  /** Pantry: the name box's Skip leaves "Item <code>" and goes on to how much is there. */
  const skipPantryName = (): void => {
    Keyboard.dismiss();
    dropNaming();
  };

  /** The offline voice pack's download, offered with why (no recognizer, or the phone's one didn't respond). */
  const offerPack = (why: string): void => {
    Alert.alert(ScanWords.sayIt, why, [
      { text: 'Not now', style: 'cancel' },
      {
        text: `Download (${VoicePack.SIZE_LABEL})`,
        onPress: () => {
          const pack = voicePack();
          if (pack === null) return;
          setLabelNote(ScanWords.downloadingPack);
          void pack.download().then((ok) => {
            const s = pack.state.value;
            setLabelNote(ok ? ScanWords.packReady : s.kind === 'Failed' ? s.message : "Couldn't download the voice pack");
            if (ok) setCanSay('ready');
          });
        },
      },
    ]);
  };

  /** "Say it": listens once and puts what was heard in the box (other guesses as chips). The person taps Done. */
  const sayName = async (): Promise<void> => {
    const waitingFor = toName;
    if (waitingFor === null || readingLabel) return;
    if (listening) {
      await stopListeningForName();
      return;
    }
    if (canSay === 'pack') {
      offerPack(ScanWords.needsPack);
      return;
    }
    Keyboard.dismiss();
    setListening(true);
    setLabelNote(null);
    try {
      const r = await listenForName();
      if (toNameRef.current?.code !== waitingFor.code) return; // undone or skipped meanwhile
      if ('offerPack' in r) {
        // The phone's speech service didn't respond (GrapheneOS and other phones without Google's): the pack instead.
        setCanSay('pack');
        setLabelNote(ScanWords.speechServiceFailed);
        offerPack(ScanWords.speechServiceFailed);
        return;
      }
      if ('trouble' in r) {
        if (r.trouble === 'noRecognizer' || r.trouble === 'systemFailed') setCanSay(await sayReady());
        setLabelNote(sayTroubleLine(r.trouble));
        return;
      }
      const names = spokenNameSuggestions(r.heard);
      if (names.length === 0) {
        setLabelNote(ScanWords.nothingHeard);
        return;
      }
      setNameText(names[0]!);
      setMoreNames(names.slice(1));
    } finally {
      setListening(false);
    }
  };

  /** "Read the label": one photo with the live camera, sent to advanced features; the name it reads fills the box. */
  const readLabel = async (): Promise<void> => {
    const waitingFor = toName;
    const ai = labelAi;
    if (waitingFor === null || ai === null || readingLabel || listening || camera.current === null) return;
    const typedBefore = nameText;
    Keyboard.dismiss();
    setReadingLabel(true);
    setLabelNote(null);
    // Dropped when the item was named, skipped or undone meanwhile, or the person typed in the box.
    const stale = (): boolean => toNameRef.current?.code !== waitingFor.code || nameTextRef.current !== typedBefore;
    const small = `${phonePaths().cacheDir}/scan-label.jpg`;
    let shotPath: string | null = null;
    try {
      const shot = await camera.current.takePictureAsync({ quality: 0.9 });
      shotPath = plainPath(shot.uri);
      if (!(await Intake.prepareJpeg(shotPath, small, 0, [0, 0, 1, 1], LabelRead.MAX_PX, LabelRead.QUALITY))) {
        if (!stale()) setLabelNote(ScanWords.nothingRead);
        return;
      }
      const b64 = await new File(`file://${small}`).base64();
      if (stale()) return;
      const r = await ai.ask('LABEL', LabelRead.payload(b64));
      if (stale()) return;
      if (r.kind !== 'Ok') {
        setLabelNote(r.message); // switched off, limit, paused, offline, not deployed: the gateway's own line
        return;
      }
      const name = LabelRead.name(r.text, waitingFor.code);
      if (name === '') {
        setLabelNote(ScanWords.nothingRead);
        return;
      }
      setNameText(name);
      setMoreNames([]);
    } catch {
      if (!stale()) setLabelNote(ScanWords.nothingRead);
    } finally {
      for (const f of [shotPath, small]) {
        try {
          if (f !== null) expoFiles.delete(f);
        } catch {
          // the cache folder is cleared by the phone anyway
        }
      }
      setReadingLabel(false);
    }
  };

  const lastPantry = last !== null && 'pantry' in last ? last.pantry : null;

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      <BackBar title={ScanWords.title(target)} onBack={onBack} />
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {permission?.granted ? (
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
            onBarcodeScanned={(r) => void onCode(r.data)}
          />
        ) : permission !== null ? (
          <View style={{ flex: 1, justifyContent: 'center', padding: space.xl, gap: space.md }}>
            <Text style={{ color: '#FFFFFF', textAlign: 'center', fontSize: 16 }}>{ScanWords.noCamera}</Text>
            {permission.canAskAgain ? (
              <Button label="Allow the camera" onPress={() => void requestPermission()} />
            ) : (
              <Button label="Open settings" onPress={() => void Linking.openSettings()} />
            )}
          </View>
        ) : null}
        {busy && (
          <View style={[StyleSheet.absoluteFill, { justifyContent: 'center' }]} pointerEvents="none">
            <ActivityIndicator size="large" color="#FFFFFF" />
          </View>
        )}
        {flash !== null && !busy && (
          <View pointerEvents="none" style={{ position: 'absolute', left: space.lg, right: space.lg, top: space.lg, borderRadius: 12, padding: space.md, backgroundColor: 'rgba(0,0,0,0.72)', flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Icon name="check_circle_rounded" size={22} color="#FFFFFF" />
            <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '700', flex: 1 }} numberOfLines={2}>{flash}</Text>
          </View>
        )}
        {continuous && permission?.granted && !busy && flash === null && toName === null && !pending && (
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: space.md, alignItems: 'center' }}>
            <Text style={{ color: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: space.md, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' }}>
              {added.length === 0 ? ScanWords.ready : ScanWords.readyNext(added.length)}
            </Text>
          </View>
        )}
      </View>
      <ScrollView style={{ flexGrow: 0, maxHeight: '55%' }} contentContainerStyle={{ padding: space.lg, gap: space.sm }} keyboardShouldPersistTaps="handled">
        {last !== null ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Icon name="check_circle_rounded" size={20} color={t.primary} />
            <Text style={{ color: t.onSurface, flex: 1, fontWeight: '600' }} numberOfLines={2}>{lineOf(last)}</Text>
            <Pressable onPress={undoLast} accessibilityRole="button" accessibilityLabel={`Undo ${lineOf(last)}`} style={{ padding: space.sm }}>
              <Text style={{ color: t.primary, fontWeight: '700' }}>Undo</Text>
            </Pressable>
          </View>
        ) : null}
        <Text style={{ color: t.onSurfaceVariant }} numberOfLines={3}>{added.length === 0 ? ScanWords.idle : ScanWords.added(added)}</Text>
        {toName !== null && (
          <View style={{ gap: space.xs }}>
            <Text style={{ color: t.onSurface }}>{ScanWords.unknown(toName.code)}</Text>
            {canSay !== null && canSay !== 'none' && (
              <Pressable
                onPress={() => void sayName()}
                disabled={readingLabel}
                accessibilityRole="button"
                accessibilityLabel={listening ? `${ScanWords.stop} listening` : ScanWords.sayIt}
                accessibilityState={{ busy: listening }}
                style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 10, backgroundColor: t.primary }}
              >
                <Icon name={listening ? 'mic_rounded' : 'mic_none_rounded'} size={22} color={t.onPrimary} />
                <Text style={{ color: t.onPrimary, fontWeight: '700' }}>{listening ? ScanWords.stop : ScanWords.sayIt}</Text>
              </Pressable>
            )}
            {listening && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <ActivityIndicator size="small" color={t.primary} />
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>{ScanWords.listening}</Text>
              </View>
            )}
            {canSay === 'none' && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{ScanWords.cantListen}</Text>}
            {labelAi !== null && permission?.granted && (
              <Pressable
                onPress={() => void readLabel()}
                disabled={readingLabel || listening}
                accessibilityRole="button"
                accessibilityLabel={ScanWords.photoNote}
                accessibilityState={{ disabled: readingLabel || listening, busy: readingLabel }}
                style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: t.primary, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 8, opacity: listening ? 0.5 : 1 }}
              >
                {readingLabel ? <ActivityIndicator size="small" color={t.primary} /> : <Icon name="camera_alt_rounded" size={20} color={t.primary} />}
                <View>
                  <Text style={{ color: t.primary, fontWeight: '700' }}>{readingLabel ? ScanWords.reading : ScanWords.photoLabel}</Text>
                  {!readingLabel && <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{ScanWords.photoNote}</Text>}
                </View>
              </Pressable>
            )}
            {labelNote !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{labelNote}</Text>}
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
              <TextInput
                value={nameText}
                onChangeText={setNameText}
                onSubmitEditing={target === 'pantry' ? () => Keyboard.dismiss() : saveName}
                placeholder={ScanWords.namePlaceholder}
                accessibilityLabel={ScanWords.nameIt}
                returnKeyType="done"
                placeholderTextColor={t.onSurfaceVariant}
                style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
              />
              <Pressable
                onPress={target === 'pantry' ? skipPantryName : () => { Keyboard.dismiss(); clearNaming(); }}
                accessibilityRole="button"
                accessibilityLabel={`${ScanWords.skip}: leave it as Item ${toName.code}`}
                style={{ padding: space.sm }}
              >
                <Text style={{ color: t.onSurfaceVariant }}>{ScanWords.skip}</Text>
              </Pressable>
              {/* The Pantry has one Done for the whole item, under the amount. */}
              {target !== 'pantry' && (
                <Pressable onPress={saveName} accessibilityRole="button" style={{ padding: space.sm }}>
                  <Text style={{ color: t.primary, fontWeight: '700' }}>{ScanWords.done}</Text>
                </Pressable>
              )}
            </View>
            {moreNames.length > 0 && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.xs }}>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{ScanWords.suggestions}</Text>
                {moreNames.map((n) => (
                  <Pressable key={`name-${n}`} onPress={() => setNameText(n)} accessibilityRole="button" style={[styles.pill, { borderColor: t.outlineVariant }]}>
                    <Text style={{ color: t.onSurface }}>{n}</Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        )}
        {lastPantry !== null && pending && !lastPantry.counted && (
          <>
            {/* Everything starts on bars; the same thing scanned again is when a count makes sense. */}
            <Pressable
              onPress={() => {
                const item = data.pantry.all().find((p) => p.id === lastPantry.id);
                if (item === undefined) return;
                const n = lastPantry.before === null ? 1 : 2;
                data.pantry.setCount(item, n);
                const line = `${lastPantry.name} (${n})`;
                const now = { pantry: { ...lastPantry, counted: true, line } };
                setAdded((a) => a.map((l) => (l === lastPantry.line ? line : l)));
                setLast(now);
                setNeedsAmount(false);
                showFlash(line);
              }}
              accessibilityRole="button"
              style={{ alignSelf: 'flex-start', borderWidth: 1, borderColor: t.primary, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6 }}
            >
              <Text style={{ color: t.primary, fontWeight: '700' }}>{ScanWords.countInstead(lastPantry.before === null ? 1 : 2)}</Text>
            </Pressable>
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>{ScanWords.howMuch(lastPantry.name)}</Text>
            <View style={{ flexDirection: 'row', gap: space.xs }}>
              {[1, 2, 3, 4, 5].map((n) => (
                <Pressable
                  key={n}
                  onPress={() => markAmount(n)}
                  accessibilityRole="button"
                  accessibilityLabel={n === 5 ? 'Full' : `${n} of 5`}
                  accessibilityState={{ selected: n === bars }}
                  style={{ flex: 1, height: 36, justifyContent: 'center' }}
                >
                  <View style={{ height: 14, borderRadius: 999, backgroundColor: n <= bars ? t.primary : t.surfaceContainerHigh }} />
                </Pressable>
              ))}
            </View>
            {needsAmount && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{ScanWords.markThenDone}</Text>}
          </>
        )}
        {lastPantry !== null && pending && lastPantry.counted && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{ScanWords.countedDone}</Text>}
        {pending && <Button label={ScanWords.done} onPress={finishPantryItem} />}
        {!continuous && held && toName === null && !pending && <Button label={ScanWords.scanAnother} onPress={() => setHeld(false)} />}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{ScanWords.continuous}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{continuous ? ScanWords.continuousOn(target) : ScanWords.continuousOff}</Text>
          </View>
          <Switch
            value={continuous}
            onValueChange={(on) => {
              stores.setContinuousScan(on);
              if (on) setHeld(false);
            }}
            accessibilityLabel={ScanWords.continuous}
          />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          {/* The own-beep easter egg: a long press on the label (not the switch), no visible hint; screen readers get
              it as an action. Only where the native recorder exists. */}
          <Pressable
            style={{ flex: 1 }}
            onLongPress={canRecordBeep ? () => setBeepSheet(true) : undefined}
            disabled={!canRecordBeep}
            accessibilityActions={canRecordBeep ? [{ name: 'recordBeep', label: ScanWords.recordOwnBeep }] : undefined}
            onAccessibilityAction={(e) => {
              if (canRecordBeep && e.nativeEvent.actionName === 'recordBeep') setBeepSheet(true);
            }}
          >
            <Text style={{ color: t.onSurface, fontSize: 16 }}>{ScanWords.beep}</Text>
            <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{beep ? (ownBeep ? ScanWords.beepOnCustom : ScanWords.beepOn) : ScanWords.beepOff}</Text>
          </Pressable>
          <Switch value={beep} onValueChange={(on) => stores.setScanBeep(on)} accessibilityLabel={ScanWords.beep} />
        </View>
        {target === 'grocery' && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.onSurface, fontSize: 16 }}>{ScanWords.toMaster}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{toMaster ? ScanWords.toMasterOn : ScanWords.toMasterOff}</Text>
            </View>
            <Switch value={toMaster} onValueChange={(on) => stores.setScansToMaster(on)} accessibilityLabel={ScanWords.toMaster} />
          </View>
        )}
        <Button label={ScanWords.finish} onPress={onBack} />
      </ScrollView>
      {beepSheet && (
        <OwnBeepSheet
          custom={ownBeep}
          onUse={() => {
            void stopBeepSounds().then(() => {
              if (keepBeepTake()) stores.setScanBeepCustom(true);
              setBeepSheet(false);
            });
          }}
          onReset={() => {
            deleteOwnBeep();
            stores.setScanBeepCustom(false);
            setBeepSheet(false);
          }}
          onClose={() => setBeepSheet(false)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  input: { flex: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 16 },
  dialogInput: { minHeight: 48, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 12, fontSize: 16 },
  heading: { fontSize: 13, fontWeight: '700' },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, minHeight: 56 },
  box: { width: 24, height: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 4 },
  tab: { borderRadius: 999, borderWidth: 1, paddingHorizontal: space.md, height: 40, justifyContent: 'center' },
  snack: { position: 'absolute', left: space.lg, right: space.lg, bottom: 84, borderRadius: 12, flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg, paddingRight: space.sm, minHeight: 48, elevation: 4 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  fab: { position: 'absolute', right: space.lg, width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  storeRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: 16, minHeight: 72, paddingHorizontal: space.md, paddingVertical: space.sm },
});
