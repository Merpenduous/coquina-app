// Twins of coquina_flutter test/domain/pantry/what_can_i_make_test.dart, cooking/make_time_test.dart and
// safety/content_filter_test.dart (Todd's changes 1.0.4, 1.0.29, 1.0.13). The what-can-I-make check against
// PantryLogic.canMake uses a small box here instead of the Dart BigBox helper.
import { describe, expect, test } from 'vitest';
import { MakeTime } from '../../src/cooking/makeTime';
import { copyRecipe, pantryItem, recipe, recipeEquals, recipeFromJson, recipeToJson, type PantryLevel } from '../../src/model/models';
import { PantryLogic } from '../../src/pantry/logic';
import { pantryMatchReady, WhatCanIMake } from '../../src/pantry/whatCanIMake';
import { IngredientParser } from '../../src/parse/parsing';
import { ProteinGuess } from '../../src/search/libraryFilters';
import { ContentFilter } from '../../src/safety/contentFilter';

describe('What can I make (1.0.4)', () => {
  const ing = (raw: string) => IngredientParser.parse(raw);
  const p = (name: string, level: PantryLevel = 'FULL') => pantryItem(name, name, { level });
  const pantry = [p('Flour'), p('Sugar', 'LOW'), p('Eggs'), p('Butter', 'OUT')];
  const easy = recipe('1', 'Easy', { ingredients: [ing('1 cup flour'), ing('1 egg'), ing('½ cup water')] });
  const sweet = recipe('5', 'Sweet', { ingredients: [ing('1 cup flour'), ing('1 cup sugar')] });
  const almost = recipe('2', 'Almost', { ingredients: [ing('1 cup flour'), ing('1 cup sugar'), ing('1 cup butter')] });
  const far = recipe('3', 'Far', { ingredients: [ing('1 lb beef'), ing('1 onion')] });
  const farther = recipe('6', 'Farther', { ingredients: [ing('1 lb beef'), ing('1 onion'), ing('2 carrots')] });
  const empty = recipe('4', 'Empty');

  test('ready first (fewest low first), then by how many are missing; a recipe with no ingredients never shows', () => {
    const m = WhatCanIMake.of([far, almost, sweet, empty, easy, farther], pantry);
    expect(m.map((it) => it.recipe.title)).toEqual(['Easy', 'Sweet', 'Almost', 'Far']);
    expect(m.map(pantryMatchReady)).toEqual([true, true, false, false]);
  });

  test('says what is missing and what is low, by the names in the recipe', () => {
    const m = WhatCanIMake.of([easy, sweet, almost, far], pantry);
    expect(m.find((it) => it.recipe === sweet)!.low).toEqual(['sugar']);
    expect(m.find((it) => it.recipe === almost)!.missing).toEqual(['butter']);
    expect(m.find((it) => it.recipe === far)!.missing).toEqual(['beef', 'onion']);
    expect(m.find((it) => it.recipe === easy)!.missing).toEqual([]);
  });

  test('a name used twice is missing once', () => {
    const twice = recipe('7', 'Twice', { ingredients: [ing('1 cup flour'), ing('1 lime'), ing('2 lime')] });
    expect(WhatCanIMake.of([twice], pantry)[0]!.missing).toHaveLength(1);
  });

  test('maxMissing 0 is exactly PantryLogic.canMake, so the card count and the list agree', () => {
    const box = [easy, sweet, almost, far, farther, empty];
    expect(new Set(WhatCanIMake.of(box, pantry, 0).map((it) => it.recipe.id))).toEqual(new Set(PantryLogic.canMake(box, pantry).map((it) => it.id)));
    expect(WhatCanIMake.of(box, pantry).filter(pantryMatchReady)).toHaveLength(PantryLogic.canMake(box, pantry).length);
  });

  test('an empty pantry lists nothing; keepGoing can stop a run', () => {
    expect(WhatCanIMake.of([easy], [])).toEqual([]);
    expect(() => WhatCanIMake.of([easy], pantry, 2, () => {
      throw new Error('stop');
    })).toThrow('stop');
  });
});

describe('Make time (1.0.29)', () => {
  const toast = recipe('toast', 'Toast');

  test('a cook counts from one minute to twelve hours', () => {
    expect(MakeTime.secondsBetween(0, null)).toBeNull();
    expect(MakeTime.secondsBetween(0, 59 * 1000)).toBeNull();
    expect(MakeTime.secondsBetween(0, 60 * 1000)).toBe(60);
    expect(MakeTime.secondsBetween(1000, 1000 + 45 * 60 * 1000)).toBe(45 * 60);
    expect(MakeTime.secondsBetween(0, 12 * 3600 * 1000)).toBe(12 * 3600);
    expect(MakeTime.secondsBetween(0, 12 * 3600 * 1000 + 1000)).toBeNull();
  });

  test('the average is total over count, in whole minutes', () => {
    expect(MakeTime.averageMinutes(toast)).toBeNull();
    expect(MakeTime.summary(toast)).toBeNull();
    const once = MakeTime.add(toast, 30 * 60);
    expect(MakeTime.add(once, null)).toBe(once);
    expect(MakeTime.summary(once)).toBe('Your average time to make it: 30 min (once)');
    const twice = MakeTime.add(once, 100 * 60);
    expect(MakeTime.averageMinutes(twice)).toBe(65);
    expect(MakeTime.summary(twice)).toBe('Your average time to make it: 1 hr 5 min (2 times)');
    expect(MakeTime.format(60)).toBe('1 hr');
    expect(MakeTime.averageMinutes(MakeTime.add(toast, 61))).toBe(1);
  });

  test('the synced fields are additive: written only when set, defaults included, and read back', () => {
    expect('makeSecondsTotal' in recipeToJson(toast, true)).toBe(false);
    expect('makeTimedCount' in recipeToJson(toast, true)).toBe(false);
    const timed = MakeTime.add(toast, 600);
    expect(recipeToJson(timed)['makeSecondsTotal']).toBe(600);
    expect(recipeToJson(timed)['makeTimedCount']).toBe(1);
    expect(recipeEquals(recipeFromJson(recipeToJson(timed)), timed)).toBe(true);
    expect(recipeEquals(timed, toast)).toBe(false);
    expect(recipeFromJson(recipeToJson(toast)).makeTimedCount).toBe(0);
  });

  test('a picked protein is written only when set and read back (the 1.0.39 check skipped in the search twin)', () => {
    const soup = recipe('s', 'Bean soup', { ingredients: [IngredientParser.parse('1 can beans'), IngredientParser.parse('1 ham hock')] });
    const picked = copyRecipe(soup, { protein: 'Beans and lentils' });
    expect('protein' in recipeToJson(soup)).toBe(false);
    expect(recipeEquals(recipeFromJson(recipeToJson(picked)), picked)).toBe(true);
    expect(recipeEquals(recipeFromJson(recipeToJson(picked, true)), picked)).toBe(true);
    expect(ProteinGuess.of(recipeFromJson(recipeToJson(picked)))).toBe('Beans and lentils');
  });
});

describe('Content filter (1.0.13)', () => {
  test('refuses strong words, with endings, any case, and look-alike digits', () => {
    for (const s of ['this is shit', 'FUCKING slow', 'what a b1tch', 'sh1tty app', 'you are a whore', 'go to porn sites', 'kys']) expect(ContentFilter.flags(s), s).toBe(true);
  });
  test('ambiguous words only on their own', () => {
    expect(ContentFilter.flags('nice dick')).toBe(true);
    for (const s of ['Dickens style stew', 'Cocktail hour menu', 'Scunthorpe pudding', 'assassin bug']) expect(ContentFilter.flags(s), s).toBe(false);
  });
  test('kitchen words are fine', () => {
    for (const s of ['Spotted dick with custard', 'Cock-a-leekie soup', 'Faggots and peas', 'rapeseed oil', 'Cumin and cucumber', 'Shitake mushroom risotto',
      'Retard the dough overnight in the fridge', 'Dark mode for Cook mode', 'Let me scale recipes by servings', '']) {
      expect(ContentFilter.flags(s), s).toBe(false);
    }
  });
  test('normalize: lower case, look-alikes, one space between words', () => {
    expect(ContentFilter.normalize('Sh1t!  Happens')).toBe(' shiti happens ');
  });
});
