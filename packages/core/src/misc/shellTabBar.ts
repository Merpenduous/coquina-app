// The phone app's bottom tab bar (apps/mobile/App.tsx). Todd (2026-12-02), after the bar was hidden under every screen
// opened over the tabs: "I want it to stay there, but work." So the bar stays on the tabs and on every ordinary screen
// opened over them (a recipe page, your own or a family or group box's, Tidy up, a group, Settings...), and a tab
// pressed there closes the screen(s) over the tabs and shows that tab. It steps aside only where it would get in the
// way: the immersive, full-screen modes below, and while the keyboard is up on a screen over the tabs (an edit form
// keeps its room). Sheets and full-screen Modals (the barcode scanner, step-through shopping, the Kroger cart, the
// packs) are windows of their own and cover it anyway.

/** The full-screen modes the tab bar hides for. */
export type ImmersiveMode =
  /** Cook mode, from any recipe page (yours, a family or group box's). */
  | 'cook'
  /** Cooking along in a Cook together session (its own Cook mode). */
  | 'cookTogether'
  /** The in-app browser on Search for recipes (its own bottom bar). */
  | 'browser'
  /** Snap a recipe: taking and cropping the photos. */
  | 'snap';

export const IMMERSIVE_MODES: readonly ImmersiveMode[] = ['cook', 'cookTogether', 'browser', 'snap'];

/** What a tab press does. */
export type TabPress<T> =
  /** Nothing to do: already on that tab with nothing over it (or the bar isn't on show). */
  | { readonly kind: 'none' }
  /** Show [tab]; first close every screen over the tabs when [closeOverlays] (after any "discard?" guard). */
  | { readonly kind: 'go'; readonly tab: T; readonly closeOverlays: boolean };

export const ShellTabBar = {
  /**
   * Whether the tab bar is on show: on the tabs, and on any screen opened over them, unless an immersive mode is on or
   * the keyboard is up on a screen over the tabs.
   */
  shown(o: { overlay: boolean; immersive: readonly ImmersiveMode[]; keyboard: boolean }): boolean {
    if (o.immersive.length > 0) return false;
    if (o.overlay && o.keyboard) return false;
    return true;
  },

  /**
   * A tab pressed. Over a screen, any tab (the highlighted one too) closes the screen(s) and shows that tab, at its
   * own top page; on the tabs, another tab is shown and the one on show does nothing.
   */
  press<T>(o: { current: T; pressed: T; overlay: boolean; immersive: readonly ImmersiveMode[] }): TabPress<T> {
    if (o.immersive.length > 0) return { kind: 'none' };
    if (!o.overlay && o.pressed === o.current) return { kind: 'none' };
    return { kind: 'go', tab: o.pressed, closeOverlays: o.overlay };
  },
};
