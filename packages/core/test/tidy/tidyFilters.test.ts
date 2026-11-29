// Twins of coquina_flutter test/domain/tidy/ai_json_depth_test.dart, tidy_filters_test.dart and
// adapt_precheck_test.dart (Todd's changes 1.0.22, 1.0.25, 1.0.35; not Kotlin parity).
import { describe, expect, test } from 'vitest';
import { copyRecipe, recipe as mkRecipe, type Recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { AdaptPreCheck } from '../../src/tidy/adapt';
import { CleanUpLogic, cleanedText } from '../../src/tidy/cleanUp';
import { AiJson, OrganizeLogic, organizeSuggestion, type AiAnswer, type OrganizeSuggestion } from '../../src/tidy/organize';
import { RecipeNumbers } from '../../src/tidy/recipeTextGuard';
import { TidyFilters } from '../../src/tidy/tidyFilters';

const recipe = (id: string, title: string, lines: string[], steps: string[] = ['Cook it.']): Recipe =>
  mkRecipe(id, title, { ingredients: lines.map((it) => IngredientParser.parse(it)), steps: steps.map((it) => step(it)) });

const okValue = (a: AiAnswer<OrganizeSuggestion[]>): OrganizeSuggestion[] => {
  if (a.kind !== 'ok') throw new Error(`expected Ok, got ${a.kind}`);
  return a.value;
};

describe('AiJson nesting limit (kotlinx 1.13 reads 400 levels, refuses 401)', () => {
  const nested = (depth: number, lenient = false): string => {
    let open = '{"a":';
    let close = '';
    for (let i = 2; i <= depth; i++) {
      open += i % 2 === 0 ? '[' : '{"k":';
      close += i % 2 === 0 ? ']' : '}';
    }
    return `${open}${lenient ? 'TRUE' : '1'}${close.split('').reverse().join('')}}`;
  };
  test('400 levels read, 401 are unreadable (strict text, the JSON.parse path)', () => {
    expect(AiJson.parseObject(nested(400))).not.toBeNull();
    expect(AiJson.parseObject(nested(401))).toBeNull();
  });
  test('the same limit on the kotlinx-style reader', () => {
    expect(AiJson.parseObject(nested(400, true))).not.toBeNull();
    expect(AiJson.parseObject(nested(401, true))).toBeNull();
  });
  test('very deep input is unreadable, not a stack overflow', () => {
    expect(AiJson.parseObject(nested(20000))).toBeNull();
    expect(AiJson.parseObject(nested(20000, true))).toBeNull();
  });
});

describe('TidyFilters', () => {
  test('trivialKey: the same text written another way is trivial; a real fix is not', () => {
    const trivial: [string, string][] = [
      ['1 1/2 cups flour', '1½ cups flour'], ['1-1/2 cups flour', '1 ½ cups flour'], ['1/2 c. flour', '½ cup flour'],
      ['1 T oil', '1 tbsp oil'], ['1 t salt', '1 tsp salt'], ['salt', 'Salt'], ['2 to 3 cups stock', '2–3 cups stock'],
      ['.5 cup milk', '1/2 cup milk'], ['Mix well', 'Mix well.'], ['2 tablespoons butter', '2 Tbsp. butter'],
    ];
    for (const [a, b] of trivial) expect(RecipeNumbers.isTrivialEdit(a, b), `${a} -> ${b}`).toBe(true);
    const real: [string, string][] = [
      ['two egs', '2 eggs'], ['1 cup suger', '1 cup sugar'], ['<b>Mix</b>', 'Mix'], ['&frac12; cup milk', '½ cup milk'],
      ['1. Mix.', 'Mix.'], ['1 cup flour', '2 cups flour'],
    ];
    for (const [a, b] of real) expect(RecipeNumbers.isTrivialEdit(a, b), `${a} -> ${b}`).toBe(false);
    expect(RecipeNumbers.isTrivialEdit('salt', 'salt')).toBe(false);
  });

  test('dropTrivial: format-only lines keep their original text; real fixes stay', () => {
    const r = recipe('m', 'choclate cake', ['1 1/2 c. flour', '2 egs'], ['mix well']);
    const kept = TidyFilters.dropTrivial(r, cleanedText('Chocolate cake', ['1½ cups flour', '2 eggs'], ['Mix well.'], ['Fixed.']));
    expect(kept.title).toBe('Chocolate cake');
    expect(kept.ingredients).toEqual(['1 1/2 c. flour', '2 eggs']);
    expect(kept.steps).toEqual(['mix well']);
    expect(kept.changes).toEqual([]);
    const real = cleanedText('Chocolate cake', ['1 1/2 c. flour', '2 eggs'], ['mix well'], ['Fixed spelling.']);
    expect(TidyFilters.dropTrivial(r, real)).toEqual(real);
    const allTrivial = TidyFilters.dropTrivial(r, cleanedText('Choclate Cake', ['1½ cups flour', '2 egs'], ['Mix well.'], []));
    expect(CleanUpLogic.diff(r, allTrivial)).toEqual([]);
  });

  test('isJunkTag: stop-words, single letters, numbers and punctuation', () => {
    for (const t of ['If', 'if', 'A', 'x', '12', '1/2', '--', '', '  ', 'And', 'The', 'With', 'If And', '3 C', '#1']) {
      expect(TidyFilters.isJunkTag(t), t).toBe(true);
    }
    for (const t of ['Chicken', 'Quick', 'Under 30', 'BBQ', "Mom's Favorites", 'Slow Cooker', 'Pie', 'Tex-Mex', 'Ox']) {
      expect(TidyFilters.isJunkTag(t), t).toBe(false);
    }
  });

  const two = [recipe('a', 'Chicken soup', ['1 chicken']), recipe('b', 'Gluten free muffins', ['2 cups flour'])];
  const reply = (rs: Record<string, unknown>[]): string => JSON.stringify({ recipes: rs });
  const entry = (id: string, f: { courses?: unknown[]; tags?: unknown[]; cuisine?: string } = {}): Record<string, unknown> => ({
    id, courses: f.courses ?? ['Dinner'], tags: f.tags ?? ['Quick'], cuisine: f.cuisine ?? '',
  });

  test('scrubOrganizeAnswer: a claim, a junk tag or an unknown course no longer refuses the batch', () => {
    const text = reply([
      entry('1', { tags: ['Vegan', 'If', 'Soup', '12'], cuisine: 'Keto', courses: ['Dinner', 'Brunch'] }),
      entry('2', { tags: ['Gluten-Free', 'Baking'] }),
    ]);
    expect(OrganizeLogic.parse(two, text).kind).toBe('refused');
    const ok = okValue(OrganizeLogic.parse(two, TidyFilters.scrubOrganizeAnswer(two, text)));
    expect(ok[0]!.tags).toEqual(['Soup']);
    expect(ok[0]!.cuisine).toBe('');
    expect(ok[0]!.courses).toEqual(['DINNER']);
    expect(ok[1]!.tags).toEqual(['Gluten-Free', 'Baking']);
  });

  test('scrubOrganizeAnswer: unknown ids dropped, left-out recipes filled in; non-JSON passes through', () => {
    expect(TidyFilters.scrubOrganizeAnswer(two, 'not json')).toBe('not json');
    expect(OrganizeLogic.parse(two, TidyFilters.scrubOrganizeAnswer(two, 'not json')).kind).toBe('refused');
    expect(OrganizeLogic.parse(two, TidyFilters.scrubOrganizeAnswer(two, reply([entry('1'), entry('9')]))).kind).toBe('ok');
    expect(okValue(OrganizeLogic.parse(two, TidyFilters.scrubOrganizeAnswer(two, reply([entry('1')]))))).toHaveLength(2);
  });

  test('applyOrganize: a junk tag the recipe already had goes', () => {
    const had = copyRecipe(two[0]!, { tags: ['If', 'Family', 'a'] });
    const s = organizeSuggestion('a', ['DINNER'], ['Soup'], '');
    expect(TidyFilters.applyOrganize(had, s, false).tags).toEqual(['Family', 'Soup']);
    expect(TidyFilters.applyOrganize(had, s, true).tags).toEqual(['Soup']);
  });

  test("Todd's feedback (1.0.35): a slip in an Organize answer no longer refuses the whole batch", () => {
    const batch = [
      mkRecipe('a', 'Chili', { ingredients: [ingredient('1 lb beef')] }),
      mkRecipe('b', 'Salsa', { ingredients: [ingredient('2 tomatoes')] }),
      mkRecipe('c', 'Pancakes', { ingredients: [ingredient('1 cup flour')] }),
    ];
    const answer =
      '{"recipes":[{"id":"1","courses":["Dinner"],"tags":"Beef","cuisine":"Texan"},' +
      '{"id":"2","courses":["Snacks"],"tags":["Dip"],"cuisine":""},{"id":"2","courses":["Lunch"],"tags":[],"cuisine":""},' +
      '{"id":"9","courses":["Dinner"],"tags":[],"cuisine":""}]}';
    expect(okValue(OrganizeLogic.parse(batch, TidyFilters.scrubOrganizeAnswer(batch, answer)))).toHaveLength(3);
  });
});

describe('AdaptPreCheck', () => {
  const r = (title: string, ingredients: string[] = ['1 onion']): Recipe =>
    mkRecipe('r', title, { ingredients: ingredients.map((i) => IngredientParser.parse(i)), steps: [step('Cook.')] });

  test('no dairy: a dish named for cheese, cream or custard is flagged', () => {
    for (const t of ['New York Cheesecake', 'Fettuccine Alfredo', 'Mac and cheese', 'Vanilla Custard', 'Crème Brûlée',
      'Panna cotta', 'Swiss Cheese Fondue', 'Homemade Ice Cream', 'Butter cookies']) {
      expect(AdaptPreCheck.flag(r(t), ['No dairy']), t).toBe('No dairy');
    }
    expect(AdaptPreCheck.flag(r('Cheesecake'), ['no milk'])).toBe('no milk');
    expect(AdaptPreCheck.flag(r('Cheesecake'), ['Less spicy', 'Dairy-free please'])).toBe('Dairy-free please');
  });

  test('no dairy: a recipe whose ingredients are mostly dairy is flagged even without a telling title', () => {
    expect(AdaptPreCheck.flag(r("Grandma's sauce", ['2 cups heavy cream', '1 cup parmesan', '4 tbsp butter', 'salt']), ['No dairy'])).toBe('No dairy');
    expect(AdaptPreCheck.flag(r('Tomato Soup', ['2 cans tomatoes', '1 cup cream', '1 onion', 'salt']), ['No dairy'])).toBeNull();
  });

  test('no eggs: meringue, custard, soufflé, quiche, egg dishes', () => {
    for (const t of ['Lemon Meringue Pie', 'Cheese Soufflé', 'Quiche Lorraine', 'Spanish Frittata', 'Deviled Eggs', 'Egg salad', 'Pavlova', 'Flan']) {
      expect(AdaptPreCheck.flag(r(t), ['No eggs']), t).toBe('No eggs');
    }
    expect(AdaptPreCheck.flag(r('Banana bread'), ['No eggs'])).toBeNull();
  });

  test('vegetarian swap: only when a meat IS the dish', () => {
    for (const t of ['Grilled Ribeye Steak', 'Smoked Brisket', 'Baby back ribs', 'Classic Meatloaf', 'Pulled pork sandwiches',
      'Roast chicken', 'Buffalo chicken wings', 'Pot roast']) {
      expect(AdaptPreCheck.flag(r(t), ['Vegetarian swap']), t).toBe('Vegetarian swap');
    }
    for (const t of ['Beef Chili', 'Chicken noodle soup', 'Lasagna', 'Tacos', "Shepherd's pie"]) {
      expect(AdaptPreCheck.flag(r(t), ['Vegetarian swap']), t).toBeNull();
    }
  });

  test('swaps, other preferences and ordinary dishes are never flagged', () => {
    expect(AdaptPreCheck.flag(r('Beef stew'), ['Use chicken instead of beef'])).toBeNull();
    expect(AdaptPreCheck.flag(r('Cheesecake'), ['Less sugar', 'No nuts'])).toBeNull();
    expect(AdaptPreCheck.flag(r('Steak'), ['Less spicy'])).toBeNull();
    expect(AdaptPreCheck.flag(r('Steak'), [])).toBeNull();
    expect(AdaptPreCheck.flag(r('Egg-fried rice'), ['Less salt'])).toBeNull();
  });
});
