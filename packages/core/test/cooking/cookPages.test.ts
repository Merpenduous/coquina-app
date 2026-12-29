// Cook mode's pages (src/cooking/cookPages.ts). Todd (2026-12-29): "Add a step 1 when you go into cooking mode that is
// 'Gather your ingredients' and have it show everything you need." It counts as Step 1, so every number a cook sees or
// hears moves up by one, and nothing kept by the recipe's own step (timer keys, the "back to cooking" chip) moves.
// The app has no UI test runner; the rule is tested here, and Cook mode's source is held to using it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CookPages } from '../../src/cooking/cookPages';
import { CookProgresses, CookTogetherLimits, ProgressUpdates, SessionRecipes } from '../../src/cooktogether/cookTogether';
import { OptionalIngredients } from '../../src/model/optionalIngredients';
import { recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

const mobile = join(__dirname, '../../../../apps/mobile/src/ui');
const read = (f: string): string => readFileSync(join(mobile, f), 'utf8').replace(/\r\n/g, '\n');

const ing = (line: string, section: string | null = null) => ({ ...IngredientParser.parse(line), section });
const optional = (line: string, off = false) => OptionalIngredients.withOn(OptionalIngredients.withOptional(ing(line), true), !off);

// ---------------------------------------------------------------- the list

test('the list is every ingredient with its amount, in the recipe order, under the recipe sections', () => {
  const list = CookPages.gatherList([ing('2 cups flour'), ing('1 tsp salt'), ing('1 cup cream', 'For the sauce'), ing('pepper', 'For the sauce')], 1, 'US');
  expect(list.map((s) => s.section)).toEqual([null, 'For the sauce']);
  expect(list[0]!.lines.map((l) => l.text)).toEqual(['2 cups flour', '1 tsp salt']);
  expect(list[1]!.lines.map((l) => l.text)).toEqual(['1 cup cream', 'pepper']);
  // The amount on its own (shown bold), and '' when the line has none.
  expect(list[0]!.lines[0]!.amount).toBe('2 cups');
  expect(list[0]!.lines[0]!.text.startsWith('2 cups')).toBe(true);
  expect(list[1]!.lines[1]!.amount).toBe('');
  // Each line keeps its place in the stored list: what a tick is kept under.
  expect(list.flatMap((s) => s.lines.map((l) => l.index))).toEqual([0, 1, 2, 3]);
  expect(CookPages.count(list)).toBe(4);
});

test('amounts follow the servings and the units chosen', () => {
  const doubled = CookPages.gatherList([ing('2 cups flour'), ing('3 eggs')], 2, 'US');
  expect(doubled[0]!.lines.map((l) => l.text)).toEqual(['4 cups flour', '6 eggs']);
  const metric = CookPages.gatherList([ing('1 lb beef')], 1, 'METRIC');
  expect(metric[0]!.lines[0]!.amount).toMatch(/g$/);
  expect(metric[0]!.lines[0]!.text).toContain('beef');
});

test('an optional ingredient is marked; one switched off, and an empty line, are left out', () => {
  const list = CookPages.gatherList([ing('2 cups flour'), optional('chopped parsley'), optional('1 tbsp capers', true), ing('   ')], 1, 'US');
  expect(list).toHaveLength(1);
  expect(list[0]!.lines.map((l) => [l.index, l.text, l.optional])).toEqual([
    [0, '2 cups flour', false],
    [1, 'chopped parsley', true],
  ]);
});

test('a heading the recipe comes back to shows again: nothing is reordered', () => {
  const list = CookPages.gatherList([ing('flour', 'Dough'), ing('cream', 'Filling'), ing('salt', 'Dough'), ing('water', '  ')], 1, 'US');
  expect(list.map((s) => [s.section, s.lines.length])).toEqual([['Dough', 1], ['Filling', 1], ['Dough', 1], [null, 1]]);
});

test('read aloud: the title, the headings and every line, optional ones said so', () => {
  const list = CookPages.gatherList([ing('2 cups flour'), ing('1 cup cream', 'For the sauce'), optional('parsley')], 1, 'US');
  expect(CookPages.gatherSpoken(list)).toBe('Gather your ingredients. 2 cups flour. For the sauce. 1 cup cream. Optional: parsley');
  expect(CookPages.gatheredLabel(1, 3)).toBe('1 of 3 gathered');
});

// ---------------------------------------------------------------- the pages

test('the gather page is Step 1: the first recipe step becomes Step 2 and the total goes up by one', () => {
  const p = CookPages.of(9, 12);
  expect(p).toEqual({ gather: true, steps: 9, pages: 10 });
  expect(CookPages.isGather(p, 0)).toBe(true);
  expect(CookPages.progressLabel(p, 0)).toBe('Step 1 of 10');
  expect(CookPages.stepOf(p, 0)).toBeNull();
  expect(CookPages.stepOf(p, 1)).toBe(0);
  expect(CookPages.progressLabel(p, 1)).toBe('Step 2 of 10');
  expect(CookPages.stepOf(p, 9)).toBe(8);
  expect(CookPages.progressLabel(p, 9)).toBe('Step 10 of 10');
  expect(CookPages.last(p)).toBe(9);
  expect(CookPages.isMadeIt(p, 9)).toBe(false);
  expect(CookPages.isMadeIt(p, 10)).toBe(true);
  expect(CookPages.stepOf(p, 10)).toBeNull();
  for (let s = 0; s < 9; s++) expect(CookPages.stepOf(p, CookPages.pageOf(p, s))).toBe(s);
});

test('a recipe with no ingredients skips the page and is numbered as before', () => {
  const p = CookPages.of(9, 0);
  expect(p).toEqual({ gather: false, steps: 9, pages: 9 });
  expect(CookPages.isGather(p, 0)).toBe(false);
  expect(CookPages.stepOf(p, 0)).toBe(0);
  expect(CookPages.progressLabel(p, 0)).toBe('Step 1 of 9');
  expect(CookPages.timerStepNumber(p, 2)).toBe(3);
  expect(CookPages.start(p, null)).toBe(0);
  // Nothing at all (a meal from memory: just the name).
  expect(CookPages.progressLabel(CookPages.of(0, 0), 0)).toBe('No steps');
});

test('ingredients but no steps: the gather page is the only page, then "You made it!"', () => {
  const p = CookPages.of(0, 3);
  expect(p.pages).toBe(1);
  expect(CookPages.progressLabel(p, 0)).toBe('Step 1 of 1');
  expect(CookPages.last(p)).toBe(0);
  expect(CookPages.start(p, 2)).toBe(0);
});

test('a new cook opens on the gather page; coming back to one under way opens on its step', () => {
  const p = CookPages.of(9, 12);
  expect(CookPages.start(p, null)).toBe(0);
  // A timer running from the recipe's FIRST step: that step, not the gather page.
  expect(CookPages.start(p, 0)).toBe(1);
  expect(CookPages.stepOf(p, CookPages.start(p, 0))).toBe(0);
  expect(CookPages.stepOf(p, CookPages.start(p, 4))).toBe(4);
  // Out of range (the recipe was edited shorter meanwhile): the last step.
  expect(CookPages.stepOf(p, CookPages.start(p, 40))).toBe(8);
  expect(CookPages.stepOf(p, CookPages.start(p, -3))).toBe(0);
});

test("a timer's step number is the one on screen", () => {
  const p = CookPages.of(9, 12);
  expect(CookPages.timerStepNumber(p, 0)).toBe(2);
  expect(CookPages.timerStepNumber(p, 2)).toBe(4);
  expect(CookPages.progressLabel(p, CookPages.pageOf(p, 2))).toBe('Step 4 of 10');
});

// ---------------------------------------------------------------- Cook Together

test("Cook Together: the host's row says what the cook's own screen says", () => {
  const p = CookPages.of(9, 12);
  const row = (page: number): string => {
    const at = CookPages.together(p, page);
    return CookProgresses.label(CookProgresses.of('u', 'Ann', at.step, at.total, false, 1));
  };
  for (let page = 0; page < p.pages; page++) expect(row(page)).toBe(CookPages.progressLabel(p, page));
  expect(row(0)).toBe('Step 1 of 10');
  expect(row(1)).toBe('Step 2 of 10');
  // An older version (no gather page) writes the recipe's first step as 0 of 9: its own "Step 1 of 9".
  const old = CookPages.of(9, 0);
  expect(CookPages.together(old, 0)).toEqual({ step: 0, total: 9 });
  expect(CookProgresses.label(CookProgresses.of('u', 'Bo', 0, 9, false, 1))).toBe('Step 1 of 9');
  // Done: step == total, as "I made this" writes it.
  expect(CookPages.together(p, p.pages)).toEqual({ step: 10, total: 10 });
});

test("Cook Together: every record fits the server's rule (0 <= step <= totalSteps <= 200) untouched", () => {
  for (const steps of [1, 2, 9, 199, 200]) {
    for (const count of [0, 5]) {
      const p = CookPages.of(steps, count);
      for (let page = 0; page <= p.pages; page++) {
        const at = CookPages.together(p, page);
        expect(at.step).toBeGreaterThanOrEqual(0);
        expect(at.step).toBeLessThanOrEqual(at.total);
        expect(at.total).toBeLessThanOrEqual(CookTogetherLimits.maxSteps);
        // The writer's own clamp changes nothing: what is sent is what was meant.
        const u = ProgressUpdates.of('Ann', at.step, at.total, false);
        expect(ProgressUpdates.bounded(u)).toEqual(u);
      }
    }
  }
  // The most steps a session carries is 200: no room for one more, so the gather page is not counted there.
  const full = CookPages.of(200, 5);
  expect(CookPages.together(full, 0)).toEqual({ step: 0, total: 200 });
  expect(CookPages.together(full, 1)).toEqual({ step: 0, total: 200 });
  expect(CookPages.together(full, 200)).toEqual({ step: 199, total: 200 });
  expect(CookPages.together(full, 201)).toEqual({ step: 200, total: 200 });
  expect(CookPages.together(CookPages.of(199, 5), 0)).toEqual({ step: 0, total: 200 });
});

test("a session's recipe copy has its ingredients, so cooking along opens on the gather page too", () => {
  const r = recipe('r', 'Soup', { ingredients: [IngredientParser.parse('2 cups stock'), IngredientParser.parse('1 onion')], steps: [step('Chop.'), step('Simmer.')] });
  const copy = SessionRecipes.toRecipe(SessionRecipes.from(r), 'ct');
  const list = CookPages.gatherList(copy.ingredients, 1, 'US');
  expect(list[0]!.lines.map((l) => l.text)).toEqual(['2 cups stock', '1 onion']);
  expect(CookPages.of(copy.steps.length, CookPages.count(list))).toEqual({ gather: true, steps: 2, pages: 3 });
});

// ---------------------------------------------------------------- Cook mode's source uses the rule

const cook = read('screens/CookScreen.tsx');

test('Cook mode shows, numbers and moves by the pages', () => {
  expect(cook).toContain('CookPages.of(steps.length, gatherCount)');
  expect(cook).toContain('CookPages.start(pages, startAt)');
  expect(cook).toContain('{CookPages.progressLabel(pages, page)}');
  expect(cook).toContain('{CookPages.GATHER_TITLE}');
  // No step number worked out by hand any more.
  expect(cook).not.toMatch(/index \+ 1/);
  expect(cook).not.toMatch(/Step \$\{/);
  // Back and Next, "I made this", "Last step".
  expect(cook).toContain('onPress={() => setPage(page - 1)}');
  expect(cook).toContain('page < pages.pages - 1 ? <Button label="Next" onPress={() => setPage(page + 1)} />');
  expect(cook).toContain('setPage(pages.pages);');
  expect(cook).toContain('setPage(CookPages.last(pages))');
});

test('ticking is a tap on the line, and Next never waits for the ticks', () => {
  expect(cook).toContain('onPress={() => tick(l.index)} accessibilityRole="checkbox" accessibilityState={{ checked: got }}');
  const nav = cook.slice(cook.indexOf('<View style={styles.nav}>'));
  expect(nav.slice(0, nav.indexOf('</View>\n      </View>'))).not.toContain('gathered');
});

test('the list follows the reading size setting and scrolls', () => {
  expect(cook).toContain('const gatherSize = Math.round((20 * textPercent) / 100);');
  const page = cook.slice(cook.indexOf('{onGather ? ('), cook.indexOf('{step?.section != null'));
  expect(page).toContain('<ScrollView contentContainerStyle={styles.body}>');
  expect(page).toContain('fontSize: gatherSize');
});

test('timers: the number shown counts the gather page, the key stays the recipe step', () => {
  expect(cook).toContain('stepNumber: CookPages.timerStepNumber(pages, index)');
  expect(cook).toContain('`${prefix}:${index ?? -1}:${f.start}`');
  // The "back to cooking" chip keeps the recipe step, which is what Cook mode is opened at again.
  expect(cook).toContain('step: index, own:');
});

test('hands-free counts the pages and reads the list on the gather page', () => {
  const voice = cook.slice(cook.indexOf('useHandsFree('), cook.indexOf('const finish'));
  expect(voice).toContain('page,\n    steps: pages.pages,');
  expect(voice).toContain('if (CookPages.isGather(pages, p)) return CookPages.gatherSpoken(gatherList);');
  expect(voice).toContain('p >= pages.pages ? toMadeIt() : setPage(Math.max(0, p))');
});

test('Cook Together is told the step as the progress record takes it', () => {
  expect(cook).toContain('const at = CookPages.together(pages, page);\n    onPage?.(at.step, at.total);');
  expect(cook).toContain('together.onMadeIt(CookPages.together(pages, pages.pages).total);');
});

test('the recipe page opens a new cook on the gather page, and a cook under way on its step', () => {
  const page = read('screens/RecipeScreen.tsx');
  expect(page).toContain('cookingHere.recipeId === (recipe?.id ?? id) ? cookingHere.step : null;');
  expect(page).toContain('startAt={resumeStep}');
});
