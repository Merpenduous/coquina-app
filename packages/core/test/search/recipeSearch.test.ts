// Twins of coquina_flutter test/domain/search/recipe_search_test.dart (Kotlin RecipeSearchTest.kt's 7 tests plus the
// Dart JVM-probe checks), recipe_filters_test.dart, library_filters_test.dart and library_sort_test.dart. The protein
// test's JSON round trip is left out until Recipe JSON writing is ported (sync).
import { beforeEach, describe, expect, test } from 'vitest';
import { copyRecipe, recipe, type Course, type Recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { DietTags, SearchText } from '../../src/search/dietTags';
import { EASE_LEVELS, EaseLevels, LIBRARY_SORTS, LibrarySorts, ProteinGuess, sortRecipes, TimeBuckets } from '../../src/search/libraryFilters';
import {
  IngredientKeys,
  RecipeFilters,
  RecipeFinder,
  RecipeSearchIndex,
  RecipeSearchQueries,
  type RecipeFilter,
  type RecipeSearchQuery,
  type SearchField,
} from '../../src/search/recipeSearch';

const q = (f: Partial<RecipeSearchQuery> = {}): RecipeSearchQuery => ({ ...RecipeSearchQueries.empty, ...f });
const queryToString = (x: RecipeSearchQuery): string =>
  `RecipeSearchQuery(text=${x.text}, fields=[${x.fields.join(', ')}], filters=[${x.filters.map(RecipeFilters.toString).join(', ')}])`;
const filtersKey = (fs: readonly RecipeFilter[]): string[] => fs.map(RecipeFilters.toString);

let index: RecipeSearchIndex;
let finder: RecipeFinder;
beforeEach(() => {
  index = new RecipeSearchIndex();
  finder = new RecipeFinder(index);
});

describe('RecipeSearchTest', () => {
  const soup = recipe('soup', 'Crème Brûlée Soup', {
    description: 'Velvety',
    tags: ['Italian', 'weeknight'],
    courses: ['LUNCH'],
    ingredients: [ingredient('2 jalapeños, diced', { name: 'jalapeños', section: 'For the base' })],
    steps: [step('Simmer gently.', { detail: 'low flame' })],
    notes: "Grandma's favourite",
    sourceName: 'Smitten Pan',
    sourceUrl: 'https://www.tastysite.test/recipes/zucchini-x',
    favorite: true,
    totalMinutes: 20,
  });
  const stew = recipe('stew', 'Beef Stew', { tags: ['Winter'], courses: ['DINNER'], ingredients: [ingredient('1 lb beef', { name: 'beef' })], totalMinutes: 90 });
  const box = [soup, stew];
  const ids = (text: string, fields: SearchField[] = []): string[] => finder.find(box, q({ text, fields })).visible.map((r) => r.id);

  test('everyFieldIsSearched', () => {
    for (const it of ['creme', 'jalapenos', 'base', 'simmer', 'flame', 'italian', 'lunch', 'grandmas', "grandma's", 'velvety', 'smitten', 'tastysite']) {
      expect(ids(it), it).toEqual(['soup']);
    }
    expect(ids('zucchini')).toEqual([]);
  });

  test('caseAccentsAndPunctuation', () => {
    expect(ids('  CREME  brulee ')).toEqual(['soup']);
    expect(ids('CRÈME')).toEqual(['soup']);
    expect(ids('grandma’s')).toEqual(['soup']);
    expect(SearchText.fold('Straße-Œuf')).toBe('strasse oeuf');
    expect(ids('   ')).toHaveLength(2);
    expect(ids('!!')).toHaveLength(2);
  });

  test('allWordsMustMatch_inAnyFieldAndOrder', () => {
    expect(ids('simmer italian creme')).toEqual(['soup']);
    expect(ids('simmer beef')).toEqual([]);
  });

  test('ticksLimitTheFields', () => {
    expect(ids('beef', ['INGREDIENTS'])).toEqual(['stew']);
    expect(ids('stew', ['NAME'])).toEqual(['stew']);
    expect(ids('stew', ['INGREDIENTS'])).toEqual([]);
    expect(ids('jalapenos', ['NAME'])).toEqual([]);
    expect(ids('simmer', ['NAME', 'INGREDIENTS'])).toEqual([]);
    expect(ids('creme jalapenos', ['NAME', 'INGREDIENTS'])).toEqual(['soup']);
    expect(ids('creme jalapenos', ['NAME'])).toEqual([]);
  });

  test('filtersCombineWithSearch', () => {
    const f = (text: string, filters: RecipeFilter[]): string[] => finder.find(box, q({ text, filters })).visible.map((r) => r.id);
    expect(f('', [RecipeFilters.byCourse('LUNCH'), RecipeFilters.byCourse('DINNER')])).toEqual(['soup', 'stew']);
    expect(f('', [RecipeFilters.byCourse('LUNCH'), RecipeFilters.byCourse('DINNER'), RecipeFilters.favorites])).toEqual(['soup']);
    expect(f('', [RecipeFilters.under30])).toEqual(['soup']);
    expect(f('beef', [RecipeFilters.tag('winter')])).toEqual(['stew']);
    expect(f('beef', [RecipeFilters.under30])).toEqual([]);
  });

  test('aChangedRecipeIsReadAgain_othersAreNot', () => {
    ids('x');
    expect(index.buildCount).toBe(2);
    ids('y');
    ids('z');
    expect(index.buildCount).toBe(2);
    const renamed = copyRecipe(stew, { title: 'Goulash' });
    expect(finder.find([soup, renamed], q({ text: 'goulash' })).visible.map((r) => r.id)).toEqual(['stew']);
    expect(index.buildCount).toBe(3);
  });

  test('theListAndItsChipsNeedNoSearchText_aSearchWithWordsMakesIt', () => {
    // Drawing the box, its chips and a filter by ingredient reads no recipe's steps.
    const drawn = finder.find(box, RecipeSearchQueries.empty);
    expect(drawn.visible.length).toBe(box.length);
    expect(drawn.ingredientChips.length).toBeGreaterThan(0);
    finder.find(box, q({ filters: [drawn.ingredientChips[0]!.filter, RecipeFilters.favorites] }));
    expect(index.buildCount).toBe(0);
    finder.find(box, q({ text: 'x' }));
    expect(index.buildCount).toBe(box.length);
  });

  test('warmFromMakesTheTextAFewRecipesAtATime_andSkipsWhatIsMade', () => {
    const many = Array.from({ length: 10 }, (_, n) => recipe(`w${n}`, `Dish ${n}`, { steps: [step('Stir.')] }));
    index.warmFrom(many, 7, 1); // one in the middle is already made
    expect(index.buildCount).toBe(1);
    let at = 0;
    const stops: number[] = [];
    while (at < many.length) stops.push((at = index.warmFrom(many, at, 4)));
    expect(stops).toEqual([4, 9, 10]);
    expect(index.buildCount).toBe(10);
    expect(index.warmFrom(many, 0, 4)).toBe(10); // nothing left: straight to the end
    finder.find(many, q({ text: 'stir' }));
    expect(index.buildCount).toBe(10);
  });

  test('bigBoxAnswersQuickly', () => {
    const words = ['chicken', 'garlic', 'simmer', 'crème', 'parsley', 'onion', 'stir', 'bake', 'lemon', 'pepper'];
    const big = Array.from({ length: 2000 }, (_, n) =>
      recipe(`r${n}`, `Recipe ${n} ${words[n % 10]}`, {
        tags: [words[n % 7]!],
        ingredients: Array.from({ length: 14 }, (_, it) => ingredient(`${it} cups ${words[(n + it) % 10]} number ${n}`, { name: words[(n + it) % 10]! })),
        steps: Array.from({ length: 10 }, (_, it) => step(`Then ${words[(n * it) % 10]} for ${it} minutes until it is golden and smells right, turning the pan now and then.`)),
      }),
    );
    index.warm(big);
    const built = index.buildCount;
    finder.find(big, q({ text: 'warm up' }));
    const t0 = performance.now();
    let n = 0;
    const typed = 'parsley golden 1999';
    for (let i = 0; i < typed.length; i++) n += finder.find(big, q({ text: typed.substring(0, i + 1) })).visible.length;
    const perLetter = (performance.now() - t0) / 19;
    expect(index.buildCount).toBe(built);
    expect(n).toBeGreaterThan(0);
    expect(perLetter).toBeLessThan(100);
    const hit = finder.find(big, q({ text: '1999 golden' })).visible;
    expect(hit.map((r) => r.id)).toEqual(['r1999']);
  });
});

describe('JVM probe checks', () => {
  test('fold matches the JVM', () => {
    for (const [input, expected] of FOLD_CASES) expect(SearchText.fold(input), JSON.stringify(input)).toBe(expected);
  });

  test('words matches the JVM', () => {
    expect(SearchText.words('  Crème brûlée, CRÈME   brulee!! ')).toEqual(['creme', 'brulee']);
    expect(SearchText.words('')).toEqual([]);
    expect(SearchText.words("Grandma's   'best'")).toEqual(['grandmas', 'best']);
  });

  test('listKey and toString match the JVM', () => {
    let x = q({ text: ' Crème  BRULEE crème ' });
    x = RecipeSearchQueries.toggleField(x, 'NAME');
    x = RecipeSearchQueries.toggleField(x, 'INGREDIENTS');
    for (const f of [RecipeFilters.under30, RecipeFilters.tag('Winter'), RecipeFilters.byCourse('LUNCH'), RecipeFilters.favorites]) x = RecipeSearchQueries.toggle(x, f);
    expect(RecipeSearchQueries.listKey(x)).toBe('[creme, brulee][INGREDIENTS, NAME][ByCourse(course=LUNCH), Favorites, Tag(name=Winter), Under30]');
    expect(queryToString(x)).toBe('RecipeSearchQuery(text= Crème  BRULEE crème , fields=[NAME, INGREDIENTS], filters=[Under30, Tag(name=Winter), ByCourse(course=LUNCH), Favorites])');
    const off = RecipeSearchQueries.toggleField(RecipeSearchQueries.toggle(x, RecipeFilters.under30), 'NAME');
    expect(queryToString(off)).toBe('RecipeSearchQuery(text= Crème  BRULEE crème , fields=[INGREDIENTS], filters=[Tag(name=Winter), ByCourse(course=LUNCH), Favorites])');
    expect(RecipeSearchQueries.listKey(RecipeSearchQueries.empty)).toBe('[][][]');
  });

  test('chips: most common tags, then the selected ones', () => {
    const r = (id: string, tags: string[]): Recipe => recipe(id, `T ${id}`, { tags });
    const tagBox = [
      r('1', ['Winter', ' winter ', 'Soup']), r('2', ['soup', 'Quick']), r('3', ['Quick', 'Zesty', 'apple']),
      r('4', ['Banana', 'cherry', 'Date', 'quick']), r('5', ['', '  ', 'Eel']),
    ];
    const res = finder.find(tagBox, q({ filters: [RecipeFilters.tag('winter'), RecipeFilters.tag('Fig'), RecipeFilters.tag('Quick')] }));
    expect(res.chips.map((c) => `${c.label}:${c.selected}`)).toEqual([
      'Favorites:false', 'Quick:true', 'Soup:false', 'apple:false', 'Banana:false', 'cherry:false', 'Date:false', 'winter:true', 'Fig:true', 'Under 30:false',
    ]);
    expect(res.courseChips.map((c) => `FilterChipUi(filter=${RecipeFilters.toString(c.filter)}, label=${c.label}, selected=${c.selected})`)).toEqual([
      'FilterChipUi(filter=ByCourse(course=BREAKFAST), label=Breakfast, selected=false)',
      'FilterChipUi(filter=ByCourse(course=LUNCH), label=Lunch, selected=false)',
      'FilterChipUi(filter=ByCourse(course=DINNER), label=Dinner, selected=false)',
      'FilterChipUi(filter=ByCourse(course=SNACKS), label=Snacks, selected=false)',
    ]);
    expect(res.visible.map((x) => x.id)).toEqual(['1', '2', '3', '4']);
    expect(finder.find(null, RecipeSearchQueries.empty).all).toBeNull();
    expect(finder.find(null, RecipeSearchQueries.empty).chips).toHaveLength(2);
  });
});

describe('caches never change answers', () => {
  const stew = recipe('stew', 'Beef Stew', { ingredients: [ingredient('1 lb beef', { name: 'beef' })] });
  test('the tag chips follow a list changed in place', () => {
    const mutable = [recipe('a', 'A', { tags: ['One'] })];
    expect(finder.find(mutable, RecipeSearchQueries.empty).chips.map((c) => c.label)).toEqual(['Favorites', 'One', 'Under 30']);
    mutable[0] = recipe('a', 'A', { tags: ['Two'] });
    expect(finder.find(mutable, RecipeSearchQueries.empty).chips.map((c) => c.label)).toEqual(['Favorites', 'Two', 'Under 30']);
  });
  test('the same id in another box is read on its own', () => {
    const other = copyRecipe(stew, { boxId: 'group-1', title: 'Chili' });
    expect(finder.find([stew, other], q({ text: 'chili' })).visible).toEqual([other]);
    expect(finder.find([stew, other], q({ text: 'stew' })).visible).toEqual([stew]);
    expect(index.buildCount).toBe(2);
  });
});

describe('Filters panel: course, diet, ingredient (1.0.19)', () => {
  const ing = (name: string) => ingredient(`1 ${name}`, { name });
  const pancakes = recipe('pancakes', 'Pancakes', {
    courses: ['BREAKFAST'], tags: ['gluten free', 'Quick'],
    ingredients: [ingredient('2 Large Eggs', { name: 'Large Eggs' }), ingredient('1 cup milk', { name: 'milk' })],
  });
  const salad = recipe('salad', 'Tomato Salad', { courses: ['LUNCH'], tags: ['Vegan', 'GLUTENFREE', 'Keto'], ingredients: [ing('ripe tomatoes'), ing('olive oil'), ing('water')] });
  const stew = recipe('stew', 'Beef Stew', { courses: ['DINNER'], tags: ['Winter'], favorite: true, ingredients: [ing('beef'), ing('tomato'), ing('egg')] });
  const untagged = recipe('beans', 'Rice and Beans', { courses: ['DINNER'], ingredients: [ing('rice'), ing('black beans')] });
  const box = [pancakes, salad, stew, untagged];
  const ids = (filters: RecipeFilter[], text = ''): string[] => finder.find(box, q({ text, filters })).visible.map((r) => r.id);

  test('spellings are one diet: case, hyphen, space, underscore', () => {
    for (const s of ['Gluten-free', 'gluten free', 'GLUTENFREE', 'Gluten_Free', ' gluten - free ']) expect(DietTags.key(s), s).toBe('glutenfree');
    expect(RecipeFilters.equals(RecipeFilters.diet('gluten free'), RecipeFilters.diet('Gluten-free'))).toBe(true);
    expect(RecipeFilters.equals(RecipeFilters.diet('Vegan'), RecipeFilters.diet('Vegetarian'))).toBe(false);
  });

  test('a diet matches only recipes tagged with it, never by ingredients', () => {
    expect(ids([RecipeFilters.diet('Gluten-free')])).toEqual(['pancakes', 'salad']);
    expect(ids([RecipeFilters.diet('Vegan')])).toEqual(['salad']);
    expect(ids([RecipeFilters.diet('Dairy-free')])).toEqual([]);
    expect(ids([RecipeFilters.diet('Vegetarian')])).toEqual([]);
  });

  test('diet-like tags', () => {
    for (const t of ['Keto', 'nut-free', 'Egg Free', 'Low-carb', 'paleo', 'Whole30', 'Vegetarian']) expect(DietTags.isDiet(t), t).toBe(true);
    for (const t of ['Winter', 'Quick', 'Italian', 'free', 'Dinner', '']) expect(DietTags.isDiet(t), t).toBe(false);
  });

  test('toggle adds once and removes every spelling, leaving other tags alone', () => {
    expect(DietTags.toggle(['Quick'], 'Vegan')).toEqual(['Quick', 'Vegan']);
    expect(DietTags.toggle(['gluten free', 'Quick', 'Gluten-Free'], 'Gluten-free')).toEqual(['Quick']);
    expect(DietTags.has(['dairy free'], 'Dairy-free')).toBe(true);
  });

  test("diet chips: built-in first, then the box's other diet tags; a diet tag is not also a tag chip", () => {
    const r = finder.find(box, q({ filters: [RecipeFilters.diet('vegan')] }));
    expect(r.dietChips.map((c) => `${c.label}:${c.selected}`)).toEqual([
      'Gluten-free:false', 'Dairy-free:false', 'Vegetarian:false', 'Vegan:true', 'Sugar-free:false', 'Low-carb:false', 'Keto:false',
    ]);
    expect(r.chips.filter((c) => c.filter.kind === 'Tag').map((c) => c.label)).toEqual(['Quick', 'Winter']);
  });

  test('a recipe matches by the normalised ingredient name', () => {
    expect(ids([RecipeFilters.ingredient('egg')])).toEqual(['pancakes', 'stew']);
    expect(ids([RecipeFilters.ingredient('tomato')])).toEqual(['salad', 'stew']);
    expect(ids([RecipeFilters.ingredient(IngredientKeys.keyOf('Black Beans'))])).toEqual(['beans']);
  });

  test('ingredient chips come from the box, most used first, without water', () => {
    const labels = finder.find(box, RecipeSearchQueries.empty).ingredientChips.map((c) => c.label);
    expect(labels.slice(0, 2)).toEqual(['Egg', 'Tomato']);
    expect(labels).toEqual(expect.arrayContaining(['Milk', 'Olive oil', 'Beef', 'Rice', 'Black bean']));
    expect(labels).not.toContain('Water');
  });

  test('a picked ingredient the box no longer has still shows, picked', () => {
    const r = finder.find(box, q({ filters: [RecipeFilters.ingredient('saffron')] }));
    expect(r.ingredientChips.at(-1)!.label).toBe('Saffron');
    expect(r.ingredientChips.at(-1)!.selected).toBe(true);
    expect(r.visible).toEqual([]);
  });

  test('within a kind any will do; across kinds all must hold', () => {
    expect(ids([RecipeFilters.byCourse('BREAKFAST'), RecipeFilters.byCourse('LUNCH')])).toEqual(['pancakes', 'salad']);
    expect(ids([RecipeFilters.ingredient('beef'), RecipeFilters.ingredient('rice')])).toEqual(['stew', 'beans']);
    expect(ids([RecipeFilters.diet('Vegan'), RecipeFilters.diet('Keto'), RecipeFilters.diet('gluten-free')])).toEqual(['pancakes', 'salad']);
    expect(ids([RecipeFilters.byCourse('BREAKFAST'), RecipeFilters.byCourse('LUNCH'), RecipeFilters.diet('Gluten-free'), RecipeFilters.ingredient('tomato')])).toEqual(['salad']);
    expect(ids([RecipeFilters.byCourse('DINNER'), RecipeFilters.diet('Vegan')])).toEqual([]);
    expect(ids([RecipeFilters.ingredient('egg'), RecipeFilters.favorites])).toEqual(['stew']);
    expect(ids([RecipeFilters.ingredient('egg')], 'pancakes')).toEqual(['pancakes']);
    expect(ids([RecipeFilters.tag('Quick'), RecipeFilters.tag('winter')])).toEqual(['pancakes', 'stew']);
  });

  test('the count is the number picked', () => {
    const none = q({ text: 'soup' });
    expect(RecipeSearchQueries.filterCount(none)).toBe(0);
    let three = RecipeSearchQueries.toggle(none, RecipeFilters.byCourse('LUNCH'));
    three = RecipeSearchQueries.toggle(three, RecipeFilters.diet('Vegan'));
    three = RecipeSearchQueries.toggle(three, RecipeFilters.ingredient('egg'));
    expect(RecipeSearchQueries.filterCount(three)).toBe(3);
    expect(RecipeSearchQueries.filterCount(RecipeSearchQueries.toggle(three, RecipeFilters.diet('vegan')))).toBe(2);
  });

  test('filters are remembered as wires and read back', () => {
    const all = [RecipeFilters.favorites, RecipeFilters.under30, RecipeFilters.tag('Winter'), RecipeFilters.byCourse('SNACKS'), RecipeFilters.diet('Gluten-free'), RecipeFilters.ingredient('roma tomato')];
    const saved = RecipeFilters.encodeAll(all);
    const back = RecipeFilters.decodeAll(saved);
    expect(filtersKey(back)).toEqual(filtersKey(all));
    const diet = back.find((f) => f.kind === 'Diet');
    expect(diet?.kind === 'Diet' ? diet.name : null).toBe('Gluten-free');
    expect(filtersKey(RecipeFilters.decodeAll('["course:BRUNCH","nonsense","diet:","favorites"]'))).toEqual(['Favorites']);
    expect(RecipeFilters.decodeAll('not json')).toEqual([]);
    expect(RecipeFilters.decodeAll(null)).toEqual([]);
  });
});

describe('Library filters (1.0.39)', () => {
  const r = (title: string, ingredients: string[], f: { total?: number; prep?: number; cook?: number; ease?: number } = {}): Recipe =>
    recipe(`id-${title}`, title, {
      ingredients: ingredients.map((i) => IngredientParser.parse(i)),
      totalMinutes: f.total ?? null, prepMinutes: f.prep ?? null, cookMinutes: f.cook ?? null, easeRating: f.ease ?? null,
    });

  test('ease folds into three levels; a pick writes 1, 3 or 5', () => {
    expect([null, 1, 2, 3, 4, 5].map((e) => EaseLevels.of(e))).toEqual([null, 'effort', 'effort', 'medium', 'easy', 'easy']);
    for (const l of EASE_LEVELS) expect(EaseLevels.of(EaseLevels.stored(l))).toBe(l);
  });

  test('time: under 30 quick, 30 to 60 average, over 60 long; prep + cook when there is no total', () => {
    expect(TimeBuckets.of(r('a', [], { total: 29 }))).toBe('quick');
    expect(TimeBuckets.of(r('a', [], { total: 30 }))).toBe('average');
    expect(TimeBuckets.of(r('a', [], { total: 60 }))).toBe('average');
    expect(TimeBuckets.of(r('a', [], { total: 61 }))).toBe('long');
    expect(TimeBuckets.of(r('a', [], { prep: 20, cook: 25 }))).toBe('average');
    expect(TimeBuckets.of(r('a', []))).toBeNull();
  });

  test('protein: guessed from the title and ingredients; eggs in baking do not count', () => {
    expect(ProteinGuess.of(r('Lemon chicken', ['2 chicken breasts', '1 lemon']))).toBe('Chicken');
    expect(ProteinGuess.of(r('Shrimp tacos', ['1 lb shrimp', '8 tortillas']))).toBe('Seafood');
    expect(ProteinGuess.of(r('Weeknight dinner', ['1 lb salmon fillets']))).toBe('Fish');
    expect(ProteinGuess.of(r('Chili', ['1 lb ground beef', '1 can kidney beans']))).toBe('Beef');
    expect(ProteinGuess.of(r('Dal', ['1 cup red lentils']))).toBe('Beans and lentils');
    expect(ProteinGuess.of(r('Vanilla cake', ['2 cups flour', '1 cup sugar', '3 eggs']))).toBe('Vegetarian');
    expect(ProteinGuess.of(r('Scrambled eggs', ['3 eggs', 'butter']))).toBe('Eggs');
    expect(ProteinGuess.of(r('Breakfast', ['2 eggs', '1 tomato']))).toBe('Eggs');
    expect(ProteinGuess.of(r('Garden salad', ['1 head lettuce']))).toBe('Vegetarian');
  });

  test('a protein the cook picked wins over the guess', () => {
    const soup = r('Bean soup', ['1 can beans', '1 ham hock']);
    expect(ProteinGuess.of(soup)).toBe('Pork');
    const picked = copyRecipe(soup, { protein: 'Beans and lentils' });
    expect(ProteinGuess.of(picked)).toBe('Beans and lentils');
    expect(ProteinGuess.guess(picked)).toBe('Pork');
    expect(ProteinGuess.of(copyRecipe(soup, { protein: 'Unicorn' }))).toBe('Pork');
  });

  test('they search with the other filters, and are never saved', () => {
    const box = [
      r('Lemon chicken', ['chicken'], { total: 25, ease: 5 }),
      r('Pot roast', ['beef chuck roast'], { total: 180, ease: 2 }),
      r('Chicken stew', ['chicken thighs'], { total: 90, ease: 3 }),
    ];
    const titles = (x: RecipeSearchQuery): string[] => finder.find(box, x).visible.map((y) => y.title);
    const chicken = RecipeSearchQueries.setOne(RecipeSearchQueries.empty, 'Protein', RecipeFilters.protein('Chicken'));
    expect(titles(chicken)).toEqual(['Lemon chicken', 'Chicken stew']);
    expect(titles(RecipeSearchQueries.setOne(chicken, 'Time', RecipeFilters.time('long')))).toEqual(['Chicken stew']);
    expect(titles(RecipeSearchQueries.setOne(chicken, 'Ease', RecipeFilters.ease('easy')))).toEqual(['Lemon chicken']);
    const beef = RecipeSearchQueries.setOne(chicken, 'Protein', RecipeFilters.protein('Beef'));
    expect(filtersKey(beef.filters)).toEqual(['Protein(name=Beef)']);
    expect(RecipeSearchQueries.setOne(beef, 'Protein', null).filters).toEqual([]);
    const all = [RecipeFilters.tag('Soup'), ...beef.filters];
    expect(filtersKey(RecipeFilters.decodeAll(RecipeFilters.encodeAll(all)))).toEqual(['Tag(name=Soup)']);
    expect(RecipeSearchQueries.filterCount(q({ filters: all }))).toBe(2);
    expect(RecipeSearchQueries.filterCount(q({ filters: [...all, RecipeFilters.favorites] }))).toBe(2);
  });

  test('several proteins from the Filters sheet mean any of them, still ANDed with the rest', () => {
    const box = [
      r('Lemon chicken', ['chicken'], { total: 25, ease: 5 }),
      r('Pot roast', ['beef chuck roast'], { total: 180, ease: 2 }),
      r('Baked salmon', ['salmon'], { total: 20, ease: 5 }),
    ];
    const titles = (x: RecipeSearchQuery): string[] => finder.find(box, x).visible.map((y) => y.title);
    const two = RecipeSearchQueries.toggle(RecipeSearchQueries.toggle(RecipeSearchQueries.empty, RecipeFilters.protein('Chicken')), RecipeFilters.protein('Fish'));
    expect(titles(two)).toEqual(['Lemon chicken', 'Baked salmon']);
    expect(titles(RecipeSearchQueries.setOne(two, 'Ease', RecipeFilters.ease('effort')))).toEqual([]);
    expect(titles(RecipeSearchQueries.toggle(two, RecipeFilters.protein('Chicken')))).toEqual(['Baked salmon']);
    expect(filtersKey(RecipeSearchQueries.setOne(two, 'Protein', RecipeFilters.protein('Beef')).filters)).toEqual(['Protein(name=Beef)']);
    expect(RecipeFilters.encodeAll(two.filters)).toBe('[]');
  });
});

describe('Library sort (1.0.2)', () => {
  const r = (id: string, title: string, f: { rating?: number; total?: number } = {}): Recipe =>
    recipe(id, title, { rating: f.rating ?? null, totalMinutes: f.total ?? null });
  const box = [r('1', 'banana bread', { rating: 3, total: 70 }), r('2', 'Apple pie', { total: 90 }), r('3', 'chili', { rating: 5 }), r('4', 'Biscuits', { rating: 5, total: 25 }), r('5', 'Zucchini fritters', { rating: 3, total: 0 })];
  const ids = (rs: readonly Recipe[]): string[] => rs.map((x) => x.id);

  test('recent keeps the box order', () => {
    expect(sortRecipes(box, 'recent')).toBe(box);
    expect(LibrarySorts.fromWire(null)).toBe('recent');
    expect(LibrarySorts.fromWire('nonsense')).toBe('recent');
  });
  test('A-Z ignores case', () => expect(ids(sortRecipes(box, 'alphabetical'))).toEqual(['2', '1', '4', '3', '5']));
  test('stars high to low, unrated last, ties keep the box order', () => expect(ids(sortRecipes(box, 'stars'))).toEqual(['3', '4', '1', '5', '2']));
  test('stars can come from elsewhere', () => {
    const avg = new Map([['2', 4.5]]);
    expect(ids(sortRecipes(box, 'stars', (x) => avg.get(x.id) ?? null))[0]).toBe('2');
  });
  test('cook time short to long, no time (or 0) last', () => expect(ids(sortRecipes(box, 'cookTime'))).toEqual(['4', '1', '2', '3', '5']));
  test('wire names round-trip', () => {
    for (const s of LIBRARY_SORTS) expect(LibrarySorts.fromWire(LibrarySorts.wire(s))).toBe(s);
  });
});

/** (input, SearchText.fold(input) on JDK 21), from the Dart port's JVM probe. */
const FOLD_CASES: readonly [string, string][] = [
  ['Crème Brûlée Soup', 'creme brulee soup'], ['Straße-Œuf', 'strasse oeuf'], ['İstanbul', 'istanbul'],
  ['jalapeño', 'jalapeno'], ['sauté', 'saute'], ['ÆØÅ æøå', 'aeoa aeoa'], ['Łódź', 'lodz'],
  ['Đorđe', 'dorde'], ['ıi', 'ii'], ['ﬁsh', 'ﬁsh'], ['ẞ', 'ss'], ['Ǆ', 'ǆ'], ['ǅ', 'ǆ'],
  ['Ω', 'ω'], ['ΆΣ ΟΔΟΣ', 'ασ οδοσ'], ['Ⅻ', ''], ['½', ''],
  ['٣', '٣'], ['１２３', '１２３'], ['Ｃａｆé', 'ｃａｆe'], ['🍲 soup', 'soup'],
  ['𝐀bc', 'bc'], ['á', 'a'], ['e⃝', 'e'], ['ñ', 'n'], [' nbsp thin', 'nbsp thin'], ['tab\u0009new\u000Aline', 'tab new line'],
  ["rock 'n' roll", 'rock n roll'], ['don`t', 'dont'], ['itʼs', 'its'], ['a‘b’c', 'abc'], ['C++ & C#', 'c c'], ['  lead trail  ', 'lead trail'],
  ['---', ''], ['', ''], ['Ǳ', 'ǳ'], ['ŉ', 'ŉ'], ['Ȃ', 'a'], ['Ⓐ', ''], ['Ꭰ', 'ꭰ'], ['Ა', 'ა'],
  ['ǰ', 'j'], ['Å', 'a'], ['K', 'k'], ['ﬀ', 'ﬀ'], ['ǈ', 'ǉ'], ['Ϊ́', 'ι'], ['Phở', 'pho'],
  ['Tiếng Việt', 'tieng viet'], ['한국어', '한국어'], ['がぎ', 'かき'],
  ['नमस्ते', 'नमसत'], ['ภาษาไทย', 'ภาษาไทย'],
  ['مَرْحَبًا', 'مرحبا'], ['שָׁלוֹם', 'שלום'],
  ['ʼ', ''], ['Ŀ', 'ŀ'], ['Ø̈', 'o'], ['Йогурт', 'иогурт'],
  ['Ёлка', 'елка'], ['Ğ', 'g'], ['ð', 'ð'], ['Þ', 'þ'], ['ŋ', 'ŋ'],
  ['\uD800x', 'x'], ['x\uDC00', 'x'], ['ABC def', 'abc def'], ["Grandma's favourite", 'grandmas favourite'], ['1/2 cup', '1 2 cup'],
  ['100% Whole-Wheat', '100 whole wheat'], ["Mac 'n' Cheese", 'mac n cheese'], ['PIÑA COLADA', 'pina colada'], ['Ñandú', 'nandu'],
  ['Crêpes Suzette', 'crepes suzette'], ['Smörgåsbord', 'smorgasbord'], ['Œufs à la neige', 'oeufs a la neige'],
  ['Ærøskøbing', 'aeroskobing'], ['Bánh mì', 'banh mi'], ['Käsespätzle', 'kasespatzle'], ['\u0000\u0007bell', 'bell'],
  ['a\u0085b', 'a b'], ['a﻿b', 'a b'], ['a​b', 'a b'], ['a­b', 'a b'], ['à́', 'a'], ['́lead', 'lead'],
  ['ǅungla', 'ǆungla'], ['ĲSSEL', 'ĳssel'], ['Ꝺ', 'ꝺ'], ['Ⴀ', 'ⴀ'], ['ǉ', 'ǉ'],
  ['ẞß', 'ssss'], ['ΐ', 'ι'], ['ﬃ', 'ﬃ'], ['Ꮳ', 'ꮳ'], ['ꭰ', 'ꭰ'],
];

// Todd (2026-12-01): "when I hit the filter and 'lunch' it doesn't find anything". URL and file imports write the site's
// category ("Lunch", "Lunch Recipes", "dinner ideas") into the tags and leave courses empty, so the Course chips found nothing.
describe('Course filter finds recipes whose course is only a tag', () => {
  const r = (id: string, tags: string[], courses: Course[] = []): Recipe => recipe(id, id, { tags, courses });
  const books = [
    r('wrap', ['Lunch', 'Quick']),
    r('sandwich', ['lunch recipes']),
    r('lunches', ['LUNCHES']),
    r('stored', [], ['LUNCH']),
    r('eggs', ['Brunch']),
    r('toast', ['Breakfast Ideas']),
    r('roast', ['Supper', 'Main Dish']),
    r('dip', ['Appetizers']),
    r('cookie', ['Snack']),
    r('party', ['Dinner Party']),
    r('swap', ['Breakfast for Dinner']),
    r('plain', ['Italian']),
  ];
  const found = (c: Course): string[] => finder.find(books, q({ filters: [RecipeFilters.byCourse(c)] })).visible.map((x) => x.id);

  test('Lunch', () => expect(found('LUNCH')).toEqual(['wrap', 'sandwich', 'lunches', 'stored']));
  test('Breakfast', () => expect(found('BREAKFAST')).toEqual(['eggs', 'toast']));
  test('Dinner', () => expect(found('DINNER')).toEqual(['roast']));
  test('Snacks', () => expect(found('SNACKS')).toEqual(['dip', 'cookie']));
});

// Todd (2026-12-02): "sounds good filter by people in family or group": the Filters sheet's Sounds good section.
describe('Sounds good filter', () => {
  const a = recipe('a', 'Apple Pie');
  const b = recipe('b', 'Beef Stew');
  const c = recipe('c', 'Corn Soup');
  const who = new Map([['a', new Set(['me'])], ['b', new Set(['sis', 'dad'])]]);
  const ids = (r: { visible: readonly Recipe[] }): string[] => r.visible.map((x) => x.id);

  test('a person: their Sounds good; several: any of them; Anyone: anybody\'s; with the other filters (AND)', () => {
    const me = RecipeFilters.soundsGood('me', 'You');
    expect(ids(finder.find([a, b, c], q({ filters: [me] }), who))).toEqual(['a']);
    expect(ids(finder.find([a, b, c], q({ filters: [RecipeFilters.soundsGood('sis', 'Sis'), RecipeFilters.soundsGood('dad', 'Dad')] }), who))).toEqual(['b']);
    expect(ids(finder.find([a, b, c], q({ filters: [me, RecipeFilters.soundsGood('dad', 'Dad')] }), who))).toEqual(['a', 'b']);
    expect(ids(finder.find([a, b, c], q({ filters: [RecipeFilters.soundsGood('*', 'Anyone')] }), who))).toEqual(['a', 'b']);
    expect(ids(finder.find([a, b, c], q({ text: 'stew', filters: [RecipeFilters.soundsGood('*', 'Anyone')] }), who))).toEqual(['b']);
    // without who said it, nothing gets through; without the filter, everything
    expect(ids(finder.find([a, b, c], q({ filters: [me] })))).toEqual([]);
    expect(ids(finder.find([a, b, c], q(), who))).toEqual(['a', 'b', 'c']);
  });

  test('counted on the Filters button, toggled like the rest, never saved', () => {
    const me = RecipeFilters.soundsGood('me', 'You');
    const on = RecipeSearchQueries.toggle(q(), me);
    expect(RecipeSearchQueries.has(on, RecipeFilters.soundsGood('me', 'someone else\'s label'))).toBe(true);
    expect(RecipeSearchQueries.filterCount(on)).toBe(1);
    expect(RecipeFilters.sessionOnly(me)).toBe(true);
    expect(RecipeFilters.encodeAll([me, RecipeFilters.favorites])).toBe('["favorites"]');
    expect(RecipeFilters.toString(me)).toBe('SoundsGood(uid=me)');
    expect(RecipeSearchQueries.toggle(on, me).filters).toEqual([]);
  });
});
