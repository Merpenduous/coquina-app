// The app's cloud (coquina_flutter services/cloud_services.dart): the "Cloud sync needs a pack" gate, the Firestore
// sync service over the phone's database and its in-process drain scheduler, and the advanced features gateway
// (aiRequest / getQuota behind the consent gate). Started once the data is open; sync follows the app to the front
// and back (start / stop).
import { reportCallFailure, startCrashReports } from './crashReports';
import { startAppCheck } from './appCheck';
import { diagnosticVersion } from './runningVersion';
import {
  PlanFollow,
  SharedMarks,
  FoodCourt,
  BoxTidy,
  type BoxTidySource,
  type FamilyBoxItem,
  FamilyBox,
  FamilyDeltaCursors,
  type Family,
  type StateFlow,
  FamilyPhotos,
  FamilyRecipeCache,
  MealPrefetcher,
  PendingMoves,
  MutableStateFlow,
  Places,
  AccountAgreements,
  AiCallErrors,
  AiCallException,
  AiBackedRecipeAi,
  AiGate,
  CleanUpController,
  CloudPhotos,
  TidyEverythingController,
  CookTogetherRepository,
  Safety,
  type IdeasRemote,
  AdaptConsentStore,
  type ConsentRemote,
  PhotoUpload,
  fromFirestore,
  addedByFallback,
  CloudSyncGate,
  FamilyNotifyDevices,
  FamilyPantrySync,
  FamilyService,
  FamilyTables,
  familySyncs,
  FileGroupsCache,
  GroupsRepository,
  OrganizeController,
  TidyAi,
  TidyDoneStore,
  type TidyFlagTool,
  type TidyRecord,
  TidyRecords,
  TidyRunFile,
  TidyBackground,
  TidyBatchClient,
  FunctionsAiGateway,
  type AgreementsRemote,
  type AiCallable,
  familyFromQuota,
  FirestoreSyncService,
  InProcessSyncScheduler,
  LocalPhotoMemory,
  type AuthService,
  type DataContainer,
  callableSpeak,
  NaturalVoice,
} from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { collection, doc, getDoc, getDocFromServer, getDocs, getFirestore, serverTimestamp, setDoc } from '@react-native-firebase/firestore';
import { Platform } from 'react-native';
import { getFunctions, httpsCallable } from './callables';
import { expoFiles } from '../data/expoFiles';
import { firestoreSharedMarksRemote } from './sharedMarksRemote';
import { firestoreFoodCourtRemote } from './foodCourtRemote';
import { expoSql, openScratch } from '../data/expoSql';
import { openDatabaseSync } from 'expo-sqlite';
import { askAiConsent } from '../ui/aiConsent';
import { currentBox, showBox } from '../ui/boxChoice';
import { phonePaths } from '../data/phonePaths';
import { firestoreRemote } from './firestoreRemote';
import { firestoreGroupsRemote } from './groupsRemote';
import { firestoreFamilyRemote } from './familyRemote';
import { firestoreFamilyBoxRemote } from './familyBoxRemote';
import { FriendGroupsService, showingBox } from './friendGroups';
import { saveRecipePhotoBytes } from '../data/recipePhotoFiles';
import { startAdvancedAccountSync } from './advancedAccount';
import { storeBook } from './storeBook';
import { startStoreBookSync } from './storeSync';
import { firebasePushTokens, firestoreDeviceDocs } from './familyNotify';
import { firebasePhotoStore } from './photoStore';
import { ForegroundPhotoRunner, jpegPhotoEncoder } from './photoBackup';
import { prefetchNetwork } from './prefetchNetwork';
import { firestoreMealTrainDelivery, type MealTrainDeliveryRemote } from './mealTrainDelivery';
import { firestoreCookTogetherRemote } from './cookTogetherRemote';
import { firestoreSafetyRemote } from './safetyRemote';
import { firestoreIdeasRemote } from './ideasRemote';
import { setCloudPhotos, setFamilyPhotos } from '../ui/components';
import { audioOut } from '../../modules/coquina-voice';

/** Cloud Functions region (FirebaseConfig.functionsRegion in the Flutter app). */
const FUNCTIONS_REGION = 'us-central1';

export interface TidyRuns {
  readonly organize: OrganizeController;
  readonly cleanUp: CleanUpController;
  readonly everything: TidyEverythingController;
}
export type BoxTidyTarget = { readonly kind: 'family' } | { readonly kind: 'group'; readonly id: string; readonly name: string };
export interface BoxTidyRuns {
  readonly box: BoxTidy;
  readonly runs: TidyRuns;
  readonly opening: number;
}
const busy = (r: TidyRuns): boolean => [r.organize.state.value.stage, r.cleanUp.state.value.stage, r.everything.state.value.stage].some((s) => s === 'RUNNING' || s === 'WAITING' || s === 'REVIEW');

export interface Cloud {
  readonly sync: FirestoreSyncService;
  readonly gate: CloudSyncGate;
  readonly scheduler: InProcessSyncScheduler;
  /** Every advanced feature asks through this (consent, the actions balance, then the server). */
  readonly ai: AiGate;
  readonly agreements: AccountAgreements;
  /** Organize and Clean up: as long as the app, so a run keeps going when its screen is left. */
  readonly tidyRuns: TidyRuns;
  /** Todd (2026-12-01, "tidy up doesn't seem to work in family/group"): Tidy up on the family box or a group's box.
   * The same tools over the recipes the person may change there, saved back through that box (BoxTidy). Kept while a
   * run is going or waiting for review; read again (fresh from the box) when [opening] changes, otherwise the same
   * one comes back (every render asks). */
  openBoxTidy(target: BoxTidyTarget, opening: number): BoxTidyRuns;
  /** The screens' RecipeAi: Simplify on the server, the kitchen rules when it can't help. */
  readonly recipeAi: AiBackedRecipeAi;
  /** Groups: shared recipe boxes, votes, invites (follows the signed-in account). */
  readonly groups: GroupsRepository;
  /** Family: one plan and one grocery list for a household (follows the signed-in account). */
  readonly family: FamilyService;
  /** Family pantry (2026-12-01): sends and listens to families/{fid}/pantry while the app is in front. */
  readonly familyPantry: FamilyPantrySync;
  /** Todd's change (2026-12-01): every member's recipes in one family box, each pulled into your own box on demand. */
  readonly familyBox: FamilyBox;
  /** Friend Groups (2026-12-01): groups that share only a recipe box, each with a FamilyBox of its own. */
  readonly friendGroups: FriendGroupsService;
  /** Get today's meals ready (Todd, 2026-12-03): today's and tomorrow's planned recipes and their photos kept on the
   * phone ahead of time (core plan/mealPrefetch.ts; run from ui/mealPrefetch.ts). */
  readonly mealPrefetch: MealPrefetcher;
  /** Your own stars, face, heart and notes on family and group recipes (users/{uid}/sharedMarks). */
  readonly sharedMarks: SharedMarks;
  /** Food "Court" (2026-12-01): your thumbs up or down on recipes, about 15 a round (users/{uid}/foodCourt). */
  readonly foodCourt: FoodCourt;
  /** Todd's change (1.0.37): this phone's push address for family grocery notifications. */
  readonly familyNotify: FamilyNotifyDevices;
  /** Photo backup: this phone's own photos up to the person's private Storage folder. */
  readonly photos: PhotoUpload;
  /** Meal trains' "When and where", read and written straight on Firestore. */
  readonly mealTrainDelivery: MealTrainDeliveryRemote;
  /** Cook Together: the host's session and everyone's step. */
  readonly cookTogether: CookTogetherRepository;
  /** Report and block (Play UGC policy); a blocked person's shared recipes are hidden. */
  readonly safety: Safety;
  /** Todd's change (1.0.10): the ideas board. */
  readonly ideas: IdeasRemote;
  /** Adapt's one-time disclaimer: users/{uid}/consents/adapt_v1, and the phone's copy. */
  readonly adaptConsent: AdaptConsentStore;
  /** Todd's change (1.0.39): natural voices in Cook mode (null where this build cannot play them). */
  readonly naturalVoice: NaturalVoice | null;
}

/** FirebaseAiCallable: a callable by name, its failures as AiCallException (never a raw Firebase error). */
const callable: AiCallable = async (name, data, timeoutSeconds) => {
  const started = Date.now();
  try {
    const call = httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), name, { timeout: timeoutSeconds * 1000 });
    return (await call(data)).data;
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown };
    // Audit item 12: name, code and time only (crashReports.ts); a no-op in a build without Crashlytics.
    reportCallFailure(name, typeof err.code === 'string' ? err.code : 'unknown', Date.now() - started);
    if (typeof err.code === 'string') throw new AiCallException(AiCallErrors.withDetails(AiCallErrors.mapCode(err.code), err.details));
    throw new AiCallException('UNAVAILABLE');
  }
};

/** The person's own users/{uid} doc, which the rules already let them write. */
const agreementsRemote: AgreementsRemote = {
  read: async (uid) => ((await getDoc(doc(getFirestore(), `users/${uid}`))).data() as Record<string, unknown> | undefined) ?? null,
  write: (uid, a) => setDoc(doc(getFirestore(), `users/${uid}`), { [a.versionField]: a.version, [a.atField]: serverTimestamp() }, { merge: true }),
};

let cloud: Cloud | null = null;

/** Cook mode's natural voice, once the cloud is up (null before, or in a build without Firebase). */
export const naturalVoiceNow = (): NaturalVoice | null => cloud?.naturalVoice ?? null;

/** The advanced features gate, once the cloud is up (null before, or in a build without Firebase): the scanner's label read. */
export const aiNow = (): AiGate | null => cloud?.ai ?? null;

export function cloudFor(data: DataContainer, auth: AuthService): Cloud | null {
  if (cloud !== null) return cloud;
  try {
    getApp();
  } catch {
    return null; // no Firebase in this build: everything stays on the phone
  }
  startAppCheck(); // before the first Firestore / Functions call; a no-op without the native module (until the next store build)
  startCrashReports(diagnosticVersion()); // audit item 12: release builds only, a no-op without the native module
  const gate = new CloudSyncGate(auth, data.settings, (uid) =>
    CloudSyncGate.ask({
      family: async () => familyFromQuota((await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), 'getQuota')(null)).data),
      ledger: async () => ((await getDoc(doc(getFirestore(), `users/${uid}/entitlements/actions`))).data() as Record<string, unknown> | undefined) ?? null,
    }),
  );
  let sync: FirestoreSyncService | null = null;
  // The family the person is in that shares its plan and list, whichever one the tables show (FamilyService.planSide).
  const memberFamily = new MutableStateFlow<string | null>(null);
  const scheduler = new InProcessSyncScheduler(async () => (sync === null ? true : sync.drainOnce()));
  const paths = phonePaths();
  sync = new FirestoreSyncService(data.db, data.settings, auth, {
    // Shopping mode (2026-12-03): a list line's addedBy goes up once the server's rules take it; until then the line
    // goes without it (core sync/addedByFallback.ts).
    remote: () => addedByFallback(firestoreRemote()),
    scheduler,
    photoMemory: new LocalPhotoMemory(expoFiles, paths.photoMemoryFile),
    syncUser: gate.effectiveUid,
    // Family (2026-11-27): the tables may hold the family's plan and list (files/family_state.json), and only the
    // family's sync for someone without a pack of their own.
    family: data.familyRoute.active,
    memberFamily,
    personal: gate.personalAllowed,
    // SY-1: what the server says about time (`_m`, stamps) corrects the clock every local edit is stamped with.
    syncClock: data.syncClock,
  });
  gate.start();
  const uid = (): string | null => auth.signedInUser.value?.uid ?? null;
  const agreements = new AccountAgreements(expoFiles, AccountAgreements.fileIn(paths.filesDir), agreementsRemote);
  const functions = new FunctionsAiGateway(callable, () => uid() !== null, {
    retryDelays: FunctionsAiGateway.appRetryDelays,
    store: Platform.OS === 'ios' ? 'the App Store' : 'Google Play',
  });
  const ai = new AiGate(functions, agreements, uid);
  ai.askConsent = askAiConsent;
  const tidyAi = new TidyAi(ai, () => uid() !== null, { offlineWaits: TidyAi.appOfflineWaits, batchCleanUp: true });
  // Todd's change (2026-12-01, "if someone just wants to fix everything in one go, let them"): Tidy everything asks
  // through its own gateway that marks each request and quota read bulk: 'everything', so a family account's run is
  // not stopped by the daily cap or the month count (the server's spend ceiling still is). The single tools don't.
  const everythingFunctions = new FunctionsAiGateway(callable, () => uid() !== null, {
    retryDelays: FunctionsAiGateway.appRetryDelays,
    store: Platform.OS === 'ios' ? 'the App Store' : 'Google Play',
    bulk: 'everything',
  });
  const everythingGate = new AiGate(everythingFunctions, agreements, uid);
  everythingGate.askConsent = askAiConsent;
  const everythingAi = new TidyAi(everythingGate, () => uid() !== null, { offlineWaits: TidyAi.appOfflineWaits, batchCleanUp: true });
  const files = paths.filesDir;
  // Organize, Clean up and Tidy everything are made the first time one of their screens opens, then kept as long as
  // the app (a run keeps going when its screen is left). Made at app start, each read the whole recipe box, worked
  // out every recipe's fingerprint for its "new or edited" count and asked the server for the actions left: with 951
  // recipes about a second of the app's start (JIT off), and three server calls, for screens most starts never open.
  let tidy: Cloud['tidyRuns'] | null = null;
  const makeTidyRuns = (): Cloud['tidyRuns'] => makeTidyRunsOn(data, files, TidyBatchClient.boxKey('mine'));
  /** The three runs over [on]'s recipes; [dir] null = no files (a shared box's Tidy up). Which recipes each tool already
   * did is [on]'s own flags (Todd, 2026-12-01: "tidy up needs to have a flag on every recipe for what's been done"):
   * synced with the person's recipes, or saved back to the shared box (BoxTidy). The old done files only seed them. */
  const makeTidyRunsOn = (on: typeof data, dir: string | null, box: string): TidyRuns => {
    const fp = dir === null ? null : expoFiles;
    const done = (name: TidyFlagTool, withTags = true): TidyDoneStore =>
      new TidyDoneStore(fp, dir === null ? null : TidyDoneStore.fileIn(dir, name), withTags, { marks: on.tidyMarks, tool: name, clock: on.clock });
    const runFile = (name: string): TidyRunFile => new TidyRunFile(fp, dir === null ? null : TidyRunFile.fileIn(dir, name));
    // Tidy in the background (Todd 2026-12-02): 50 or more recipes go to the server as one job for [box] (core
    // tidy/tidyBatch.ts). Each tool keeps a small note of its job (files/tidy-run-job-<tool>.json, not recipe.db); the
    // same consent sheet as every advanced feature; a shared box looks for its job once its recipes are in.
    const background = (tool: string): TidyBackground =>
      new TidyBackground({
        client: new TidyBatchClient(callable, () => uid() !== null, box),
        file: runFile(`job-${tool}`),
        consent: () => everythingGate.consentGiven(),
        onCharged: () => {
          ai.forget();
          everythingGate.forget();
        },
        autoResume: dir !== null,
      });
    // The done lists are shared: a recipe Tidy everything looked at is done for the single tools too (Flutter TidyRuns).
    const organizeDone = done('organize');
    const cleanUpDone = done('cleanup', false);
    const organize = new OrganizeController({ data: on, auth, tidyAi, runFile: runFile('organize'), done: organizeDone, background: background('organize') });
    const cleanUp = new CleanUpController({ data: on, auth, tidyAi, runFile: runFile('cleanup'), done: cleanUpDone, background: background('cleanup') });
    const everything = new TidyEverythingController({
      data: on,
      tidyAi: everythingAi,
      auth,
      background: background('everything'),
      runFile: runFile('everything'),
      cleanUpDone,
      organizeDone,
      simplifyDone: done('simplify', false),
      aggressiveDone: done('simplify_aggressive', false),
      furtherDone: done('simplify_further', false),
      busyElsewhere: () => ['RUNNING', 'WAITING'].includes(cleanUp.state.value.stage) || ['RUNNING', 'WAITING'].includes(organize.state.value.stage),
      onMarked: () => {
        cleanUp.recount();
        organize.recount();
      },
    });
    // A single tool may not start while Tidy everything is sending.
    organize.blockedBy = () => everything.state.value.stage === 'RUNNING' || everything.state.value.stage === 'WAITING';
    cleanUp.blockedBy = () => everything.state.value.stage === 'RUNNING' || everything.state.value.stage === 'WAITING';
    return { organize, cleanUp, everything };
  };
  const groupsRemote = firestoreGroupsRemote();
  const groups = new GroupsRepository(auth, () => groupsRemote, new FileGroupsCache(expoFiles, files), data.syncOutbox, data.clock);
  const family = new FamilyService(firestoreFamilyRemote(undefined, new FamilyDeltaCursors(data.settings)), auth, data.familyRoute, new FamilyTables(data.db), data.recipes, data.plan, data.grocery, {
    // A family that syncs opens sync for a member without a pack of their own (only the family's plan and list).
    onFamilySyncs: (on) => gate.setFamilySyncs(on),
    // A family started, joined or picked in Settings > Family shows on Recipes, Plan and Pantry (the place switcher).
    onChosen: (id) => showBox(id === null ? '' : 'family', data.settings),
    // The plan's recipe snapshots carry the whole recipe and its Tidy up flags, so Save a copy keeps them (2026-12-02).
    tidy: { get: (id) => data.tidyMarks.get(id), adopt: (id, t) => data.tidyMarks.adopt(id, t, data.clock()) },
  });
  // One place switcher for Recipes, Plan and Pantry (Todd, 2026-12-02): the plan and list the tables hold follow the place
  // picked (the family's for Family, the person's own for anything else), without changing the account's current family.
  currentBox.subscribe((ref) => family.setPlanSide(Places.planSide(ref)));
  family.family.subscribe((f) => (memberFamily.value = f !== null && familySyncs(f) ? f.id : null));
  family.start();
  // Family pantry (Todd 2026-12-01: "family should share a pantry"): there while the current family syncs, as the
  // family list (FamilyService routes the list the same way); synced on its own (pantry/familyPantry.ts).
  family.family.subscribe((f) => data.pantryPlaces.setFamily(f !== null && familySyncs(f) ? { id: f.id, name: f.name } : null));
  let pantryRemote: ReturnType<typeof firestoreRemote> | null = null;
  const familyPantry = new FamilyPantrySync(data.familyPantry, () => (pantryRemote ??= firestoreRemote()), data.pantryPlaces.familyId);
  // Family recipe box (Todd 2026-12-01): the family's own box; members add, move, pull and remove (familyRecipes.js).
  const signedInUid = new MutableStateFlow<string | null>(null);
  auth.signedInUser.subscribe((u) => (signedInUid.value = u?.uid ?? null));
  const familyPhotoEncoder = jpegPhotoEncoder(expoFiles);
  const familyBoxRemote = firestoreFamilyBoxRemote();
  const pendingMoves = new PendingMoves(expoFiles, PendingMoves.fileIn(paths.filesDir));
  // Plan entries follow a recipe moved into a box (Todd, 2026-12-02: "plan entries moved to family box should point at
  // family box"), and come back to the copies when the person leaves a box with Copy all.
  const planFollow = new PlanFollow({
    plan: data.plan,
    route: data.familyRoute,
    uid: () => signedInUid.value,
    now: data.clock,
    recipes: data.recipes,
    shareSnapshot: (fid, r, id) => void family.shareSnapshotAs(fid, r, id),
  });
  // Faster family recipe pages (Todd, 2026-12-02: "it's taking a long time to load stuff"): each family or group box
  // recipe this phone opened is kept in the cache folder and shows at once next time, while the one call each open
  // makes (familyBoxRecipe) brings it up to date. A change of account empties it (below, with the photos).
  const familyRecipes = new FamilyRecipeCache(expoFiles, `${paths.cacheDir}/${FamilyRecipeCache.dirName}`);
  const boxOver = (over: StateFlow<Family | null>): FamilyBox =>
    new FamilyBox({
      remote: familyBoxRemote,
      family: over,
      uid: signedInUid,
      recipes: data.recipes,
      transaction: (block) => data.db.transaction(block),
      pendingMoves,
      // The first version's titles list is taken down once per box on this phone, not at every start (bug hunt p4).
      oldListsRetired: { has: (key) => data.settings.oldListsRetired().includes(key), add: (key) => data.settings.addOldListRetired(key) },
      // A photo only on this phone goes along with the recipe, made small enough the same way photo backup does.
      encodePhoto: (photo) => familyPhotoEncoder(photo),
      savePhoto: saveRecipePhotoBytes,
      tidyOf: (id) => data.tidyMarks.get(id),
      // A copy into My box keeps the flags it had (Todd, 2026-12-02: "pull flags and everything as-is").
      adoptTidy: (id, t) => data.tidyMarks.adopt(id, t, data.clock()),
      // Moving into the box (Todd, 2026-12-02: "move everything"): this phone's cooks of the recipe follow it.
      moveCooks: (from, to) => data.recipes.moveAllCooks(from, to),
      plan: planFollow,
      recipeCache: familyRecipes,
    });
  const familyBox = boxOver(family.family);
  familyBox.start();
  // Friend Groups: the same box over each group the person is in (they start and close with the group).
  const friendGroups = new FriendGroupsService(signedInUid, boxOver);
  friendGroups.start();
  const sharedMarks = new SharedMarks(firestoreSharedMarksRemote(), signedInUid);
  sharedMarks.start();
  const foodCourt = new FoodCourt(firestoreFoodCourtRemote(), signedInUid);
  // Family box photos (Todd, 2026-12-01): fetched once through the server while shown, kept in the cache folder; a
  // change of account (or signing out) empties that folder.
  const familyPhotos = new FamilyPhotos(expoFiles, `${paths.cacheDir}/${FamilyPhotos.dirName}`, () => familyBoxRemote, () => (showingBox.value ?? familyBox).familyId);
  setFamilyPhotos(familyPhotos);
  let photosUid: string | null | undefined;
  signedInUid.subscribe((u) => {
    if (photosUid !== undefined && photosUid !== u) {
      familyPhotos.clear();
      familyRecipes.clear();
    }
    photosUid = u;
  });
  // Todd's change (2026-11-30): the Advanced features switches follow the account; the family can turn them off.
  startAdvancedAccountSync(auth, data.settings);
  // Todd (2026-12-01, "is there a reason stores aren't setup-able in web?"): the stores follow the account too.
  startStoreBookSync(auth, storeBook(), data.syncClock.clock); // per-field stamps too (SY-1)
  const familyNotify = new FamilyNotifyDevices(firebasePushTokens(), firestoreDeviceDocs(), auth.signedInUser, data.settings, Platform.OS === 'ios' ? 'ios' : 'android', family.routed);
  familyNotify.start();
  // Photos another phone backed up: shown from the cache, downloaded while a screen shows them.
  const photoStore = firebasePhotoStore(expoFiles, paths.cacheDir);
  const cloudPhotos = new CloudPhotos(expoFiles, `${paths.cacheDir}/${CloudPhotos.dirName}`, () => photoStore, uid);
  setCloudPhotos(cloudPhotos);
  // Get today's meals ready (Todd, 2026-12-03): the recipes planned for today and tomorrow, in the plan the tables hold
  // (the place picked's) and the person's own when that is the family's, are fetched ahead into the caches above.
  const mealPrefetch = new MealPrefetcher({
    plans: (from, to) => {
      const shown = data.plan.range(from, to);
      const me = data.familyRoute.uid;
      if (data.familyRoute.active.value === null || me === null) return [shown];
      return [shown, data.familyRoute.stashedPlan(me).filter((e) => e.epochDay >= from && e.epochDay <= to)];
    },
    ownRecipe: (id) => data.recipes.get(id),
    boxes: () => [familyBox, ...friendGroups.groups.value.map((g) => g.box)].map((box) => ({ box, items: box.items.value })),
    signedIn: () => signedInUid.value !== null,
    network: prefetchNetwork,
    familyPhotos,
    cloudPhotos,
  });
  const photos = new PhotoUpload(data.db, data.recipes, data.settings, auth, data.syncOutbox, expoFiles, paths.filesDir, () => photoStore, data.clock, jpegPhotoEncoder(expoFiles), {
    // After a reinstall the cooks that had a photo come back from users/{uid}/cooks.
    cookDocs: async (u) => {
      try {
        const snap = await getDocs(collection(getFirestore(), `users/${u}/cooks`));
        return snap.docs.map((d) => ({ id: d.id, doc: fromFirestore(d.data() ?? {}), modifiedMicros: null }));
      } catch {
        return null;
      }
    },
    // The delete sweep asks for the server's latest first (Flutter cloud_services: cloudSync.pullFresh).
    pulled: (u) => sync.pullFresh(u),
  });
  photos.scheduler = new ForegroundPhotoRunner(() => photos);
  // A recipe or a photo changed: worked out again a moment later (Flutter's 5 s settle).
  let settle: ReturnType<typeof setTimeout> | null = null;
  const changed = (): void => {
    if (settle !== null) clearTimeout(settle);
    settle = setTimeout(() => photos.kickOnResume(), 5000);
  };
  data.recipes.observe(changed);
  auth.signedInUser.subscribe(changed);
  const cookRemote = firestoreCookTogetherRemote(data.clock);
  const safetyRemote = firestoreSafetyRemote();
  const consentRemote: ConsentRemote = {
    exists: async (u, id) => (await getDocFromServer(doc(getFirestore(), `users/${u}/consents/${id}`))).exists(),
    create: (u, id, fields) => setDoc(doc(getFirestore(), `users/${u}/consents/${id}`), { ...fields, acceptedAt: serverTimestamp() }),
  };
  const adaptConsent = new AdaptConsentStore(expoFiles, AdaptConsentStore.fileIn(paths.filesDir), consentRemote, () => Platform.OS, diagnosticVersion);
  const safety = new Safety(auth, () => safetyRemote);
  safety.blocked.subscribe((m) => groups.setBlocked(new Set(m.keys())));
  // After each sign-in, meal-train rows still waiting to sync are queued again for that account (Flutter cloud_services).
  sync.setSignedInHook(async (u) => {
    data.mealTrains.requeuePending(u);
  });
  // Natural voices: the speak callable's MP3, a copy of each line kept in the cache folder (Flutter cloud_services).
  const naturalVoice =
    audioOut === null
      ? null
      : new NaturalVoice(
          callableSpeak(callable, (e) => {
            const err = e instanceof AiCallException ? e.error : null;
            return err === 'NOT_DEPLOYED' || err === 'INVALID_ARGUMENT' ? 'old' : err === 'UNAUTHENTICATED' ? 'signedOut' : 'offline';
          }),
          audioOut,
          expoFiles,
          paths.cacheDir,
          paths.cacheDir,
        );
  // Tidy up on a shared box: a memory-only container per box, its own runs (memory only too), the same AI gate.
  const boxTidies = new Map<string, BoxTidyRuns>();
  // Todd (2026-12-01): a Friend Group's box is a FamilyBox of its own; Tidy up works on the box showing.
  const familySource = (box: FamilyBox): BoxTidySource => {
    let items = new Map<string, FamilyBoxItem>();
    let tidy = new Map<string, TidyRecord>();
    return {
      name: box === familyBox ? 'the family box' : 'the group box',
      get note() {
        return box.isOwner.value
          ? 'Tidies every family recipe. As the family owner, your changes go straight into the family box.'
          : "Tidies only the family recipes you added. Your changes go to the family's owner for approval; until then everyone sees the old version.";
      },
      load: async () => {
        const xs = await box.editable();
        items = new Map(xs.map((x) => [x.item.key, x.item]));
        tidy = new Map(xs.flatMap((x) => (x.tidy === null ? [] : [[x.item.key, x.tidy] as const])));
        return xs.map((x) => x.recipe);
      },
      save: (r) => {
        const item = items.get(r.id);
        if (item === undefined) return Promise.reject(new Error('That recipe is no longer in the family box.'));
        return box.update(item, r);
      },
      tidyOf: (id) => tidy.get(id) ?? null,
      // Server only (markFamilyBoxTidy): the same people who may change the recipe, so every member sees the flags.
      saveTidy: (marks) => box.markTidy(marks.flatMap(([id, t]) => {
        const item = items.get(id);
        return item === undefined ? [] : [[item, t] as const];
      })),
    };
  };
  // Flags saved to a group this session: queued in the outbox, so a Tidy up opened again before they reach the server
  // still knows them.
  const groupFlagsSent = new Map<string, Map<string, TidyRecord>>();
  const groupSource = (id: string, name: string): BoxTidySource => {
    let tidy = new Map<string, TidyRecord>();
    const sent = groupFlagsSent.get(id) ?? new Map<string, TidyRecord>();
    groupFlagsSent.set(id, sent);
    return {
      name,
      note: `Tidies only the recipes you shared in ${name}, and updates the group's copies. Your own recipes in My box stay as they are. Recipes other people shared can only be changed by them.`,
      load: async () => {
        const me = signedInUid.value;
        // Read fresh from the server (the cache may not have the flags yet), falling back to what this phone has.
        const own = me === null ? [] : (await groups.recipesFresh(id)).filter((g) => g.ownerUid === me);
        tidy = new Map(own.flatMap((g) => {
          const t = TidyRecords.merge(g.tidy ?? null, sent.get(g.recipe.id) ?? null);
          return t === null ? [] : [[g.recipe.id, t] as const];
        }));
        return own.map((g) => g.recipe);
      },
      save: async (r) => {
        const res = await groups.shareRecipe(id, r);
        if (res.kind !== 'Ok') throw new Error(res.kind === 'Failed' ? res.message : 'Sign in first.');
        return 'updated';
      },
      tidyOf: (rid) => tidy.get(rid) ?? null,
      // The `tidy` field of the sharer's own copies (queued like a share; firestore.rules already let them write it).
      saveTidy: async (marks) => {
        const res = groups.markTidy(id, marks);
        if (res.kind !== 'Ok') throw new Error(res.kind === 'Failed' ? res.message : 'Sign in first.');
        for (const [rid, t] of marks) sent.set(rid, t);
      },
    };
  };
  const openBoxTidy = (target: BoxTidyTarget, opening: number): BoxTidyRuns => {
    const famBox = showingBox.value ?? familyBox;
    const key = target.kind === 'family' ? `family:${famBox.familyId ?? ''}` : `group:${target.id}`;
    const have = boxTidies.get(key);
    if (have !== undefined && (have.opening === opening || busy(have.runs))) return have;
    if (have !== undefined) {
      void have.box.close();
      have.runs.organize.close();
      have.runs.cleanUp.close();
      have.runs.everything.close();
    }
    const boxData = BoxTidy.container(expoSql(openDatabaseSync(':memory:')), openScratch(), data.settings, data.clock);
    const box = new BoxTidy(boxData, target.kind === 'family' ? familySource(famBox) : groupSource(target.id, target.name));
    const runs = makeTidyRunsOn(boxData, null, target.kind === 'family' ? TidyBatchClient.boxKey('family', famBox.familyId ?? '') : TidyBatchClient.boxKey('group', target.id));
    const made = { box, runs, opening };
    boxTidies.set(key, made);
    void box.start().then(() => {
      // The box filled after the runs were made: read it again for the pick lists, not only the counts.
      runs.organize.reloadRecipes();
      runs.cleanUp.reloadRecipes();
      runs.organize.recount();
      runs.cleanUp.recount();
      runs.everything.replan();
      // Now a background tidy of this box can be matched to its recipes.
      void runs.everything.resumeBackground();
      void runs.cleanUp.resumeBackground();
      void runs.organize.resumeBackground();
    });
    return made;
  };
  cloud = { sync, gate, scheduler, ai, agreements, get tidyRuns() { return (tidy ??= makeTidyRuns()); }, openBoxTidy, sharedMarks, foodCourt, recipeAi: new AiBackedRecipeAi(ai), groups, family, familyPantry, familyBox, friendGroups, mealPrefetch, familyNotify, photos, mealTrainDelivery: firestoreMealTrainDelivery(data.clock), cookTogether: new CookTogetherRepository(auth, () => cookRemote, groups, data.recipes, data.clock), safety, adaptConsent, ideas: firestoreIdeasRemote(), naturalVoice };
  return cloud;
}
