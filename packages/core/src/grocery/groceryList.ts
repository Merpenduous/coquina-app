// Port of coquina_flutter lib/features/grocery/grocery_controller.dart and restock.dart (app 1.0.44): the List tab's
// state and actions. A master list ("All") plus the person's own stores: everything added lands on All; items are put
// in a store's cart (GroceryItem.store), one, several or all at once, and can go back or move. Each store has its own
// checklist, sorted by the path learned from the order things get checked off there (grocery/storeBook.ts).
//
// Deviation: the repositories here are synchronous, so the actions that awaited in Dart return at once; the screen's
// Undo still takes a snapshot first, exactly as Flutter's did.
import type { GroceryStorePreference } from '../cloud/cloudContracts';
import type { Closeable } from '../cooktogether/cookTogether';
import type { DataContainer } from '../data/dataContainer';
import { FileText, type FilePort } from '../data/filePort';
import { withLevel, type PantryRepository } from '../data/repositories';
import { addContainer } from '../pantry/containers';
import { groceryDetailLine } from '../pantry/brand';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { javaUrlEncode, kotlinTrim } from '../kotlin/strings';
import { PastedLines } from './pastedLines';
import { AISLES, groceryItem, pantryItem, withCount, type AisleCategory, type GroceryItem, type PantryItem } from '../model/models';
import type { UnitSystem } from '../model/units';
import { IngredientParser } from '../parse/parsing';
import { PantryDraw, PantryMatcher } from '../pantry/draw';
import { SpiceStarter } from '../pantry/logic';
import { PantryTidy } from '../tidy/pantryTidy';
import { AisleCategorizer, GroceryLists, GroceryMerger, newId } from './merger';
import { MeijerSearch } from './meijerSearch';
import { StoreBook, type StoreSort } from './storeBook';
import { StoreSync, type StoreEntries } from './storeSync';

/** A plain "Search at Kroger" link per item: the same cleaned phrase Meijer gets, %20 for spaces. */
export const KrogerSearch = {
  searchUrl: 'https://www.kroger.com/search?query=',
  url: (query: string): string => KrogerSearch.searchUrl + javaUrlEncode(kotlinTrim(query)).replace(/\+/g, '%20'),
  urlForItem: (item: GroceryItem): string => KrogerSearch.url(MeijerSearch.query(item)),
};

export const INSTACART_URL = 'https://www.instacart.com/store/meijer/storefront';
export const SHOP_THE_LIST = 'Shop the list';
export const ALL_STORES = 'All';

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The stores, their learned paths and the names typed before, on the phone in one small file
 * (`files/grocery-stores.json`, the Flutter file; memory only without a files folder). The list itself syncs; each item
 * carries the store it was pushed to.
 */
export class StoreBookFile {
  static readonly MAX_HISTORY = 200;
  readonly book = new MutableStateFlow<StoreBook>(StoreBook.EMPTY);
  readonly history = new MutableStateFlow<readonly string[]>([]);
  /** Todd's barcode pantry: a scanned item goes to the store it was last pushed to, unless this is on. */
  readonly scansToMaster = new MutableStateFlow<boolean>(false);
  /** Todd's change (2026-11-30): the scanner keeps scanning ("scan, mark amount, scan"; "scan scan scan" for the list). */
  readonly continuousScan = new MutableStateFlow<boolean>(false);
  /** Todd's change (2026-12-01): a checkout beep for each scan; on unless turned off (kept as `scanBeepOff`). */
  readonly scanBeep = new MutableStateFlow<boolean>(true);
  /**
   * Todd's easter egg (2026-12-01: "as an easter egg, long press 'Beep on scan' lets you record your voice for a beep"):
   * the scan sound is the person's own recording (kept only on the phone, `files/scan-beep-custom.m4a`; kept here as
   * `scanBeepCustom`). Beep on scan still turns any sound off.
   */
  readonly scanBeepCustom = new MutableStateFlow<boolean>(false);
  /** Todd (2026-12-01, "is there a reason stores aren't setup-able in web?"): the account's stores as last merged on
   * this phone, and whose account (kept as `cloud`; storeSync.ts). Saved with the book, so the two always agree. */
  private cloud: { readonly uid: string; readonly stores: Record<string, unknown> } | null = null;
  /** Keys of stores that joined only because an item on the list names them, not yet synced. */
  private inferred = new Set<string>();
  private read = false;

  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
  ) {}

  static pathIn(filesDir: string): string {
    return `${filesDir}/grocery-stores.json`;
  }

  load(): void {
    if (this.read) return;
    this.read = true;
    if (this.files === null || this.path === null) return;
    try {
      const text = FileText.read(this.files, this.path);
      if (text === null) return;
      const j: unknown = JSON.parse(text);
      if (isMap(j)) {
        this.book.value = StoreBook.fromJson(j['book']);
        const h = j['history'];
        if (Array.isArray(h)) this.history.value = h.filter((x): x is string => typeof x === 'string');
        this.scansToMaster.value = j['scansToMaster'] === true;
        this.continuousScan.value = j['continuousScan'] === true;
        this.scanBeep.value = j['scanBeepOff'] !== true;
        this.scanBeepCustom.value = j['scanBeepCustom'] === true;
        const c = j['cloud'];
        if (isMap(c) && typeof c['uid'] === 'string' && isMap(c['stores'])) this.cloud = { uid: c['uid'], stores: c['stores'] };
      }
    } catch {
      // a broken file starts fresh
    }
  }

  private save(): void {
    if (this.files === null || this.path === null) return;
    try {
      const out: Record<string, unknown> = { book: this.book.value.toJson(), history: this.history.value };
      if (this.scansToMaster.value) out['scansToMaster'] = true;
      if (this.continuousScan.value) out['continuousScan'] = true;
      if (!this.scanBeep.value) out['scanBeepOff'] = true;
      if (this.scanBeepCustom.value) out['scanBeepCustom'] = true;
      if (this.cloud !== null) out['cloud'] = this.cloud;
      FileText.writeAtomic(this.files, this.path, JSON.stringify(out));
    } catch {
      // kept for this run
    }
  }

  update(change: (b: StoreBook) => StoreBook): void {
    this.load();
    const next = change(this.book.value);
    if (next === this.book.value) return;
    this.book.value = next;
    this.save();
  }

  /** Adds the stores items on the list name that the book doesn't know (another device pushed to them). */
  addFromList(names: readonly (string | null | undefined)[]): void {
    this.load();
    const before = this.book.value;
    this.update((b) => b.withNames(names));
    for (const s of this.book.value.stores) if (before.find(s) === null) this.inferred.add(StoreBook.norm(s));
  }

  /** The stores added from the list since the last sync (and forgets them). */
  takeInferred(): ReadonlySet<string> {
    const out = this.inferred;
    this.inferred = new Set();
    return out;
  }

  /** The account's stores as last merged on this phone for uid; null before this account's first sync here. */
  syncBase(uid: string): StoreEntries | null {
    this.load();
    return this.cloud !== null && this.cloud.uid === uid ? StoreSync.fromDoc({ stores: this.cloud.stores }) : null;
  }

  /** Takes the merged account stores: the book follows them, and they are remembered as the base for next time. */
  applySynced(uid: string, merged: StoreEntries): void {
    this.load();
    const next = StoreSync.toBook(merged, this.book.value);
    this.cloud = { uid, stores: Object.fromEntries([...merged].map(([k, e]) => [k, StoreSync.entryDoc(e)])) };
    if (!StoreSync.sameStores(next, this.book.value)) this.book.value = next;
    this.save();
  }

  setScansToMaster(on: boolean): void {
    this.load();
    if (this.scansToMaster.value === on) return;
    this.scansToMaster.value = on;
    this.save();
  }

  setContinuousScan(on: boolean): void {
    this.load();
    if (this.continuousScan.value === on) return;
    this.continuousScan.value = on;
    this.save();
  }

  setScanBeep(on: boolean): void {
    this.load();
    if (this.scanBeep.value === on) return;
    this.scanBeep.value = on;
    this.save();
  }

  setScanBeepCustom(on: boolean): void {
    this.load();
    if (this.scanBeepCustom.value === on) return;
    this.scanBeepCustom.value = on;
    this.save();
  }

  /** Remembers a name typed into the add box (newest first, each once). */
  typed(name: string): void {
    this.load();
    const n = name.trim();
    if (n === '') return;
    const low = n.toLowerCase();
    this.history.value = [n, ...this.history.value.filter((h) => h.toLowerCase() !== low)].slice(0, StoreBookFile.MAX_HISTORY);
    this.save();
  }

  /** Up to limit earlier names starting with (or containing) what is typed. */
  suggestions(typed: string, limit = 4): string[] {
    const t = typed.trim().toLowerCase();
    if (t.length < 2) return [];
    const starts: string[] = [];
    const has: string[] = [];
    for (const h of this.history.value) {
      const l = h.toLowerCase();
      if (l === t) continue;
      if (l.startsWith(t)) starts.push(h);
      else if (l.includes(t)) has.push(h);
    }
    return [...starts, ...has].slice(0, limit);
  }
}

/** One list row, display text worked out once. */
export interface GroceryRow {
  readonly item: GroceryItem;
  readonly text: string;
  readonly detail: string | null;
  /** Where it went last time (on the push chip of an item still on All). */
  readonly suggested: string | null;
}

export interface GroceryUiState {
  readonly loaded: boolean;
  readonly system: UnitSystem;
  /** Unchecked items on All (in no store this phone knows), by aisle in enum order. */
  readonly groups: readonly (readonly [AisleCategory, readonly GroceryRow[]])[];
  readonly checked: readonly GroceryRow[];
  readonly skipped: readonly GroceryRow[];
  readonly showSkipped: boolean;
  /** Unchecked items for share / cart: All and every store. */
  readonly toBuy: readonly GroceryItem[];
  /** The unchecked items All shows. */
  readonly onAll: readonly GroceryItem[];
  /** Where "Search at ..." goes for an item in a store that is neither Kroger nor Meijer. */
  readonly store: GroceryStorePreference;
  readonly stores: readonly string[];
  readonly counts: ReadonlyMap<string, number>;
  /** Null = All; else the store whose checklist shows. */
  readonly view: string | null;
  readonly storeRows: readonly GroceryRow[];
  readonly sort: StoreSort;
  readonly learned: boolean;
  readonly collapsed: ReadonlySet<AisleCategory>;
  /** Ids picked for "Add N to store" (empty = not selecting). */
  readonly selected: ReadonlySet<string>;
  readonly showChecked: boolean;
}

export const EMPTY_GROCERY_STATE: GroceryUiState = {
  loaded: false,
  system: 'US',
  groups: [],
  checked: [],
  skipped: [],
  showSkipped: false,
  toBuy: [],
  onAll: [],
  store: 'KROGER',
  stores: [],
  counts: new Map(),
  view: null,
  storeRows: [],
  sort: 'path',
  learned: false,
  collapsed: new Set(),
  selected: new Set(),
  showChecked: true,
};

export const GroceryUi = {
  /** Nothing anywhere (All, any store, the pantry-covered ones). */
  isEmpty: (s: GroceryUiState): boolean => s.toBuy.length === 0 && s.checked.length === 0 && s.skipped.length === 0,
  selecting: (s: GroceryUiState): boolean => s.selected.size > 0,
  unpushed: (s: GroceryUiState): number => s.onAll.length,
  /** The All pill's number: everything still to buy, in a store or not (bug hunt 2026-12-02: it counted only the
   * items in no store, so putting Milk in Kroger made "All · 4" read 3). All's own list still shows the unplaced ones. */
  allCount: (s: GroceryUiState): number => s.toBuy.length,
};

// ------------------------------------------------------------------------------------------------ restock (1.0.44)

/** What a check-off changed in the pantry, so a check-back can undo it (before null = the check-off added id). */
export interface PantryRestock {
  readonly id: string;
  readonly before: PantryItem | null;
}

/** The pantry a restock writes: the person's own (PantryRepository) or a family's (FamilyPantryRepository). */
export type RestockPantry = Pick<PantryRepository, 'all' | 'upsert' | 'delete'>;

/**
 * Todd (2026-12-03): "groceries bought from family list go to family pantry". The pantry a check-off on the list at
 * [familyId] fills (the list's own place, as its "at home" check): the family's pantry for the family list (that
 * family's, even if empty: the check-off is what fills it), the person's own for theirs. Friend Groups have no list.
 */
export function listPantry(data: Pick<DataContainer, 'pantry' | 'familyPantry'>, familyId: string | null): RestockPantry {
  return familyId === null ? data.pantry : data.familyPantry.forFamily(familyId);
}

/** Flutter pantry_controller pantryDuplicateOf: the pantry row that is the same thing as name (Tidy pantry's merge). */
export function pantryDuplicateOf(pantry: readonly PantryItem[], name: string, category: PantryItem['category'], exceptId?: string): PantryItem | null {
  const clean = kotlinTrim(name);
  if (clean === '') return null;
  const probeId = '\u0000probe';
  const others = pantry.filter((p) => p.id !== exceptId);
  for (const m of PantryTidy.merges([...others, pantryItem(probeId, clean, { category })])) {
    if (m.items.some((it) => it.id === probeId)) return m.items.find((it) => it.id !== probeId) ?? null;
  }
  return null;
}

/** Todd's change (1.0.44): bought = full in the pantry. Fills (or adds) the pantry item for item, in data.pantry (the
 * List passes the pantry of the list's place: listPantry). */
export function restockFromGrocery(data: { readonly pantry: RestockPantry }, item: GroceryItem): PantryRestock | null {
  const name = item.name.trim();
  if (name === '') return null;
  const pantry = data.pantry.all();
  const category = SpiceStarter.categoryOf(name);
  // The closest pantry name counts only when it is the same thing or the more general one ("Whole milk" fills
  // "Milk"). A more specific item is something else: buying "Apples" must not fill "Apple juice".
  const close = PantryMatcher.bestFor(name, pantry);
  const same = pantryDuplicateOf(pantry, name, category) ?? (close !== null && (PantryMatcher.score(close.name, name) ?? 0) >= 50 ? close : null);
  if (same !== null) {
    // A counted item gets as many as were bought ("3 cans black beans" = 3; anything else = 1).
    const bought = item.unit === null && item.amount !== null && Number.isInteger(item.amount.min) && item.amount.min >= 1 && item.amount.min <= 50 ? item.amount.min : 1;
    // Several containers (2026-12-01): what was bought is another full container.
    const full = same.count !== null ? withCount(same, same.count + bought) : same.containers !== null ? addContainer(same) : withLevel(same, 'FULL');
    // The brand bought (2026-12-01) becomes the pantry item's; a line without one keeps the item's.
    data.pantry.upsert([{ ...full, usesSinceRestock: 0, brand: item.brand ?? same.brand }]);
    return { id: same.id, before: same };
  }
  const id = newId();
  data.pantry.upsert([pantryItem(id, name, { category, level: 'FULL', brand: item.brand })]);
  return { id, before: null };
}

export function undoRestock(data: { readonly pantry: RestockPantry }, r: PantryRestock): void {
  if (r.before === null) data.pantry.delete(r.id);
  else data.pantry.upsert([r.before]);
}

/** "2 lb chicken thighs" -> name "Chicken thighs", amount 2, unit lb. Text the parser can't read stays as typed. */
export function itemFromText(raw: string, store: string | null = null): GroceryItem {
  const text = kotlinTrim(raw);
  let ing: ReturnType<typeof IngredientParser.parse> | null;
  try {
    ing = IngredientParser.parse(text);
  } catch {
    ing = null;
  }
  const parsedName = kotlinTrim(ing?.name ?? '');
  // A number that is part of the name, not an amount: "2% milk", "7up", "9x13 foil pan" (glued to something that is
  // no unit), "80/20 ground beef" (no fraction of anything).
  const glued = /^\d+(?:[.,]\d+)?(?:%|[A-Za-z])/.test(text) && (text.includes('%', 1) && /^\d+(?:[.,]\d+)?%/.test(text) || (ing?.unit ?? null) === null && (ing?.unitText ?? null) === null);
  const ratio = /^(\d+)\/(\d{2,})(?!\d)/.exec(text);
  const numberInName = glued || (ratio !== null && Number(ratio[1]) >= Number(ratio[2]));
  const useParsed = ing !== null && ing.amount !== null && parsedName !== '' && !numberInName;
  const name0 = useParsed ? parsedName : text;
  const name = name0 === '' ? text : name0[0]!.toUpperCase() + name0.substring(1);
  return groceryItem(newId(), GroceryMerger.keyOf(name), name, {
    amount: useParsed ? ing!.amount : null,
    unit: useParsed ? ing!.unit : null,
    unitText: useParsed ? ing!.unitText : null,
    category: AisleCategorizer.categorize(name),
    manual: true,
    store,
  });
}

/** Todd's report (2026-11-30): a recipe's at-home rows (what the pantry covers, so never pushed to a store or checked
 * off) stayed on the list after the rest of that recipe was bought and cleared, with no recipe shown, and kept the
 * recipe's source so adding it again said it was already there. When gone leave the list, these are the at-home rows
 * that shared a source with something in gone and now have nothing of any of their sources left to buy. */
export function atHomeLeftovers(items: readonly GroceryItem[], pantry: readonly PantryItem[], gone: readonly GroceryItem[]): GroceryItem[] {
  const goneIds = new Set(gone.map((it) => it.id));
  const goneSources = new Set(gone.flatMap((it) => it.sources));
  if (goneSources.size === 0) return [];
  const left = items.filter((it) => !goneIds.has(it.id));
  const [toBuy, covered] = GroceryLists.skipPantry(left, pantry, PantryDraw.guessedOut);
  const atHome = covered.filter((it) => it.store === null && !it.checked);
  const atHomeIds = new Set(atHome.map((it) => it.id));
  const stillWanted = new Set([...toBuy, ...covered.filter((it) => !atHomeIds.has(it.id))].flatMap((it) => it.sources));
  return atHome.filter((it) => it.sources.length > 0 && it.sources.some((s) => goneSources.has(s)) && it.sources.every((s) => !stillWanted.has(s)));
}

// ------------------------------------------------------------------------------------------------ the controller

export class GroceryController {
  private readonly _state = new MutableStateFlow<GroceryUiState>(EMPTY_GROCERY_STATE);
  readonly state: StateFlow<GroceryUiState> = this._state;
  private readonly subs: Closeable[] = [];
  private items: readonly GroceryItem[] | null = null;
  private pantry: readonly PantryItem[] | null = null;
  private system: UnitSystem | null = null;
  private storePref: GroceryStorePreference | null = null;
  private showSkipped = false;
  private showChecked = true;
  private view: string | null = null;
  private collapsed: ReadonlySet<AisleCategory> = new Set();
  private selected: ReadonlySet<string> = new Set();
  private disposed = false;
  /** What each check-off this session did to the pantry (by grocery item id), and in whose pantry (null = the
   * person's own, else the family id), for the check-back: it undoes in that same pantry. */
  private readonly restocked = new Map<string, { readonly r: PantryRestock; readonly familyId: string | null }>();

  constructor(
    private readonly data: DataContainer,
    readonly stores: StoreBookFile,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.stores.load();
    this.subs.push(
      data.grocery.observe((v) => {
        this.items = v;
        // A store named on a synced item joins this phone's stores.
        const names = v.map((it) => it.store);
        if (names.some((n) => n !== null && this.book.find(n) === null)) this.stores.addFromList(names);
        this.emit();
      }),
    );
    // Bug hunt p4 (2026-12-03): "at home" is checked against the pantry of the list's own place: the family's pantry
    // for the family list, the person's own for theirs (it was always the person's own, so the Family list skipped
    // things only the person had). An empty pantry skips nothing. Friend Groups have no list.
    this.subs.push(data.familyRoute.active.subscribe((fid) => this.followPantry(fid)));
    this.subs.push(
      data.settings.unitSystem.subscribe((v) => {
        this.system = v;
        this.emit();
      }),
    );
    this.subs.push(
      data.settings.storePreference.subscribe((v) => {
        this.storePref = v;
        this.emit();
      }),
    );
    this.subs.push(this.stores.book.subscribe(() => this.emit()));
    this.stores.update((b) => b.settle(this.now()));
  }

  get book(): StoreBook {
    return this.stores.book.value;
  }

  private pantrySub: Closeable | null = null;
  private pantryOf: string | null | undefined = undefined;

  /** Watches the pantry the list at fid (null = the person's own) checks "at home" against. */
  private followPantry(fid: string | null): void {
    if (fid === this.pantryOf || this.disposed) return;
    this.pantryOf = fid;
    this.pantrySub?.close();
    this.pantry = null;
    const take = (v: readonly PantryItem[]): void => {
      if (this.pantryOf !== fid) return;
      this.pantry = v;
      this.emit();
    };
    this.pantrySub = fid === null ? this.data.pantry.observe(take) : this.data.familyPantry.rows.watch(() => this.data.familyPantry.itemsOf(fid), take);
  }

  private emit(): void {
    const items = this.items;
    const pantry = this.pantry;
    const system = this.system;
    const store = this.storePref;
    if (this.disposed || items === null || pantry === null || system === null || store === null) return;
    const b = this.book;
    // What to buy and what the pantry covers. An item pushed to a store is wanted: the pantry never hides it.
    const [toBuy0, skipped0] = GroceryLists.skipPantry(items, pantry, PantryDraw.guessedOut);
    const toBuy = [...toBuy0, ...skipped0.filter((it) => it.store !== null)];
    const skipped = skipped0.filter((it) => it.store === null);
    const row = (item: GroceryItem): GroceryRow => ({
      item,
      text: GroceryLists.display(item, system),
      // Todd (2026-12-01): the brand (and the person's note) small under the name, before where it came from.
      detail: [groceryDetailLine(item), item.pantryNote ?? (item.fromRecipes.length > 0 ? item.fromRecipes.join(', ') : '')].filter((s) => s !== '').join(' · ') || null,
      suggested: item.store === null ? b.suggest(item) : null,
    });
    const open = toBuy.filter((it) => !it.checked);
    const view = b.find(this.view);
    if (view === null) this.view = null;
    const inStore = view === null ? [] : b.ordered(view, open.filter((it) => b.find(it.store) === view));
    // Todd's change (1.0.14): an item in a store leaves All. A store name this phone does not know stays on All.
    const onAll = open.filter((it) => b.find(it.store) === null);
    const ids = new Set(open.map((it) => it.id));
    this.selected = new Set([...this.selected].filter((id) => ids.has(id)));
    const groups: [AisleCategory, GroceryRow[]][] = [];
    for (const [a] of AISLES) {
      const l = onAll.filter((it) => it.category === a);
      if (l.length > 0) groups.push([a, l.map(row)]);
    }
    const counts = new Map<string, number>();
    for (const s of b.stores) counts.set(s, open.filter((it) => b.find(it.store) === s).length);
    this._state.value = {
      loaded: true,
      system,
      groups,
      // Todd's change (1.0.13): bought is checked in a store's list only; bought items leave All.
      checked: toBuy.filter((it) => it.checked && view !== null && b.find(it.store) === view).map(row),
      skipped: skipped.map(row),
      showSkipped: this.showSkipped,
      toBuy: open,
      onAll,
      store,
      stores: b.stores,
      counts,
      view,
      storeRows: inStore.map(row),
      sort: view === null ? 'path' : b.sortOf(view),
      learned: view !== null && b.pathOf(view).learned,
      collapsed: this.collapsed,
      selected: this.selected,
      showChecked: this.showChecked,
    };
  }

  toggleSkipped(): void {
    this.showSkipped = !this.showSkipped;
    this.emit();
  }

  toggleChecked(): void {
    this.showChecked = !this.showChecked;
    this.emit();
  }

  toggleAisle(a: AisleCategory): void {
    const next = new Set(this.collapsed);
    if (next.has(a)) next.delete(a);
    else next.add(a);
    this.collapsed = next;
    this.emit();
  }

  /** Null = All. Todd's report (2026-12-02: "I selected a store, but the store wasn't in my list.... now I can't see
   * the list or the store"): a store the book doesn't know yet (named on the list by another phone or the website, or
   * just typed) joins the book and its list shows, empty or not; a name that can't be a store shows All. The view never
   * points at a store the List can't draw. */
  show(store: string | null): void {
    let s = store === null ? null : this.book.find(store);
    if (store !== null && s === null && this.addStore(store)) s = this.book.find(store);
    this.view = s;
    this.selected = new Set();
    this.emit();
  }

  /** The store whose list shows (null = All): always one the book has. */
  get shown(): string | null {
    return this.book.find(this.view);
  }

  select(item: GroceryItem): void {
    const next = new Set(this.selected);
    if (next.has(item.id)) next.delete(item.id);
    else next.add(item.id);
    this.selected = next;
    this.emit();
  }

  clearSelection(): void {
    this.selected = new Set();
    this.emit();
  }

  private run(block: () => void): void {
    try {
      block();
    } catch {
      // as Flutter's _run: a failed write leaves the list as it was
    }
  }

  setStore(store: GroceryStorePreference): void {
    this.run(() => this.data.settings.setStorePreference(store));
  }

  remove(item: GroceryItem): void {
    this.run(() => this.data.grocery.remove(item.id));
  }

  /** Todd's change (1.0.14): takes them off the list outright (not bought, so no aisle learning). The at-home rows of
   * a recipe whose shopping that finished go with them (atHomeLeftovers). */
  removeAll(items: readonly GroceryItem[]): void {
    this.selected = new Set();
    const leftovers = atHomeLeftovers(this.items ?? [], this.pantry ?? [], items);
    for (const it of [...items, ...leftovers]) this.data.grocery.remove(it.id);
    this.emit();
  }

  /** Todd's change (1.0.25): on All, every item in no store this phone knows; in a store's list, every item there. */
  clearAllTargets(): GroceryItem[] {
    const b = this.book;
    const view = b.find(this.view);
    return (this.items ?? []).filter((it) => b.find(it.store) === view);
  }

  addAnyway(item: GroceryItem): void {
    this.run(() => this.data.grocery.setManual(item.id));
  }

  krogerUrl = (item: GroceryItem): string => KrogerSearch.urlForItem(item);
  meijerUrl = (item: GroceryItem): string => MeijerSearch.urlForItem(item);

  /** Checks item off (or back). In a store's list a check-off also teaches that store's path. */
  setChecked(item: GroceryItem, checked: boolean): void {
    const s = this.book.find(item.store) ?? this.book.find(this.view);
    if (checked && s !== null && this.view !== null) this.stores.update((b) => b.checkedOff(s, item, this.now()));
    this.run(() => this.data.grocery.setChecked(item.id, checked));
    // Todd's change (1.0.44): bought = full in the pantry; checking it back on puts the pantry back. Todd (2026-12-03):
    // "groceries bought from family list go to family pantry": the pantry of the list's place (listPantry), the
    // person's own for theirs; the check-back undoes in the pantry the check-off filled. Shopping mode is the same List.
    this.run(() => {
      if (checked) {
        const familyId = this.data.familyRoute.active.value;
        const r = restockFromGrocery({ pantry: listPantry(this.data, familyId) }, item);
        if (r !== null) this.restocked.set(item.id, { r, familyId });
      } else {
        const done = this.restocked.get(item.id);
        if (done !== undefined) {
          this.restocked.delete(item.id);
          undoRestock({ pantry: listPantry(this.data, done.familyId) }, done.r);
        }
      }
    });
  }

  /** "2 lb chicken thighs" -> Chicken thighs, 2 lb. Added to All (and to the store being shown). Several lines (a
   * pasted list) are several items (PastedLines; the screen asks first when there are many). Returns how many. */
  addManual(text: string): number {
    const lines = PastedLines.split(text);
    if (lines.length === 0) return 0;
    const store = this.book.find(this.view);
    const items = lines.map((l) => itemFromText(l, store));
    for (const it of items) this.stores.typed(it.name);
    this.run(() => this.data.grocery.addItems(items));
    return items.length;
  }

  /** Brand and note of one line (Todd 2026-12-01); blank clears. */
  setDetails(item: GroceryItem, brand: string, note: string): void {
    this.run(() => this.data.grocery.setDetails(item.id, brand, note));
  }

  /** Puts items in store (null = back to All only). */
  push(items: readonly GroceryItem[], store: string | null): void {
    if (items.length === 0) return;
    const s = store === null ? null : this.book.find(store);
    if (store !== null && s === null) return;
    if (s !== null) this.stores.update((b) => b.pushed(items, s));
    this.data.grocery.setStore(items.map((it) => it.id), s);
    this.selected = new Set();
    this.emit();
  }

  /** Puts the list back exactly as it was (Undo). */
  restore(before: readonly GroceryItem[]): void {
    this.data.grocery.replaceAll(before);
  }

  snapshot(): GroceryItem[] {
    return this.data.grocery.all();
  }

  addStore(name: string): boolean {
    const c = StoreBook.clean(name);
    if (c === null || StoreBook.isAllName(c) || this.book.find(c) !== null || this.book.full) return false;
    this.stores.update((b) => b.add(c));
    return this.book.find(c) !== null;
  }

  renameStore(from: string, to: string): boolean {
    const old = this.book.find(from);
    const c = StoreBook.clean(to);
    if (old === null || c === null) return false;
    const before = this.book;
    // Deviation: the view moves to the new name BEFORE the book changes. Flutter set it after, but the book's listener
    // had already emitted with the old name gone and sent the screen back to All.
    const wasView = this.view !== null && before.find(this.view) === old;
    if (wasView) this.view = c;
    this.stores.update((b) => b.rename(old, c));
    if (before === this.book) {
      if (wasView) this.view = old;
      return false;
    }
    const all = this.data.grocery.all();
    this.data.grocery.setStore(all.filter((it) => before.find(it.store) === old).map((it) => it.id), c);
    this.emit();
    return true;
  }

  moveStore(name: string, by: number): void {
    this.stores.update((b) => b.move(name, by));
  }

  /** Takes a store away; its items go back to All. */
  deleteStore(name: string): void {
    const s = this.book.find(name);
    if (s === null) return;
    const all = this.data.grocery.all();
    this.data.grocery.setStore(all.filter((it) => this.book.find(it.store) === s).map((it) => it.id), null);
    this.stores.update((b) => b.remove(s));
    if (this.view === s) this.view = null;
    this.emit();
  }

  sortBy(sort: StoreSort): void {
    const s = this.book.find(this.view);
    if (s !== null) this.stores.update((b) => b.sortBy(s, sort));
  }

  /** A drag in the shown store's list: from -> to (to counts the row already taken out). */
  reorder(from: number, to: number): void {
    const s = this.book.find(this.view);
    const rows = this._state.value.storeRows;
    if (s === null || from < 0 || from >= rows.length) return;
    const shown = rows.map((r) => r.item);
    const [moved] = shown.splice(from, 1);
    const at = Math.min(Math.max(to, 0), shown.length);
    shown.splice(at, 0, moved!);
    const before = at > 0 ? shown[at - 1]!.key : null;
    const after = at < shown.length - 1 ? shown[at + 1]!.key : null;
    this.stores.update((b) => (b.sortOf(s) === 'path' ? b : b.sortBy(s, 'path')).placed(s, moved!, before, after, shown));
  }

  clearChecked(): void {
    const leftovers = atHomeLeftovers(this.items ?? [], this.pantry ?? [], (this.items ?? []).filter((it) => it.checked));
    this.run(() => this.data.grocery.clearChecked());
    for (const it of leftovers) this.run(() => this.data.grocery.remove(it.id));
  }

  /** Plain text of what is left to buy, for SMS / share (the shown store's only, in a store). */
  shareText(): string {
    const s = this._state.value;
    return GroceryLists.shareText(s.view === null ? s.toBuy : s.storeRows.map((r) => r.item), s.system);
  }

  dispose(): void {
    this.disposed = true;
    for (const s of this.subs) s.close();
    this.pantrySub?.close();
  }
}

/** The Shop the list screen (shop_stores_screen.dart): the stores with what is left in each. */
export const ShopStores = {
  line: (n: number): string => (n === 0 ? 'Nothing left to buy' : `${n} to buy`),
  notInStore: (n: number): string | null =>
    n === 0 ? null : `${n} thing${n === 1 ? '' : 's'} on All ${n === 1 ? 'is' : 'are'} not in a store yet.`,
};
