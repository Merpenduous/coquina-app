// The phone app's tab bar (apps/mobile/App.tsx) shows exactly when no screen is over the tabs. Todd (2026-12-02):
// after adding a family box recipe to a day and the grocery list, "I can touch all of them and it doesn't move": the
// family box recipe page (familyBoxItem) was missing from the tab bar's own list of screens, so the bar stayed under
// that page and a tap changed only the tab hidden beneath it. The app has no UI test runner; this holds the shell's
// source to the rule instead.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const app = readFileSync(join(__dirname, '../../../../apps/mobile/App.tsx'), 'utf8');

test('the tab bar shows exactly when nothing is over the tabs', () => {
  const decl = [...app.matchAll(/const tabsShown = ([^;]+);/g)];
  expect(decl).toHaveLength(1);
  expect(decl[0]![1]!.trim()).toBe('overlay === null');
  // Worked out from the screen over the tabs, so it comes after it.
  expect(app.indexOf('const overlay: ReactNode =')).toBeGreaterThan(-1);
  expect(app.indexOf('const overlay: ReactNode =')).toBeLessThan(decl[0]!.index!);
});

test('the tab bar is drawn only while tabsShown', () => {
  const bar = app.indexOf('accessibilityRole="tablist"');
  expect(bar).toBeGreaterThan(-1);
  const before = app.slice(Math.max(0, bar - 400), bar);
  expect(before).toMatch(/\{tabsShown && shownTabs\.length > 1 && \(\s*<View/);
});

test('every screen opened over the tabs, the family box recipe page among them, is part of the overlay', () => {
  const overlay = app.slice(app.indexOf('const overlay: ReactNode ='), app.indexOf('const tabScreen = '));
  for (const state of ['editor !== null', 'tidy', 'cooking !== null', 'adaptId !== null', 'mealTrains', 'groupView !== null', 'friendGroupView !== null', 'account', 'familyBoxItem !== null', 'recipeId !== null', 'foodCourt !== null', 'collection']) {
    expect(overlay, state).toContain(state);
  }
  expect(overlay).toContain('<FamilyBoxRecipeScreen');
});
