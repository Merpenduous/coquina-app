// One recipe (Flutter features/detail): photo, times, servings with scaling, ingredients in the chosen units, steps,
// stars and ease, the chef's hat menu (RecipeActions), and Delete.
import { copyRecipe, Mealtime, displayFull, effectiveTotalMinutes, FunctionsAiGateway, IngredientFormatter, MakeTime, SamplePhotos, SharedMarkKeys, type DataContainer, type PersonalMarks, type Recipe, type RecipeAi, type Safety, type Step, AdaptLogic, AdvancedFeatures, RecipeKeeperMapper, SimplifiedBy, strengthShort } from '@coquina/core';
import { ReportAnswerButton } from '../safetyUi';
import { GetActionsButton } from '../getActions';
import { isNameOnly, photoSizeForUse, SimplifyPrep } from '@coquina/core';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Switch } from '../brandSwitch';
import { Icon, type IconName } from '../icons';
import { display, Text, TextInput } from '../typography';
import { BackBar, Button, topInset, useRecipePhoto, useSmallerPhoto } from '../components';
import { PhotoImage } from '../photoImage';
import { Checkbox, EaseFace, EaseRow, StarRating } from '../faces';
import { EASE_FACES_ON } from '../features';
import { FeedbackButton } from '../feedback';
import { CookScreen } from './CookScreen';
import { OptionalIngredients, StandardizeIngredients, type Ingredient, type IngredientRow, type StandardizedLine } from '@coquina/core';
import { StandardizeReview } from './StandardizeReview';
import { FAB_SIZE, fabIcon, RecipeActions, RecipeFlash, type MenuItem, type SoundsGood } from './RecipeActions';
import { AddToDay, AddToDaySheet, type PlanOnDay } from './AddToDay';
import type { CopyTo } from './CopyTo';
import { SimplifyCompare } from './SimplifyCompare';
import { passFor, SimplifyMenu, strengthLabel, strengthOf, type SimplifyStrength } from './SimplifyMenu';
import { useObserved, useStateFlow } from '../hooks';
import { useHidden } from './ExperienceScreen';
import { CookingLabSection } from './CookingLab';
import { AfterCookSheet, AverageSheet, type AfterCook } from '../CookTimeSheet';
import { CookInvite, type CookInviteFor } from '../CookInvite';
import { cookingNow, type CookingBoxRecipe } from '../cookingNow';
import { TimerChip } from '../timerChip';

/** The last timer-chip tap Cook mode has opened for (RecipeScreen's resume). */
let handledResume = 0;
import { radius, space, useTheme } from '../theme';

/** Flutter detail_screen.dart simplifiedStepsLine: "6 steps, down from 11" only when the count really went down. */
export function simplifiedStepsLine(simplified: number, original: number): string {
  const head = simplified >= 1 && simplified < original ? `${simplified} ${simplified === 1 ? 'step' : 'steps'}, down from ${original}` : 'Clearer steps';
  return `${head} · Original is one tap away`;
}
/** A simplification an older version saved with as many steps as the original is redone once. */
const NO_PHOTO = { photo: null, photoRef: null };
const isStaleSimplification = (simplified: number, original: number): boolean => original >= 4 && simplified >= original;

/**
 * Todd (2026-12-01): "Family recipe needs to be identical to the me box version", then "how do we make group and
 * family look identical to the personal recipes". A family box recipe and a group's recipe open on this same page,
 * with this host in place of a recipe of your own. What differs is only what has to:
 * - your stars, face, heart and notes are kept per person against the shared recipe (SharedMarks; a group's stars are
 *   the group vote), since the shared copy carries nobody's;
 * - Edit, Simplify and Remove go to the shared box (the family box: the owner's straight in, the adder's for approval;
 *   a group: the person who shared it, and the group's owner may take it out); anyone else's Simplify shows here only;
 * - the + menu also holds the box's own actions (Copy to…, Remove, approvals, Report, Block).
 */
export interface SharedRecipeHost {
  /** The shared copy (nobody's marks), its photo pointing at the box's photo. */
  readonly recipe: Recipe;
  /** "In the family box, added by Ann", "Shared by Ann in Book club". */
  readonly byline: string;
  /** Under the stars: the group's average, or null. */
  readonly ratingNote: string | null;
  /** Your own marks on it. */
  readonly marks: PersonalMarks;
  setMarks(patch: Partial<PersonalMarks>): void;
  /** May edit it and take it out (the adder or the family's owner; the person who shared it to a group). */
  readonly canChange: boolean;
  /** May take it out (also a group's owner). */
  readonly canRemove: boolean;
  readonly removeLabel: string;
  /** Saves simplified steps to the shared copy; says what happened. */
  saveSimplified(steps: readonly Step[]): Promise<string>;
  /** Saves the ingredients after an optional one was switched on or off (2026-12-07); what to say, or null for nothing
   * (it simply worked). Left out: the switches can't be changed here. */
  saveIngredients?(ingredients: readonly Ingredient[]): Promise<string | null>;
  /** Add to a day for a recipe that isn't in your box: on the plan showing, shared so it opens from there; undefined =
   * the ordinary Add to a day. */
  readonly plan?: PlanOnDay;
  edit(): void;
  /** Asks first, then takes it out of the box. */
  remove(): void;
  /** Rows for the + menu. */
  readonly menu: readonly MenuItem[];
  /** Copy to… (My box, the family box, your groups, all but this box). */
  readonly copyTo?: CopyTo | null;
  /** Anything the box shows over the page (the approvals sheet, a report form). */
  readonly overlay?: React.ReactNode;
  /** Todd (2026-12-01): "show everyone else's" at the bottom: the other members' stars, faces and hearts (null while
   * loading; notes are never shared). */
  readonly others?: readonly OthersMarks[] | null;
  /** Faster recipe pages (Todd, 2026-12-02: "it's taking a long time to load stuff"): true while the page shows only
   * what the box's tile knows (title, time, servings, photo) and the recipe itself is on its way from the server. The
   * ingredients show a spinner; the steps, Cook mode, the + and the edit buttons wait for it. */
  readonly loading?: boolean;
  /** Goes up when the host has a newer copy than the one on show (the server's, after the one kept on the phone or the
   * tile): the page takes it up. A host that never changes its copy leaves it out. */
  readonly revision?: number;
  /** Bug hunt p4 (2026-12-03): the recipe could not be fetched and only the tile is on show (offline, say). The page
   * keeps the title, photo and time and says why in place of the spinner, with Try again. Null or left out: loading. */
  readonly loadFailed?: LoadFailed | null;
  /** A family box or friend group recipe: where a Cook timer's chip opens it again from anywhere (ui/cookingNow.ts). */
  readonly reopen?: CookingBoxRecipe | null;
}
/** Why a shared recipe's page has only its tile, and the way to ask again. */
export interface LoadFailed {
  readonly title: string;
  readonly body: string;
  retry(): void;
}
export interface OthersMarks {
  readonly uid: string;
  readonly name: string;
  readonly rating: number | null;
  readonly easeRating: number | null;
  readonly favorite: boolean;
}
export type FamilyRecipeHost = SharedRecipeHost;

export function RecipeScreen({
  data,
  id,
  onBack,
  onEdit,
  ai,
  advanced,
  extra,
  safety = null,
  onAdapt = null,
  soundsGood = null,
  copyTo = null,
  family = null,
  invite = null,
  onSignIn = null,
  resume,
}: {
  /** The timer chip above the tab bar was tapped for this recipe: a new number opens Cook mode at the timer's step. */
  resume?: number;
  /** Account and settings, to sign in (Sounds good signed out); null = not offered. */
  onSignIn?: (() => void) | null;
  /** A family box or group recipe (SharedRecipeHost); null = one of your own. */
  family?: SharedRecipeHost | null;
  data: DataContainer;
  id: string;
  onBack: () => void;
  onEdit: () => void;
  /** Simplify: the server when it can, the kitchen rules otherwise. */
  ai: RecipeAi;
  /** The Simplify card shows only while Advanced features are on (Todd's change, 1.0.16). */
  advanced: boolean;
  /** More actions under the recipe. */
  extra?: (r: Recipe) => React.ReactNode;
  /** "Report this answer" under the simplified steps (App Store 5.1.2). */
  safety?: Safety | null;
  /** "Adapt to my preferences" (Todd's change 1.0.21), in the chef's hat menu since 2026-11-30; null = not offered. */
  onAdapt?: (() => void) | null;
  /** "Sounds good" in the add-to pop-up; null = signed out. */
  soundsGood?: SoundsGood;
  /** Copy to… in the + menu for one of your own (the family box and your groups); null = signed out. */
  copyTo?: CopyTo | null;
  /** Opened by Open to the meal I'm about to cook (ui/mealtime.ts): the Cook mode ladle invites Start cooking until
   * it is tapped. */
  invite?: CookInviteFor | null;
}) {
  const t = useTheme();
  const own = useObserved<Recipe | null>((cb) => data.recipes.observeOne(id, cb), () => data.recipes.get(id), [data, id]);
  // A family recipe isn't in your box: it is the copy the family box sent, plus a Simplify made on this screen.
  const [familyRecipe, setFamilyRecipe] = useState<Recipe | null>(family?.recipe ?? null);
  // A newer copy from the host (the server's after the kept one or the tile): shown in place of the one on show.
  const revision = family?.revision ?? 0;
  const [shownRevision, setShownRevision] = useState(revision);
  if (family !== null && revision !== shownRevision) {
    setShownRevision(revision);
    setFamilyRecipe(family.recipe);
  }
  const loading = family?.loading === true;
  const failed = loading ? (family?.loadFailed ?? null) : null;
  const recipe = family !== null ? (familyRecipe === null ? null : SharedMarkKeys.apply(familyRecipe, family.marks)) : own;
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const units = useStateFlow(data.settings.unitSystem);
  // Experience (2026-12-01): "I made this" can be hidden.
  const hiddenFeatures = useHidden(data);
  const madeItHidden = hiddenFeatures.has('madeIt');
  const hiddenLab = hiddenFeatures.has('cookingLab') || madeItHidden;
  const remembered = strengthOf(useStateFlow(data.settings.simplifyStrength));
  const advancedOff = AdvancedFeatures.parse(useStateFlow(data.settings.advancedOff));
  const adaptOff = advancedOff.has('adapt');
  // Experience > Advanced features > "Simplify and standardize" off hides Simplify and Standardize here, as Adapt's own
  // switch hides Adapt; saved simplified steps can still be shown, as with Advanced features off.
  // A meal from memory (2026-12-24) is a name with nothing under it: no empty headings, and nothing to simplify.
  const nameOnly = recipe !== null && isNameOnly(recipe) && !loading;
  const simplifyOn = advanced && !advancedOff.has('simplify') && !loading && !nameOnly;
  const [servings, setServings] = useState<number | null>(null);
  // The recipe page's photo: the medium thumbnail (768 px) when it is downloaded, not the original (2026-12-02).
  const heroSrc = useRecipePhoto(recipe ?? NO_PHOTO, photoSizeForUse('page'));
  // Faster recipe pages (2026-12-02): the small thumbnail the list showed, when it is already on this phone, shows at
  // once (as the photo while the medium one downloads, then as its placeholder) and the medium one fades in over it.
  const heroSmall = useSmallerPhoto(recipe ?? NO_PHOTO, photoSizeForUse('page'));
  const [simplified, setSimplified] = useState(false);
  const [simplifying, setSimplifying] = useState(false);
  // Todd 2026-12-01 (item 5): after a Simplify, Keep or Undo; Undo brings back the steps it replaced (null = none).
  const [undo, setUndo] = useState<{ readonly prev: readonly Step[] | null } | null>(null);
  // Todd 2026-12-01 (item 6): which strength made the saved steps (per phone), and the side-by-side compare sheet.
  const simplifiedByJson = useStateFlow(data.settings.simplifiedBy);
  const [compare, setCompare] = useState(false);
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [cooking, setCooking] = useState(false);
  /** Todd (2026-12-06): the sheet after a cook (fix its time, Edit recipe), and the Your Avg editor. */
  const [after, setAfter] = useState<AfterCook | null>(null);
  const [editAvg, setEditAvg] = useState(false);
  const [inviting, setInviting] = useState(invite !== null);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [collapsed, setCollapsed] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  // Todd (2026-12-02): "long press should pull up add to day slider". A long press on the photo or the title opens the
  // + menu's Add to a day (not while the plan is hidden in Settings > Experience, or while the recipe still loads).
  const [holdDay, setHoldDay] = useState(false);
  // Todd 2026-12-01 (item 8): Standardize ingredients (1 use): working, the review waiting for Save, and Undo after.
  const [standardizing, setStandardizing] = useState(false);
  const [review, setReview] = useState<{ readonly lines: readonly StandardizedLine[]; readonly changes: readonly string[] } | null>(null);
  const [stdUndo, setStdUndo] = useState<readonly Ingredient[] | null>(null);

  // A Cook timer left running from this recipe (ui/cookingNow.ts): the chip on the page, and Cook mode opens again at
  // that timer's step, not step 1 (bug hunt 2026-12-02).
  const cookingHere = useStateFlow(cookingNow);
  // null: a new cook, which opens on "Gather your ingredients" (core cooking/cookPages.ts).
  const resumeStep = cookingHere !== null && cookingHere.recipeId === (recipe?.id ?? id) ? cookingHere.step : null;
  useEffect(() => {
    // A family box recipe opened from the chip (bug hunt p4): Cook mode waits for its steps (the copy kept on the phone
    // is there at once; otherwise the server's).
    if (resume === undefined || resume <= handledResume || loading) return;
    handledResume = resume;
    setCooking(true);
  }, [resume, loading]);

  if (recipe === null) {
    return (
      <View style={[styles.fill, { backgroundColor: t.background }]}>
        <BackBar title="Recipe" onBack={onBack} />
        <Text style={{ padding: space.lg, color: t.onSurfaceVariant }}>This recipe is no longer in your box.</Text>
      </View>
    );
  }

  const base = recipe.servings;
  const shownServings = servings ?? base;
  const factor = base !== null && shownServings !== null && base > 0 ? shownServings / base : 1;
  const steps = simplified && recipe.simplifiedSteps !== null ? recipe.simplifiedSteps : recipe.steps;

  const saved = recipe.simplifiedSteps;
  const madeBy = SimplifiedBy.strengthFor(simplifiedByJson, recipe.id, saved);
  const savedUsable = saved !== null && saved.length > 0 && !isStaleSimplification(saved.length, recipe.steps.length);
  const showSaved = savedUsable
    ? () => {
        setMenu(false);
        setSimplified(true);
      }
    : null;

  // Todd (2026-11-30): switching Simplify on opens the strength menu; only a pick changes the steps (one AI use). With a
  // remembered strength the switch skips the menu: it shows the saved simplified steps when there are some (free),
  // otherwise it runs the remembered strength. Nothing runs without the person's tap.
  const setSimplify = (on: boolean): void => {
    if (simplifying) return;
    if (!on) {
      setSimplified(false);
      setUndo(null);
      return;
    }
    if (remembered === null) setMenu(true);
    else if (savedUsable) setSimplified(true);
    else runSimplify(remembered);
  };

  const pickStrength = (strength: SimplifyStrength, remember: boolean): void => {
    data.settings.setSimplifyStrength(remember ? strength : '');
    runSimplify(strength);
  };

  const runSimplify = (strength: SimplifyStrength): void => {
    setMenu(false);
    if (simplifying) return;
    const pass = passFor(strength);
    const hadSaved = recipe.simplifiedSteps !== null;
    const prev = recipe.simplifiedSteps;
    setUndo(null);
    setSimplified(true);
    setSimplifying(true);
    const failed = (): void => {
      if (!hadSaved) setSimplified(false);
      // On the flash above Start cooking, where it is seen: a note at the foot of the page went unnoticed.
      setFlash("Couldn't simplify this recipe right now. No AI help was used.");
    };
    // Todd 2026-12-01 (item 7): imported junk is taken out of the copy Simplify reads (free, on this phone).
    const forAi = SimplifyPrep.forAi(recipe);
    const job = (pass === null ? ai.simplify(forAi) : ai.simplifyFurther(forAi, forAi.steps, pass))
      .then((st) => (st === null ? null : SimplifyPrep.relink(recipe, st)));
    void job
      .then((st) => {
        if (st === null) return failed();
        // A family copy saved for everyone can't be taken back to "never simplified", so it gets no Undo then.
        if (!(family !== null && family.canChange && prev === null)) setUndo({ prev });
        data.settings.setSimplifiedBy(SimplifiedBy.withEntry(data.settings.simplifiedBy.value, recipe.id, strength, st));
        if (family === null) return data.recipes.setSimplified(id, st);
        setFamilyRecipe((r) => (r === null ? r : copyRecipe(r, { simplifiedSteps: st })));
        if (family.canChange) void family.saveSimplified(st).then(setFlash);
      })
      .catch(failed)
      .finally(() => setSimplifying(false));
  };

  const undoSimplify = (): void => {
    if (undo === null) return;
    const { prev } = undo;
    setUndo(null);
    if (prev === null) setSimplified(false);
    if (family === null) {
      data.recipes.setSimplified(id, prev);
      return;
    }
    setFamilyRecipe((r) => (r === null ? r : copyRecipe(r, { simplifiedSteps: prev })));
    if (family.canChange && prev !== null) void family.saveSimplified(prev).then(setFlash);
  };

  const src = heroSrc ?? heroSmall;
  const credit = SamplePhotos.creditFor(recipe.photo);

  const standardize = ai.standardizeIngredients?.bind(ai) ?? null;
  const runStandardize = (): void => {
    if (standardize === null || standardizing) return;
    setStandardizing(true);
    void standardize(recipe)
      .then((a) => {
        if (a.kind === 'ok') setReview({ lines: a.lines, changes: a.changes });
        else setFlash(a.kind === 'unchanged' ? StandardizeIngredients.unchangedMessage : a.message);
      })
      .catch(() => setFlash(StandardizeIngredients.failedMessage))
      .finally(() => setStandardizing(false));
  };
  const saveStandardized = (): void => {
    if (review === null) return;
    const before = recipe.ingredients;
    data.recipes.update(id, (r) => StandardizeIngredients.apply(r, review.lines));
    setReview(null);
    setStdUndo(before);
  };
  const undoStandardized = (): void => {
    if (stdUndo === null) return;
    const before = stdUndo;
    data.recipes.update(id, (r) => StandardizeIngredients.restore(r, before));
    setStdUndo(null);
  };

  // Optional ingredients' switches (2026-12-07): saved on the recipe itself, like its heart and stars; on a shared box
  // recipe only by whoever may edit it (the shared copy changes for everyone), and not while it is still loading.
  const canSwitch = !loading && (family === null || (family.canChange && family.saveIngredients !== undefined));
  const setIngredientOn = (index: number, on: boolean): void => {
    if (!canSwitch) return;
    if (family === null) {
      data.recipes.update(id, (r) => copyRecipe(r, { ingredients: OptionalIngredients.setOn(r.ingredients, index, on) }));
      return;
    }
    const next = OptionalIngredients.setOn(recipe.ingredients, index, on);
    setFamilyRecipe((r) => (r === null ? r : copyRecipe(r, { ingredients: next })));
    void family.saveIngredients?.(next).then((said) => { if (said !== null) setFlash(said); });
  };

  /** Todd (2026-12-06, "yes" to family and group recipes): your time on a shared recipe lives in your own marks
   * (users/{uid}/sharedMarks, firestore.rules sharedMarkOk); [change] works on the recipe as you see it. */
  const setSharedTime = (change: (r: Recipe) => Recipe): void => {
    if (family === null) return;
    const next = change(recipe);
    family.setMarks({ makeSecondsTotal: next.makeSecondsTotal, makeTimedCount: next.makeTimedCount });
  };

  if (cooking) {
    return (
      <CookScreen
        data={data}
        recipe={recipe}
        factor={factor}
        original={!simplified}
        startAt={resumeStep}
        box={family?.reopen ?? null}
        onDone={(made, cook, finished) => {
          setCooking(false);
          if (made) setNote('Logged. Enjoy!');
          // Todd (2026-12-06): "prompts you to edit the recipe when you click Finish"; a saved cook's time can be fixed.
          // A family or group recipe's timed cook goes into your own time there, as your own recipe's does.
          if (made && family !== null && cook !== undefined && cook.seconds !== null) setSharedTime((r) => MakeTime.add(r, cook.seconds));
          if (made || (finished === true && (family === null || family.canChange))) setAfter({ message: made ? 'Logged. Enjoy!' : null, cookId: made && cook !== undefined && (own !== null || family !== null) ? cook.id : null, seconds: cook?.seconds ?? null });
        }}
      />
    );
  }

  const remove = (): void =>
    family !== null ? family.remove() : Alert.alert('Delete this recipe?', recipe.title, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          data.recipes.delete(recipe.id);
          onBack();
        },
      },
    ]);

  const share = (): void => void Share.share({ title: recipe.title, message: shareTextOf(recipe) });
  const canHoldDay = !loading && !hiddenFeatures.has('plan');
  // TalkBack / VoiceOver: the same as a long press, named.
  const holdA11y = canHoldDay
    ? {
        accessibilityHint: 'Long press to add it to a day',
        accessibilityActions: [{ name: 'longpress', label: 'Add to a day' }],
        onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => e.nativeEvent.actionName === 'longpress' && setHoldDay(true),
      }
    : {};
  /** Todd's change (1.0.29): the average of this phone's timed cooks, or null before the first. */
  const avgMinutes = MakeTime.averageMinutes(recipe);
  /** Your own recipe, or your own time on a family box or group recipe (since 2026-12-06): editable here. */
  const timeEditable = !loading && (family !== null || own !== null);
  // While a shared recipe loads (only its tile is known: the total time), Prep and Cook hold their places with a blank
  // bar (null), so nothing below moves when they come in (bug hunt p4, 2026-12-03).
  const stats: Array<[string, number | null]> = [];
  for (const [label, m] of [['Prep', recipe.prepMinutes], ['Cook', recipe.cookMinutes], ['Total', effectiveTotalMinutes(recipe)]] as Array<[string, number | null]>) {
    if (m !== null && m > 0) stats.push([label, m]);
    else if (loading && failed === null && label !== 'Total') stats.push([label, null]);
  }

  return (
    <View style={[styles.fill, { backgroundColor: t.background }]}>
      {src === null && (
        <BackBar
          title={recipe.title}
          onBack={onBack}
        />
      )}
      <ScrollView
        // Room under the last line for the + and Cook buttons (bottom right), so the page scrolls clear of them.
        contentContainerStyle={{ paddingBottom: space.lg + 2 * FAB_SIZE + space.md + space.xl }}
        scrollEventThrottle={32}
        // Flutter's _CollapsingHeader: past the photo, a compact bar (back, title, share, favourite, Feedback) takes over.
        onScroll={(e) => {
          const past = src !== null && e.nativeEvent.contentOffset.y > e.nativeEvent.layoutMeasurement.width / 1.5 - 80;
          if (past !== collapsed) setCollapsed(past);
        }}
      >
        {src !== null && (
          // Flutter's _Hero: the photo edge to edge under the status bar, with white round buttons along its foot.
          <View>
            <Pressable onLongPress={canHoldDay ? () => setHoldDay(true) : undefined} accessible={false}>
              <PhotoImage source={src} placeholder={heroSmall} style={styles.hero} priority="high" placeholderColor={t.surfaceContainer} accessibilityIgnoresInvertColors />
            </Pressable>
            {/* The status bar's white icons over a light photo (bug hunt p4): a soft dark fade under them. */}
            <View pointerEvents="none" style={[styles.scrim, { height: topInset + space.xl }]} testID="hero-scrim" />
            <View style={styles.heroButtons}>
              <HeroButton icon="arrow_back_rounded" label="Back" onPress={onBack} color={t.onSurface} />
              <View style={{ flex: 1 }} />
              <FeedbackButton screen="Recipe" color={t.onSurface} pill="#FFFFFF" />
            </View>
          </View>
        )}
        <View style={styles.body}>
          {cookingHere !== null && cookingHere.recipeId === recipe.id && <TimerChip onPress={() => setCooking(true)} />}
          {AdaptLogic.hasBanner(recipe.notes) && (
            <View style={{ borderRadius: radius.md, padding: space.md, backgroundColor: t.tertiaryContainer }}>
              <Text style={{ color: t.onSurface }}>
                <Text style={{ fontWeight: '700' }}>{AdaptLogic.bannerBold} </Text>
                {AdaptLogic.bannerRest}
              </Text>
            </View>
          )}
          <Pressable onLongPress={canHoldDay ? () => setHoldDay(true) : undefined} {...holdA11y} accessibilityRole="header">
            <Text style={[styles.h1, { color: t.onSurface }]}>{recipe.title}</Text>
          </Pressable>
          {recipe.sourceName !== null && recipe.sourceName.trim() !== '' && <SourceLine name={recipe.sourceName} link={sourceLinkOf(recipe)} />}
          {credit !== null && <Text style={[styles.credit, { color: t.onSurfaceVariant }]}>{SamplePhotos.creditLine(credit)}</Text>}
          {recipe.description !== '' && <About text={recipe.description} />}
          {/* Bug hunt p4 (2026-12-03): the source line and the description came in 0.5-1 s after the page opened and
              pushed Ingredients down; their room is kept while the recipe loads. */}
          {loading && failed === null && <LoadingLines />}

          {family !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>{family.byline}</Text>}
          {/* Todd (2026-11-30): "Taste" and "Ease of Cooking", the faces in the same columns as the stars. */}
          <View style={styles.ratingRow}>
            <Text style={[styles.ratingLabel, { color: t.onSurfaceVariant }]}>Taste</Text>
            <StarRating rating={recipe.rating} size={RATING_SIZE} onRate={(n) => (family !== null ? family.setMarks({ rating: n }) : data.recipes.setRating(recipe.id, n))} />
          </View>
          {family !== null && family.ratingNote !== null && <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>{family.ratingNote}</Text>}
          {EASE_FACES_ON && <View style={styles.ratingRow}>
            <Text style={[styles.ratingLabel, { color: t.onSurfaceVariant }]}>Ease of Cooking</Text>
            <EaseRow ease={recipe.easeRating} size={RATING_SIZE} onPick={(e) => (family !== null ? family.setMarks({ easeRating: e }) : data.recipes.setEase(recipe.id, e))} />
          </View>}
          {stats.length > 0 && (
            <View style={styles.statRow}>
              {stats.map(([label, m], i) => (
                <View key={label} style={[styles.stat, i === 0 ? { paddingLeft: 0 } : { borderLeftWidth: 1, borderLeftColor: t.outlineVariant }]}>
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{label}</Text>
                  {m === null ? (
                    <View style={[styles.skeleton, { width: 56, height: 19, marginVertical: 3, backgroundColor: t.surfaceContainer }]} />
                  ) : (
                    <Text style={{ color: t.onSurface, fontSize: 19, fontWeight: '700' }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{minutesText(m)}</Text>
                  )}
                </View>
              ))}
            </View>
          )}
          {avgMinutes !== null && (
            // Todd (2026-11-30): "Your Avg 30 min" under the recipe's own times, and nothing before the first timed cook.
            // Todd (2026-12-06): "edit the part where it tells how long": on your own recipes a tap sets it by hand.
            <Pressable
              disabled={!timeEditable}
              onPress={() => setEditAvg(true)}
              accessibilityRole={timeEditable ? 'button' : undefined}
              accessibilityHint={timeEditable ? 'Change your time' : undefined}
              style={[styles.metaRow, { paddingVertical: space.xs }]}
              accessibilityLabel={`Your average time to make it: ${MakeTime.format(avgMinutes)}`}
            >
              <Icon name="timer_rounded" size={22} color={t.onSurfaceVariant} />
              <Text style={{ color: t.onSurfaceVariant, fontSize: 15, marginLeft: space.sm }}>Your Avg </Text>
              <Text style={{ color: t.onSurface, fontSize: 17, fontWeight: '700' }}>{MakeTime.format(avgMinutes)}</Text>
              {timeEditable && <Icon name="chevron_right_rounded" size={20} color={t.onSurfaceVariant} />}
            </Pressable>
          )}
          {avgMinutes === null && timeEditable && !madeItHidden && (
            // Todd (2026-12-06): "I already know how long it takes me": set it before any timed cook.
            <Pressable onPress={() => setEditAvg(true)} accessibilityRole="button" style={[styles.metaRow, { paddingVertical: space.xs }]} hitSlop={6}>
              <Icon name="timer_rounded" size={22} color={t.onSurfaceVariant} />
              <Text style={{ color: t.primary, fontSize: 15, fontWeight: '600', marginLeft: space.sm }}>Set your time</Text>
            </Pressable>
          )}
          {recipe.yieldText !== null && recipe.yieldText.trim() !== '' && <Text style={{ color: t.onSurfaceVariant }}>Makes {recipe.yieldText}</Text>}

          {/* Bug hunt 2026-12-02: on the right of the heading the stepper often sat under the + and Cook buttons (bottom
              right), so More servings, Standardize and the Simplify switch needed a scroll first. They are on the left
              now, and the whole Simplify card is its switch. */}
          {nameOnly ? (
            <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>Just the name for now. Use Edit to add ingredients or steps.</Text>
          ) : (
            <View style={styles.sectionHead}>
              <Text style={[styles.h2, { color: t.onSurface }]}>INGREDIENTS</Text>
            </View>
          )}
          {base !== null && shownServings !== null && (
              <View style={styles.stepper}>
                <Pressable onPress={() => setServings(Math.max(1, shownServings - 1))} accessibilityRole="button" accessibilityLabel="Fewer servings" style={[styles.round, { borderColor: t.onSurface }]}>
                  <Icon name="remove_rounded" size={24} color={t.onSurface} />
                </Pressable>
                <Text style={{ color: t.onSurface, fontSize: 18, fontWeight: '700' }}>Serves {shownServings}</Text>
                <Pressable onPress={() => setServings(shownServings + 1)} accessibilityRole="button" accessibilityLabel="More servings" style={[styles.round, { borderColor: t.onSurface }]}>
                  <Icon name="add_rounded" size={24} color={t.onSurface} />
                </Pressable>
              </View>
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: space.lg }}>
            {base !== null && shownServings !== null && shownServings !== base && (
              <Pressable onPress={() => setServings(null)} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  Scaled from {base} · <Text style={{ color: t.primary, fontWeight: '700' }}>Reset</Text>
                </Text>
              </Pressable>
            )}
            {simplifyOn && family === null && standardize !== null && recipe.ingredients.length > 0 && (
              standardizing ? <ActivityIndicator color={t.primary} /> : (
                <Pressable
                  onPress={stdUndo !== null ? undoStandardized : runStandardize}
                  accessibilityRole="button"
                  accessibilityHint={stdUndo !== null ? 'Puts the ingredient list back as it was' : 'Uses 1 AI help; you see the new list before it is saved'}
                  style={{ minHeight: 44, justifyContent: 'center' }}
                >
                  <Text style={{ color: t.primary, fontWeight: '700', fontSize: 13 }}>{stdUndo !== null ? 'Undo even amounts' : 'Even out the amounts · 1 use'}</Text>
                </Pressable>
              )
            )}
          </View>
          {loading && failed === null && <ActivityIndicator color={t.primary} accessibilityLabel="Loading the recipe" style={{ alignSelf: 'flex-start', marginVertical: space.md }} testID="recipe-loading" />}
          {failed !== null && (
            <View style={[styles.failed, { backgroundColor: t.surfaceContainerLow }]} accessibilityLiveRegion="polite" testID="recipe-load-failed">
              <Text style={{ color: t.onSurface, fontWeight: '700', fontSize: 16 }}>{failed.title}</Text>
              <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>{failed.body}</Text>
              <Pressable onPress={failed.retry} accessibilityRole="button" style={({ pressed }) => [styles.retry, { borderColor: t.primary, opacity: pressed ? 0.8 : 1 }]}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>Try again</Text>
              </Pressable>
            </View>
          )}
          {(() => {
            // Todd (2026-12-07): optional ingredients show under their own heading, each with an on/off switch; the
            // stored list keeps its order (steps point at ingredients by index).
            const { main, optional } = OptionalIngredients.split(recipe.ingredients);
            const row = ({ ingredient: ing, index: i }: IngredientRow): React.ReactNode => {
              const on = ticked.has(i);
              const used = OptionalIngredients.isOn(ing);
              const toggle = (): void => {
                const next = new Set(ticked);
                if (on) next.delete(i);
                else next.add(i);
                setTicked(next);
              };
              return (
                <View key={i} style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Pressable onPress={toggle} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={[styles.ingredient, { flex: 1 }]}>
                    <Checkbox checked={on} />
                    <Text style={[styles.line, { color: on || !used ? t.onSurfaceVariant : t.onSurface, flex: 1, textDecorationLine: on ? 'line-through' : 'none' }]}>
                      {displayFull(IngredientFormatter.display(ing, factor, units))}
                    </Text>
                  </Pressable>
                  {ing.optional === true && (
                    <Switch
                      value={used}
                      onValueChange={(v) => setIngredientOn(i, v)}
                      disabled={!canSwitch}
                      accessibilityLabel={`Use ${ing.name}`}
                      testID={`optional-switch-${i}`}
                    />
                  )}
                </View>
              );
            };
            return (
              <>
                {main.map(row)}
                {optional.length > 0 && (
                  <>
                    <Text style={{ color: t.primary, fontWeight: '700', marginTop: space.md }}>{OptionalIngredients.heading}</Text>
                    <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                      {canSwitch ? "Switch off what you'll skip. It stays off the grocery list." : 'Only the person who added this recipe can switch these.'}
                    </Text>
                    {optional.map(row)}
                  </>
                )}
              </>
            );
          })()}

          {!loading && !nameOnly && <View style={styles.sectionHead}>
            <Text style={[styles.h2, { color: t.onSurface }]}>STEPS</Text>
            {!simplifyOn && recipe.simplifiedSteps !== null && (
              <Pressable onPress={() => setSimplified(!simplified)} accessibilityRole="switch" accessibilityState={{ checked: simplified }}>
                <Text style={{ color: t.primary }}>{simplified ? 'Show original' : 'Show simplified'}</Text>
              </Pressable>
            )}
          </View>}
          {simplifyOn && (
            <Pressable
              onPress={() => setSimplify(!simplified)}
              onLongPress={() => { if (!simplifying) setMenu(true); }}
              accessibilityHint="Long press to pick how hard to simplify"
              style={[styles.simplify, { backgroundColor: simplified ? t.primaryContainer : t.surfaceContainer }]}
            >
              {/* The switch leads, so the + and Cook buttons at the bottom right never sit on it. */}
              {simplifying ? <ActivityIndicator color={t.primary} /> : <Switch value={simplified} onValueChange={setSimplify} accessibilityLabel="Make it simpler" />}
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: t.onSurface, fontWeight: '600' }}>Make it simpler</Text>
                <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                  {simplifying
                    ? FunctionsAiGateway.workingMessage
                    : simplified && recipe.simplifiedSteps !== null
                      ? `${madeBy !== null ? `${strengthShort(madeBy)} · ` : ''}${simplifiedStepsLine(recipe.simplifiedSteps.length, recipe.steps.length)}`
                      : 'Fewest steps, same result'}
                </Text>
                {simplified && !simplifying && recipe.simplifiedSteps !== null && recipe.simplifiedSteps.length > 0 && (
                  <Text onPress={() => setCompare(true)} accessibilityRole="link" style={{ color: t.primary, fontWeight: '700', fontSize: 13 }}>Compare with original</Text>
                )}
                {remembered !== null && !simplifying && (
                  <Text style={{ color: t.onSurfaceVariant, fontSize: 13 }}>
                    Always {strengthLabel(remembered)} ·{' '}
                    <Text onPress={() => setMenu(true)} accessibilityRole="link" style={{ color: t.primary, fontWeight: '700' }}>Change</Text>
                  </Text>
                )}
              </View>
            </Pressable>
          )}
          {simplifyOn && undo !== null && simplified && !simplifying && (
            <View style={[styles.undoBar, { backgroundColor: t.surfaceContainer }]}>
              <Text style={{ color: t.onSurface, flex: 1 }}>
                {undo.prev === null ? 'Keep the simplified steps?' : 'Keep the new steps, or go back to the last ones?'}
              </Text>
              <Pressable onPress={() => setUndo(null)} accessibilityRole="button" style={styles.undoButton}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>Keep</Text>
              </Pressable>
              <Pressable onPress={undoSimplify} accessibilityRole="button" style={styles.undoButton}>
                <Text style={{ color: t.primary, fontWeight: '700' }}>Undo</Text>
              </Pressable>
            </View>
          )}
          {simplifyOn && <GetActionsButton />}
          <SimplifyMenu visible={menu} remembered={remembered} onPick={pickStrength} onShowSaved={showSaved} onClose={() => setMenu(false)} />
          {recipe.simplifiedSteps !== null && (
            <SimplifyCompare
              visible={compare}
              original={recipe.steps}
              simplified={recipe.simplifiedSteps}
              title={`${madeBy !== null ? `${strengthLabel(madeBy)} · ` : ''}${recipe.simplifiedSteps.length} ${recipe.simplifiedSteps.length === 1 ? 'step' : 'steps'}, from ${recipe.steps.length}`}
              onClose={() => setCompare(false)}
            />
          )}
          {simplifyOn && simplified && recipe.simplifiedSteps !== null && safety !== null && (
            <ReportAnswerButton safety={safety} signedIn={data.auth.signedInUser.value !== null} kind="simplify" answer={() => (recipe.simplifiedSteps ?? []).map((s) => s.text).join('\n')} />
          )}
          {/* Todd (2026-11-30): "Go further" (one more use per pass) is gone: pick Aggressive or Ruthless in the menu, one use. */}
          {/* Todd 2026-12-01: a step's section heading ("For the sauce") shows above the first step of that section. */}
          {steps.map((s, i) => (
            <View key={i}>
              {s.section !== null && s.section.trim() !== '' && s.section !== (steps[i - 1]?.section ?? null) && (
                <Text style={{ color: t.primary, fontWeight: '700', marginTop: space.md }}>{s.section}</Text>
              )}
              <View style={styles.step}>
                <Text style={[styles.stepNumber, { color: t.primary }]}>{i + 1}</Text>
                <Text style={[styles.line, { color: t.onSurface, flex: 1 }]}>{s.text}</Text>
              </View>
            </View>
          ))}

          {recipe.notes !== '' && noteDraft === null && (
            <>
              <Text style={[styles.h2, { color: t.onSurface }]}>Notes</Text>
              <Text style={[styles.line, { color: t.onSurface }]}>{recipe.notes}</Text>
            </>
          )}
          {/* A shared recipe's notes are your own (Edit changes the shared copy, so they're written here). */}
          {family !== null && noteDraft !== null && (
            <>
              <Text style={[styles.h2, { color: t.onSurface }]}>Notes</Text>
              <TextInput
                value={noteDraft}
                onChangeText={setNoteDraft}
                multiline
                autoFocus
                accessibilityLabel="Your notes"
                placeholder="Only you see these"
                placeholderTextColor={t.onSurfaceVariant}
                style={[styles.line, { color: t.onSurface, borderColor: t.outline, borderWidth: 1, borderRadius: radius.md, padding: space.sm, minHeight: 80 }]}
              />
              <Button
                label="Save note"
                onPress={() => {
                  family.setMarks({ notes: noteDraft.trim() });
                  setNoteDraft(null);
                }}
              />
            </>
          )}
          {family !== null && noteDraft === null && (
            <Pressable onPress={() => setNoteDraft(recipe.notes)} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'flex-start', paddingVertical: space.xs }}>
              <Text style={{ color: t.primary, fontWeight: '600' }}>{recipe.notes === '' ? 'Add a note' : 'Change note'}</Text>
            </Pressable>
          )}

          {family !== null && family.others !== undefined && family.others !== null && family.others.length > 0 && (
            <>
              <Text style={[styles.h2, { color: t.onSurface }]}>Everyone else</Text>
              {family.others.map((p) => (
                <View key={p.uid} style={[styles.ratingRow, { gap: space.sm, paddingVertical: 2 }]}>
                  <Text style={{ color: t.onSurface, fontSize: 15, flexShrink: 1, minWidth: 80 }} numberOfLines={1}>{p.name}</Text>
                  {p.rating !== null && <StarRating rating={p.rating} size={18} />}
                  {EASE_FACES_ON && p.easeRating !== null && <EaseFace ease={p.easeRating} />}
                  {p.favorite && <Icon name="favorite_rounded" size={20} color={t.primary} label="A favorite" />}
                </View>
              ))}
            </>
          )}
          {!loading && <View style={styles.actions}>
            {/* Add to a day and Sounds good moved into the + button by Start cooking; Add to grocery list is gone, the list fills from the meal plan (Todd 2026-11-30). */}
            {!madeItHidden && (
              <Button
                label="I made this"
                kind="outlined"
                onPress={() => {
                  const made = logCook(data, recipe);
                  setNote(made.message);
                  // Todd (2026-12-06): "prompts you to edit the recipe when you click ... I made it"; add how long it took.
                  setAfter({ message: made.message, cookId: timeEditable ? made.id : null, seconds: 0 });
                }}
              />
            )}
            {extra?.(recipe)}
            {(family === null || family.canChange) && <Button label="Edit recipe" kind="outlined" onPress={family !== null ? family.edit : onEdit} />}
            {note !== null && <Text style={{ color: t.onSurfaceVariant }}>{note}</Text>}
            {(family === null || family.canRemove) && (
              <Pressable onPress={remove} accessibilityRole="button" style={{ paddingVertical: space.md }}>
                <Text style={{ color: t.error }}>{family !== null ? family.removeLabel : 'Delete recipe'}</Text>
              </Pressable>
            )}
          </View>}
          {/* Cooking lab (Todd, 2026-12-01): your own recipes' attempts, each with its notes. */}
          {family === null && !hiddenLab && <CookingLabSection data={data} recipe={recipe} />}
        </View>
      </ScrollView>
      {src !== null && collapsed && (
        <View style={styles.compact}>
          <BackBar
            title={recipe.title}
            onBack={onBack}
          />
        </View>
      )}
      {family?.overlay}
      <RecipeFlash message={flash} setMessage={setFlash} />
      {after !== null && (
        <AfterCookSheet
          after={after}
          canEdit={family === null || family.canChange}
          onEdit={family !== null ? family.edit : onEdit}
          onClose={(minutes) => {
            if (minutes !== undefined && after.cookId !== null) {
              const to = minutes === null ? null : minutes * 60;
              if (family !== null) setSharedTime((r) => MakeTime.change(r, after.seconds, to));
              else data.recipes.setCookTime(after.cookId, to);
            }
            setAfter(null);
          }}
        />
      )}
      {editAvg && (
        <AverageSheet
          minutes={avgMinutes}
          onCancel={() => setEditAvg(false)}
          onSave={(m) => {
            if (family !== null) setSharedTime((r) => MakeTime.setAverage(r, m));
            else data.recipes.setMakeAverage(recipe.id, m);
            setEditAvg(false);
          }}
        />
      )}
      <AddToDaySheet visible={holdDay} onClose={() => setHoldDay(false)}>
        <AddToDay
          data={data}
          recipe={recipe}
          factor={factor}
          plan={family?.plan}
          onDone={(m) => {
            setHoldDay(false);
            if (m !== null) setFlash(m);
          }}
        />
      </AddToDaySheet>
      <StandardizeReview lines={review?.lines ?? null} changes={review?.changes ?? []} onSave={saveStandardized} onCancel={() => setReview(null)} />
      {/* Todd (2026-11-30): bottom right, the + (Add to a day, Sounds good, favorite, Share, Adapt)
          stacked above Start cooking, which is just its ladle; both a little larger than the old 64. */}
      {!loading && <View style={styles.fabs} pointerEvents="box-none">
        <RecipeActions
          data={data}
          recipe={recipe}
          factor={factor}
          soundsGood={soundsGood}
          share={share}
          onMessage={setFlash}
          adapt={advanced && !adaptOff && family === null ? onAdapt : null}
          copyTo={family === null ? copyTo : (family.copyTo ?? null)}
          shared={family === null ? null : { plan: family.plan, menu: family.menu, toggleFavorite: () => family.setMarks({ favorite: !family.marks.favorite }) }}
          onSignIn={onSignIn}
        />
        {steps.length > 0 && (
          <CookInvite invite={inviting ? invite : null} size={FAB_SIZE}>
            <Pressable
              onPress={() => {
                setInviting(false);
                setCooking(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Start cooking"
              accessibilityHint={inviting && invite !== null ? Mealtime.inviteHint(invite.slot) : undefined}
              style={({ pressed }) => [styles.cookFab, { backgroundColor: t.primary, opacity: pressed ? 0.9 : 1 }]}
              testID="cook-fab"
            >
              <Icon name="soup_kitchen_rounded" size={fabIcon(40)} color={t.onPrimary} />
            </Pressable>
          </CookInvite>
        )}
      </View>}
    </View>
  );
}

function HeroButton({ icon, label, onPress, color }: { icon: IconName; label: string; onPress: () => void; color: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.heroButton, { opacity: pressed ? 0.85 : 1 }]}>
      <Icon name={icon} size={28} color={color} />
    </Pressable>
  );
}

/** Todd 2026-12-01 ("it pulled a ton of stuff into the top of the recipe"): a long intro shows three lines until
 * tapped, so the ratings and ingredients stay near the top. Edit the recipe to change or clear it. */
/** Where the source line and the description go, held open while a shared recipe loads (grey bars, read as loading). */
function LoadingLines() {
  const t = useTheme();
  const bar = (width: `${number}%`, height: number) => <View style={[styles.skeleton, { width, height, backgroundColor: t.surfaceContainer }]} />;
  return (
    <View style={{ gap: space.sm, paddingVertical: 2 }} accessible accessibilityLabel="Loading the recipe" testID="recipe-loading-lines">
      {bar('45%', 15)}
      <View style={{ gap: 7, marginTop: space.xs }}>
        {bar('100%', 15)}
        {bar('92%', 15)}
        {bar('70%', 15)}
      </View>
    </View>
  );
}

function About({ text }: { text: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const long = text.length > 160;
  return (
    <Pressable disabled={!long} onPress={() => setOpen(!open)} accessibilityRole={long ? 'button' : undefined} accessibilityHint={long ? (open ? 'Shows less' : 'Shows all of it') : undefined}>
      <Text numberOfLines={long && !open ? 3 : undefined} style={{ color: t.onSurfaceVariant, fontSize: 16 }}>{text}</Text>
      {long && <Text style={{ color: t.primary, fontSize: 14, fontWeight: '600', marginTop: 2 }}>{open ? 'Less' : 'More'}</Text>}
    </Pressable>
  );
}

/** Todd (2026-11-30): "From <site>" opens the original recipe when there is a website behind it; otherwise plain text. */
function SourceLine({ name, link }: { name: string; link: string | null }) {
  const t = useTheme();
  if (link === null) return <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>From {name}</Text>;
  const open = () => void Linking.openURL(link).catch(() => Alert.alert('Could not open the page', link));
  return (
    <Pressable onPress={open} accessibilityRole="link" accessibilityHint="Opens the original recipe" hitSlop={8} style={{ alignSelf: 'flex-start' }}>
      <Text style={{ color: t.onSurfaceVariant, fontSize: 15 }}>
        From <Text style={{ color: t.primary, fontWeight: '600', textDecorationLine: 'underline' }}>{name}</Text>
      </Text>
    </Pressable>
  );
}

/** The page the recipe came from (import markers stripped), else the site when the name is just a domain, else null. */
function sourceLinkOf(r: Recipe): string | null {
  const link = RecipeKeeperMapper.linkOf(r.sourceUrl);
  if (link !== null && /^https?:\/\/\S+$/i.test(link)) return link;
  const name = (r.sourceName ?? '').trim();
  if (!/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(name)) return null;
  return /^https?:\/\//i.test(name) ? name : `https://${name}`;
}

/** Stars and faces share one icon size, so each is the same width and they line up in columns. */
const RATING_SIZE = 30;

const minutesText = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 > 0 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** Flutter shareTextOf (or the title and the link, when the recipe came from one). */
function shareTextOf(r: Recipe): string {
  const url = r.sourceUrl !== null && /^https?:\/\//i.test(r.sourceUrl.trim()) ? r.sourceUrl.trim() : null;
  if (url !== null) return `${r.title}\n${url}`;
  const out: string[] = [r.title];
  if (r.description.trim() !== '') out.push('', r.description);
  if (r.ingredients.length > 0) {
    const { main, optional } = OptionalIngredients.textLines(r.ingredients, (i) => i.raw);
    out.push('', 'Ingredients', ...main.map((l) => `- ${l}`));
    if (optional.length > 0) out.push('', OptionalIngredients.heading, ...optional.map((l) => `- ${l}`));
  }
  if (r.steps.length > 0) out.push('', 'Steps', ...r.steps.map((s, i) => `${i + 1}. ${s.text}`));
  return out.join('\n');
}

function logCook(data: DataContainer, r: Recipe): { id: string; message: string } {
  const id = data.recipes.logCook({ id: '', recipeId: r.id, cookedAt: data.clock(), rating: null, note: null, photo: null });
  const uses = data.pantryPlaces.current().drawDown(r); // the pantry the Pantry tab shows (family pantry, 2026-12-01)
  return { id, message: uses.length === 0 ? 'Logged. Enjoy!' : `Logged, and ${uses.length} pantry ${uses.length === 1 ? 'item was' : 'items were'} drawn down.` };
}

const styles = StyleSheet.create({
  simplify: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.md, padding: space.md },
  undoBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.md, paddingHorizontal: space.md, marginTop: space.sm },
  undoButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  fill: { flex: 1 },
  // height: undefined, or a bundled sample photo keeps its own pixel height and fills the screen.
  hero: { width: '100%', height: undefined, aspectRatio: 3 / 2 },
  heroButtons: { position: 'absolute', left: space.lg, right: space.sm, bottom: space.md, flexDirection: 'row', alignItems: 'center', gap: space.md },
  heroButton: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', elevation: 2 },
  credit: { fontSize: 14 },
  body: { padding: space.lg, gap: space.sm },
  h1: { ...display.recipeTitle, fontSize: display.recipeTitle.fontSize * 1.25, lineHeight: display.recipeTitle.fontSize * 1.32 },
  h2: { ...display.section, marginTop: space.lg },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  ratingRow: { flexDirection: 'row', alignItems: 'center' },
  /** One width for both labels, so the five faces sit under the five stars. */
  // flexShrink (here and on stat): on a phone narrower than 360 dp the label gives way, so the fifth star and the
  // happiest face stay on screen (they were cut off at 320 dp). Both labels shrink alike, so the columns still line up.
  ratingLabel: { width: 128, fontSize: 15, flexShrink: 1 },
  statRow: { flexDirection: 'row', marginTop: space.md },
  skeleton: { borderRadius: 4 },
  failed: { borderRadius: radius.md, padding: space.md, gap: space.xs, marginVertical: space.sm },
  retry: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm, marginTop: space.xs, minHeight: 44, justifyContent: 'center' },
  // A fade from the status bar down; backgroundImage is React Native's own (0.88), nothing native is added.
  scrim: { position: 'absolute', left: 0, right: 0, top: 0, backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.45), rgba(0,0,0,0))' },
  stat: { paddingHorizontal: space.xl, paddingVertical: 2, gap: 2, flexShrink: 1 },
  // flexWrap: where the servings stepper doesn't fit beside the heading, it moves under it instead of covering it.
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg, flexWrap: 'wrap', rowGap: space.sm },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.sm, alignSelf: 'flex-start' },
  round: { width: 48, height: 48, borderRadius: 24, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  ingredient: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  compact: { position: 'absolute', top: 0, left: 0, right: 0 },
  fabs: { position: 'absolute', right: space.lg, bottom: space.lg, alignItems: 'center', gap: space.md },
  cookFab: { width: FAB_SIZE, height: FAB_SIZE, borderRadius: 20, alignItems: 'center', justifyContent: 'center', elevation: 6 },
  line: { fontSize: 16, lineHeight: 24 },
  step: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  stepNumber: { fontSize: 18, fontWeight: '700', width: 24 },
  actions: { marginTop: space.xl, gap: space.md },
});
