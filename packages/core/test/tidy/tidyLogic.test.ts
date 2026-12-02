// Twin of coquina_flutter test/domain/tidy/tidy_logic_test.dart (itself the port of Kotlin TidyLogicTest.kt: same
// names, inputs and expected values). The photo tests stand a fake file check in for the phone's file system
// (RecipePhotos.localFileOk); the java.net.URI parsing of "file:" photos comes with the app's photo code.
import { afterEach, expect, test } from 'vitest';
import { copyRecipe, ingredientEquals, recipe as mkRecipe, recipeEquals, pantryItem, type PantryCategory, type PantryItem, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { withFraction } from '../../src/pantry/draw';
import { IngredientParser } from '../../src/parse/parsing';
import { CleanUpLogic, cleanedText, type CleanedText } from '../../src/tidy/cleanUp';
import { DuplicateFinder, duplicateGroupKey, RecipePhotos } from '../../src/tidy/duplicates';
import { OrganizeLogic, organizeSuggestion, type AiAnswer, type OrganizeSuggestion } from '../../src/tidy/organize';
import { PantryTidy, pantryMergeKey, pantryMergeRemoved } from '../../src/tidy/pantryTidy';
import { RecipeNumbers } from '../../src/tidy/recipeTextGuard';

const recipe = (id: string, title: string, lines: string[], steps: string[] = ['Cook it.']): Recipe =>
  mkRecipe(id, title, { ingredients: lines.map((it) => IngredientParser.parse(it)), steps: steps.map((it) => step(it)) });

function okOf<T>(a: AiAnswer<T>): T {
  if (a.kind !== 'ok') throw new Error(`expected Ok, got ${JSON.stringify(a)}`);
  return a.value;
}

const realFiles = new Set<string>();
const original = RecipePhotos.localFileOk;
RecipePhotos.localFileOk = (p) => realFiles.has(p);
afterEach(() => realFiles.clear());
const tempPhoto = (): string => {
  const p = '/data/user/0/app/files/recipe-photos/real.jpg';
  realFiles.add(p);
  return p;
};
test('the fake file check is in place', () => expect(RecipePhotos.localFileOk).not.toBe(original));

test('mergingKeepsARealLinkAndTheOtherAppsId', () => {
  const merged = (urls: (string | null)[]): string | null =>
    DuplicateFinder.merge(
      mkRecipe('a', 'A', { sourceUrl: urls[0]! }),
      urls.slice(1).map((u, i) => mkRecipe(`b${i}`, 'A', { sourceUrl: u })),
    ).sourceUrl;
  expect(merged(['coquina-import:paprika.1', 'https://x.org/p'])).toBe('https://x.org/p#coquina-import=paprika.1');
  expect(merged(['recipekeeper:1', null, 'https://x.org/p#coquina-import=paprika.2'])).toBe('https://x.org/p#recipekeeper=1&coquina-import=paprika.2');
  expect(merged(['coquina-import:paprika.1', ' '])).toBe('coquina-import:paprika.1');
  expect(merged(['https://x.org/p', 'coquina-import:paprika.1'])).toBe('https://x.org/p');
});

// ---- organize ----

const two = [recipe('a', 'Chili', ['1 lb beef']), recipe('b', 'Pancakes', ['2 eggs'])];
const entry = (id: string, f: { courses?: string; tags?: string; cuisine?: string } = {}): string =>
  `{"id":"${id}","courses":[${f.courses ?? '"Dinner"'}],"tags":[${f.tags ?? '"Quick"'}],"cuisine":"${f.cuisine ?? ''}"}`;
const reply = (e: string[]): string => `{"recipes":[${e.join(',')}]}`;

test('organize_payloadFitsAndUsesShortIds', () => {
  const long = Array.from({ length: 20 }, (_, k) =>
    copyRecipe(recipe(`uuid-${k + 1}`, 'T'.repeat(300), Array.from({ length: 60 }, (_, i) => `${i} cups ${'x'.repeat(60)}`)), {
      tags: Array.from({ length: 40 }, () => 't'.repeat(60)),
    }),
  );
  const p = OrganizeLogic.payload(long);
  expect(p.length <= OrganizeLogic.maxPayloadChars).toBe(true);
  expect(p.includes('"id":"20"') && !p.includes('uuid')).toBe(true);
  expect(p.includes('"courses":["Breakfast","Lunch","Dinner","Snacks"]')).toBe(true);
});

test('organize_usesPerTwenty', () => {
  expect([0, 1, 20, 21, 41].map(OrganizeLogic.usesFor)).toEqual([0, 1, 1, 2, 3]);
});

test('organize_mapsBackAndOnlyAdds', () => {
  const ok = okOf(OrganizeLogic.parse(two, reply([entry('2', { courses: '"Breakfast"', tags: '"Sweet"', cuisine: 'American' }), entry('1')])));
  expect(ok.map((it) => it.recipeId)).toEqual(['a', 'b']);
  const had = copyRecipe(two[1]!, { courses: ['LUNCH'], tags: ['sweet', 'Family'] });
  const added = OrganizeLogic.apply(had, ok[1]!, false);
  expect(added.courses).toEqual(['BREAKFAST', 'LUNCH']);
  expect(added.tags).toEqual(['sweet', 'Family', 'American']);
  const replaced = OrganizeLogic.apply(had, ok[1]!, true);
  expect(replaced.courses).toEqual(['BREAKFAST']);
  expect(replaced.tags).toEqual(['Sweet', 'American']);
  expect(recipeEquals(OrganizeLogic.apply(had, organizeSuggestion('b', [], [], ''), true), had)).toBe(true);
});

test('organize_refusals', () => {
  for (const text of [
    reply([entry('1'), entry('9')]),
    reply([entry('1'), entry('1')]),
    reply([entry('1')]),
    reply([entry('1'), entry('2', { courses: '"Brunch"' })]),
    reply([entry('1'), entry('2', { tags: '"Vegan"' })]),
    'not json',
  ]) {
    expect(OrganizeLogic.parse(two, text).kind, text).toBe('refused');
  }
  expect(OrganizeLogic.parse(two, '{"stub":true,"recipes":[]}').kind).toBe('stub');
});

// ---- clean up ----

const messy = recipe('m', 'choclate CAKE', ['1/2 c. flour', '2 1/4 tsp salt', '1 tsp baking soda'], ['1. Mix.<br>', 'Bake at 350 degrees F for 25 to 30 min.']);

const clean = (f: { title?: string; ing?: string[]; steps?: string[] } = {}): AiAnswer<CleanedText> =>
  CleanUpLogic.check(
    messy,
    cleanedText(
      f.title ?? 'Chocolate Cake',
      f.ing ?? ['½ cup flour', '2¼ tsp salt', '1 tsp baking soda'],
      f.steps ?? ['Mix.', 'Bake at 350°F for 25 to 30 minutes.'],
      ['Fixed spelling.'],
    ),
  );

test('cleanUp_acceptsAndApplies', () => {
  const ok = okOf(clean());
  const out = CleanUpLogic.apply(copyRecipe(messy, { photo: 'p', rating: 4 }), ok);
  expect(out.ingredients[0]!.raw).toBe('½ cup flour');
  expect(out.ingredients[0]!.amount!.min).toBeCloseTo(0.5, 9);
  expect(out.ingredients[0]!.name).toBe('flour');
  expect(out.photo).toBe('p');
  expect(out.rating).toBe(4);
  expect(ingredientEquals(out.ingredients[2]!, messy.ingredients[2]!)).toBe(true);
  expect(CleanUpLogic.diff(messy, ok)).toHaveLength(5);
});

test('cleanUp_refusesAnyLostOrChangedNumberOrLine', () => {
  expect(clean({ ing: ['½ cup flour', '2 tsp salt', '1 tsp baking soda'] }).kind).toBe('refused');
  expect(clean({ ing: ['½ cup flour', '2¼ tsp salt'] }).kind).toBe('refused');
  expect(clean({ ing: ['½ cup flour', '2¼ tbsp salt', '1 tsp baking soda'] }).kind).toBe('refused');
  expect(clean({ steps: ['Mix.', 'Bake at 350°C for 25 to 30 min.'] }).kind).toBe('refused');
  expect(clean({ steps: ['Mix.', 'Bake at 350°F for 25 min.'] }).kind).toBe('refused');
  expect(clean({ steps: ['Mix.', ''] }).kind).toBe('refused');
  expect(clean({ title: 'Vegan Chocolate Cake' }).kind).toBe('refused');
  expect(clean({ title: '' }).kind).toBe('refused');
  expect(CleanUpLogic.parse(messy, '{"stub":true,"title":"","ingredients":[],"steps":[],"changes":[]}').kind).toBe('stub');
});

test('cleanUp_ingredientFoodsNeverChange', () => {
  const ok = okOf(clean({ ing: ['½ cup flour', '2¼ tsp salt and pepper', '1 tsp baking powder'] }));
  expect(ok.ingredients).toEqual(['½ cup flour', '2 1/4 tsp salt', '1 tsp baking soda']);
  expect(CleanUpLogic.sameFood('1 cup unsalted butter', '1 cup salted butter')).toBe(false);
  expect(CleanUpLogic.sameFood('2 tabelspoons choc chips, choped', '2 tablespoons chocolate chips, chopped')).toBe(true);
});

test('cleanUp_differentFoodsAreNeverASpellingFix', () => {
  for (const [a, b] of [
    ['1 cup peas', '1 cup peanuts'], ['1 egg', '1 eggplant'], ['1 cup butter', '1 cup buttermilk'],
    ['1 cup corn', '1 cup cornstarch'], ['corn', 'coriander'], ['crab', 'cranberry'], ['nuts', 'nutmeg'],
    ['butter or oil', 'butter and oil'], ['1 cup butter', '1 cup batter'],
    ['1 tsp salt plus 2 tbsp sugar', '1 tsp sugar plus 2 tbsp salt'], ['1 cup pine nuts', '1 cup nuts'],
    ['pepper', 'pepperoni'],
  ] as const) {
    expect(CleanUpLogic.sameFood(a, b), `${a} -> ${b}`).toBe(false);
  }
  for (const [a, b] of [
    ['1 pkg choc chips', '1 package chocolate chips'], ['two eggs', '2 eggs'],
    ['1 lg onion, choped', '1 large onion, chopped'], ['salt & pepper', 'Salt and pepper'],
    ['1 c. brocolli', '1 cup broccoli'],
  ] as const) {
    expect(CleanUpLogic.sameFood(a, b), `${a} -> ${b}`).toBe(true);
  }
});

test('cleanUp_stepsKeepTheirMeaning', () => {
  const foods = new Set(['sugar', 'flour']);
  for (const [a, b] of [
    ['Do not eat raw chicken.', 'Eat raw chicken.'], ['Simmer on low 20 minutes', 'Boil on high 20 minutes'],
    ['1 cup sugar and 2 cups flour', '1 cup flour and 2 cups sugar'], ['Cook until no longer pink.', 'Cook until pink.'],
    ['Mix the sugar and flour well.', 'Mix the flour well.'], ["Don't cover.", 'Cover.'],
    ['Bake the cake until set, then cool on a rack.', 'Bake until.'], ['Mix well.', 'Mix well with butter.'],
  ] as const) {
    expect(CleanUpLogic.sameStep(a, b, foods), `${a} -> ${b}`).toBe(false);
  }
  for (const [a, b] of [
    ['mix teh flour<br>', 'Mix the flour.'], ['Cook on med heat till browned', 'Cook on medium heat until browned.'],
    ['dont stir', "Don't stir."],
    ['Mix the sugar and flour together well. Subscribe today!', 'Mix the sugar and flour together well.'],
  ] as const) {
    expect(CleanUpLogic.sameStep(a, b, foods), `${a} -> ${b}`).toBe(true);
  }
  const ok = okOf(clean({ steps: ['Mix.', 'Broil at 350°F for 25 to 30 min.'] }));
  expect(ok.steps[1]).toBe('Bake at 350 degrees F for 25 to 30 min.');
  expect(ok.changes).toEqual([]);
});

test('cleanUp_dropsASimplifiedVersionOfStepsThatChanged', () => {
  const r = copyRecipe(messy, { simplifiedSteps: [step('Short.')] });
  expect(CleanUpLogic.apply(r, okOf(clean())).simplifiedSteps).toBeNull();
  const same = cleanedText('Cake', CleanUpLogic.ingredientLines(r), CleanUpLogic.stepLines(r), []);
  expect(CleanUpLogic.apply(r, same).simplifiedSteps).toBe(r.simplifiedSteps);
});

test('organize_replaceKeepsTagsThatWereNeverSent', () => {
  const many = copyRecipe(two[0]!, { tags: Array.from({ length: 14 }, (_, i) => `Tag ${i + 1}`) });
  const s: OrganizeSuggestion = okOf(OrganizeLogic.parse([many], reply([entry('1')])))[0]!;
  expect(OrganizeLogic.apply(many, s, true).tags).toEqual(['Quick', 'Tag 13', 'Tag 14']);
});

// numbers_unitsAnywhereInTheLine and numbers_equalInValue live in recipeTextGuard.test.ts (guard_pairs.json).
test('numbers_unitsAnywhereInTheLine (spot check)', () => {
  expect(RecipeNumbers.same('pour into 9 in pan', 'Pour into 9-inch pan')).toBe(true);
  expect(RecipeNumbers.same('350 (F)', '350 (C)')).toBe(false);
});

// ---- duplicates ----

test('duplicates_threeReasonsAndNotDuplicates', () => {
  const box = [
    copyRecipe(recipe('1', 'Chili', ['1 lb beef']), { sourceUrl: 'https://www.a.com/chili' }),
    copyRecipe(recipe('2', 'Best Chili Ever', ['9 beans']), { sourceUrl: 'http://a.com/chili/#x' }),
    recipe('3', 'Banana Bread', ['2 bananas', '2 cups flour', '1 egg']),
    recipe('4', 'banana bread!', ['1 lemon']),
    recipe('5', 'Easy Tomato Soup', ['4 tomatoes', '1 onion', '1 cup cream']),
    recipe('6', 'Tomato Soup', ['tomatoes', 'onion', 'cream']),
    copyRecipe(recipe('7', 'Plain Toast', ['1 slice bread']), { sourceUrl: 'https://a.com/' }),
    copyRecipe(recipe('8', 'Lemon Water', ['1 lemon']), { sourceUrl: 'https://a.com' }),
  ];
  const groups = DuplicateFinder.groups(box);
  expect(Object.fromEntries(groups.map((g) => [duplicateGroupKey(g), g.reason]))).toEqual({
    '1|2': 'SAME_SOURCE_URL',
    '3|4': 'SAME_TITLE',
    '5|6': 'SIMILAR_TITLE_AND_INGREDIENTS',
  });
  expect(groups.find((g) => duplicateGroupKey(g) === '3|4')!.recipes[0]!.id).toBe('3');
  expect(DuplicateFinder.groups(box, new Set([DuplicateFinder.pairKey('4', '3')]))).toHaveLength(2);
});

test('duplicates_queryPagesAreDifferentRecipes', () => {
  const a = copyRecipe(recipe('1', 'Soup', ['1 leek']), { sourceUrl: 'https://a.com/r?id=1' });
  const b = copyRecipe(recipe('2', 'Cake', ['1 egg']), { sourceUrl: 'https://a.com/r?id=2' });
  expect(DuplicateFinder.groups([a, b])).toEqual([]);
});

test('duplicates_mergeKeepsEverythingPersonal', () => {
  const real = tempPhoto();
  const keep = copyRecipe(recipe('1', 'Chili', ['1 lb beef']), { photo: '/gone/x.jpg', tags: ['Spicy'], courses: ['DINNER'], notes: 'Mine', cookedCount: 1, createdAt: 9 });
  const other = copyRecipe(recipe('2', 'Chili', ['1 can beans']), {
    photo: real, tags: ['spicy', 'Beans'], courses: ['LUNCH'], favorite: true, rating: 5, notes: 'Theirs', cookedCount: 2, createdAt: 4,
  });
  const m = DuplicateFinder.merge(keep, [other]);
  expect(m.ingredients).toBe(keep.ingredients);
  expect(m.tags).toEqual(['Spicy', 'Beans']);
  expect(m.courses).toEqual(['LUNCH', 'DINNER']);
  expect(m.favorite).toBe(true);
  expect(m.rating).toBe(5);
  expect(m.notes).toBe('Mine\n\nTheirs');
  expect(m.photo).toBe(real);
  expect(m.cookedCount).toBe(3);
  expect(m.createdAt).toBe(4);
});

// ---- pantry ----

const item = (id: string, name: string, f = 1.0, c: PantryCategory = 'SPICES', note: string | null = null): PantryItem =>
  withFraction(pantryItem(id, name, { category: c, note }), f);

test('pantry_mergesPluralsCaseAndOrderKeepingTheFuller', () => {
  const m = PantryTidy.merges([
    item('x', 'EGGS', 0.2, 'FRIDGE', 'Use by Thu'),
    item('y', 'egg', 0.9, 'FRIDGE'),
    item('p', 'Paprika (smoked)', 1.0),
    item('starter-smoked-paprika', 'Smoked paprika', 0.3),
  ]);
  expect(m).toHaveLength(2);
  const egg = m.find((it) => pantryMergeKey(it) === 'x|y')!.merged;
  // Todd (2026-12-01): duplicates become containers, each keeping its own amount (no longer only the fuller one).
  expect(egg.containers).toEqual([0.2, 0.9]);
  expect(egg.level).toBe('FULL');
  expect(egg.note).toBe('Use by Thu');
  const paprika = m.find((it) => pantryMergeKey(it) !== 'x|y')!;
  expect(paprika.merged.id).toBe('starter-smoked-paprika');
  expect(paprika.merged.fraction).toBeCloseTo(1.0, 9);
  expect(pantryMergeRemoved(paprika).map((it) => it.id)).toEqual(['p']);
});

test('pantry_neverMergesVariants', () => {
  const names = [
    'Smoked paprika', 'Sweet paprika', 'Paprika', 'Black pepper', 'White pepper', 'Pepper', 'Ground ginger',
    'Ginger', 'Fresh ginger', 'Salted butter', 'Unsalted butter', 'Butter', 'Sea salt', 'Kosher salt',
    'Chili powder', 'Chili flakes', 'Brown sugar', 'Sugar', 'Baking soda', 'Baking powder',
  ];
  expect(PantryTidy.merges(names.map((n, i) => item(`${i}`, n)))).toEqual([]);
});

test('pantry_freshAndShelfStayApart', () => {
  const all = [item('1', 'Ginger'), item('2', 'Ginger', 1.0, 'PRODUCE'), item('3', 'ginger', 1.0, 'OTHER')];
  expect(PantryTidy.merges(all)).toEqual([]);
  expect(PantryTidy.merges([all[0]!, all[2]!])).toHaveLength(1);
});

// ---- photos ----

test('photos_missingFileIsNoPhoto', () => {
  const real = tempPhoto();
  expect(RecipePhotos.usable('/data/user/0/app/files/recipe-photos/gone.jpg')).toBeNull();
  expect(RecipePhotos.usable('file:///data/gone.jpg')).toBeNull();
  expect(RecipePhotos.usable(null)).toBeNull();
  expect(RecipePhotos.usable(real)).toBe(real);
  for (const it of ['https://a.com/x.jpg', 'android.resource://p/drawable/x']) {
    expect(RecipePhotos.usable(it)).toBe(it);
    expect(RecipePhotos.isLocal(it)).toBe(false);
  }
});

test('photos_afterSync', () => {
  const real = tempPhoto();
  const dead = '/other/phone.jpg';
  expect(RecipePhotos.afterSync(real, dead)).toBe(real);
  expect(RecipePhotos.afterSync(real, null)).toBe(real);
  expect(RecipePhotos.afterSync(real, 'https://a/x.jpg')).toBe(real);
  expect(RecipePhotos.afterSync('https://a/x.jpg', dead)).toBe('https://a/x.jpg');
  expect(RecipePhotos.afterSync('https://a/x.jpg', 'https://a/y.jpg')).toBe('https://a/y.jpg');
  expect(RecipePhotos.afterSync('https://a/x.jpg', null)).toBeNull();
  expect(RecipePhotos.afterSync(dead, 'https://a/x.jpg')).toBe('https://a/x.jpg');
});
