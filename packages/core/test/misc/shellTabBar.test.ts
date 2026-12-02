// The phone app's tab bar (apps/mobile/App.tsx; the rule is src/misc/shellTabBar.ts). Todd (2026-12-02): on the family
// box recipe page the bar showed but "I can touch all of them and it doesn't move" (a tap changed only the tab hidden
// beneath the page); #201 then hid the bar under every screen over the tabs, and Todd: "I want it to stay there, but
// work." So the bar shows with screens over the tabs (except the immersive modes), and a tab pressed there closes them.
// The app has no UI test runner; the rule is tested here, and the shell's source is held to using it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { IMMERSIVE_MODES, ShellTabBar } from '../../src/misc/shellTabBar';

const mobile = join(__dirname, '../../../../apps/mobile');
const app = readFileSync(join(mobile, 'App.tsx'), 'utf8');
const read = (f: string): string => readFileSync(join(mobile, f), 'utf8');

test('the bar shows on the tabs and on a screen over them', () => {
  expect(ShellTabBar.shown({ overlay: false, immersive: [], keyboard: false })).toBe(true);
  expect(ShellTabBar.shown({ overlay: true, immersive: [], keyboard: false })).toBe(true);
  // Typing on the tabs (search, the List's add box) keeps it, as before.
  expect(ShellTabBar.shown({ overlay: false, immersive: [], keyboard: true })).toBe(true);
});

test('it steps aside in every immersive mode, and for the keyboard on a screen over the tabs', () => {
  expect(IMMERSIVE_MODES).toEqual(['cook', 'cookTogether', 'browser', 'snap']);
  for (const mode of IMMERSIVE_MODES) {
    expect(ShellTabBar.shown({ overlay: true, immersive: [mode], keyboard: false }), mode).toBe(false);
  }
  expect(ShellTabBar.shown({ overlay: true, immersive: [], keyboard: true })).toBe(false);
});

test('a tab pressed over a screen closes the screens and shows that tab, the highlighted one too', () => {
  expect(ShellTabBar.press({ current: 'Plan', pressed: 'List', overlay: true, immersive: [] })).toEqual({ kind: 'go', tab: 'List', closeOverlays: true });
  expect(ShellTabBar.press({ current: 'Plan', pressed: 'Plan', overlay: true, immersive: [] })).toEqual({ kind: 'go', tab: 'Plan', closeOverlays: true });
});

test('on the tabs, another tab switches and the one on show does nothing', () => {
  expect(ShellTabBar.press({ current: 'Recipes', pressed: 'Pantry', overlay: false, immersive: [] })).toEqual({ kind: 'go', tab: 'Pantry', closeOverlays: false });
  expect(ShellTabBar.press({ current: 'Recipes', pressed: 'Recipes', overlay: false, immersive: [] })).toEqual({ kind: 'none' });
  expect(ShellTabBar.press({ current: 'Recipes', pressed: 'Plan', overlay: true, immersive: ['cook'] })).toEqual({ kind: 'none' });
});

test('the shell uses the rule: no more overlay === null', () => {
  const decl = [...app.matchAll(/const tabsShown = ([^;]+);/g)];
  expect(decl).toHaveLength(1);
  expect(decl[0]![1]!).toContain('ShellTabBar.shown({ overlay: overlay !== null');
  expect(decl[0]![1]!).not.toMatch(/^\s*overlay === null\s*$/);
  // Worked out from the screen over the tabs, so it comes after it.
  expect(app.indexOf('const overlay: ReactNode =')).toBeGreaterThan(-1);
  expect(app.indexOf('const overlay: ReactNode =')).toBeLessThan(decl[0]!.index!);
  // Drawn while tabsShown; a press goes through pressTab (not straight to setTab, which changed only the hidden tab).
  const bar = app.indexOf('accessibilityRole="tablist"');
  expect(app.slice(Math.max(0, bar - 400), bar)).toMatch(/\{tabsShown && shownTabs\.length > 1 && \(\s*<View/);
  expect(app.slice(bar)).toContain('onPress={() => pressTab(name)}');
  expect(app).toContain('ShellTabBar.press(');
  expect(app).toMatch(/askToLeave\(\(\) => \{\s*closeOverlays\(\);\s*setTab\(press\.tab\);/);
});

test('a tab pressed closes every screen opened over the tabs, the family box recipe page among them', () => {
  const overlay = app.slice(app.indexOf('const overlay: ReactNode ='), app.indexOf('const tabScreen = '));
  const close = app.slice(app.indexOf('const closeOverlays = useCallback('), app.indexOf('const atRest = useRef('));
  const pairs: Array<[string, string]> = [
    ['editor !== null', 'setEditor(null)'],
    ['tidy', 'setTidy(null)'],
    ['cooking !== null', 'setCooking(null)'],
    ['adaptId !== null', 'setAdaptId(null)'],
    ['mealTrains', 'setMealTrains(false)'],
    ['groupView !== null', 'setGroupView(null)'],
    ['friendGroupView !== null', 'setFriendGroupView(null)'],
    ['account', 'setAccount(false)'],
    ['familyBoxItem !== null', 'setFamilyBoxItem(null)'],
    ['recipeId !== null', 'setRecipeId(null)'],
    ['foodCourt !== null', 'setFoodCourt(null)'],
    ['collection', 'setCollection(false)'],
  ];
  for (const [state, setter] of pairs) {
    expect(overlay, state).toContain(state);
    expect(close, setter).toContain(setter);
  }
  expect(overlay).toContain('<FamilyBoxRecipeScreen');
  // The place picked (one switcher for Recipes, Plan and Pantry) is not the tab bar's to change.
  expect(close).not.toContain('currentBox');
  expect(close).not.toContain('showBox');
});

test('the immersive screens say so, and the "Discard?" screens guard a tab press as Back does', () => {
  expect(read('src/ui/screens/CookScreen.tsx')).toContain("useImmersive(together !== undefined ? 'cookTogether' : 'cook')");
  expect(read('src/ui/screens/BrowserScreen.tsx')).toContain("useImmersive('browser')");
  expect(read('src/ui/screens/SnapScreen.tsx')).toContain("useImmersive('snap')");
  expect(read('src/ui/screens/EditRecipeScreen.tsx')).toContain('useLeaveGuard(dirty ? confirmDiscard : null)');
  expect(read('src/ui/screens/MealTrainScreens.tsx')).toContain('useLeaveGuard(typed && !saving ? confirmDiscard : null)');
});
