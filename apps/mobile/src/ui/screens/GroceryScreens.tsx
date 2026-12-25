// The List tab (Flutter features/grocery/grocery_screen.dart, shop_stores_screen.dart and barcode_scan_screen.dart, app
// 1.0.44), over core GroceryController. "All" is the master list: one add box (amounts read: "2 lb chicken"; earlier items
// offered as you type), items by aisle under headings that fold, each with a store chip. The checkbox always means
// bought (Todd 2026-12-07, "simplify" #7; it used to pick items for a store on All): it fills the pantry, and in a
// store's list also teaches the store's path. The store chip, or Select in the hold menu, puts items in a store. Hold a row for more (put in a store, search at Kroger/Meijer, remove). Which list shows is the row of
// store pills under the header (Todd 2026-12-02: "remove the pills from the white space and replace them with the
// stores"): All, each store with what is left to buy there, and + Store; hold a store's pill to rename, move or delete
// it. The header has the place switcher Recipes, Plan and Pantry have (PlaceSwitcher.tsx). Under the pills is the
// control Recipes and Pantry have (listControls.tsx): the add box where their search is, and the count line with a
// store's Sort. Every change says what it did, with Undo.
//
// Deviations: no swipes (React Native has no Dismissible without a gesture library; the chip and the hold menu do the
// same two things), and a store's own order is fixed with Move up / Move down in the hold menu instead of a drag.
import {
  AdvancedFeatures,
  AISLE_LABELS,
  GroceryController,
  GroceryUi,
  OpenFoodFactsLookup,
  RememberingLookup,
  SHOP_THE_LIST,
  ControlWords,
  STORE_SORT_CHOICES,
  StoreChoiceWords,
  allListNote,
  storeChoices,
  storeSortLabel,
  type FamilyBox,
  type GroupsRepository,
  ScanDebounce,
  ScanWords,
  STEP_SHOP_SITES,
  ShopStores,
  StoreBook,
  isStepShopChain,
  isProductBarcode,
  LabelRead,
  amountsOf,
  chooseScanContainer,
  pantryGroceryItem,
  addPantryItemsToList,
  FamilyPantryWords,
  spokenNameSuggestions,
  VoicePack,
  nameFromLabel,
  nameScan,
  scanItem,
  scanName,
  scanBrand,
  scanStep,
  setScannedAmount,
  undoGroceryScan,
  undoPantryScan,
  storeChainOf,
  storeSearchLink,
  itemFromAlcoholRecipe,
  PartnerLinkWords,
  SUGGESTED_STORES,
  type DataContainer,
  type FamilyService,
  type GroceryItem,
  type GroceryRow,
  type GroceryUiState,
  type SayTrouble,
  type ScanResult,
  type ScanContainerChoice,
  type ScanTarget,
  type ShopLinkContext,
  type StepShopChain,
  type StoreBookFile,
  PastedLines,
} from '@coquina/core';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { File } from 'expo-file-system';
import { Fragment, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { RowList } from '../rowList';
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, View, useWindowDimensions, type TextInput as RNTextInput } from 'react-native';
import { Switch } from '../brandSwitch';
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
import { useUndoLineTimer } from '../snackLine';
import { Icon } from '../icons';
import { PlaceButton, PlaceNote, usePlaces } from '../PlaceSwitcher';
import type { FriendGroupsService } from '../../services/friendGroups';
import { StepShopScreen } from './StepShopScreen';
import { ChoiceMenu, CountLine, ListControls } from '../listControls';
import { CART_FAB, ShoppingBar, ShoppingCartButton, ShoppingPopup, useShoppingMode, type ShoppingPush } from '../shoppingMode';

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

/** The List's line: 3 s, or 8 s with Undo, held while touched (bug hunt 2026-12-03; ui/snackLine.tsx). */
function SnackBar({ snack, onUndo, onClose }: { snack: Snack | null; onUndo: () => void; onClose: () => void }) {
  const t = useTheme();
  const touch = useUndoLineTimer(snack, snack !== null && snack.undo !== null, onClose);
  if (snack === null) return null;
  return (
    <View style={[styles.snack, { backgroundColor: t.onSurface }]} accessibilityLiveRegion="polite" {...touch}>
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
export function MenuSheet({ title, subtitle, options, onClose }: { title: string; subtitle?: string; options: readonly MenuOption[]; onClose: () => void }) {
  const t = useTheme();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
        <View style={{ backgroundColor: t.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: space.md, paddingBottom: space.md + navBarInset, maxHeight: '80%' }}>
          <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700', paddingHorizontal: space.xl, paddingBottom: space.sm }}>{title}</Text>
          {subtitle !== undefined && subtitle !== '' && (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 14, paddingHorizontal: space.xl, paddingBottom: space.sm }}>{subtitle}</Text>
          )}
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

/** A list line's brand and note (Todd 2026-12-01: "Store it properly", "have a field ... for note"). The brand goes in
 * front of the product in store searches; blank clears either. Laid out as NameDialog (iOS focus, keyboard). */
function GroceryDetailsDialog({ item, onDone }: { item: GroceryItem; onDone: (v: { brand: string; note: string } | null) => void }) {
  const t = useTheme();
  const [brand, setBrand] = useState(item.brand ?? '');
  const [note, setNote] = useState(item.note ?? '');
  const field = useRef<ComponentRef<typeof RNTextInput>>(null);
  const focus = (): void => {
    setTimeout(() => field.current?.focus(), Platform.OS === 'ios' ? 50 : 0);
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onDone(null)} onShow={focus}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable onPress={() => onDone(null)} accessible={false} style={{ flex: 1, justifyContent: 'center', padding: space.xl, backgroundColor: 'rgba(0,0,0,0.32)' }}>
          <Pressable onPress={() => undefined} accessible={false} style={{ backgroundColor: t.surface, borderRadius: 24, padding: space.xl, gap: space.md }}>
            <Text style={{ color: t.onSurface, fontSize: 22, fontWeight: '700' }}>{item.name}</Text>
            <TextInput
              ref={field}
              value={brand}
              onChangeText={setBrand}
              placeholder="Brand (optional), like Lawry's"
              placeholderTextColor={t.onSurfaceVariant}
              accessibilityLabel="Brand (optional)"
              style={[styles.dialogInput, { backgroundColor: t.surfaceContainer, color: t.onSurface, borderColor: t.outlineVariant }]}
            />
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Note (optional)"
              placeholderTextColor={t.onSurfaceVariant}
              accessibilityLabel="Note (optional)"
              multiline
              style={[styles.dialogInput, { backgroundColor: t.surfaceContainer, color: t.onSurface, borderColor: t.outlineVariant }]}
            />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.lg }}>
              <Pressable onPress={() => onDone(null)} accessibilityRole="button" style={{ padding: space.sm }}>
                <Text style={{ color: t.primary, fontWeight: '600' }}>Cancel</Text>
              </Pressable>
              <Pressable onPress={() => onDone({ brand, note })} accessibilityRole="button" style={{ padding: space.sm }}>
                <Text style={{ color: t.primary, fontWeight: '600' }}>Save</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Check({ on, round = false, big = false }: { on: boolean; round?: boolean; big?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.box, big && styles.boxBig, { borderRadius: round ? (big ? 17 : 12) : big ? 8 : 6, borderColor: on ? t.primary : t.outline, backgroundColor: on ? t.primary : 'transparent' }]}>
      {on && <Icon name="check_rounded" size={big ? 24 : 16} color={t.onPrimary} />}
    </View>
  );
}

/**
 * The List's control (listControls.tsx, the one Recipes and Pantry have, in the same place): the add box where their
 * search is (amounts read: "2 lb chicken"; earlier items offered under it as you type). The store is picked with the
 * pills above it, so there is one way to pick it.
 */
function AddItemRow({ lead, onAdd, suggest, hint = 'Add an item' }: { lead?: ReactNode; onAdd: (t: string) => void; suggest: (typed: string) => string[]; hint?: string }) {
  const t = useTheme();
  const [text, setText] = useState('');
  const offers = suggest(text);
  const submit = (v?: string): void => {
    const s = (v ?? text).trim();
    if (s === '') return;
    // A pasted list is one item per line (bug hunt p4: a single-line box on Android keeps the line breaks it is pasted
    // with); a long one asks first.
    const lines = PastedLines.split(s);
    if (PastedLines.needsConfirm(lines)) {
      Alert.alert(PastedLines.confirmTitle(lines.length), PastedLines.confirmBody(lines), [
        { text: 'Cancel', style: 'cancel' },
        {
          text: PastedLines.confirmButton(lines.length),
          onPress: () => {
            onAdd(s);
            setText('');
          },
        },
      ]);
      return;
    }
    onAdd(s);
    setText('');
  };
  return (
    <ListControls
      lead={lead}
      field={{ value: text, onChange: setText, placeholder: hint, icon: 'add_shopping_cart_rounded', onSubmit: () => submit(), returnKeyType: 'done' }}
      trailing={
        <Pressable onPress={() => submit()} disabled={text.trim() === ''} accessibilityRole="button" accessibilityLabel="Add to the list" style={{ padding: space.xs }}>
          <Icon name="add_rounded" size={30} color={text.trim() === '' ? t.outlineVariant : t.primary} />
        </Pressable>
      }
    >
      {offers.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, paddingHorizontal: space.lg, paddingBottom: space.sm }}>
          {offers.map((o) => (
            <Pressable key={o} onPress={() => submit(o)} accessibilityRole="button" style={[styles.pill, { borderColor: t.outline }]}>
              <Text style={{ color: t.onSurface }}>{o}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {text.trim() !== '' && offers.length === 0 && <Text style={{ color: t.onSurfaceVariant, fontSize: 12, marginLeft: space.lg + space.xs, paddingBottom: space.sm }}>Amounts work too: "2 lb chicken"</Text>}
    </ListControls>
  );
}

/** One store pill: All, a store ("Kroger · 3"), or + Store. Hold a store's pill for its rename / move / delete. */
function StorePill({ label, a11y, selected, onPress, onLongPress, outlined = false }: { label: string; a11y: string; selected: boolean; onPress: () => void; onLongPress?: () => void; outlined?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ selected }}
      accessibilityHint={onLongPress === undefined ? undefined : StoreChoiceWords.pillHint}
      accessibilityActions={onLongPress === undefined ? undefined : [{ name: 'longpress', label: StoreChoiceWords.pillHint }]}
      onAccessibilityAction={onLongPress === undefined ? undefined : (e) => e.nativeEvent.actionName === 'longpress' && onLongPress()}
      style={[styles.tab, { backgroundColor: selected ? t.primary : outlined ? 'transparent' : t.surfaceContainerHigh, borderColor: outlined ? t.outline : 'transparent' }]}
    >
      <Text style={{ color: selected ? t.onPrimary : outlined ? t.primary : t.onSurface, fontWeight: '600' }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------ the List tab

export function ListScreen({
  data,
  family,
  familyBox,
  friendGroups,
  groups,
  kroger = null,
  onScan,
  shoppingPush = null,
}: {
  data: DataContainer;
  family?: FamilyService | null;
  /** The place switcher's sources (PlaceSwitcher.tsx), as on Recipes, Plan and Pantry. */
  familyBox?: FamilyBox | null;
  friendGroups?: FriendGroupsService | null;
  groups?: GroupsRepository | null;
  kroger?: KrogerCartLink | null;
  onScan?: () => void;
  /** Shopping mode's push while the screen is locked (the family notify devices; null = in-app only). */
  shoppingPush?: ShoppingPush | null;
}) {
  const t = useTheme();
  // Todd (2026-12-02): "add the same pill button for group as the others and make it function the same way". The List
  // follows the plan's place (the phone holds one plan and list at a time), and picking here picks for every tab.
  const placed = usePlaces('list', { data, familyBox, family, friendGroups, groups });
  const stores = storeBook();
  const vm = useMemo(() => new GroceryController(data, stores), [data, stores]);
  useEffect(() => () => vm.dispose(), [vm]);
  const state = useStateFlow(vm.state);
  useStateFlow(stores.history); // re-render the offers as names are typed
  // Todd (2026-12-03): every store link goes through the partner-link wrapper (core shop/partnerLinks.ts) with the
  // "Shopping partner links" switch, and Walmart's alcohol rule reads the person's recipes (read once per use).
  const partnerOn = useStateFlow(data.settings.partnerLinksOn);
  const links = useMemo((): ShopLinkContext => {
    let recipes: ReturnType<DataContainer['recipes']['all']> | null = null;
    return { enabled: partnerOn, alcohol: (item) => itemFromAlcoholRecipe(item, (recipes ??= data.recipes.all())) };
  }, [partnerOn, data]);
  const [snack, setSnack] = useState<Snack | null>(null);
  const serial = useRef(0);
  const [menu, setMenu] = useState<{ title: string; options: MenuOption[] } | null>(null);
  const [ask, setAsk] = useState<{ title: string; initial: string; confirm: string; then: (name: string) => void } | null>(null);
  const [details, setDetails] = useState<GroceryItem | null>(null);
  const [shopping, setShopping] = useState(false);
  const [sortPick, setSortPick] = useState(false);
  /** Step-through shopping on the retailer's own site (Meijer / Walmart / Azure Standard store lists). */
  const [stepShop, setStepShop] = useState<{ chain: StepShopChain; items: readonly GroceryItem[] } | null>(null);

  const say = (text: string, undo: readonly GroceryItem[] | null = null): void => setSnack({ text, undo, n: ++serial.current });
  const open = (url: string, failure: string): void => void Linking.openURL(url).catch(() => say(failure));
  // Shopping mode (Todd 2026-12-03): the cart in the header, the bar, bigger rows and the family's adds popping up.
  const shop = useShoppingMode({ data, family, push: shoppingPush, onEnded: (text) => say(text) });

  // ---- stores
  /** Why a store couldn't be added (null = it was). */
  const addStoreOrSay = (name: string): boolean => {
    if (vm.addStore(name)) return true;
    const c = StoreBook.clean(name);
    say(
      c === null
        ? 'Give the store a short name.'
        : StoreBook.isAllName(c)
          ? StoreChoiceWords.notAll
          : vm.book.find(c) !== null
            ? `You already have ${vm.book.find(c)}.`
            : StoreChoiceWords.tooMany(StoreBook.MAX_STORES),
    );
    return false;
  };
  /** + Store: the new store's (empty) list shows. From Add N to store / Put in…: the items go in it, All stays. */
  const newStore = (thenPush?: readonly GroceryItem[]): void =>
    setAsk({
      title: 'New store',
      initial: '',
      confirm: 'Add',
      then: (name) => {
        // A store already there (any case) is simply used: its list shows, or the items go in it.
        const had = vm.book.find(name);
        if (had === null && !addStoreOrSay(name)) return;
        const store = had ?? StoreBook.clean(name);
        if (thenPush !== undefined && thenPush.length > 0) pushTo(thenPush, store);
        else vm.show(store);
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
        // Only the moves that move it (bug hunt 2026-12-02: the first pill offered Move up, which did nothing).
        ...(state.stores.indexOf(store) > 0 ? [{ label: 'Move up', onPick: () => vm.moveStore(store, -1) }] : []),
        ...(state.stores.indexOf(store) < state.stores.length - 1 ? [{ label: 'Move down', onPick: () => vm.moveStore(store, 1) }] : []),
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
    // Todd 2026-12-01: "show Azure Standard as one of the default stores to add". Offered, never added until picked.
    for (const s of SUGGESTED_STORES) {
      if (b.find(s) === null) {
        options.push({
          label: s,
          detail: 'Add this store',
          onPick: () => {
            if (addStoreOrSay(s)) pushTo(items, StoreBook.clean(s));
          },
        });
      }
    }
    // No trailing "…" (bug hunt 2026-12-02: it read as a stray period, "Put 2 items in." and "New store.").
    options.push({ label: 'New store', onPick: () => newStore(items) });
    if (anyInStore) options.push({ label: 'Back to All', onPick: () => pushTo(items, null) });
    setMenu({ title: items.length === 1 ? `Put ${items[0]!.name} in a store` : `Put ${items.length} items in a store`, options });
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
    const searchName = chain === 'azure' ? 'Azure Standard' : chain === 'walmart' ? 'Walmart' : isKroger ? 'Kroger' : 'Meijer';
    const link = storeSearchLink(chain === 'azure' || chain === 'walmart' ? chain : isKroger ? 'kroger' : 'meijer', item, links);
    const options: MenuOption[] = [{ label: 'Put in a store…', onPick: () => pickStore([item]) }];
    // Select (several at once, then Add N to store / Put N in…) on All too, now that a tap there marks bought.
    options.push({ label: 'Select', onPick: () => vm.select(item) });
    if (state.view !== null) {
      if (index > 0) options.push({ label: 'Move up', onPick: () => vm.reorder(index, index - 1) });
      if (index >= 0 && index < state.storeRows.length - 1) options.push({ label: 'Move down', onPick: () => vm.reorder(index, index + 1) });
    }
    // Todd (2026-12-01): the brand (used in store searches) and a note of the person's own.
    options.push({ label: 'Brand and note…', onPick: () => setDetails(item) });
    // "Partner link" beside it only when the link really carries a partner tag (none do today).
    options.push({ label: `Search at ${searchName}${link.tagged ? ` · ${PartnerLinkWords.disclosure}` : ''}`, onPick: () => open(link.url, `No app on this phone can open ${searchName}.`) });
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
    const addedBy = shop.addedBy(item.addedBy);
    const tap = (): void => (selecting ? vm.select(item) : check(item, !item.checked));
    return (
      <Pressable
        key={`grocery-${item.id}`}
        onPress={tap}
        onLongPress={() => (selecting ? vm.select(item) : rowMenu(row, index))}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: selecting ? picked : item.checked }}
        accessibilityHint={`Hold for more for ${item.name}`}
        style={[styles.listRow, shop.on && styles.listRowBig]}
      >
        {selecting ? <Check on={picked} round big={shop.on} /> : <Check on={item.checked} big={shop.on} />}
        <View style={{ flex: 1 }}>
          <Text style={{ color: muted ? t.onSurfaceVariant : t.onSurface, fontSize: shop.on ? 20 : 16, textDecorationLine: muted ? 'line-through' : 'none' }}>{row.text}</Text>
          {!muted && row.detail !== null && row.detail.trim() !== '' && <Text style={{ color: t.onSurfaceVariant, fontSize: shop.on ? 15 : 13 }}>{row.detail}</Text>}
          {/* Todd (feedback 2026-12-06): "In family, put who added it to the list" (core addedByLine). */}
          {!muted && addedBy !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: shop.on ? 14 : 12 }}>{addedBy}</Text>}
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
    const atHomeMenu = (item: GroceryItem): void =>
      setMenu({ title: item.name, options: [{ label: 'Add anyway', onPick: () => vm.addAnyway(item) }, { label: 'Remove from the list', onPick: () => remove(item) }] });
    const allNote = allListNote({ onAll: state.onAll.length, toBuy: state.toBuy.length, checked: state.checked.length, skipped });
    return (
      <>
        {state.loaded && GroceryUi.isEmpty(state) && (
          <View style={{ alignItems: 'center', paddingVertical: space.xl * 2, gap: space.sm }}>
            <Icon name="shopping_basket_rounded" size={56} color={t.onSurfaceVariant} />
            <Text style={{ color: t.onSurface, fontSize: 20, fontWeight: '800' }}>YOUR LIST IS EMPTY</Text>
            <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>Type above to add something, add a recipe from its page, or tap Make list on your plan.</Text>
          </View>
        )}
        {/* Bug hunt p4: what All says with no rows of its own (in a store, at home, or bought; core allListNote). */}
        {state.loaded && !GroceryUi.isEmpty(state) && state.groups.length === 0 && allNote !== null && (
          <Text style={{ color: t.onSurfaceVariant, paddingVertical: space.lg }}>{allNote}</Text>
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
              // Bug hunt p4: a line you have at home can be taken off the list too (hold: Add anyway / Remove).
              <Pressable
                key={`skipped-${r.item.id}`}
                onLongPress={() => atHomeMenu(r.item)}
                accessibilityHint={`Hold for more for ${r.item.name}`}
                accessibilityActions={[{ name: 'longpress', label: 'More' }]}
                onAccessibilityAction={(e) => e.nativeEvent.actionName === 'longpress' && atHomeMenu(r.item)}
                style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.onSurfaceVariant }}>{r.text}</Text>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 12 }}>{r.item.fromRecipes.length > 0 ? `You have this at home · ${r.item.fromRecipes.join(', ')}` : 'You have this at home'}</Text>
                </View>
                <Pressable onPress={() => vm.addAnyway(r.item)} accessibilityRole="button" style={{ padding: space.sm }}>
                  <Text style={{ color: t.primary, fontWeight: '600' }}>Add anyway</Text>
                </Pressable>
              </Pressable>
            ))}
          </>
        )}
      </>
    );
  };

  const storeView = (): ReactNode => {
    const store = state.view!;
    return (
      <>
        {/* How many are left and the Sort button are on the control's count line; the path's own state stays here. */}
        {state.sort === 'path' && state.storeRows.length > 0 && (
          <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{state.learned ? 'Sorted by your usual path · hold to move one' : 'Sorted by aisle until it learns your path'}</Text>
        )}
        {state.storeRows.length === 0 && (
          <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', paddingVertical: space.xl }}>
            {state.checked.length > 0 ? StoreChoiceWords.allBought(store) : StoreChoiceWords.emptyStore(store)}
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
          <Button label={state.stores.length === 0 ? 'Add store' : 'Put all in a store'} kind="outlined" onPress={() => (state.stores.length === 0 ? newStore(unpushed) : pickStore(unpushed))} />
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
        title="List"
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Pressable onPress={share} accessibilityRole="button" accessibilityLabel="Text the list" style={{ padding: space.sm }}>
              <Icon name="ios_share_rounded" size={26} color="#FFFFFF" />
            </Pressable>
            <View style={{ marginRight: space.sm }}>
              <PlaceButton tab="list" placed={placed} />
            </View>
          </View>
        }
      />
      <PlaceNote note={placed.shown.note} />
      {shop.on && <ShoppingBar wiggle={shop.wiggle} onEnd={shop.end} />}
      {/* Todd's report (2026-12-02): "I selected a store, but the store wasn't in my list.... now I can't see the list or
          the store". The pills are always here, whatever is picked and however empty its list is; the core keeps the
          pick to a store the book has (else All). Todd's ask the same day: "remove the pills from the white space and
          replace them with the stores". Send to Kroger cart, Shop on <site> and Shop the list follow the pill picked. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={styles.pills}>
        {storeChoices(state.stores, GroceryUi.allCount(state), (s) => state.counts.get(s) ?? 0).map((c) => {
          const store = c.value;
          const on = state.view === store;
          return (
            <StorePill
              key={store === null ? 'pill-all' : `pill-${store}`}
              label={c.label}
              a11y={StoreChoiceWords.pillLabel(store, c.count, on)}
              selected={on}
              onPress={() => vm.show(store)}
              onLongPress={store === null ? undefined : () => storeMenu(store)}
            />
          );
        })}
        <StorePill label={StoreChoiceWords.addPill} a11y={StoreChoiceWords.newStore} selected={false} outlined onPress={() => newStore()} />
      </ScrollView>
      <AddItemRow onAdd={(s) => vm.addManual(s)} suggest={(s) => stores.suggestions(s)} hint={onAll ? undefined : `Add to ${state.view}`} />
      {state.loaded && (!onAll || !GroceryUi.isEmpty(state)) && (
        <CountLine
          text={StoreChoiceWords.leftToBuy(onAll ? state.onAll.length : state.storeRows.length)}
          tight={!onAll}
          sort={onAll ? null : { short: storeSortLabel(state.sort), label: storeSortLabel(state.sort), onPress: () => setSortPick(true) }}
        >
          {/* Todd (2026-12-25): "a clear grocery list button". It was a sweep icon with no words in the title bar; now
              a button that says what it does, beside the count it empties. Asks first, and Undo brings the list back. */}
          {!GroceryUi.isEmpty(state) && !selecting && (
            <Pressable
              onPress={() => clearAll(state.view)}
              accessibilityRole="button"
              accessibilityLabel={onAll ? 'Clear list' : `Clear the ${state.view} list`}
              hitSlop={8}
              style={[styles.clearList, { borderColor: t.primary }]}
            >
              <Icon name="delete_sweep_rounded" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontWeight: '700' }} numberOfLines={1}>
                Clear list
              </Text>
            </Pressable>
          )}
        </CountLine>
      )}
      {/* Only the rows near the screen are built (rowList.tsx): a long list no longer lays out every item at once. */}
      {/* A new list (another store, or the other place's) starts at its top: kept by its key, a list scrolled far down
          could be drawn from where the longer one was, with nothing showing. */}
      <RowList key={`${placed.shown.place.ref}|${state.view ?? ''}`} contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: shop.on ? 96 : 96 + CART_FAB + space.md }}>
        {onAll ? master() : storeView()}
      </RowList>
      {onScan !== undefined && (
        <Pressable onPress={onScan} accessibilityRole="button" accessibilityLabel="Scan a barcode" style={[styles.fab, { backgroundColor: t.primary, bottom: actions === null ? space.lg : 80 }]}>
          <Icon name="qr_code_scanner_rounded" size={28} color={t.onPrimary} />
        </Pressable>
      )}
      {!shop.on && <ShoppingCartButton bottom={(actions === null ? space.lg : 80) + (onScan !== undefined ? CART_FAB + space.md : 0)} onPress={shop.start} />}
      <SnackBar snack={snack} onClose={() => setSnack(null)} onUndo={() => {
        if (snack?.undo != null) vm.restore(snack.undo);
        setSnack(null);
      }} />
      {actions !== null && <View style={[styles.actions, { borderTopColor: t.outlineVariant, backgroundColor: t.background }]}>{actions}</View>}
      <ChoiceMenu
        visible={sortPick && !onAll}
        title={`${ControlWords.sortBy} (${state.view ?? ''})`}
        options={STORE_SORT_CHOICES}
        selected={state.sort}
        onPick={(v) => vm.sortBy(v)}
        onClose={() => setSortPick(false)}
      />
      {menu !== null && <MenuSheet title={menu.title} options={menu.options} onClose={() => setMenu(null)} />}
      <ShoppingPopup popup={shop.popup} onClose={shop.closePopup} />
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
      {details !== null && (
        <GroceryDetailsDialog
          item={details}
          onDone={(v) => {
            const item = details;
            setDetails(null);
            if (v !== null) vm.setDetails(item, v.brand, v.note);
          }}
        />
      )}
      {stepShop !== null && (
        <Modal visible animationType="slide" onRequestClose={() => setStepShop(null)}>
          <AboveNavBar>
          <StepShopScreen
            chain={stepShop.chain}
            items={stepShop.items}
            links={links}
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

/** The mic's trouble as one plain line (which step failed; no error codes). */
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

/** Naming the last scan: the photo offered, the photo being read, the text box, or named (with Edit). */
type Naming = {
  readonly phase: 'offer' | 'reading' | 'typing' | 'named';
  readonly note: string | null;
  /** The photo came back unreadable: the photo button stays, as "Try another picture" (a refusal that retrying can't fix has none). */
  readonly retry?: boolean;
};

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
 * The barcode scanner (List and Pantry, and the starter's "Stock your spice rack"). Todd's spec (2026-12-01): "I want to
 * scan an item, have it pull in the barcode, know if the thing is named properly (outliers like 10111353 should be
 * dropped) when it sees that, offer to take a picture of the label, and have claude OCR and make that the name. It
 * shouldn't use on device OCR at all. I would also like to tap the microphone button at the start of scanning and be
 * able to say what I want the label to be."
 *
 * 1. One hold is one scan (core ScanDebounce), with the checkout beep unless "Beep on scan" is off. The name is looked
 *    up: the name remembered for that barcode first (files/barcode-names.json), then Open Food Facts.
 * 2. A good name (core isUsableProductName: 2+ letters, no run of 4+ digits) needs no naming step: the item goes on
 *    under it. Pantry: the five bars (or "count instead"; a can just counted up needs none), then the one Done for the
 *    next item. List: "scan scan scan", with Undo and a small Rename on the last line.
 * 3. A bad name (dropped: never shown or remembered) or none: the item goes on as "Item <code>" and the panel offers one
 *    thing, "Take a picture of the label". The live camera takes it, it is made small on the phone (Intake.prepareJpeg,
 *    no reading of text on the phone) and sent to the server's `label` kind (Claude reads the label; advanced
 *    features, under the Snap switch); the answer is the item's name straight away (renamed and remembered for the
 *    barcode, core nameFromLabel), shown with Edit. No answer, or the request refused (no pack, limit, offline,
 *    switched off): one line and a text box. Without advanced features here there is no photo button: the text box and
 *    a line saying so. Skip (or the Pantry's Done) leaves "Item <code>". The camera takes no code while a name is
 *    waiting.
 * 4. The mic, always on the panel while the camera is open, listens once (the phone's recognizer, else the offline voice
 *    pack, with its download offered: services/scanner.ts). With a name waiting (3) the spoken name is that item's
 *    name, as the photo's answer is. Otherwise it is the next item's: "Next item: <name>" shows (× cancels), and the
 *    next scan goes on under it, over any looked-up or bad name, with no photo offer, and it is remembered (core
 *    scanItem).
 * "Continuous scan" off: after each item the camera waits for "Scan another". The screen's own close button is "Finish".
 */
export function BarcodeScanScreen({ data, target, onBack, stores = storeBook() }: { data: DataContainer; target: ScanTarget; onBack: () => void; stores?: StoreBookFile }) {
  const t = useTheme();
  // Todd (2026-12-01): the scanned item's name is big. Short phones (about 640 dp tall) get a smaller size and the buttons
  // beside the name, so the amount bars and Done still fit without scrolling.
  const compact = useWindowDimensions().height < 700;
  const bigName = compact ? 22 : 28;
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const debounce = useRef(new ScanDebounce());
  const [added, setAdded] = useState<string[]>([]);
  // The last scan, for Undo, naming and (on the Pantry) how much is there.
  const [last, setLast] = useState<ScanResult | null>(null);
  const lastRef = useRef(last);
  lastRef.current = last;
  const lastCode = useRef<string | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const namingRef = useRef(naming);
  namingRef.current = naming;
  const [nameText, setNameText] = useState('');
  // The name said with the mic for the next scan.
  const [preName, setPreName] = useState<string | null>(null);
  const preNameRef = useRef(preName);
  preNameRef.current = preName;
  const [listening, setListening] = useState(false);
  const [holding, setHolding] = useState(false); // the label photo: the camera gets a moment to focus
  const [micNote, setMicNote] = useState<string | null>(null);
  const camera = useRef<CameraView>(null);
  // The label photo: as Snap decides whether a photo may go to advanced features.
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
  const nameWaiting = naming !== null && naming.phase !== 'named';
  const waiting = (!continuous && held) || nameWaiting || listening || pending;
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
  useEffect(() => () => {
    void stopListeningForName();
  }, []);
  // Asked once when the scanner opens (bug hunt 2026-12-02: after "Don't allow" the new answer re-ran this and the
  // system dialog came straight back). After that, "Allow the camera" on the screen asks again.
  const askedCamera = useRef(false);
  useEffect(() => {
    if (askedCamera.current || permission === null || permission.granted || !permission.canAskAgain) return;
    askedCamera.current = true;
    void requestPermission();
  }, [permission, requestPermission]);

  const lineOf = (s: ScanResult): string => ('pantry' in s ? s.pantry.line : s.grocery.line);
  const names = barcodeNames();
  const knownOf = (s: ScanResult): boolean => ('pantry' in s ? s.pantry.known : s.grocery.known);
  /** The size / "(full again)" / count / "(to Store)" that lineOf adds after the name, without its brackets. */
  const detailOf = (s: ScanResult): string => {
    const name = scanName(s);
    const line = lineOf(s);
    const rest = line.startsWith(name) ? line.slice(name.length).trim() : '';
    return rest.replace(/^\((.*)\)$/, '$1');
  };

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
      setMicNote(null);
      const spoken = preNameRef.current;
      const scan = await scanItem(data, lookup, names, target, code, spoken, stores);
      if (spoken !== null) {
        setPreName(null);
        preNameRef.current = null;
      }
      const step = scanStep(scan);
      if (step.waitForDone) {
        setBars(5);
        setNeedsAmount(step.askAmount);
        setPending(true);
      }
      setAdded((a) => [lineOf(scan), ...a]);
      setLast(scan);
      lastCode.current = code;
      showFlash(lineOf(scan));
      setNameText('');
      setNaming(!step.needsName ? null : labelAi !== null ? { phase: 'offer', note: null } : { phase: 'typing', note: ScanWords.photoNeedsAdvanced });
      setHeld(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** The last item got a new name (photo, mic or typed): the lists and the flash show it. */
  const showRenamed = (from: ScanResult, to: ScanResult): void => {
    const before = lineOf(from);
    setAdded((a) => a.map((l) => (l === before ? lineOf(to) : l)));
    setLast(to);
    showFlash(lineOf(to));
  };

  /** Naming is finished with (named or skipped). The List goes on to the next scan; the Pantry still has its Done. */
  const endNaming = (next: Naming | null): void => {
    Keyboard.dismiss();
    setNaming(next);
    if (target === 'grocery' && !continuous) setHeld(false);
  };

  /** A name said or typed for the last item: renamed and remembered for its barcode. */
  const nameLast = (name: string): void => {
    const scan = lastRef.current;
    const code = lastCode.current;
    if (scan === null || code === null) return;
    const renamed = nameScan(data, names, code, scan, scanName(scan), name, stores);
    if (renamed !== null) showRenamed(scan, renamed);
    endNaming(renamed !== null ? { phase: 'named', note: null } : null);
  };

  /** Edit (after naming) and the List's Rename: the text box with the item's name in it. */
  const editName = (): void => {
    if (last === null) return;
    setNameText('pantry' in last ? last.pantry.name : last.grocery.name);
    setNaming({ phase: 'typing', note: null });
  };

  const markAmount = (n: number): void => {
    if (last === null || !('pantry' in last)) return;
    setBars(n);
    setScannedAmount(data, last.pantry.id, n, last.pantry.slot ?? null);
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
    Keyboard.dismiss();
    setNaming(null);
    setLast(null);
    setNeedsAmount(false);
    setPending(false);
    setHeld(false);
  };

  /** Pantry: the one Done for the item (a name typed in the box is kept); on to the next. */
  const finishPantryItem = (): void => {
    if (naming?.phase === 'typing' && nameText.trim() !== '') nameLast(nameText);
    Keyboard.dismiss();
    setNaming(null);
    setPending(false);
    setNeedsAmount(false);
    // Continuous: the camera is live again; off: it waits for "Scan another".
    setHeld(!continuous);
  };

  /** The offline voice pack's download, offered with why (no recognizer, or the phone's one didn't respond). */
  const offerPack = (why: string): void => {
    Alert.alert(ScanWords.voicePack, why, [
      { text: 'Not now', style: 'cancel' },
      {
        text: `Download (${VoicePack.SIZE_LABEL})`,
        onPress: () => {
          const pack = voicePack();
          if (pack === null) return;
          setMicNote(ScanWords.downloadingPack);
          void pack.download().then((ok) => {
            const s = pack.state.value;
            setMicNote(ok ? ScanWords.packReady : s.kind === 'Failed' ? s.message : "Couldn't download the voice pack");
          });
        },
      },
    ]);
  };

  /** The mic: names the item waiting for a name, else the next item scanned. */
  const sayName = async (): Promise<void> => {
    if (listening) {
      await stopListeningForName();
      return;
    }
    if (naming?.phase === 'reading') return;
    setMicNote(null);
    if ((await sayReady()) === 'pack') {
      offerPack(ScanWords.needsPack);
      return;
    }
    Keyboard.dismiss();
    setListening(true);
    try {
      const r = await listenForName();
      if ('offerPack' in r) {
        // The phone's speech service didn't respond (GrapheneOS and other phones without Google's): the pack instead.
        setMicNote(ScanWords.speechServiceFailed);
        offerPack(ScanWords.speechServiceFailed);
        return;
      }
      if ('trouble' in r) {
        setMicNote(sayTroubleLine(r.trouble));
        return;
      }
      const name = spokenNameSuggestions(r.heard)[0];
      if (name === undefined) {
        setMicNote(ScanWords.nothingHeard);
        return;
      }
      const n = namingRef.current;
      if (n !== null && n.phase !== 'named') nameLast(name);
      else setPreName(name);
    } finally {
      setListening(false);
    }
  };

  /** "Take a picture of the label": one photo with the live camera; Claude's answer is the item's name. */
  const readLabel = async (): Promise<void> => {
    const ai = labelAi;
    const code = lastCode.current;
    if (naming === null || naming.phase === 'reading' || naming.phase === 'named' || ai === null || code === null || listening || camera.current === null) return;
    Keyboard.dismiss();
    setNaming({ phase: 'reading', note: null });
    setHolding(true);
    // Dropped when the item was skipped or undone meanwhile.
    const stale = (): boolean => namingRef.current?.phase !== 'reading' || lastCode.current !== code;
    const small = `${phonePaths().cacheDir}/scan-label.jpg`;
    let shotPath: string | null = null;
    let note: string = ScanWords.nothingRead;
    let retry = true;
    try {
      // Let the camera focus after the tap ("Hold still…"); a scan, undo or skip meanwhile drops the photo.
      await new Promise<void>((done) => setTimeout(done, ScanWords.focusMs));
      setHolding(false);
      if (stale()) return;
      const shot = await camera.current.takePictureAsync({ quality: 0.9 });
      shotPath = plainPath(shot.uri);
      if (!(await Intake.prepareJpeg(shotPath, small, 0, [0, 0, 1, 1], LabelRead.MAX_PX, LabelRead.QUALITY))) return;
      const b64 = await new File(`file://${small}`).base64();
      if (stale()) return;
      const r = await ai.ask('LABEL', LabelRead.payload(b64, code));
      if (stale()) return;
      if (r.kind !== 'Ok') {
        note = r.message; // switched off, limit, paused, offline, not deployed: the gateway's own line
        retry = false;
        return;
      }
      const scan = lastRef.current;
      const renamed = scan === null ? null : nameFromLabel(data, names, code, scan, r.text, stores, r.brand ?? '', r.category ?? '');
      if (scan !== null && renamed !== null) {
        showRenamed(scan, renamed);
        note = '';
        endNaming({ phase: 'named', note: null });
      }
    } catch {
      // nothingRead
    } finally {
      for (const f of [shotPath, small]) {
        try {
          if (f !== null) expoFiles.delete(f);
        } catch {
          // the cache folder is cleared by the phone anyway
        }
      }
      setHolding(false);
      // Not named: one line and the text box (and, when another picture could work, the photo button).
      if (note !== '' && !stale()) setNaming({ phase: 'typing', note, retry });
    }
  };

  const lastPantry = last !== null && 'pantry' in last ? last.pantry : null;
  const reading = naming?.phase === 'reading';

  /** Todd (2026-12-01, "two containers of pepper"): the last scan was another container or the same one full again. */
  const chooseContainer = (choice: ScanContainerChoice): void => {
    if (lastPantry === null || lastPantry.container === choice) return;
    const now = chooseScanContainer(data, lastPantry, choice);
    if (now === null) return;
    setAdded((a) => a.map((l) => (l === lastPantry.line ? now.line : l)));
    setLast({ pantry: now });
    setBars(5);
    setNeedsAmount(true);
    showFlash(now.line);
  };
  // Todd (2026-12-01): "when doing cans/boxes - give plus and minus buttons to easily add another of something".
  const scannedCount = useMemo(
    () => (lastPantry !== null && lastPantry.counted ? (data.pantry.all().find((p) => p.id === lastPantry.id)?.count ?? null) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [last, data],
  );
  const setScannedCount = (n: number): void => {
    if (lastPantry === null) return;
    const item = data.pantry.all().find((p) => p.id === lastPantry.id);
    if (item === undefined) return;
    const count = Math.max(0, n);
    data.pantry.setCount(item, count);
    const line = `${lastPantry.name} (${count})`;
    setAdded((a) => a.map((l) => (l === lastPantry.line ? line : l)));
    setLast({ pantry: { ...lastPantry, line } });
  };
  const scannedToList = (): void => {
    if (lastPantry === null) return;
    const item = data.pantry.all().find((p) => p.id === lastPantry.id);
    if (item === undefined) return;
    // Family pantry (2026-12-01): a family pantry item goes on the family list, your own on your own list.
    const target = addPantryItemsToList(data, data.pantry === data.familyPantry ? 'family' : 'me', [pantryGroceryItem(item)]);
    showFlash(target === 'mine' ? ScanWords.addedToList(item.name) : FamilyPantryWords.addedTo(item.name, target));
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      {/* Its own window over a tab's light-icon status bar: the phone's own colours here (bug hunt 2026-12-02). */}
      <StatusBar style="auto" />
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
        {(busy || reading) && (
          <View style={[StyleSheet.absoluteFill, { justifyContent: 'center' }]} pointerEvents="none">
            <ActivityIndicator size="large" color="#FFFFFF" />
          </View>
        )}
        {flash !== null && !busy && (
          <View pointerEvents="none" style={{ position: 'absolute', left: space.lg, right: space.lg, top: space.lg, borderRadius: 12, padding: space.md, backgroundColor: 'rgba(0,0,0,0.72)', flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Icon name="check_circle_rounded" size={22} color="#FFFFFF" />
            <Text style={{ color: '#FFFFFF', fontSize: last !== null && knownOf(last) ? 20 : 16, fontWeight: last !== null && knownOf(last) ? '800' : '700', flex: 1 }} numberOfLines={2}>{flash}</Text>
          </View>
        )}
        {continuous && permission?.granted && !busy && flash === null && !nameWaiting && !pending && (
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: space.md, alignItems: 'center' }}>
            <Text style={{ color: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: space.md, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' }}>
              {added.length === 0 ? ScanWords.ready : ScanWords.readyNext(added.length)}
            </Text>
          </View>
        )}
      </View>
      <ScrollView style={{ flexGrow: 0, maxHeight: '55%' }} contentContainerStyle={{ padding: space.lg, gap: space.sm }} keyboardShouldPersistTaps="handled">
        {permission?.granted && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
            <Pressable
              onPress={() => void sayName()}
              disabled={reading || busy}
              accessibilityRole="button"
              accessibilityLabel={listening ? `${ScanWords.stop} listening` : ScanWords.micLabel}
              accessibilityState={{ busy: listening, disabled: reading || busy }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 10, backgroundColor: t.primary, opacity: reading || busy ? 0.5 : 1 }}
            >
              <Icon name={listening ? 'mic_rounded' : 'mic_none_rounded'} size={24} color={t.onPrimary} />
              <Text style={{ color: t.onPrimary, fontWeight: '700' }}>{listening ? ScanWords.stop : nameWaiting ? ScanWords.micForItem : ScanWords.mic}</Text>
            </Pressable>
            {preName !== null && (
              <View style={[styles.pill, { borderColor: t.primary, flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingRight: 4 }]}>
                <Text style={{ color: t.onSurface, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{ScanWords.nextItem(preName)}</Text>
                <Pressable onPress={() => setPreName(null)} accessibilityRole="button" accessibilityLabel={ScanWords.cancelNext} hitSlop={8} style={{ padding: 2 }}>
                  <Icon name="close_rounded" size={18} color={t.onSurfaceVariant} />
                </Pressable>
              </View>
            )}
          </View>
        )}
        {listening && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <ActivityIndicator size="small" color={t.primary} />
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>{ScanWords.listening}</Text>
          </View>
        )}
        {micNote !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{micNote}</Text>}
        {last !== null ? (
          <View style={{ flexDirection: compact ? 'row' : 'column', alignItems: compact ? 'center' : 'stretch', gap: compact ? space.sm : 0 }}>
            <View style={{ flex: compact ? 1 : undefined, flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
              <View style={{ paddingTop: knownOf(last) ? 4 : 0 }}>
                <Icon name="check_circle_rounded" size={20} color={t.primary} />
              </View>
              <View style={{ flex: 1 }}>
                {knownOf(last) && scanBrand(last) !== '' && (
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 15, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase' }} numberOfLines={1}>{scanBrand(last)}</Text>
                )}
                {knownOf(last) ? (
                  <Text style={{ color: t.onSurface, fontSize: bigName, lineHeight: bigName * 1.15, fontWeight: '800' }} numberOfLines={2}>{scanName(last)}</Text>
                ) : (
                  <Text style={{ color: t.onSurfaceVariant, fontWeight: '600' }} numberOfLines={2}>{scanName(last)}</Text>
                )}
                {detailOf(last) !== '' && (
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 14 }} numberOfLines={1}>{detailOf(last)}</Text>
                )}
              </View>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: compact ? 'flex-end' : 'flex-start', alignItems: 'center', gap: space.xs }}>
              {target === 'grocery' && naming === null && (
                <Pressable onPress={editName} accessibilityRole="button" accessibilityLabel={`${ScanWords.rename} ${lineOf(last)}`} style={{ padding: space.sm }}>
                  <Text style={{ color: t.primary, fontWeight: '700' }}>{ScanWords.rename}</Text>
                </Pressable>
              )}
              <Pressable onPress={undoLast} accessibilityRole="button" accessibilityLabel={`Undo ${lineOf(last)}`} style={{ padding: space.sm }}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>Undo</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        <Text style={{ color: t.onSurfaceVariant }} numberOfLines={3}>{added.length === 0 ? ScanWords.idle : ScanWords.added(added)}</Text>
        {naming !== null && last !== null && lastCode.current !== null && (
          <View style={{ gap: space.xs }}>
            {naming.phase === 'named' ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                {/* The big name is the line above; this is the small confirmation, with Edit. */}
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13, fontWeight: '600', flex: 1 }} numberOfLines={2}>{ScanWords.named(scanName(last))}</Text>
                <Pressable onPress={editName} accessibilityRole="button" accessibilityLabel={`${ScanWords.edit} ${scanName(last)}`} style={{ padding: space.sm }}>
                  <Text style={{ color: t.primary, fontWeight: '700' }}>{ScanWords.edit}</Text>
                </Pressable>
              </View>
            ) : scanStep(last).needsName ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <Text style={{ color: t.onSurface, flex: 1 }}>{ScanWords.unknown(lastCode.current)}</Text>
                {/* Skip leaves "Item <code>"; on the Pantry the one Done below does the same. */}
                {target === 'grocery' && (
                  <Pressable onPress={() => endNaming(null)} accessibilityRole="button" accessibilityLabel={`${ScanWords.skip}: leave it as Item ${lastCode.current}`} style={{ padding: space.sm }}>
                    <Text style={{ color: t.onSurfaceVariant }}>{ScanWords.skip}</Text>
                  </Pressable>
                )}
              </View>
            ) : null}
            {(naming.phase === 'offer' || reading || (naming.phase === 'typing' && naming.retry === true)) && (
              <Pressable
                onPress={() => void readLabel()}
                disabled={reading || listening}
                accessibilityRole="button"
                accessibilityState={{ disabled: reading || listening, busy: reading }}
                style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, borderRadius: 999, paddingHorizontal: space.lg, paddingVertical: 14, backgroundColor: t.primary, opacity: listening ? 0.5 : 1 }}
              >
                {reading ? <ActivityIndicator size="small" color={t.onPrimary} /> : <Icon name="camera_alt_rounded" size={22} color={t.onPrimary} />}
                <Text style={{ color: t.onPrimary, fontWeight: '700', fontSize: 16 }}>{holding ? ScanWords.holdStill : reading ? ScanWords.reading : naming.retry === true ? ScanWords.tryAnother : ScanWords.takeLabel}</Text>
              </Pressable>
            )}
            {naming.note !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{naming.note}</Text>}
            {naming.phase === 'typing' && (
              <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
                <TextInput
                  value={nameText}
                  onChangeText={setNameText}
                  onSubmitEditing={() => nameLast(nameText)}
                  placeholder={ScanWords.namePlaceholder}
                  accessibilityLabel={ScanWords.nameIt}
                  selectTextOnFocus
                  returnKeyType="done"
                  placeholderTextColor={t.onSurfaceVariant}
                  style={[styles.input, { backgroundColor: t.surfaceContainer, color: t.onSurface }]}
                />
                <Pressable onPress={() => nameLast(nameText)} accessibilityRole="button" style={{ padding: space.sm }}>
                  <Text style={{ color: t.primary, fontWeight: '700' }}>{ScanWords.done}</Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
        {lastPantry !== null && pending && !lastPantry.counted && (
          <>
            {lastPantry.container !== undefined && lastPantry.before !== null && (
              // Todd (2026-12-01): "two containers of pepper". One tap; "Another one" is already done (nothing is lost).
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
                {(
                  [
                    ['another', ScanWords.anotherOne(amountsOf(lastPantry.before).length + 1)],
                    ['same', ScanWords.sameOne],
                  ] as const
                ).map(([choice, label]) => {
                  const on = lastPantry.container === choice;
                  return (
                    <Pressable
                      key={choice}
                      onPress={() => chooseContainer(choice)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      style={{ borderWidth: 1, borderColor: on ? t.primary : t.outlineVariant, backgroundColor: on ? t.primaryContainer : 'transparent', borderRadius: 999, paddingHorizontal: space.md, minHeight: 40, justifyContent: 'center' }}
                    >
                      <Text style={{ color: on ? t.onPrimaryContainer : t.onSurface, fontWeight: on ? '700' : '500' }}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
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
        {lastPantry !== null && pending && lastPantry.counted && (
          <>
            <Text style={{ color: t.onSurface, fontWeight: '600' }}>{ScanWords.howMany(lastPantry.name)}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
              {(
                [
                  ['−', ScanWords.oneLess(lastPantry.name), (scannedCount ?? 0) - 1, (scannedCount ?? 0) <= 0],
                  ['+', ScanWords.oneMore(lastPantry.name), (scannedCount ?? 0) + 1, false],
                ] as const
              ).map(([sign, a11y, next, off], k) => (
                <Fragment key={sign}>
                  {k === 1 && (
                    <Text style={{ color: scannedCount === 0 ? t.error : t.onSurface, fontSize: 22, fontWeight: '800', minWidth: 48, textAlign: 'center' }}>{`×${scannedCount ?? 0}`}</Text>
                  )}
                  <Pressable
                    onPress={() => setScannedCount(next)}
                    disabled={off}
                    accessibilityRole="button"
                    accessibilityLabel={a11y}
                    style={{ width: 48, height: 48, borderRadius: 24, borderWidth: 1, borderColor: t.outlineVariant, alignItems: 'center', justifyContent: 'center', opacity: off ? 0.4 : 1 }}
                  >
                    <Text style={{ color: t.primary, fontSize: 24, fontWeight: '700', lineHeight: 26 }}>{sign}</Text>
                  </Pressable>
                </Fragment>
              ))}
            </View>
            {scannedCount === 0 ? (
              <Pressable onPress={scannedToList} accessibilityRole="button" style={{ alignSelf: 'flex-start', paddingVertical: space.sm }}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>{ScanWords.outAddToList}</Text>
              </Pressable>
            ) : (
              <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{ScanWords.countedDone}</Text>
            )}
          </>
        )}
        {pending && <Button label={ScanWords.done} onPress={finishPantryItem} />}
        {!continuous && held && !nameWaiting && !pending && <Button label={ScanWords.scanAnother} onPress={() => setHeld(false)} />}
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
  // Shopping mode: one-handed in a store aisle.
  listRowBig: { minHeight: 72, paddingVertical: space.md },
  boxBig: { width: 34, height: 34, borderWidth: 3 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6 },
  pills: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.xs, alignItems: 'center' },
  tab: { borderRadius: 999, borderWidth: 1, paddingHorizontal: space.md, height: 40, justifyContent: 'center', maxWidth: 240 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: space.sm, paddingVertical: 4 },
  clearList: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 4 },
  snack: { position: 'absolute', left: space.lg, right: space.lg, bottom: 84, borderRadius: 12, flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg, paddingRight: space.sm, minHeight: 48, elevation: 4 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  fab: { position: 'absolute', right: space.lg, width: 56, height: 56, borderRadius: 16, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  storeRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: 16, minHeight: 72, paddingHorizontal: space.md, paddingVertical: space.sm },
});
