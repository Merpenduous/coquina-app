// Port of the data half of coquina_flutter lib/data/data_container.dart (Kotlin AppContainer.kt): the database,
// settings, the sync outbox writer, the repositories and first-run seeding, over the core's SqlPort and FilePort.
// Firebase, auth and sync are wired around it by the app. Still to come here: the meal train repository, the family
// route (until then the plan and list always sync to the person's own collections) and the takeover.
import { FakeAuthService } from '../cloud/cloudFakes';
import { MealTrainRepository } from './mealTrainRepository';
import type { AuthService } from '../cloud/cloudContracts';
import type { Recipe } from '../model/models';
import { SettingsStore, PreferencesFile } from '../settings/settingsStore';
import type { FilePort } from './filePort';
import { RecipeDatabase } from './recipeDatabase';
import { GroceryRepository, PantryRepository, PlanRepository, RecipeRepository } from './repositories';
import { prepareRoomDatabase, type RoomOpenResult } from './roomSchema';
import { SampleRecipes } from './sampleRecipes';
import type { SqlPort } from './sqlPort';
import { SyncOutboxWriter, type Clock } from './syncOutboxWriter';
import { FamilyRoute } from './familyRoute';
import { FamilyPantryRepository, PantryPlaces } from '../pantry/familyPantry';
import { TidyRepository } from './tidyRepository';
import { TidyStore } from './tidyStore';
import { RecipeTidyMarks } from './recipeTidyMarks';
import { SyncClock } from '../sync/syncClock';
import { SyncSeen, syncStamper } from './syncSeen';

/** Where the app's files are (AppPaths): the settings file is `<filesDir>/datastore/settings.preferences_pb`. */
export interface DataPaths {
  readonly filesDir: string;
}

export class DataContainer {
  /** The time every local write is stamped with: syncClock.tick unless a fixed clock was given (tests). */
  readonly clock: Clock;
  /** SY-1: the hybrid logical clock behind sync stamps (sync/syncClock.ts). Sync feeds it what the server says. */
  readonly syncClock: SyncClock;
  /** SY-1: the newest stamp known per synced document, so an edit is stamped after it (data/syncSeen.ts). */
  readonly syncSeen: SyncSeen;
  readonly auth: AuthService;
  readonly syncOutbox: SyncOutboxWriter;
  readonly recipes: RecipeRepository;
  readonly pantry: PantryRepository;
  readonly plan: PlanRepository;
  readonly grocery: GroceryRepository;
  readonly tidyStore: TidyStore;
  /** Tidy up's apply / undo (CloudServices.tidy in Flutter). */
  readonly tidy: TidyRepository;
  /** Family (2026-11-27): whose plan and grocery list the tables hold (files/family_state.json; loaded by open). */
  readonly familyRoute: FamilyRoute;
  /** Meal trains (local stub groups stay on the phone; shared groups queue outbox writes). */
  readonly mealTrains: MealTrainRepository;
  /** Tidy up's synced per-recipe flags (Todd, 2026-12-01: "tidy up needs to have a flag on every recipe"). */
  readonly tidyMarks: RecipeTidyMarks;
  /** Family pantry (Todd 2026-12-01: "family should share a pantry"): the family's, on this phone (family_pantry). */
  readonly familyPantry: FamilyPantryRepository;
  /** The Pantry tab's Me | Family switch: which pantry is in use on this phone (pantry/familyPantry.ts). */
  readonly pantryPlaces: PantryPlaces;

  constructor(
    readonly db: RecipeDatabase,
    readonly settings: SettingsStore,
    o: {
      clock?: Clock;
      /** The sync clock; made over the device clock (or over clock, when that is given) when left out. */
      syncClock?: SyncClock;
      auth?: AuthService;
      /** Signed in, the account's own recipes are pulled before seeding; false = the server couldn't be asked, so
       * nothing is seeded yet. Null = true (no sync). */
      accountPulledForSeeding?: (uid: string) => Promise<boolean>;
      /** Tidy up's undo list; memory only when not given. */
      tidyStore?: TidyStore;
      /** The family routing; memory only when not given. */
      familyRoute?: FamilyRoute;
    } = {},
  ) {
    this.tidyStore = o.tidyStore ?? new TidyStore(null, null);
    this.familyRoute = o.familyRoute ?? new FamilyRoute();
    // SY-1: stamps were the bare device clock (Date.now), so a phone with a wrong clock silently lost or pinned edits.
    // A fixed clock (tests) is kept as it is; the sync clock then only adds the per-document rule.
    const fixed = o.clock;
    this.syncClock = o.syncClock ?? (fixed !== undefined ? new SyncClock({ wall: fixed }) : SyncClock.device());
    this.clock = fixed ?? this.syncClock.clock;
    this.syncSeen = new SyncSeen(db);
    this.auth = o.auth ?? new FakeAuthService();
    this.accountPulledForSeeding = o.accountPulledForSeeding ?? null;
    this.syncOutbox = new SyncOutboxWriter(
      db,
      () => this.auth.signedInUser.value?.uid ?? null,
      this.clock,
      () => this.familyRoute.active.value,
      syncStamper(this.syncSeen, this.syncClock),
    );
    this.recipes = new RecipeRepository(db, this.clock, this.syncOutbox);
    this.pantry = new PantryRepository(db, this.clock, this.syncOutbox);
    this.familyPantry = new FamilyPantryRepository(db, this.clock, () => this.pantryPlaces.familyId.value);
    this.pantryPlaces = new PantryPlaces(this.pantry, this.familyPantry, settings);
    this.plan = new PlanRepository(db, this.clock, this.syncOutbox);
    this.grocery = new GroceryRepository(db, this.clock, this.syncOutbox);
    this.mealTrains = new MealTrainRepository(db, this.clock, this.auth);
    this.tidyMarks = new RecipeTidyMarks(db, this.syncOutbox);
    this.tidy = new TidyRepository(db, this.recipes, this.pantry, this.plan, this.grocery, this.tidyStore, this.clock, () => this.auth.signedInUser.value?.uid ?? null);
  }

  private accountPulledForSeeding: ((uid: string) => Promise<boolean>) | null;

  /** Wired once cloud sync exists (it is made after the data): the seed waits for the account's own pull. */
  setAccountPulledForSeeding(pull: ((uid: string) => Promise<boolean>) | null): void {
    this.accountPulledForSeeding = pull;
  }

  /** The real app: recipe.db opened in place (created, upgraded or checked as Room would), the settings file in place. */
  static open(
    sql: SqlPort,
    scratch: SqlPort,
    files: FilePort,
    paths: DataPaths,
    o: { clock?: Clock; auth?: AuthService; accountPulledForSeeding?: (uid: string) => Promise<boolean> } = {},
  ): { container: DataContainer; room: RoomOpenResult } {
    const room = prepareRoomDatabase(sql, scratch);
    const settings = new SettingsStore(new PreferencesFile(files, `${paths.filesDir}/datastore/settings.preferences_pb`));
    const tidyStore = new TidyStore(files, `${paths.filesDir}/tidy-up.json`);
    // Before anything syncs: a phone that was in a family keeps its tables known as the family's.
    const familyRoute = new FamilyRoute(files, FamilyRoute.fileIn(paths.filesDir));
    familyRoute.load();
    return { container: new DataContainer(new RecipeDatabase(sql), settings, { ...o, tidyStore, familyRoute }), room };
  }

  /** Kotlin AppContainer.inMemory: a fresh database and memory-only settings, fakes for every cloud seam. */
  static inMemory(sql: SqlPort, scratch: SqlPort, o: { clock?: Clock; auth?: AuthService } = {}): DataContainer {
    prepareRoomDatabase(sql, scratch, { wal: false });
    return new DataContainer(new RecipeDatabase(sql), SettingsStore.inMemory(), { clock: o.clock ?? (() => 1700000000000), auth: o.auth });
  }

  /** Called at app start. The first-run flow owns seeding, so this does nothing until first run is done; after that
   * it is only a safety net. Never re-seeds after the person deletes the samples. */
  async seedIfNeeded(): Promise<void> {
    if (!this.settings.firstRunDone.value) return;
    await this.seedFirstRunSamples();
  }

  private seeding: Promise<void> | null = null;

  /** First launch only: the three starter samples, and only into an empty box. Returns the samples now in the box.
   * Idempotent: the seeded flag makes it seed once ever. */
  async seedFirstRunSamples(): Promise<Recipe[]> {
    const samples = SampleRecipes.starters();
    // One at a time (Kotlin's seed Mutex): a second caller waits for the first.
    while (this.seeding !== null) await this.seeding;
    this.seeding = (async () => {
      if (!this.settings.isSeeded() && (await this.accountPulled())) {
        // Added now, as far as the person is concerned (the Time machine's "Added Dec 2026"); the write time stays the
        // samples' placeholder so the account's own copy always wins a sync (data/sampleRecipes.ts).
        const added = this.clock();
        if (this.recipes.count() === 0) this.recipes.saveAll(samples.map((r) => ({ ...r, createdAt: added })));
        this.settings.setSeeded();
      }
    })();
    try {
      await this.seeding;
    } finally {
      this.seeding = null;
    }
    return samples.flatMap((s) => {
      const r = this.recipes.get(s.id);
      return r === null ? [] : [r];
    });
  }

  private async accountPulled(): Promise<boolean> {
    const user = this.auth.signedInUser.value;
    if (user === null || this.accountPulledForSeeding === null) return true;
    return this.accountPulledForSeeding(user.uid);
  }
}
