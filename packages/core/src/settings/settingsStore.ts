// Port of coquina_flutter lib/data/settings/preferences_file.dart and settings_store.dart (Kotlin Settings.kt): one
// DataStore Preferences file read and written in place (files/datastore/settings.preferences_pb keeps working across
// Kotlin -> Flutter -> Expo, with no copy and no migration), and the typed settings over it. Keys, types and defaults
// are Kotlin's (or Flutter's, for the keys Kotlin never had).
//
// Like DataStore: the file is read once, lazily; a missing file is empty preferences; every edit is
// read-transform-write, skipped when nothing changed, written to `<file>.tmp` then renamed over the file, and only then
// published to readers. Corrupt bytes are first copied to `<file>.corrupt`, then the file is reset to empty
// preferences (Kotlin's ReplaceFileCorruptionHandler).
import type { Closeable } from '../cooktogether/cookTogether';
import { groceryStorePreferenceFromWire, type GroceryStorePreference } from '../cloud/cloudContracts';
import { FileText, type FilePort } from '../data/filePort';
import { currentVoiceId } from '../cooking/naturalVoice';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { MealSlot } from '../model/models';
import type { UnitSystem } from '../model/units';
import { MEAL_SLOTS } from '../model/plan';
import { LibrarySorts, type LibrarySort } from '../search/libraryFilters';
import type { PantrySort } from '../pantry/pantryScreen';
import { RecipeFilters, type RecipeFilter } from '../search/recipeSearch';
import { RecentSearches } from '../search/recentSearches';
import { decodePreferences, encodePreferences, pref, PreferencesCorruptionError, type PreferenceValue } from './preferencesProto';

export type Preferences = ReadonlyMap<string, PreferenceValue>;

const prefEquals = (a: PreferenceValue | undefined, b: PreferenceValue | undefined): boolean => {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'stringSet') return a.value.length === (b.value as readonly string[]).length && a.value.every((x, i) => x === (b.value as readonly string[])[i]);
  if (a.kind === 'bytes') return a.value.length === (b.value as Uint8Array).length && a.value.every((x, i) => x === (b.value as Uint8Array)[i]);
  return Object.is(a.value, b.value);
};

const mapEquals = (a: Preferences, b: Preferences): boolean => a.size === b.size && [...a].every(([k, v]) => prefEquals(v, b.get(k)));

export class PreferencesFile {
  private state: MutableStateFlow<Preferences> | null = null;
  /** Set when the last read found a corrupt file (it was then replaced with empty preferences). */
  replacedCorruptFile = false;

  /** path null = memory only. */
  constructor(private readonly files: FilePort | null, readonly path: string | null) {}

  private loaded(): MutableStateFlow<Preferences> {
    if (this.state === null) this.state = new MutableStateFlow<Preferences>(this.readFile(), mapEquals);
    return this.state;
  }

  private readFile(): Preferences {
    if (this.files === null || this.path === null) return new Map();
    const bytes = this.files.read(this.path);
    if (bytes === null) return new Map();
    try {
      return decodePreferences(bytes);
    } catch (e) {
      if (!(e instanceof PreferencesCorruptionError)) throw e;
      this.replacedCorruptFile = true;
      this.files.write(`${this.path}.corrupt`, bytes);
      this.writeFile(new Map());
      return new Map();
    }
  }

  private writeFile(prefs: Preferences): void {
    if (this.files === null || this.path === null) return;
    FileText.writeAtomic(this.files, this.path, encodePreferences(prefs));
  }

  /** The current preferences (DataStore `data.first()`). */
  current(): Preferences {
    return this.loaded().value;
  }

  /** The current preferences, then every change (DataStore `data`). */
  get data(): StateFlow<Preferences> {
    return this.loaded().asStateFlow();
  }

  /** DataStore `edit { }`: transform gets a mutable copy; the result is written atomically when it differs. */
  edit(transform: (prefs: Map<string, PreferenceValue>) => void): void {
    const s = this.loaded();
    const next = new Map(s.value);
    transform(next);
    if (mapEquals(next, s.value)) return;
    this.writeFile(next);
    s.value = next;
  }
}

/** Todd's change (1.0.25): the pinch-zoom text size range, in percent of normal. */
export const READING_TEXT_MIN = 80;
export const READING_TEXT_MAX = 200;

/** The DataStore keys (`stringPreferencesKey("units")` and so on). */
export const SettingsKeys = {
  units: 'units',
  starterDone: 'starter_done',
  seeded: 'seeded',
  firstRunDone: 'first_run_done',
  firstRunStep: 'first_run_step',
  storePreference: 'store_preference',
  lastSyncAt: 'last_sync_at',
  syncOwnerUid: 'sync_owner_uid',
  photoBackupOn: 'photo_backup_on',
  photoBackupAnyNetwork: 'photo_backup_any_network',
  photoBackupTold: 'photo_backup_told',
  librarySort: 'library_sort',
  pantrySort: 'pantry_sort',
  pantrySide: 'pantry_side',
  detailsMoved: 'pantry_details_moved',
  fillFavoritePercent: 'fill_favorite_percent',
  fillSlots: 'fill_slots',
  fillMixed: 'fill_mixed',
  fillSoundsGood: 'fill_sounds_good',
  advancedFeaturesEnabled: 'advanced_features_enabled',
  advancedOff: 'advanced_off',
  addToDayAlsoList: 'add_to_day_also_list',
  libraryFilters: 'library_filters',
  recentSearches: 'recent_searches',
  readingTextPercent: 'reading_text_percent',
  cloudSyncEntitledUid: 'cloud_sync_entitled_uid',
  syncCursors: 'sync_cursors',
  familyDeltaCursors: 'family_delta_cursors',
  familyNotifyOn: 'family_notify_on',
  familyNotifyRegistered: 'family_notify_registered',
  cookVoice: 'cook_voice',
  simplifyStrength: 'simplify_strength',
  freeNoteShown: 'free_note_shown',
  lastBackupAt: 'last_backup_at',
  backupNudgedAt: 'backup_nudged_at',
  defaultBox: 'default_box',
  lastBox: 'last_box',
  lastBoxName: 'last_box_name',
  simplifiedBy: 'simplified_by',
  experienceHidden: 'experience_hidden',
  featureUsage: 'feature_usage',
  mealtimeOpen: 'mealtime_open',
  mealtimeShown: 'mealtime_shown',
  partnerLinks: 'partner_links',
  oldListsRetired: 'old_lists_retired',
  exactAlarmExplained: 'exact_alarm_explained',
} as const;

/** Typed reads, as DataStore's `prefs[key]`: a value of another kind than the key's reads as absent. */
export const PrefRead = {
  boolean: (p: Preferences, key: string): boolean | null => {
    const v = p.get(key);
    return v?.kind === 'boolean' ? v.value : null;
  },
  string: (p: Preferences, key: string): string | null => {
    const v = p.get(key);
    return v?.kind === 'string' ? v.value : null;
  },
  long: (p: Preferences, key: string): number | null => {
    const v = p.get(key);
    return v?.kind === 'long' ? Number(v.value) : null;
  },
  integer: (p: Preferences, key: string): number | null => {
    const v = p.get(key);
    return v?.kind === 'integer' ? v.value : null;
  },
};

const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), hi);

/** The saved Fill my week slots ("BREAKFAST,DINNER"); nothing valid = dinner only. */
export function fillSlotsOf(saved: string | null): MealSlot[] {
  const want = new Set((saved ?? '').split(',').map((w) => w.trim()));
  const out = MEAL_SLOTS.filter((s) => want.has(s));
  return out.length === 0 ? ['DINNER'] : out;
}

/** A derived, read-only view of the preferences, emitting only when its value changes. */
function derived<T>(source: () => StateFlow<Preferences>, read: (p: Preferences) => T, equals: (a: T, b: T) => boolean = Object.is): StateFlow<T> {
  return {
    get value(): T {
      return read(source().value);
    },
    subscribe(onValue: (v: T) => void): Closeable {
      let has = false;
      let last: T;
      return source().subscribe((p) => {
        const v = read(p);
        if (has && equals(last, v)) return;
        has = true;
        last = v;
        onValue(v);
      });
    },
  };
}

/** `a && !b`, live (Todd's change 2026-11-30: the person's own switch, unless the family turned it off). */
function onUnlessBlocked(a: StateFlow<boolean>, b: StateFlow<boolean>): StateFlow<boolean> {
  return {
    get value(): boolean {
      return a.value && !b.value;
    },
    subscribe(onValue: (v: boolean) => void): Closeable {
      let ready = false;
      let last: boolean | null = null;
      const emit = (): void => {
        if (!ready) return;
        const v = a.value && !b.value;
        if (v === last) return;
        last = v;
        onValue(v);
      };
      const ca = a.subscribe(emit);
      const cb = b.subscribe(emit);
      ready = true;
      emit();
      return { close: () => { ca.close(); cb.close(); } };
    },
  };
}

const sameList = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Kotlin DataStoreSettings (and, over a memory-only PreferencesFile, InMemorySettings). */
export class SettingsStore {
  constructor(readonly store: PreferencesFile) {}

  /** Memory only (tests). */
  static inMemory(): SettingsStore {
    return new SettingsStore(new PreferencesFile(null, null));
  }

  private get p(): Preferences {
    return this.store.current();
  }

  private put(key: string, value: PreferenceValue | null): void {
    this.store.edit((m) => {
      if (value === null) m.delete(key);
      else m.set(key, value);
    });
  }

  private view<T>(read: (p: Preferences) => T, equals?: (a: T, b: T) => boolean): StateFlow<T> {
    // Lazily: these views are class fields, set up before the constructor has stored `store`.
    return derived(() => this.store.data, read, equals);
  }

  readonly unitSystem = this.view<UnitSystem>((p) => {
    const s = PrefRead.string(p, SettingsKeys.units);
    return s === 'METRIC' ? 'METRIC' : 'US';
  });
  setUnitSystem = (system: UnitSystem): void => this.put(SettingsKeys.units, pref.string(system));

  /** Herb & spice starter finished or skipped. */
  readonly starterDone = this.view((p) => PrefRead.boolean(p, SettingsKeys.starterDone) ?? false);
  setStarterDone = (done: boolean): void => this.put(SettingsKeys.starterDone, pref.boolean(done));

  /** Sample recipes are seeded once, on first launch only. */
  isSeeded = (): boolean => PrefRead.boolean(this.p, SettingsKeys.seeded) ?? false;
  setSeeded = (): void => this.put(SettingsKeys.seeded, pref.boolean(true));

  /** The Welcome / first-run flow finished or was skipped. Never written before milestone 2: a milestone-1 install
   * already went through its own first launch (samples seeded, or the starter done), so it skips the new flow. */
  readonly firstRunDone = this.view(
    (p) => PrefRead.boolean(p, SettingsKeys.firstRunDone) ?? ((PrefRead.boolean(p, SettingsKeys.seeded) ?? false) || (PrefRead.boolean(p, SettingsKeys.starterDone) ?? false)),
  );
  setFirstRunDone = (done: boolean): void => this.put(SettingsKeys.firstRunDone, pref.boolean(done));

  /** The first-run step reached (core firstrun/firstRunSteps.ts), so leaving the app mid-way opens it there again;
   * null once first run is done (or before it starts). */
  readonly firstRunStep = this.view((p) => PrefRead.string(p, SettingsKeys.firstRunStep));
  setFirstRunStep = (step: string | null): void => this.put(SettingsKeys.firstRunStep, step === null ? null : pref.string(step));

  /** Where the person shops. Default KROGER. */
  readonly storePreference = this.view<GroceryStorePreference>((p) => {
    const s = PrefRead.string(p, SettingsKeys.storePreference);
    return (s === null ? null : groceryStorePreferenceFromWire(s)) ?? 'KROGER';
  });
  setStorePreference = (store: GroceryStorePreference): void => this.put(SettingsKeys.storePreference, pref.string(store));

  /** Epoch millis of the last successful sync, or null if never. */
  readonly lastSyncAt = this.view((p) => PrefRead.long(p, SettingsKeys.lastSyncAt));
  setLastSyncAt = (epochMillis: number | null): void => this.put(SettingsKeys.lastSyncAt, epochMillis === null ? null : pref.long(epochMillis));

  /** The account the synced local data belongs to; null = nothing synced on this phone yet. */
  syncOwnerUid = (): string | null => PrefRead.string(this.p, SettingsKeys.syncOwnerUid);
  setSyncOwnerUid = (uid: string | null): void => this.put(SettingsKeys.syncOwnerUid, uid === null ? null : pref.string(uid));

  /** Photo backup (0.2.12): on unless switched off; waits for an unmetered network unless photoBackupAnyNetwork. */
  readonly photoBackupOn = this.view((p) => PrefRead.boolean(p, SettingsKeys.photoBackupOn) ?? true);
  setPhotoBackupOn = (on: boolean): void => this.put(SettingsKeys.photoBackupOn, pref.boolean(on));
  readonly photoBackupAnyNetwork = this.view((p) => PrefRead.boolean(p, SettingsKeys.photoBackupAnyNetwork) ?? false);
  setPhotoBackupAnyNetwork = (any: boolean): void => this.put(SettingsKeys.photoBackupAnyNetwork, pref.boolean(any));
  /** The person has been told about photo backup (or used its switch): nothing is uploaded before that. */
  readonly photoBackupTold = this.view((p) => PrefRead.boolean(p, SettingsKeys.photoBackupTold) ?? false);
  setPhotoBackupTold = (told: boolean): void => this.put(SettingsKeys.photoBackupTold, pref.boolean(told));
  /** Todd's change (2026-12-01): the team's one-time note to people without a pack has been shown on this phone. */
  readonly freeNoteShown = this.view((p) => PrefRead.boolean(p, SettingsKeys.freeNoteShown) ?? false);
  setFreeNoteShown = (shown: boolean): void => this.put(SettingsKeys.freeNoteShown, pref.boolean(shown));

  /** Todd's change (1.0.2): how the recipe box is sorted. Default recent. */
  readonly librarySort = this.view<LibrarySort>((p) => LibrarySorts.fromWire(PrefRead.string(p, SettingsKeys.librarySort)));
  setLibrarySort = (sort: LibrarySort): void => this.put(SettingsKeys.librarySort, pref.string(LibrarySorts.wire(sort)));

  /** Todd (2026-12-01): "add a 'sort alphabetically' ... (for help putting everything away)". The Pantry tab's order on
   * this phone: by category (the default) or A-Z. */
  readonly pantrySort = this.view<PantrySort>((p) => {
    const v = PrefRead.string(p, SettingsKeys.pantrySort);
    // 'brand' (2026-12-01): an older build reads it as by category.
    return v === 'az' || v === 'brand' ? v : 'category';
  });
  setPantrySort = (sort: PantrySort): void => this.put(SettingsKeys.pantrySort, pref.string(sort));

  /** Todd (2026-12-01): "family should share a pantry (you should switch between 'Me' and 'Family' in pantry)". The
   * side this phone last showed: 'me' (the default) or 'family' (pantry/familyPantry.ts PantryPlaces). */
  readonly pantrySide = this.view<'me' | 'family'>((p) => (PrefRead.string(p, SettingsKeys.pantrySide) === 'family' ? 'family' : 'me'));
  setPantrySide = (side: 'me' | 'family'): void => this.put(SettingsKeys.pantrySide, pref.string(side));

  /** The one-time move of brands and package sizes out of pantry notes into their fields ran on this phone (pantry/brand.ts). */
  readonly detailsMoved = this.view((p) => PrefRead.boolean(p, SettingsKeys.detailsMoved) ?? false);
  setDetailsMoved = (done: boolean): void => this.put(SettingsKeys.detailsMoved, pref.boolean(done));

  /** Todd's change (1.0.7): the Fill my week slider, 0 (all new) .. 100 (all favorites). Default 50. */
  readonly fillFavoritePercent = this.view((p) => clamp(PrefRead.integer(p, SettingsKeys.fillFavoritePercent) ?? 50, 0, 100));
  setFillFavoritePercent = (percent: number): void => this.put(SettingsKeys.fillFavoritePercent, pref.integer(clamp(percent, 0, 100)));

  /** Todd's change (1.0.12): the meal slots Fill my week fills. Default: dinner only. */
  readonly fillSlots = this.view((p) => fillSlotsOf(PrefRead.string(p, SettingsKeys.fillSlots)), sameList);
  setFillSlots = (slots: Iterable<MealSlot>): void => {
    const want = new Set(slots);
    this.put(SettingsKeys.fillSlots, pref.string(MEAL_SLOTS.filter((s) => want.has(s)).join(',')));
  };

  /** Todd's change (1.0.20): Fill my week's "Mixed" switch. Default off. */
  readonly fillMixed = this.view((p) => PrefRead.boolean(p, SettingsKeys.fillMixed) ?? false);
  setFillMixed = (on: boolean): void => this.put(SettingsKeys.fillMixed, pref.boolean(on));

  /** Todd (2026-12-02): Plan my meals' "Include Sounds good recipes" switch (plan/soundsGood.ts). Default on: the
   * planner draws on the Sounds good list first unless the person turns it off. */
  readonly fillSoundsGood = this.view((p) => PrefRead.boolean(p, SettingsKeys.fillSoundsGood) ?? true);
  setFillSoundsGood = (on: boolean): void => this.put(SettingsKeys.fillSoundsGood, pref.boolean(on));

  /**
   * Todd's change (1.0.15): the Settings switch "Advanced features". Default on. Since 2026-11-30 it follows the account
   * (users/{uid}/settings/advanced, the app's AdvancedAccountSync, the website's Account page) and this is the person's
   * own choice; [advancedFeaturesEnabled] is what the screens use.
   */
  readonly advancedFeaturesChosen = this.view((p) => PrefRead.boolean(p, SettingsKeys.advancedFeaturesEnabled) ?? true);
  /**
   * Todd's change (2026-11-30): true while the family has advanced features off for this person (its owner switched
   * them off for them, or the family-wide switch is off). Never saved; the app's family watcher sets it.
   */
  readonly familyBlock = new MutableStateFlow<boolean>(false);
  /** On only when the person's own switch is on and the family hasn't turned advanced features off. */
  readonly advancedFeaturesEnabled: StateFlow<boolean> = onUnlessBlocked(this.advancedFeaturesChosen, this.familyBlock);
  setAdvancedFeaturesEnabled = (on: boolean): void => this.put(SettingsKeys.advancedFeaturesEnabled, pref.boolean(on));

  /** Todd's change (1.0.39): the advanced features switched off one by one (comma separated). Empty = every one on. */
  readonly advancedOff = this.view((p) => PrefRead.string(p, SettingsKeys.advancedOff) ?? '');
  setAdvancedOff = (names: string): void => this.put(SettingsKeys.advancedOff, names === '' ? null : pref.string(names));

  /** Todd's change (1.0.16): the "Also add to grocery list" box in Add to a day. Default off. */
  readonly addToDayAlsoList = this.view((p) => PrefRead.boolean(p, SettingsKeys.addToDayAlsoList) ?? false);
  setAddToDayAlsoList = (on: boolean): void => this.put(SettingsKeys.addToDayAlsoList, pref.boolean(on));

  /** Todd's change (1.0.19): the recipe box's Filters panel picks, kept as their wires. Default none. */
  readonly libraryFilters = this.view<readonly RecipeFilter[]>(
    (p) => RecipeFilters.decodeAll(PrefRead.string(p, SettingsKeys.libraryFilters)),
    (a, b) => RecipeFilters.encodeAll(a) === RecipeFilters.encodeAll(b),
  );
  setLibraryFilters = (filters: readonly RecipeFilter[]): void =>
    this.put(SettingsKeys.libraryFilters, filters.length === 0 ? null : pref.string(RecipeFilters.encodeAll(filters)));

  /** Todd (2026-12-07): the Recipes search box's recent searches, newest first. This phone only, never synced. */
  readonly recentSearches = this.view<readonly string[]>((p) => RecentSearches.decode(PrefRead.string(p, SettingsKeys.recentSearches)), sameList);
  addRecentSearch = (text: string): void => {
    const next = RecentSearches.add(this.recentSearches.value, text);
    if (!sameList(next, this.recentSearches.value)) this.put(SettingsKeys.recentSearches, pref.string(RecentSearches.encode(next)));
  };
  removeRecentSearch = (text: string): void => {
    const next = RecentSearches.remove(this.recentSearches.value, text);
    this.put(SettingsKeys.recentSearches, next.length === 0 ? null : pref.string(RecentSearches.encode(next)));
  };
  clearRecentSearches = (): void => this.put(SettingsKeys.recentSearches, null);

  /** Todd's change (1.0.25): the recipe page's and Cook mode's text size, percent of normal (80..200, default 100). */
  readonly readingTextPercent = this.view((p) => clamp(PrefRead.integer(p, SettingsKeys.readingTextPercent) ?? 100, READING_TEXT_MIN, READING_TEXT_MAX));
  setReadingTextPercent = (percent: number): void =>
    this.put(SettingsKeys.readingTextPercent, pref.integer(clamp(percent, READING_TEXT_MIN, READING_TEXT_MAX)));

  /** Todd's change (1.0.27): the last account the server confirmed may sync. Null = none confirmed. */
  cloudSyncEntitledUid = (): string | null => PrefRead.string(this.p, SettingsKeys.cloudSyncEntitledUid);
  setCloudSyncEntitledUid = (uid: string | null): void => this.put(SettingsKeys.cloudSyncEntitledUid, uid === null ? null : pref.string(uid));

  /** Delta sync (1.0.36): the per-collection read cursors as one JSON string, or null. */
  syncCursors = (): string | null => PrefRead.string(this.p, SettingsKeys.syncCursors);
  setSyncCursors = (json: string | null): void => this.put(SettingsKeys.syncCursors, json === null ? null : pref.string(json));
  /** db review CP-4: the family recipe snapshots' and meal wishes' read cursors (FamilyDeltaCursors) as one JSON string. */
  familyDeltaCursors = (): string | null => PrefRead.string(this.p, SettingsKeys.familyDeltaCursors);
  setFamilyDeltaCursors = (json: string | null): void => this.put(SettingsKeys.familyDeltaCursors, json === null ? null : pref.string(json));

  /** Family shopping notify (1.0.37): the Settings switch, default on, and the last device doc written. */
  familyNotifyOn = (): boolean => PrefRead.boolean(this.p, SettingsKeys.familyNotifyOn) ?? true;
  setFamilyNotifyOn = (on: boolean): void => this.put(SettingsKeys.familyNotifyOn, pref.boolean(on));
  familyNotifyRegistered = (): string | null => PrefRead.string(this.p, SettingsKeys.familyNotifyRegistered);
  setFamilyNotifyRegistered = (key: string | null): void => this.put(SettingsKeys.familyNotifyRegistered, key === null ? null : pref.string(key));

  /** Todd's change (1.0.39): the Cook mode reading voice id; null = the phone's own voice. */
  /** 2026-12-02: a Neural2 voice picked before natural voices moved to WaveNet reads as its WaveNet twin. */
  cookVoice = (): string | null => currentVoiceId(PrefRead.string(this.p, SettingsKeys.cookVoice));
  setCookVoice = (voice: string | null): void => this.put(SettingsKeys.cookVoice, voice === null ? null : pref.string(voice));

  /** Todd (2026-11-30): the Simplify strength remembered from the menu ("simplify", "aggressive" or "ruthless"); '' = ask each time. */
  readonly simplifyStrength = this.view((p) => PrefRead.string(p, SettingsKeys.simplifyStrength) ?? '');
  setSimplifyStrength = (strength: string): void => this.put(SettingsKeys.simplifyStrength, strength === '' ? null : pref.string(strength));

  /** Todd (2026-12-01): the recipe box the Recipes tab opens on: '' = My box, 'family' = the family box, else a
   * group id. Per phone; a family or group the person has left reads as My box. */
  readonly defaultBox = this.view((p) => PrefRead.string(p, SettingsKeys.defaultBox) ?? '');
  /** The same, or null when none was chosen (Todd 2026-12-02: Recipes, Plan and Pantry then open where the person left
   * off, Settings last_box; library/places.ts StartPlaces). My box chosen is kept as '' (older builds read '' and an
   * absent value alike, as My box). */
  readonly defaultBoxChosen = this.view((p) => PrefRead.string(p, SettingsKeys.defaultBox));
  /** [box] null = "Last used" (nothing chosen); '' = My box. */
  setDefaultBox = (box: string | null): void => this.put(SettingsKeys.defaultBox, box === null ? null : pref.string(box));

  /** Todd (2026-12-02): the box the Recipes tab showed last ('' = My box, 'family', 'friends:<fid>' or a group id),
   * so a recipe shared into the app while it was closed goes where the person last was. Per phone. */
  readonly lastBox = this.view((p) => PrefRead.string(p, SettingsKeys.lastBox) ?? '');
  setLastBox = (box: string): void => this.put(SettingsKeys.lastBox, box === '' ? null : pref.string(box));
  /** The name that box had then (a Friend Group's or a Cooking Class's), to say where a share is going while the groups
   * are still loading after a start; '' = none (My box, the family). */
  readonly lastBoxName = this.view((p) => PrefRead.string(p, SettingsKeys.lastBoxName) ?? '');
  setLastBoxName = (name: string): void => this.put(SettingsKeys.lastBoxName, name === '' ? null : pref.string(name.slice(0, 200)));

  /** Todd 2026-12-01 (item 6): which strength made each recipe's simplified steps, per phone (ai/simplifiedBy.ts); '' = none. */
  readonly simplifiedBy = this.view((p) => PrefRead.string(p, SettingsKeys.simplifiedBy) ?? '');
  setSimplifiedBy = (json: string): void => this.put(SettingsKeys.simplifiedBy, json === '' || json === '{}' ? null : pref.string(json));

  /** Todd (2026-12-01, "do option 1"): when the backup zip was last handed to the share sheet (epoch ms; null = never),
   * and when the gentle "back up your recipes" reminder last showed. */
  readonly lastBackupAt = this.view((p) => PrefRead.long(p, SettingsKeys.lastBackupAt));
  setLastBackupAt = (epochMillis: number): void => this.put(SettingsKeys.lastBackupAt, pref.long(epochMillis));
  readonly backupNudgedAt = this.view((p) => PrefRead.long(p, SettingsKeys.backupNudgedAt));
  setBackupNudgedAt = (epochMillis: number): void => this.put(SettingsKeys.backupNudgedAt, pref.long(epochMillis));

  /** Todd (2026-12-01, Experience): the free features hidden (settings/experience.ts stored form). Null = never chosen
   * (nothing hidden, and first start may ask "How do you use Coquina?"); '' = chosen, nothing hidden. */
  readonly experienceHidden = this.view((p) => PrefRead.string(p, SettingsKeys.experienceHidden));
  setExperienceHidden = (names: string | null): void => this.put(SettingsKeys.experienceHidden, names === null ? null : pref.string(names));

  /** The tidy-up suggestion's counts, per phone and never sent (settings/experience.ts FeatureUsage). */
  featureUsage = (): string | null => PrefRead.string(this.p, SettingsKeys.featureUsage);
  setFeatureUsage = (json: string): void => this.put(SettingsKeys.featureUsage, pref.string(json));

  /** Todd (2026-12-02): Settings > "Open to the meal I'm about to cook" (plan/mealtime.ts). Default on. Per phone. */
  readonly mealtimeOpen = this.view((p) => PrefRead.boolean(p, SettingsKeys.mealtimeOpen) ?? true);
  setMealtimeOpen = (on: boolean): void => this.put(SettingsKeys.mealtimeOpen, pref.boolean(on));
  /** The meal it last opened on this phone (Mealtime.key, "<epochDay>:<slot>"), so it opens once per meal window. */
  mealtimeShown = (): string | null => PrefRead.string(this.p, SettingsKeys.mealtimeShown);
  setMealtimeShown = (key: string): void => this.put(SettingsKeys.mealtimeShown, pref.string(key));

  /** Todd (2026-12-03): Settings > Experience > Advanced features > "Shopping partner links" (shop/partnerLinks.ts).
   * Default on. Off: every store link the app builds is plain (no partner tags, no partner redirects). Follows the
   * account while signed in (users/{uid}/settings/advanced `partnerLinks`, shop/partnerLinkSync.ts). */
  readonly partnerLinksOn = this.view((p) => PrefRead.boolean(p, SettingsKeys.partnerLinks) ?? true);
  setPartnerLinksOn = (on: boolean): void => this.put(SettingsKeys.partnerLinks, pref.boolean(on));

  /** Bug hunt p4 (2026-12-03): the family boxes ("<familyId>/<uid>") whose first-version titles list
   * (families/{fid}/boxes/{uid}_{part}) this phone has already taken down or found gone (family/familyBox.ts), so
   * it isn't tried again at every start. Per phone. */
  oldListsRetired = (): readonly string[] => {
    const v = this.p.get(SettingsKeys.oldListsRetired);
    return v?.kind === 'stringSet' ? v.value : [];
  };
  addOldListRetired = (key: string): void =>
    this.store.edit((m) => {
      const v = m.get(SettingsKeys.oldListsRetired);
      const had = v?.kind === 'stringSet' ? v.value : [];
      if (!had.includes(key)) m.set(SettingsKeys.oldListsRetired, pref.stringSet([...had, key]));
    });

  /** Cook timers (launch audit S1): the one-time "For timers to ring on time, allow Alarms & reminders" explainer has
   * been answered on this phone (Open settings or Not now), so it never shows again (cooking/exactAlarms.ts). */
  exactAlarmExplained = (): boolean => PrefRead.boolean(this.p, SettingsKeys.exactAlarmExplained) === true;
  setExactAlarmExplained = (): void => this.put(SettingsKeys.exactAlarmExplained, pref.boolean(true));

  /** Account deletion / "Delete data on this phone": every setting back to a fresh install. */
  clearAll(): void {
    this.store.edit((m) => m.clear());
  }
}
