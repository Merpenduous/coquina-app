// Android's Back in the phone app's shell (apps/mobile/App.tsx; the rule is src/misc/shellBack.ts). Bug hunt
// 2026-12-02: Back skipped levels (Cook mode to the Recipes list, a Settings page out of Settings, the in-app browser
// out of the whole add flow), threw away typed work without the "Discard?" the on-screen arrow asks, and left the app
// from the first-run steps. The rule: Back goes up exactly one level. The app has no UI test runner; the rule is
// tested here, and the shell's source is held to using it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { SHELL_LAYERS, ShellBack, type ShellLayer } from '../../src/misc/shellBack';
import { FIRST_RUN_PLACES, FirstRunSteps, type FirstRunPlace } from '../../src/firstrun/firstRunSteps';

const mobile = join(__dirname, '../../../../apps/mobile');
const read = (f: string): string => readFileSync(join(mobile, f), 'utf8');

type Row = [name: string, inner: boolean, open: ShellLayer[], tab: string, expected: ReturnType<typeof ShellBack.step<string>>];
const rows: Row[] = [
  // The screen on show answers first, whatever is open under it.
  ['Cook mode on a recipe page: back to the recipe (Cook mode answers)', true, ['recipe'], 'Recipes', { kind: 'handled' }],
  ['Write my own with text: its own "Discard this recipe?"', true, ['editor'], 'Recipes', { kind: 'handled' }],
  ['a Settings page: back to Settings (its arrow answers)', true, ['account'], 'Plan', { kind: 'handled' }],
  ['the in-app browser: a page back, then Import a recipe', true, ['editor'], 'Recipes', { kind: 'handled' }],
  ['a first-run step after Welcome: the step before', true, ['firstRun'], 'Recipes', { kind: 'handled' }],
  // Nothing on show took it: the top layer closes, one at a time.
  ['a recipe page with a photo (no arrow bar): closes the page', false, ['recipe'], 'Plan', { kind: 'close', layer: 'recipe' }],
  ['a recipe opened from My collection: the recipe first', false, ['collection', 'recipe'], 'Recipes', { kind: 'close', layer: 'recipe' }],
  ['a recipe opened from Rate: the recipe first', false, ['rate', 'recipe'], 'Recipes', { kind: 'close', layer: 'recipe' }],
  ['Adapt over its recipe: Adapt first', false, ['recipe', 'adapt'], 'Recipes', { kind: 'close', layer: 'adapt' }],
  ['a Tidy up tool: Tidy up home', false, ['tidyTool'], 'Recipes', { kind: 'close', layer: 'tidyTool' }],
  ['Tidy up home over a recipe: Tidy up first', false, ['tidyHome', 'recipe'], 'Recipes', { kind: 'close', layer: 'tidyHome' }],
  ['the editor over a recipe (Edit): the editor first', false, ['recipe', 'editor'], 'Recipes', { kind: 'close', layer: 'editor' }],
  ['the starter covers everything', false, ['starter', 'recipe'], 'Pantry', { kind: 'close', layer: 'starter' }],
  ['a group recipe over its group', false, ['groupRecipe'], 'Groups', { kind: 'close', layer: 'groupRecipe' }],
  ['meal trains', false, ['mealTrains'], 'Groups', { kind: 'close', layer: 'mealTrains' }],
  ['Settings over a family box recipe', false, ['familyBoxRecipe', 'account'], 'Recipes', { kind: 'close', layer: 'account' }],
  // Nothing over the tabs.
  ['another tab: Recipes', false, [], 'List', { kind: 'tab', tab: 'Recipes' }],
  ['Recipes: Android has it', false, [], 'Recipes', { kind: 'exit' }],
  ['Welcome, the first first-run step: Android has it', false, ['firstRun'], 'Recipes', { kind: 'exit' }],
];

test.each(rows)('%s', (_name, inner, open, tab, expected) => {
  expect(ShellBack.step({ inner, open, tab, home: 'Recipes' })).toEqual(expected);
});

test('the layers are in the order App.tsx draws its screens over the tabs (one covers the next)', () => {
  const app = read('App.tsx');
  // The overlay chain's conditions, top first.
  const drawn: [ShellLayer, string][] = [
    ['editor', 'const overlay: ReactNode = editor !== null'],
    ['tidyTool', "tidy === 'DUPLICATES'"],
    ['cookTogether', 'cooking !== null && cloud !== null && (!cooking.host'],
    ['adapt', 'adaptId !== null && cloud !== null ?'],
    ['mealTrains', ') : mealTrains ? ('],
    ['groupRecipe', 'groupView !== null && cloud !== null && groupView.recipeId !== null'],
    ['friendGroup', 'friendGroupView !== null && cloud !== null ?'],
    ['group', 'groupView !== null && cloud !== null ? ('],
    ['account', ') : account ? ('],
    ['familyBoxRecipe', 'familyBoxItem !== null && cloud !== null ?'],
    ['recipe', ') : recipeId !== null ? ('],
    ['rate', 'foodCourt !== null && cloud !== null ?'],
    ['collection', ') : collection ? ('],
  ];
  const at = drawn.map(([layer, text]) => {
    const i = app.indexOf(text);
    expect(i, text).toBeGreaterThan(0);
    return [layer, i] as const;
  });
  const byPosition = [...at].sort((a, b) => a[1] - b[1]).map(([l]) => l);
  expect(byPosition).toEqual(SHELL_LAYERS.filter((l) => byPosition.includes(l)));
});

test('the shell asks the screen on show first, then uses the rule; every BackBar answers with its arrow', () => {
  const app = read('App.tsx');
  expect(app).toContain("ShellBack.step<Tab>({ inner: innerBack(), open, tab, home: 'Recipes' })");
  for (const layer of SHELL_LAYERS) expect(app, layer).toContain(`case '${layer}':`);
  const components = read('src/ui/components.tsx');
  expect(components).toContain('useBackStep(visible ? (onSystemBack ?? onBack) : null)');
  // The screens that lost work or skipped levels.
  expect(read('src/ui/screens/BrowserScreen.tsx')).toContain('onSystemBack={systemBack}');
  expect(read('src/ui/screens/BrowserScreen.tsx')).not.toContain('BackHandler');
  expect(read('src/ui/screens/WelcomeScreen.tsx')).toContain('useBackStep(');
  const edit = read('src/ui/screens/EditRecipeScreen.tsx');
  expect(edit).toContain('onBack={close}');
  expect(edit).toContain('useLeaveGuard(dirty && !saving ? confirmDiscard : null)');
});

const steps: [FirstRunPlace, boolean, FirstRunPlace | null][] = [
  ['WELCOME', false, null],
  ['SIGN_IN', false, 'WELCOME'],
  ['EXPERIENCE', false, 'SIGN_IN'],
  ['STARTER', false, 'EXPERIENCE'],
  ['SAMPLES', false, 'STARTER'],
  ['SAMPLES', true, 'EXPERIENCE'],
];

test.each(steps)('first run: Back on %s (starter skipped: %s) goes to %s', (at, skipped, to) => {
  expect(FirstRunSteps.back(at, skipped)).toBe(to);
});

test('first run: only the steps this version no longer shows finish at once', () => {
  expect(FIRST_RUN_PLACES.filter((p) => FirstRunSteps.finishesAtOnce(p))).toEqual(['EXPERIENCE', 'STARTER', 'SAMPLES']);
});

// The Welcome screen says "still in first run" when it opens. Opened on a step that finishes at once, that write
// landed after the finish (React runs the child's effect first) and brought Welcome and sign-in back on the next start.
test('Welcome never writes "not done" over a first run that finished as it opened', () => {
  const src = read('src/ui/screens/WelcomeScreen.tsx');
  const at = src.indexOf('data.settings.setFirstRunDone(false)');
  expect(at).toBeGreaterThan(0);
  expect(src.indexOf('data.settings.setFirstRunDone(false)', at + 1)).toBe(-1);
  const guard = src.lastIndexOf('if (FirstRunSteps.finishesAtOnce(openedOn.current)) return;', at);
  expect(guard).toBeGreaterThan(src.lastIndexOf('useEffect(', at));
});

// React Native's ToastAndroid only logs a warning on an iPhone, so the message was never seen there.
test('no screen calls ToastAndroid without an iPhone answer', () => {
  const ui = readdirSync(join(mobile, 'src/ui'), { recursive: true }).map((f) => 'src/ui/' + String(f).split('\\').join('/'));
  const bare: string[] = [];
  for (const f of ['App.tsx', ...ui.filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))]) {
    read(f).split('\n').forEach((line, i) => {
      if (line.includes('ToastAndroid.show') && !line.includes("Platform.OS === 'android'")) bare.push(f + ':' + (i + 1));
    });
  }
  // The packs screen also shows its message on the page itself.
  expect(bare.filter((b) => !b.startsWith('src/ui/screens/PacksScreen.tsx'))).toEqual([]);
});

test('first run resumes at the stored step; anything else starts at Welcome', () => {
  expect(FirstRunSteps.parse('STARTER')).toBe('STARTER');
  expect(FirstRunSteps.parse(null)).toBe('WELCOME');
  expect(FirstRunSteps.parse('SOMETHING_NEWER')).toBe('WELCOME');
});
