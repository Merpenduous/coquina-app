// The app shell (Flutter features/shell): the five tabs (Recipes, Plan, Pantry, List, Groups) and the recipe page
// over them, on the phone's own recipe.db and settings file, opened in place. Android's back button closes the recipe
// page first. A failure to open the data (a newer app's database, a damaged file) shows what happened instead.
import { StatusBar } from 'expo-status-bar';
import { reloadAsync } from 'expo-updates';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, BackHandler, Keyboard, Linking, Modal, Platform, Pressable, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from './src/ui/typography';
import { Icon, type IconName } from './src/ui/icons';
import { AdvancedFeatures, moveBrandsOutOfNotes, Experience, type ExperienceFeature, FamilyOwners, fakeRecipeAi, KROGER_OFF, KrogerCallbacks, MutableStateFlow, Places, SharedText, SocialPosts, ShellBack, ShellTabBar, type ShellLayer, signedInUserName, StartPlaces, withPantry, type DataContainer, type FamilyBox, type FamilyBoxItem, type GroceryItem, type KrogerStatus, type Recipe, type ScanTarget, type BoxRef } from '@coquina/core';
import { Intake, type SharedFile } from './modules/coquina-intake';
import { openData } from './src/data/openData';
import { toast } from './src/ui/toast';
import { barcodeNames } from './src/services/scanner';
import { authService } from './src/services/auth';
import { deletionRunner } from './src/services/accountDeletion';
import { cloudFor, type BoxTidyTarget } from './src/services/cloud';
import { keepAwakeWhileBusy } from './src/services/awakeWhileBusy';
import { krogerFor } from './src/services/kroger';
import { startNotifications } from './src/services/notifications';
import { ScreenVisible, useStateFlow } from './src/ui/hooks';
import { FeedbackHost } from './src/ui/feedback';
import { RateLaterPrompt } from './src/ui/RateLaterPrompt';
import { FreeNotePrompt } from './src/ui/FreeNotePrompt';
import { BackupReminder } from './src/ui/BackupReminder';
import { countOpen, countShown, TidySuggestion } from './src/ui/TidySuggestion';
import { AccountScreen } from './src/ui/screens/AccountScreen';
import { PacksScreen } from './src/ui/screens/PacksScreen';
import { setPacksLink } from './src/ui/getActions';
import { EditRecipeScreen } from './src/ui/screens/EditRecipeScreen';
import { RecipeScreen } from './src/ui/screens/RecipeScreen';
import { CleanUpScreen, OrganizeScreen, TidyEverythingScreen } from './src/ui/screens/AiTidyScreens';
import { DuplicatesScreen, TidyUpScreen, type TidyTool } from './src/ui/screens/TidyScreens';
import { LibraryScreen } from './src/ui/screens/LibraryScreen';
import { FoodCourtScreen } from './src/ui/screens/FoodCourtScreen';
import { CollectionScreen } from './src/ui/screens/CollectionScreen';
import type { CourtCard } from '@coquina/core';

import { familyDocs } from './src/services/advancedAccount';
import { FamilyBoxRecipeScreen, FamilyRecipeScreen, soundsGood } from './src/ui/screens/FamilyParts';
import { classesICanAddTo, copyOptions, copyRecipeTo } from './src/ui/screens/CopyTo';
import { FriendGroupScreen, GroupDetailScreen, GroupRecipeScreen, GroupsTab } from './src/ui/screens/GroupsScreens';
import { showingBox } from './src/services/friendGroups';
import { currentBox, currentBoxName, showBox } from './src/ui/boxChoice';
import { MealTrainsEntry, MealTrainsFlow } from './src/ui/screens/MealTrainScreens';
import { MEAL_TRAINS_ON, RATE_ON } from './src/ui/features';
import { AdaptScreen } from './src/ui/screens/AdaptScreen';
import { CookingNowBadge, CookTogetherCookScreen, CookTogetherGroupSection, CookTogetherHostScreen } from './src/ui/screens/CookTogetherScreens';
import { StarterScreen } from './src/ui/screens/StarterScreen';
import { cookingNow } from './src/ui/cookingNow';
import { TimerChip } from './src/ui/timerChip';
import { GroupsScreen, PlanScreen } from './src/ui/screens/TabScreens';
import { PantryScreen } from './src/ui/screens/PantryScreens';
import { startIosIntake } from './src/services/iosShareInbox';
import { BarcodeScanScreen, ListScreen } from './src/ui/screens/GroceryScreens';
import { shoppingInSight } from './src/ui/shoppingMode';
import { KrogerCartScreen } from './src/ui/screens/KrogerCartScreen';
import { WelcomeScreen } from './src/ui/screens/WelcomeScreen';
import { BRAND, navBarInset, ON_BRAND, shortScreen, space, useTheme } from './src/ui/theme';
import { AboveNavBar } from './src/ui/components';
import { noteArrival, planToday, useMealtimeOpen, type MealtimeTarget } from './src/ui/mealtime';
import { useMealPrefetch } from './src/ui/mealPrefetch';
import type { CookInviteFor } from './src/ui/CookInvite';
import { askToLeave, immersiveModes, innerBack } from './src/ui/shellBar';

/** The data could not open: no advanced features to offer. */
const NO_ADVANCED = new MutableStateFlow(false);
const FIRST_RUN_DONE = new MutableStateFlow(true);
const NO_HIDDEN = new MutableStateFlow<string | null>(null);
/** Experience (2026-12-01): the free feature each tab is. */
const TAB_FEATURE: Partial<Record<Tab, ExperienceFeature>> = { Plan: 'plan', Pantry: 'pantry', List: 'list', Groups: 'groups' };
const KROGER_FLOW = new MutableStateFlow<KrogerStatus>(KROGER_OFF);

type Tab = 'Recipes' | 'Plan' | 'Pantry' | 'List' | 'Groups';

// The tabs stay mounted once opened, hidden (not unmounted) while another tab or a screen over them is on show, as
// Flutter keeps its pages alive. Unmounting them threw away the recipe box on every recipe opened: coming back
// re-read and re-decoded every recipe, rebuilt the search index and the grid, and lost the scroll position, all on
// the JavaScript thread that also handles the taps. memo: a hidden tab does not re-render when the shell does.
const LibraryTab = memo(LibraryScreen);
const PlanTab = memo(PlanScreen);
const PantryTab = memo(PantryScreen);
const ListTab = memo(ListScreen);
// Flutter's nav bar (lib/features/shell): the selected tab's icon sits filled, white, in a tomato pill; the others are
// outlined in the muted ink.
const TABS: readonly { tab: Tab; icon: IconName; selectedIcon: IconName }[] = [
  { tab: 'Recipes', icon: 'menu_book_outlined', selectedIcon: 'menu_book_rounded' },
  { tab: 'Plan', icon: 'calendar_month_outlined', selectedIcon: 'calendar_month_rounded' },
  { tab: 'Pantry', icon: 'kitchen_outlined', selectedIcon: 'kitchen_rounded' },
  { tab: 'List', icon: 'shopping_basket_outlined', selectedIcon: 'shopping_basket_rounded' },
  { tab: 'Groups', icon: 'group_outlined', selectedIcon: 'group_rounded' },
];

export default function App() {
  const t = useTheme();
  const auth = useMemo(() => authService(), []);
  useEffect(() => startNotifications(), []);
  const user = useStateFlow(auth.signedInUser);
  const [account, setAccount] = useState(false);
  /** The account screen was opened from the Groups tab's family card (straight to Settings > Family). */
  const [accountFamily, setAccountFamily] = useState(false);
  useEffect(() => {
    if (!account) setAccountFamily(false);
  }, [account]);
  /** Your actions (the packs), opened over anything when an advanced feature finds no actions left. */
  const [packs, setPacks] = useState(false);
  // The barcode scanner (Flutter BarcodeScanScreen), from the List or the Pantry.
  const [scan, setScan] = useState<ScanTarget | null>(null);

  /** Tidy up: its home, or one of its tools. */
  const [tidy, setTidy] = useState<'HOME' | TidyTool | null>(null);
  /** The add / edit screen: null id = a new recipe; url = a link shared into the app (opens on Import). */
  // familyEdit: Edit on a family recipe (Todd 2026-12-01: the family box works like My box); saved through the server.
  // box (Todd 2026-12-02): where a new recipe goes, the box the Recipes tab shows ('' = My box, 'family',
  // 'friends:<fid>' or a Cooking Class group's id).
  const [editor, setEditor] = useState<{ id: string | null; url?: string; caption?: string; file?: SharedFile; box?: BoxRef; boxName?: string; familyEdit?: { item: FamilyBoxItem; recipe: Recipe }; reshareTo?: string } | null>(null);
  const opened = useMemo((): { data: DataContainer } | { error: string } => {
    try {
      return { data: openData(auth) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, []);
  // The box the Recipes tab showed when Coquina was last open, read before the tab shows one this time: a recipe shared
  // in that started the app goes there (Todd 2026-12-02); one shared in while it runs goes to the box showing now.
  const [launchBox] = useState<BoxRef>(() => ('data' in opened ? opened.data.settings.lastBox.value : ''));
  const [launchBoxName] = useState<string>(() => ('data' in opened ? opened.data.settings.lastBoxName.value : ''));
  // The place Recipes, Plan and Pantry open on (one place switcher for the three, Todd 2026-12-02): Settings > Recipe box
  // on startup when one was chosen, else where the person left off (Settings last_box; core library/places.ts).
  useState(() => {
    if (!('data' in opened)) return null;
    const settings = opened.data.settings;
    const chosen = settings.defaultBoxChosen.value;
    const start = StartPlaces.atStart(chosen, launchBox);
    if (chosen !== null && chosen !== launchBox) showBox(start, settings);
    else {
      currentBox.value = start;
      currentBoxName.value = launchBoxName;
    }
    return null;
  });
  // The Pantry tab, Have everything and Cook mode use the pantry of the place picked: the family's for Family, else
  // the person's own (pantry/familyPantry.ts PantryPlaces).
  useEffect(() => {
    if (!('data' in opened)) return;
    const places = opened.data.pantryPlaces;
    const sub = currentBox.subscribe((ref) => places.show(Places.planSide(ref)));
    return () => sub.close();
  }, [opened]);
  const [tab, setTab] = useState<Tab>('Recipes');
  const [recipeId, setRecipeId] = useState<string | null>(null);
  /** Todd's change (2026-12-01): a recipe opened from the family box (another member's). */
  const [familyBoxItem, setFamilyBoxItem] = useState<FamilyBoxItem | null>(null);
  // The box that recipe came from: the family's (null) or a friend group's (2026-12-01).
  const [familyBoxOf, setFamilyBoxOf] = useState<FamilyBox | null>(null);
  const openFamilyBoxItem = useCallback((item: FamilyBoxItem, box?: FamilyBox) => {
    setFamilyBoxOf(box ?? showingBox.value);
    setFamilyBoxItem(item);
  }, []);
  // A Friend Group's page (its invite, members and leave); its recipes are a box in Recipes.
  const [friendGroupView, setFriendGroupView] = useState<string | null>(null);
  /** Rate (first built as Food "Court", 2026-12-01), from Rate beside the sort on the Recipes tab. */
  const [foodCourt, setFoodCourt] = useState<{ cards: readonly CourtCard[]; boxName: string } | null>(null);
  /** The timer chip above the tab bar (ui/cookingNow.ts): a new number reopens Cook mode on the recipe page. */
  const [resumeCook, setResumeCook] = useState(0);
  /** My collection (2026-12-01): the dashboard and time machine, from the chart button on the Recipes tab. */
  const [collection, setCollection] = useState(false);
  const advanced = useStateFlow('data' in opened ? opened.data.settings.advancedFeaturesEnabled : NO_ADVANCED);
  // Experience (Todd, 2026-12-01): the free features this person hides (Settings > Experience); never chosen hides nothing.
  const hiddenStored = useStateFlow('data' in opened ? opened.data.settings.experienceHidden : NO_HIDDEN);
  const hidden = useMemo(() => Experience.parseHidden(hiddenStored), [hiddenStored]);
  const shownTabs = useMemo(() => TABS.filter((x) => { const f = TAB_FEATURE[x.tab]; return f === undefined || !hidden.has(f); }), [hidden]);
  const firstRunDone = useStateFlow('data' in opened ? opened.data.settings.firstRunDone : FIRST_RUN_DONE);
  // Kroger (app 1.0.46): on for the accounts the server says; its cart screen over the List.
  const kroger = 'data' in opened && cloudFor(opened.data, auth) !== null ? krogerFor(auth) : null;
  const krogerStatus = useStateFlow(kroger?.state ?? KROGER_FLOW);
  const [krogerCart, setKrogerCart] = useState<{ items: readonly GroceryItem[]; onSent: (sent: readonly GroceryItem[]) => void } | null>(null);
  // Whether this account sees Kroger is the server's call: ask again whenever the List opens (Flutter initState).
  useEffect(() => {
    if (tab === 'List' && kroger !== null && user !== null) void kroger.refresh();
  }, [tab, kroger, user]);
  // First run is decided once, when the data opens, and ends only when the Welcome flow says so: firstRunDone also
  // reads true as soon as the starter is saved (its fallback for phones from before the flag), which would close the
  // flow before its last step seeds the sample recipes (found on the first emulator run: an empty recipe box).
  const [inFirstRun, setInFirstRun] = useState<boolean | null>(null);
  useEffect(() => {
    if ('data' in opened) setInFirstRun((was) => was ?? !opened.data.settings.firstRunDone.value);
  }, [opened]);
  /** The herb & spice starter, opened from Pantry. */
  const [starter, setStarter] = useState(false);
  /** A group, or one recipe in its shared box. */
  const [groupView, setGroupView] = useState<{ id: string; recipeId: string | null; fromLibrary?: boolean } | null>(null);
  /** Meal trains (from the Groups tab), with their own back stack. */
  const [mealTrains, setMealTrains] = useState(false);
  /** Adapt to my preferences, for this recipe. */
  const [adaptId, setAdaptId] = useState<string | null>(null);
  /** Cook Together: the host's view or cooking along, over the group screen. */
  const [cooking, setCooking] = useState<{ groupId: string; sessionId: string; host: boolean; along?: boolean } | null>(null);

  // Cloud sync: follows the app to the front (listeners, a drain) and back (listeners closed).
  useEffect(() => {
    if (!('data' in opened)) return;
    const cloud = cloudFor(opened.data, auth);
    if (cloud === null) return;
    opened.data.setAccountPulledForSeeding((uid) => cloud.sync.pullBeforeSeeding(uid));
    // No actions left: nothing was sent; show where they come from (Flutter app.dart gate.onOutOfActions).
    cloud.ai.onOutOfActions = () => setPacks(true);
    // Todd (2026-11-30): the "Get more advanced feature actions" link on every advanced features page opens the same screen.
    setPacksLink({ open: () => setPacks(true), quota: () => cloud.ai.remaining() });
    if (AppState.currentState === 'active') {
      cloud.sync.start();
      cloud.familyPantry.start();
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        cloud.sync.start();
        cloud.familyPantry.start();
        cloud.scheduler.resume();
        void cloud.gate.recheck();
      } else if (state === 'background') {
        cloud.sync.stop();
        cloud.familyPantry.stop();
      }
    });
    // Todd's change (1.0.37): a family grocery notification that arrives while the app is open shows on screen.
    // Todd (2026-12-01): the screen stays on while sync or photo backup is working, so a long restore isn't cut off.
    const stopAwake = keepAwakeWhileBusy(cloud.sync.status, cloud.photos.status);
    // Shopping mode (2026-12-03): a shopping push while the List shows it already popped up there.
    const stopPush = cloud.familyNotify.onForeground((title, body, kind) => {
      if (kind === 'shoppingAdd' && shoppingInSight.value) return;
      toast(body === '' ? title : `${title}: ${body}`);
    });
    return () => {
      sub.remove();
      stopPush();
      stopAwake();
    };
  }, [opened, auth]);

  useEffect(() => {
    if (!('data' in opened)) return;
    // First launch: the starter samples (the Welcome flow comes later; until then the first open seeds and is done).
    // First run is the Welcome flow (it seeds the samples itself); after that this is only a safety net.
    if (opened.data.settings.firstRunDone.value) void opened.data.seedIfNeeded();
    // Todd (2026-12-01): brand, size and note as their own fields. Once per phone, the scanner's "8 oz pack · Lawry's"
    // notes split into them (core pantry/brand.ts; unsure notes stay). Ordinary pantry edits, so they sync.
    try {
      moveBrandsOutOfNotes(opened.data, barcodeNames().allBrands());
    } catch {
      // the next start tries again (the flag is set only once it ran)
    }
  }, [opened]);

  // Invite links (coquina://join/CODE): kept for the Groups tab, which offers the join (after sign-in if needed).
  useEffect(() => {
    if (!('data' in opened)) return;
    const c = cloudFor(opened.data, auth);
    if (c === null) return;
    const take = (url: string | null | undefined): void => {
      if (url == null) return;
      // Kroger's sign-in answer first (coquina://kroger/callback), then a group invite, then a family one.
      if (KrogerCallbacks.offer(url)) return;
      if (c.groups.offerJoinLink(url)) setTab('Groups');
      else if (c.family.offerLink(url)) setAccount(true);
    };
    void Linking.getInitialURL().then(take);
    const sub = Linking.addEventListener('url', (e) => take(e.url));
    return () => sub.remove();
  }, [opened, auth]);

  // Share -> Coquina from Chrome or any app that shares a link as text (Flutter app.dart: SharedText.firstUrl).
  useEffect(() => {
    if (!('data' in opened)) return;
    // What started the app goes to the box last shown before; later shares go to the box showing now.
    const boxFor = (launch: boolean): { box: BoxRef; boxName: string } =>
      launch ? { box: launchBox, boxName: launchBoxName } : { box: currentBox.value, boxName: currentBoxName.value };
    const open = (text: string | null, launch = false): void => {
      const url = SharedText.firstUrl(text);
      if (url === null) return;
      noteArrival('share', launch);
      setAccount(false);
      setTidy(null);
      setRecipeId(null);
      // A post shared from Facebook, TikTok or Instagram: the words that came with the link are its caption.
      const caption = SocialPosts.shared(text)?.caption ?? undefined;
      setEditor({ id: null, url, caption, ...boxFor(launch) });
    };
    open(Intake.takeSharedText(), true);
    const offText = Intake.onSharedText((t) => open(t));
    // An export file shared to Coquina or opened with it (Flutter app.dart: the Import preview).
    const openFile = (file: SharedFile | null, launch = false): void => {
      if (file === null) return;
      noteArrival('share', launch);
      setAccount(false);
      setTidy(null);
      setRecipeId(null);
      setEditor({ id: null, file, ...boxFor(launch) });
    };
    openFile(Intake.takeSharedFile(), true);
    const offFile = Intake.onSharedFile((f) => openFile(f));
    // iPhone: the Share Extension's inbox and documents opened with Coquina.
    const offIos = startIosIntake(open, openFile);
    return () => {
      offText();
      offFile();
      offIos();
    };
  }, [opened, launchBox, launchBoxName]);

  // Android's Back goes up exactly one level (core misc/shellBack.ts): the screen on show first (its back arrow, Cook
  // mode, the browser's history, a "Discard?" form, the first-run steps: ui/shellBar.ts useBackStep), then the top
  // screen over the tabs, then the first tab, then Android (the app goes to the background). Registered once; it reads
  // the latest state through the ref.
  const onBack = useRef<() => boolean>(() => false);
  onBack.current = () => {
    const open: ShellLayer[] = [];
    if (inFirstRun ?? !firstRunDone) open.push('firstRun');
    if (starter) open.push('starter');
    if (editor !== null) open.push('editor');
    if (tidy !== null) open.push(tidy === 'HOME' ? 'tidyHome' : 'tidyTool');
    if (cooking !== null) open.push('cookTogether');
    if (adaptId !== null) open.push('adapt');
    if (mealTrains) open.push('mealTrains');
    if (groupView !== null) open.push(groupView.recipeId !== null ? 'groupRecipe' : 'group');
    if (friendGroupView !== null) open.push('friendGroup');
    if (account) open.push('account');
    if (familyBoxItem !== null) open.push('familyBoxRecipe');
    if (recipeId !== null) open.push('recipe');
    if (foodCourt !== null) open.push('rate');
    if (collection) open.push('collection');
    const step = ShellBack.step<Tab>({ inner: innerBack(), open, tab, home: 'Recipes' });
    switch (step.kind) {
      case 'handled':
        return true;
      case 'exit':
        return false;
      case 'tab':
        setTab(step.tab);
        return true;
      case 'close':
        closeLayer(step.layer);
        return true;
    }
  };
  const closeLayer = (layer: ShellLayer): void => {
    switch (layer) {
      case 'firstRun':
        return;
      case 'starter':
        return setStarter(false);
      case 'editor':
        return setEditor(null);
      case 'tidyTool':
        return setTidy('HOME');
      case 'tidyHome':
        return setTidy(null);
      case 'cookTogether':
        return setCooking(cooking !== null && cooking.host && cooking.along === true ? { ...cooking, along: false } : null);
      case 'adapt':
        return setAdaptId(null);
      case 'mealTrains':
        return setMealTrains(false);
      case 'groupRecipe':
        return setGroupView(groupView !== null && groupView.fromLibrary !== true ? { id: groupView.id, recipeId: null } : null);
      case 'group':
        return setGroupView(null);
      case 'friendGroup':
        return setFriendGroupView(null);
      case 'account':
        return setAccount(false);
      case 'familyBoxRecipe':
        return setFamilyBoxItem(null);
      case 'recipe':
        return setRecipeId(null);
      case 'rate':
        return setFoodCourt(null);
      case 'collection':
        return setCollection(false);
    }
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => onBack.current());
    return () => sub.remove();
  }, []);

  // Stable props for the kept-alive tabs (setters never change identity).
  // Todd (2026-12-01): on the Family box the + adds straight into the family box (a member's waits for the owner);
  // 2026-12-02: every box's + (and every way in from there) adds to the box showing.
  const addRecipe = useCallback((box: BoxRef) => setEditor({ id: null, box }), []);
  // Todd (2026-12-01): the + on a group's box, like My box's: add a recipe (it goes in My box and is shared here), or
  // share some you already have.
  const groupAdd = useCallback((groupId: string, name: string) => {
    Alert.alert(name, undefined, [
      { text: 'Add a recipe and share it here', onPress: () => setEditor({ id: null, box: groupId }) },
      { text: 'Share recipes from My box', onPress: () => setGroupView({ id: groupId, recipeId: null, fromLibrary: true }) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, []);
  const openAccountScreen = useCallback(() => setAccount(true), []);
  const openFamilyScreen = useCallback(() => {
    setAccountFamily(true);
    setAccount(true);
  }, []);
  // Todd (2026-12-01): Tidy up on the box showing. tidyOpening makes the box's Tidy up read the box again each time.
  const [tidyTarget, setTidyTarget] = useState<BoxTidyTarget | null>(null);
  const [tidyOpening, setTidyOpening] = useState(0);
  const openTidyUp = useCallback((target?: BoxTidyTarget) => {
    setTidyTarget(target ?? null);
    setTidyOpening((n) => n + 1);
    setTidy('HOME');
  }, []);
  const openGroupRecipe = useCallback((gid: string, rid: string) => setGroupView({ id: gid, recipeId: rid, fromLibrary: true }), []);
  // Family pantry (2026-12-01): the starter and the Pantry scanner write into the pantry the Pantry tab shows (Me or
  // Family), taken when they open.
  const [pantryData, setPantryData] = useState<DataContainer | null>(null);
  const takePantry = useCallback(() => setPantryData('data' in opened ? withPantry(opened.data, opened.data.pantryPlaces.current()) : null), [opened]);
  const openStarter = useCallback(() => {
    takePantry();
    setStarter(true);
  }, [takePantry]);
  const openCollection = useCallback(() => {
    setCollection(true);
    if ('data' in opened) countOpen(opened.data, 'collection');
  }, [opened]);
  const openFoodCourt = useCallback((cards: readonly CourtCard[], boxName: string) => {
    setFoodCourt({ cards, boxName });
    if ('data' in opened) countOpen(opened.data, 'rate');
  }, [opened]);
  const scanPantry = useCallback(() => {
    takePantry();
    setScan('pantry');
  }, [takePantry]);
  const scanGrocery = useCallback(() => setScan('grocery'), []);
  const krogerEnabled = krogerStatus.enabled;
  const krogerForList = useMemo(
    () =>
      kroger === null || hidden.has('kroger')
        ? null
        : {
            enabled: krogerEnabled,
            open: (items: readonly GroceryItem[], onSent: (sent: readonly GroceryItem[]) => void) => {
              setKrogerCart({ items, onSent });
              if ('data' in opened) countOpen(opened.data, 'kroger');
            },
          },
    [kroger, krogerEnabled, hidden, opened],
  );
  /** The tabs opened so far (each mounts the first time it is shown, then stays). */
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set<Tab>(['Recipes']));
  useEffect(() => setVisited((v) => (v.has(tab) ? v : new Set([...v, tab]))), [tab]);
  // A tab that was just hidden: back to Recipes.
  useEffect(() => {
    if (!shownTabs.some((x) => x.tab === tab)) setTab('Recipes');
  }, [shownTabs, tab]);
  // The tidy-up suggestion's counts (phone only): a tab picked counts as opened...
  useEffect(() => {
    const f = TAB_FEATURE[tab];
    if (f !== undefined && 'data' in opened) countOpen(opened.data, f);
  }, [tab, opened]);
  // ...and each day of use counts the features on screen.
  const krogerShown = kroger !== null && krogerStatus.enabled && !hidden.has('kroger');
  useEffect(() => {
    if (!('data' in opened)) return;
    const visible: ExperienceFeature[] = [];
    for (const x of shownTabs) { const f = TAB_FEATURE[x.tab]; if (f !== undefined) visible.push(f); }
    if (krogerShown) visible.push('kroger');
    if (RATE_ON && cloudFor(opened.data, auth) !== null && !hidden.has('rate')) visible.push('rate');
    if (!hidden.has('collection')) visible.push('collection');
    countShown(opened.data, visible);
  }, [opened, shownTabs, hidden, krogerShown, auth]);

  // Open to the meal I'm about to cook (Todd, 2026-12-02; ui/mealtime.ts): around a meal, the recipe planned for it
  // today opens over the tabs with its Cook mode ladle inviting Start cooking; Back comes to the tab underneath.
  const [mealInvite, setMealInvite] = useState<{ key: string; invite: CookInviteFor } | null>(null);
  useEffect(() => {
    if (mealInvite !== null && mealInvite.key !== recipeId && mealInvite.key !== familyBoxItem?.key) setMealInvite(null);
  }, [mealInvite, recipeId, familyBoxItem]);
  // The tab bar (core misc/shellTabBar.ts): the full-screen modes on now, and whether the keyboard is up.
  // A finished account (or phone data) delete, acted on here in the shell: the Account screen can be left by its back
  // arrow while the delete runs, and its own watcher went with it, so the app carried on over the emptied data.
  // The phone is a fresh install on disk: start the app again so nothing of the old account stays in memory. Where a
  // reload is not possible, the Welcome flow runs over the emptied data.
  const deletion = useStateFlow(deletionRunner.state);
  useEffect(() => {
    if (deletion.kind !== 'Finished' || deletion.outcome.kind !== 'Done') return;
    deletionRunner.consume();
    setAccount(false);
    setInFirstRun(true);
    reloadAsync().catch(() => {});
  }, [deletion]);
  const immersiveOn = useStateFlow(immersiveModes);
  const cookTimer = useStateFlow(cookingNow);
  const [keyboardUp, setKeyboardUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  // A tab pressed over a screen closes every screen over the tabs; the place picked (currentBox) and the tabs' own
  // state stay as they were.
  const closeOverlays = useCallback(() => {
    setEditor(null);
    setTidy(null);
    setCooking(null);
    setAdaptId(null);
    setMealTrains(false);
    setGroupView(null);
    setFriendGroupView(null);
    setAccount(false);
    setFamilyBoxItem(null);
    setRecipeId(null);
    setFoodCourt(null);
    setCollection(false);
  }, []);
  const atRest = useRef(false);
  atRest.current =
    recipeId === null && familyBoxItem === null && !account && editor === null && tidy === null && groupView === null && friendGroupView === null &&
    !mealTrains && cooking === null && adaptId === null && foodCourt === null && !collection && !starter && !packs && scan === null && krogerCart === null;
  const openMealtime = useCallback(
    (target: MealtimeTarget, title: string) => {
      const invite = { slot: target.slot, title };
      if (target.kind === 'own') {
        setMealInvite({ key: target.id, invite });
        setRecipeId(target.id);
      } else if (target.kind === 'box') {
        setMealInvite({ key: target.item.key, invite });
        openFamilyBoxItem(target.item, target.box);
      } else if (target.kind === 'snapshot') {
        setRecipeId(target.id);
      } else {
        setTab('Plan');
        planToday.value = planToday.value + 1;
      }
    },
    [openFamilyBoxItem],
  );
  useMealtimeOpen({
    data: 'data' in opened ? opened.data : null,
    cloud: 'data' in opened ? cloudFor(opened.data, auth) : null,
    ready: 'data' in opened && inFirstRun === false && !hidden.has('plan'),
    atRest: () => atRest.current,
    open: openMealtime,
  });
  // Get today's meals ready (Todd, 2026-12-03): today's and tomorrow's planned recipes and photos kept on the phone ahead.
  useMealPrefetch({
    data: 'data' in opened ? opened.data : null,
    cloud: 'data' in opened ? cloudFor(opened.data, auth) : null,
    ready: 'data' in opened && inFirstRun === false && !hidden.has('plan'),
  });

  if ('error' in opened) {
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: t.background }]}>
        <Text style={[styles.errorTitle, { color: t.onSurface }]}>Coquina could not open your recipes</Text>
        <Text style={{ color: t.onSurfaceVariant, textAlign: 'center' }}>{opened.error}</Text>
        <Text style={{ color: t.onSurfaceVariant, textAlign: 'center', marginTop: space.md }}>Nothing was changed. Your recipes are still on this phone.</Text>
      </View>
    );
  }
  const data = opened.data;
  const cloud = cloudFor(data, auth);
  const recipeAi = cloud === null ? fakeRecipeAi : cloud.recipeAi;
  const boxTidy = tidy !== null && tidyTarget !== null && cloud !== null ? cloud.openBoxTidy(tidyTarget, tidyOpening) : null;
  const tidyRuns = cloud === null || tidy === null ? null : boxTidy !== null ? boxTidy.runs : cloud.tidyRuns;
  const openAccount = (): void => {
    setTidy(null);
    setAccount(true);
  };

  if (inFirstRun ?? !firstRunDone) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background, paddingBottom: navBarInset }]}>
        <StatusBar style="auto" />
        <WelcomeScreen
          data={data}
          auth={auth}
          onDone={() => {
            setInFirstRun(false);
            setTab('Recipes');
          }}
        />
      </View>
    );
  }
  if (starter) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background, paddingBottom: navBarInset }]}>
        <StatusBar style="auto" />
        <StarterScreen data={pantryData ?? data} onDone={() => setStarter(false)} onClose={() => setStarter(false)} />
      </View>
    );
  }

  /** The screen over the tabs, if any (each still opens fresh, as before). */
  const overlay: ReactNode = editor !== null ? (
          <EditRecipeScreen
            key={`${editor.id ?? 'new'}|${editor.url ?? ''}|${editor.file?.uri ?? ''}|${editor.familyEdit?.item.key ?? ''}`}
            data={data}
            editingId={editor.id}
            initialUrl={editor.url ?? null}
            initialCaption={editor.caption ?? null}
            initialFile={editor.file ?? null}
            ai={cloud?.ai ?? null}
            importTo={
              editor.id !== null || editor.familyEdit !== undefined
                ? null
                : {
                    wanted: editor.box ?? currentBox.value,
                    wantedName: editor.box !== undefined ? (editor.boxName ?? null) : currentBoxName.value,
                    signedIn: user !== null && cloud !== null,
                    familyBox: cloud?.familyBox ?? null,
                    friendGroups: cloud?.friendGroups ?? null,
                    groups: cloud?.groups ?? null,
                  }
            }
            familyEdit={
              editor.familyEdit === undefined || cloud === null
                ? null
                : {
                    recipe: editor.familyEdit.recipe,
                    save: (r) => {
                      const item = editor.familyEdit!.item;
                      const from = familyBoxOf ?? cloud.familyBox;
                      return from.update(item, r).then((o) =>
                        o === 'updated' ? (from === cloud.familyBox ? 'Saved to the family box.' : 'Saved to the group box.') : "Sent to the family's owner for approval. Everyone sees the old version until then.",
                      );
                    },
                  }
            }
            onDone={(saved, said) => {
              const familyEdit = editor.familyEdit !== undefined;
              const reshareTo = editor.reshareTo;
              setEditor(null);
              // Sent on to a shared box (Todd 2026-12-02): what happened there.
              if (said !== undefined && said !== '') {
                if (Platform.OS === 'android') ToastAndroid.show(said, ToastAndroid.LONG);
                else Alert.alert(said);
              }
              // Edit on a group recipe you shared: your own recipe changed, so the group's copy follows.
              if (reshareTo !== undefined) {
                const mineNow = saved === null ? null : data.recipes.get(saved);
                if (mineNow !== null && cloud !== null) void cloud.groups.shareRecipe(reshareTo, mineNow);
                return;
              }
              // Back on the family recipe, which reads it again.
              if (familyEdit) return;
              if (saved === null) return;
              setRecipeId(saved);
            }}
          />
        ) : tidy === 'DUPLICATES' ? (
          <DuplicatesScreen data={data} onBack={() => setTidy('HOME')} />
        ) : tidy === 'ORGANIZE' && cloud !== null && tidyRuns !== null ? (
          <OrganizeScreen vm={tidyRuns.organize} safety={cloud.safety} onBack={() => setTidy('HOME')} onSignIn={openAccount} />
        ) : tidy === 'EVERYTHING' && cloud !== null && tidyRuns !== null ? (
          <TidyEverythingScreen vm={tidyRuns.everything} safety={cloud.safety} preferred={data.settings.simplifyStrength.value} simplifyOn={!AdvancedFeatures.parse(data.settings.advancedOff.value).has('simplify')} pantryData={boxTidy === null ? data : null} onBack={() => setTidy('HOME')} onSignIn={openAccount} />
        ) : tidy === 'CLEAN_UP' && cloud !== null && tidyRuns !== null ? (
          <CleanUpScreen vm={tidyRuns.cleanUp} safety={cloud.safety} onBack={() => setTidy('HOME')} onSignIn={openAccount} />
        ) : tidy !== null ? (
          <TidyUpScreen data={boxTidy?.box.data ?? data} box={boxTidy?.box ?? null} onBack={() => setTidy(null)} onOpen={setTidy} advanced={advanced && cloud !== null} ai={cloud?.ai ?? null} />
        ) : cooking !== null && cloud !== null && (!cooking.host || cooking.along === true) ? (
          <CookTogetherCookScreen ct={cloud.cookTogether} data={data} groupId={cooking.groupId} sessionId={cooking.sessionId} onClose={() => setCooking(cooking.host ? { ...cooking, along: false } : null)} />
        ) : cooking !== null && cloud !== null ? (
          <CookTogetherHostScreen ct={cloud.cookTogether} data={data} groupId={cooking.groupId} sessionId={cooking.sessionId} onBack={() => setCooking(null)} onCookAlong={() => setCooking({ ...cooking, along: true })} />
        ) : adaptId !== null && cloud !== null ? (
          <AdaptScreen data={data} ai={cloud.ai} consent={cloud.adaptConsent} safety={cloud.safety} recipeId={adaptId} onBack={() => setAdaptId(null)} onSaved={(id) => { setAdaptId(null); setRecipeId(id); }} />
        ) : mealTrains ? (
          <MealTrainsFlow data={data} groups={cloud?.groups ?? null} delivery={cloud?.mealTrainDelivery ?? null} onClose={() => setMealTrains(false)} />
        ) : groupView !== null && cloud !== null && groupView.recipeId !== null ? (
          <GroupRecipeScreen
            groups={cloud.groups}
            data={data}
            auth={auth}
            safety={cloud.safety}
            sharedMarks={cloud.sharedMarks}
            family={cloud.family}
            familyBox={cloud.familyBox}
            groupId={groupView.id}
            recipeId={groupView.recipeId}
            onBack={() => setGroupView(groupView.fromLibrary === true ? null : { id: groupView.id, recipeId: null })}
            onOpenOwn={(id) => {
              setGroupView(null);
              setRecipeId(id);
            }}
            onEditOwn={(ownId) => setEditor({ id: ownId, reshareTo: groupView.id })}
            // Todd (2026-12-01): group recipes look identical to your own: the same recipe page.
            page={(host) => (
              <RecipeScreen
                key={`${groupView.id}|${groupView.recipeId}`}
                data={data}
                id={`group:${groupView.id}:${groupView.recipeId}`}
                family={host}
                onBack={() => setGroupView(groupView.fromLibrary === true ? null : { id: groupView.id, recipeId: null })}
                onEdit={host.edit}
                ai={recipeAi}
                advanced={advanced}
                safety={cloud.safety}
                soundsGood={(r) => soundsGood(cloud.family, r)}
              />
            )}
          />
        ) : friendGroupView !== null && cloud !== null ? (
          <FriendGroupScreen
            friendGroups={cloud.friendGroups}
            auth={auth}
            sharedMarks={cloud.sharedMarks}
            groupId={friendGroupView}
            onBack={() => setFriendGroupView(null)}
            onOpenBox={(id) => (setFriendGroupView(null), cloud.groups.showBox(id), setTab('Recipes'))}
          />
        ) : groupView !== null && cloud !== null ? (
          <GroupDetailScreen
            groups={cloud.groups}
            family={cloud.family}
            data={data}
            auth={auth}
            groupId={groupView.id}
            onBack={() => setGroupView(null)}
            onOpenRecipe={(rid) => setGroupView({ id: groupView.id, recipeId: rid })}
            top={(g) => (
              <CookTogetherGroupSection
                ct={cloud.cookTogether}
                data={data}
                group={g}
                myUid={user?.uid ?? null}
                onOpenHost={(sid) => setCooking({ groupId: g.id, sessionId: sid, host: true })}
                onJoin={(sid) => setCooking({ groupId: g.id, sessionId: sid, host: false })}
              />
            )}
          />
        ) : account ? (
          <AccountScreen
            data={data}
            auth={auth}
            cloud={cloudFor(data, auth)}
            familyOnly={accountFamily}
            onBack={() => setAccount(false)}
          />
        ) : familyBoxItem !== null && cloud !== null ? (
          <FamilyBoxRecipeScreen
            data={data}
            groups={cloud.groups}
            familyBox={familyBoxOf ?? cloud.familyBox}
            groupName={cloud.friendGroups.groups.value.find((g) => g.box === familyBoxOf)?.family.name ?? null}
            homeBox={cloud.familyBox}
            sharedMarks={cloud.sharedMarks}
            family={cloud.family}
            item={familyBoxItem}
            myUid={user?.uid ?? null}
            isOwner={(() => {
              const fid = (familyBoxOf ?? cloud.familyBox).familyId;
              if (fid === null || user === null) return false;
              const friend = cloud.friendGroups.groups.value.find((g) => g.id === fid);
              if (friend !== undefined) return friend.ownerUid === user.uid;
              return FamilyOwners.ownerOf(familyDocs.value.get(fid) ?? null) === user.uid;
            })()}
            onEdit={(r) => setEditor({ id: null, familyEdit: { item: familyBoxItem, recipe: r } })}
            onBack={() => setFamilyBoxItem(null)}
            onOpenOwn={(id) => {
              setFamilyBoxItem(null);
              setRecipeId(id);
            }}
            // Todd (2026-12-01): "Family recipe needs to be identical to the me box version": the same recipe page.
            page={(host) => (
              <RecipeScreen
                key={familyBoxItem.key}
                data={data}
                id={familyBoxItem.key}
                family={host}
                resume={resumeCook}
                invite={mealInvite?.key === familyBoxItem.key ? mealInvite.invite : null}
                onBack={() => setFamilyBoxItem(null)}
                onEdit={host.edit}
                ai={recipeAi}
                advanced={advanced}
                safety={cloud.safety}
                soundsGood={(r) => soundsGood(cloud.family, r)}
              />
            )}
          />
        ) : recipeId !== null && cloud !== null && cloud.family.snapshots.value.has(recipeId) && data.recipes.get(recipeId) === null ? (
          <FamilyRecipeScreen data={data} family={cloud.family} recipeId={recipeId} onBack={() => setRecipeId(null)} onOpenOwn={setRecipeId} />
        ) : recipeId !== null ? (
          <RecipeScreen data={data} id={recipeId} invite={mealInvite?.key === recipeId ? mealInvite.invite : null} onSignIn={openAccountScreen} resume={resumeCook} onBack={() => setRecipeId(null)} onEdit={() => setEditor({ id: recipeId })} ai={recipeAi} advanced={advanced} safety={cloud?.safety ?? null} onAdapt={cloud === null ? null : () => setAdaptId(recipeId)} soundsGood={cloud === null ? null : (r) => soundsGood(cloud.family, r)} copyTo={cloud === null ? null : { options: copyOptions('mine', cloud.familyBox.active.value, classesICanAddTo(cloud.groups.groups.value, cloud.groups)), run: (key) => { const r = data.recipes.get(recipeId); return r === null ? Promise.resolve("That didn't work. Try again.") : copyRecipeTo(key, { data, familyBox: cloud.familyBox, groups: cloud.groups, recipe: r, own: true }); } }} />
        ) : foodCourt !== null && cloud !== null ? (
          // Under the recipe pages it opens (family, group, or your own), so their back comes here.
          <FoodCourtScreen
            court={cloud.foodCourt}
            cards={foodCourt.cards}
            boxName={foodCourt.boxName}
            familyBox={cloud.familyBox}
            family={cloud.family}
            groups={cloud.groups}
            friendGroups={cloud.friendGroups}
            myUid={user?.uid ?? null}
            onBack={() => setFoodCourt(null)}
            onOpenOwn={setRecipeId}
            onOpenFamily={openFamilyBoxItem}
            onOpenGroup={openGroupRecipe}
          />
        ) : collection ? (
          // Under the recipe page it opens, so Back from a recipe comes here.
          <CollectionScreen
            data={data}
            onBack={() => setCollection(false)}
            onOpen={setRecipeId}
            onSortUnsorted={advanced ? () => openTidyUp() : null}
            ai={cloud?.ai ?? null}
            // Bug hunt p4: the family box's count beside My box's, above My box's numbers (as the website).
            shared={cloud !== null && cloud.familyBox.active.value ? [{ name: 'Family box', items: cloud.familyBox.items }] : []}
          />
        ) : null;
  const tabScreen = (name: Tab): ReactNode => {
    switch (name) {
      case 'Recipes':
        return <LibraryTab data={data} onOpen={setRecipeId} onAdd={addRecipe} onAccount={openAccountScreen} onTidyUp={openTidyUp} groups={cloud?.groups ?? null} onOpenGroupRecipe={openGroupRecipe} familyBox={cloud?.familyBox ?? null} onOpenFamilyBoxRecipe={openFamilyBoxItem} friendGroups={cloud?.friendGroups ?? null} sharedMarks={cloud?.sharedMarks ?? null} myUid={user?.uid ?? null} onGroupAdd={groupAdd} onFoodCourt={!RATE_ON || cloud === null || hidden.has('rate') ? undefined : openFoodCourt} onCollection={hidden.has('collection') ? undefined : openCollection} court={cloud?.foodCourt ?? null} family={cloud?.family ?? null} blocked={cloud?.safety.blocked ?? null} signedInName={user === null ? null : signedInUserName(auth)} />;
      case 'Plan':
        return <PlanTab data={data} onOpen={setRecipeId} family={cloud?.family ?? null} court={cloud?.foodCourt ?? null} myUid={user?.uid ?? null} familyBox={cloud?.familyBox ?? null} friendGroups={cloud?.friendGroups ?? null} groups={cloud?.groups ?? null} onOpenBoxRecipe={openFamilyBoxItem} readyOffline={cloud?.mealPrefetch.ready ?? null} />;
      case 'Pantry':
        return <PantryTab data={data} onOpenStarter={openStarter} onScan={scanPantry} familyBox={cloud?.familyBox ?? null} family={cloud?.family ?? null} friendGroups={cloud?.friendGroups ?? null} groups={cloud?.groups ?? null} />;
      case 'List':
        return <ListTab data={data} family={cloud?.family ?? null} familyBox={cloud?.familyBox ?? null} friendGroups={cloud?.friendGroups ?? null} groups={cloud?.groups ?? null} onScan={scanGrocery} kroger={krogerForList} shoppingPush={cloud?.familyNotify ?? null} />;
      case 'Groups':
        return cloud !== null ? (
          <GroupsTab groups={cloud.groups} auth={auth} agreements={cloud.agreements} family={cloud.family} onOpenFamily={openFamilyScreen} friendGroups={cloud.friendGroups} onOpenFriendGroup={setFriendGroupView} onOpen={(id) => setGroupView({ id, recipeId: null })} onOpenBox={(id) => (cloud.groups.showBox(id), setTab('Recipes'))} onSetStartupBox={(box) => data.settings.setDefaultBox(box)} onAccount={openAccountScreen} badge={(g) => <CookingNowBadge ct={cloud.cookTogether} data={data} groupId={g.id} />} footer={MEAL_TRAINS_ON ? <MealTrainsEntry data={data} onOpen={() => setMealTrains(true)} /> : undefined} />
        ) : (
          <GroupsScreen footer={MEAL_TRAINS_ON ? <MealTrainsEntry data={data} onOpen={() => setMealTrains(true)} /> : undefined} />
        );
    }
  };

  // The tab bar stays on the tabs and on every screen opened over them, and works there (Todd, 2026-12-02: "I want it
  // to stay there, but work"): a tab pressed closes the screen(s) over the tabs, asking first where Back would ask
  // "Discard?", and shows that tab; the highlighted tab is the one underneath, where Back goes. It steps aside in the
  // full-screen modes (Cook mode, Cook together, the in-app browser, Snap) and while the keyboard is up on a screen
  // over the tabs (each of those screens says so itself: ui/shellBar.ts useImmersive). The rule is core
  // misc/shellTabBar.ts.
  const tabsShown = ShellTabBar.shown({ overlay: overlay !== null, immersive: immersiveOn, keyboard: keyboardUp });
  const pressTab = (name: Tab): void => {
    const press = ShellTabBar.press({ current: tab, pressed: name, overlay: overlay !== null, immersive: immersiveOn });
    if (press.kind === 'none') return;
    if (!press.closeOverlays) return setTab(press.tab);
    askToLeave(() => {
      closeOverlays();
      setTab(press.tab);
    });
  };
  return (
    // Kept above Android's navigation bar: by the tab bar's own padding when it shows (so its colour runs under the
    // bar), otherwise by the root's.
    <View style={[styles.fill, { backgroundColor: t.background, paddingBottom: tabsShown ? 0 : navBarInset }]}>
      {/* Light icons only on the tabs' red bar; every screen over the tabs has a light (or photo) top, so the phone's own
          colours (bug hunt 2026-12-02: white on white on My collection). */}
      <StatusBar style={overlay !== null ? 'auto' : 'light'} />
      <FeedbackHost auth={auth} ideas={cloud?.ideas ?? null} agreements={cloud?.agreements ?? null} safety={cloud?.safety ?? null} />
      {!hidden.has('prompts') && <RateLaterPrompt data={data} />}
      {/* Todd's change (2026-12-01): the team's one-time note to people without a pack. */}
      {!hidden.has('prompts') && <FreeNotePrompt data={data} cloud={cloud} paused={packs || cooking !== null || mealInvite !== null} onSeePacks={() => setPacks(true)} />}
      <BackupReminder data={data} paused={packs || cooking !== null || mealInvite !== null} />
      <TidySuggestion data={data} paused={packs || cooking !== null || overlay !== null} />
      {/* Over whatever asked (the editor, a recipe, Tidy up), so nothing underneath loses its state. */}
      <Modal visible={krogerCart !== null && kroger !== null} animationType="slide" onRequestClose={() => setKrogerCart(null)}>
        {krogerCart !== null && kroger !== null && <AboveNavBar><StatusBar style="auto" /><KrogerCartScreen api={kroger} items={krogerCart.items} onSent={krogerCart.onSent} onBack={() => setKrogerCart(null)} /></AboveNavBar>}
      </Modal>
      <Modal visible={scan !== null} animationType="slide" onRequestClose={() => setScan(null)}>
        {scan !== null && <AboveNavBar><BarcodeScanScreen data={scan === 'pantry' ? (pantryData ?? data) : data} target={scan} onBack={() => setScan(null)} /></AboveNavBar>}
      </Modal>
      <Modal visible={packs && cloud !== null} animationType="slide" onRequestClose={() => setPacks(false)}>
        {packs && cloud !== null && <AboveNavBar><StatusBar style="auto" /><PacksScreen auth={auth} cloud={cloud} onBack={() => setPacks(false)} /></AboveNavBar>}
      </Modal>
      <View style={styles.fill}>
        {/* The tabs, kept alive under whatever is shown over them. */}
        <View style={[styles.fill, overlay !== null && styles.hidden]}>
          {shownTabs.filter(({ tab: name }) => visited.has(name) || name === tab).map(({ tab: name }) => {
            const shown = overlay === null && name === tab;
            return (
              <View key={name} style={[styles.fill, !shown && styles.hidden]}>
                <ScreenVisible.Provider value={shown}>{tabScreen(name)}</ScreenVisible.Provider>
              </View>
            );
          })}
        </View>
        {overlay !== null && <View style={StyleSheet.absoluteFill}>{overlay}</View>}
      </View>
      {/* A Cook timer left running (bug hunt 2026-12-02): above the tab bar anywhere but its own recipe page; a tap goes
          back to Cook mode at the timer's step (askToLeave: a "Discard?" screen asks first). */}
      {/* Bug hunt p4 (2026-12-03): a family box or friend group recipe's timer too, not only on its own page; a tap opens
          that recipe again (from the copy kept on the phone) in Cook mode at the timer's step. */}
      {cookTimer !== null && (cookTimer.own || cookTimer.box != null) && immersiveOn.length === 0 && (familyBoxItem !== null ? familyBoxItem.key : recipeId) !== cookTimer.recipeId && (
        <View style={[styles.timerChip, !tabsShown && { paddingBottom: space.sm }]}>
          <TimerChip
            title={cookTimer.title}
            onPress={() =>
              askToLeave(() => {
                closeOverlays();
                const box = cookTimer.own ? null : (cookTimer.box ?? null);
                if (box !== null) openFamilyBoxItem(box.item, box.box);
                else setRecipeId(cookTimer.recipeId);
                setResumeCook((n) => n + 1);
              })
            }
          />
        </View>
      )}
      {/* With only Recipes left (Just my recipes), there is no tab bar at all. */}
      {tabsShown && shownTabs.length > 1 && (
        <View style={[styles.tabs, { backgroundColor: t.surfaceContainer, paddingBottom: navBarInset > 0 ? navBarInset + (shortScreen ? space.xs : space.sm) : shortScreen ? space.sm : space.lg }]} accessibilityRole="tablist">
          {shownTabs.map(({ tab: name, icon, selectedIcon }) => {
            const selected = name === tab;
            return (
              <Pressable key={name} onPress={() => pressTab(name)} accessibilityRole="tab" accessibilityLabel={name} accessibilityState={{ selected }} style={styles.tab}>
                <View key={selected ? 'on' : 'off'} style={[styles.pill, { backgroundColor: selected ? BRAND : 'transparent' }]}>
                  <Icon name={selected ? selectedIcon : icon} size={26} color={selected ? ON_BRAND : t.onSurfaceVariant} />
                </View>
                {/* One line, shrunk to fit if it must: "Recipes" broke into "Recipe / s" on a 320 dp phone or with
                    large text. Unchanged wherever the name fits. */}
                <Text style={{ color: selected ? t.onSurface : t.onSurfaceVariant, fontSize: 14, fontWeight: selected ? '700' : '400' }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{name}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.sm },
  errorTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  // A short phone (theme shortScreen) gets a tighter bar, about 14 dp lower; every other phone keeps these sizes.
  tabs: { flexDirection: 'row', paddingTop: shortScreen ? space.xs + 2 : space.md, paddingBottom: space.lg },
  tab: { flex: 1, alignItems: 'center', gap: shortScreen ? 2 : 4 },
  hidden: { display: 'none' },
  timerChip: { paddingHorizontal: space.lg, paddingTop: space.sm },
  pill: { borderRadius: 18, overflow: 'hidden', width: 64, height: shortScreen ? 32 : 36, alignItems: 'center', justifyContent: 'center' },
});
