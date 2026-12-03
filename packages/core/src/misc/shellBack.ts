// Android's Back button in the phone app's shell (apps/mobile/App.tsx). The bug hunt of 2026-12-02 found Back skipping
// levels and losing work: Cook mode went straight to the Recipes list, Write my own lost its text without the "Discard
// this recipe?" the on-screen arrow asks, a Settings page closed all of Settings, the in-app browser closed the whole
// add flow, and Back in the first-run steps left the app. The rule: Back goes up exactly one level.
//
// 1. The screen on show answers first. Every on-screen back arrow (the BackBar) and every screen with steps of its own
//    (Cook mode, the browser's history, the first-run steps, a "Discard?" form) tells the shell what its own Back does
//    (apps/mobile/src/ui/shellBar.ts useBackStep); the newest one on show takes it, so Back does what the arrow does.
// 2. Otherwise the top screen over the tabs closes, one at a time, in the order they cover each other.
// 3. Otherwise, on a tab other than the first, the first tab (Recipes) shows.
// 4. Otherwise Android has it: the app goes to the background.

/** The screens the shell opens over the tabs, top first: the order App.tsx draws them in (one covers the next). */
export const SHELL_LAYERS = [
  /** The first-run Welcome steps (Back on the very first step leaves the app; the picks so far are kept). */
  'firstRun',
  /** The herb & spice starter, full screen from Pantry. */
  'starter',
  /** Add / Edit a recipe. */
  'editor',
  /** Tidy up: a tool goes back to Tidy up's home, the home closes. */
  'tidyTool',
  'tidyHome',
  /** Cook together (host's view or cooking along). */
  'cookTogether',
  /** Adapt to my preferences. */
  'adapt',
  'mealTrains',
  /** A group's recipe (back to the group, or to the tab when it was opened from Recipes). */
  'groupRecipe',
  'friendGroup',
  'group',
  /** Account and settings. */
  'account',
  /** A family or Friend Group box recipe. */
  'familyBoxRecipe',
  /** One of your own recipes (or a family plan snapshot). */
  'recipe',
  /** Rate (under the recipe pages it opens). */
  'rate',
  /** My collection (under the recipe page it opens). */
  'collection',
] as const;

export type ShellLayer = (typeof SHELL_LAYERS)[number];

export type ShellBackStep<T> =
  /** The screen on show took it (its own back arrow or step). */
  | { readonly kind: 'handled' }
  /** Close (or step down) this layer. */
  | { readonly kind: 'close'; readonly layer: ShellLayer }
  /** Show the first tab. */
  | { readonly kind: 'tab'; readonly tab: T }
  /** Let Android have it: the app goes to the background. */
  | { readonly kind: 'exit' };

export const ShellBack = {
  /**
   * What one press of Back does. [inner]: the screen on show took it (asked first, always). [open]: the layers open now,
   * in any order. [tab] is the tab underneath, [home] the first tab.
   */
  step<T>(o: { inner: boolean; open: readonly ShellLayer[]; tab: T; home: T }): ShellBackStep<T> {
    if (o.inner) return { kind: 'handled' };
    const top = SHELL_LAYERS.find((l) => o.open.includes(l));
    if (top === 'firstRun') return { kind: 'exit' };
    if (top !== undefined) return { kind: 'close', layer: top };
    if (o.tab !== o.home) return { kind: 'tab', tab: o.home };
    return { kind: 'exit' };
  },
};
