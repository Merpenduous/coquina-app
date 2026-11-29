// Twin of coquina_flutter test/domain/tidy/recipe_text_guard_test.dart: guard_pairs.json (shared with the Kotlin
// TidyLogicTest and functions/test/model.test.js) and recipe_text_guard_kotlin.json (what the compiled Kotlin
// RecipeTextGuard.kt answered for 252 texts and 147 pairs on JDK 21).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { kotlinDoubleToString } from '../../src/kotlin/numbers';
import {
  FoodClaims,
  RecipeNumbers,
  recipeNumbersNum as num,
  recipeNumbersNumEquals,
  recipeNumbersNumToString,
} from '../../src/tidy/recipeTextGuard';

const json = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'tidy', name), 'utf8')) as Record<string, unknown>;
const show = (s: unknown): string => JSON.stringify(s);
const values = (text: string): number[] => RecipeNumbers.of(text).map((n) => n.value);

describe('guard_pairs.json (same pairs as TidyLogicTest and functions/test/model.test.js)', () => {
  const pairs = json('guard_pairs.json');
  test('a changed unit, temperature or number word is different', () => {
    const different = pairs['different'] as [string, string][];
    expect(different).toHaveLength(14);
    for (const [a, b] of different) expect(RecipeNumbers.same(a, b), `${a} -> ${b}`).toBe(false);
  });
  test('the same value and unit written another way is the same', () => {
    const same = pairs['same'] as [string, string][];
    expect(same).toHaveLength(9);
    for (const [a, b] of same) expect(RecipeNumbers.same(a, b), `${a} -> ${b}`).toBe(true);
  });
});

test('numbersEqualInValue', () => {
  expect(RecipeNumbers.same('1/2 c. flour', '½ cup flour')).toBe(true);
  expect(RecipeNumbers.same('0.5 cup', '½ cup')).toBe(true);
  expect(RecipeNumbers.same('1 1/2 cups', '1½ cups')).toBe(true);
  expect(RecipeNumbers.same('&frac12; cup', '½ cup')).toBe(true);
  expect(RecipeNumbers.same('<p style="x:1">2 eggs</p>', '2 eggs')).toBe(true);
  expect(RecipeNumbers.same('1 egg', '2 eggs')).toBe(false);
  expect(RecipeNumbers.same('1 tsp', '1 tbsp')).toBe(false);
  expect(RecipeNumbers.same('350 degrees', '350°F')).toBe(false);
});

describe('matches the Kotlin RecipeTextGuard.kt', () => {
  const kotlin = json('recipe_text_guard_kotlin.json');

  test('plain, numbers and claims of every text', () => {
    const texts = kotlin['texts'] as Record<string, unknown>[];
    expect(texts).toHaveLength(252);
    const problems: string[] = [];
    for (const row of texts) {
      const text = row['text'] as string;
      const plain = RecipeNumbers.plain(text);
      if (plain !== row['plain']) problems.push(`plain(${show(text)}) = ${show(plain)}, Kotlin ${show(row['plain'])}`);
      let numbers: string;
      try {
        numbers = JSON.stringify(RecipeNumbers.of(text).map((n) => [kotlinDoubleToString(n.value), n.unit, n.word]));
      } catch (e) {
        numbers = `threw ${String(e)}`;
      }
      const k = row['numbers'];
      if (typeof k === 'string' ? !numbers.startsWith('threw') : numbers !== JSON.stringify(k)) {
        problems.push(`of(${show(text)}) = ${numbers}, Kotlin ${typeof k === 'string' ? `threw ${k}` : JSON.stringify(k)}`);
      }
      const claims = [...FoodClaims.of(text)];
      if (JSON.stringify(claims) !== JSON.stringify(row['claims'])) {
        problems.push(`FoodClaims.of(${show(text)}) = ${show(claims)}, Kotlin ${show(row['claims'])}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('same, claimsSame and claimsAdds of every pair', () => {
    const pairs = kotlin['pairs'] as Record<string, unknown>[];
    expect(pairs).toHaveLength(147);
    const problems: string[] = [];
    for (const row of pairs) {
      const a = row['a'] as string;
      const b = row['b'] as string;
      const label = `${show(a)} -> ${show(b)}`;
      let same: boolean | string;
      try {
        same = RecipeNumbers.same(a, b);
      } catch (e) {
        same = `threw ${String(e)}`;
      }
      const k = row['same'];
      if (typeof k === 'string' ? !String(same).startsWith('threw') : same !== k) problems.push(`same ${label} = ${same}: Kotlin ${k}`);
      if (FoodClaims.same(a, b) !== row['claimsSame']) problems.push(`FoodClaims.same ${label}: Kotlin ${row['claimsSame']}`);
      if (FoodClaims.adds(a, b) !== row['claimsAdds']) problems.push(`FoodClaims.adds ${label}: Kotlin ${row['claimsAdds']}`);
    }
    expect(problems).toEqual([]);
  });

  test('misspelled and editDistance', () => {
    const rows = kotlin['misspelled'] as [string, string, boolean, number][];
    expect(rows).toHaveLength(350);
    for (const [word, unit, mis, dist] of rows) {
      expect(RecipeNumbers.misspelled(word, unit), `misspelled(${word}, ${unit})`).toBe(mis);
      expect(RecipeNumbers.editDistance(word, unit), `editDistance(${word}, ${unit})`).toBe(dist);
    }
  });
});

describe('RecipeNumbers', () => {
  const eq = (text: string, expected: ReturnType<typeof num>[]): void => {
    const got = RecipeNumbers.of(text);
    expect(got.map(recipeNumbersNumToString), text).toEqual(expected.map(recipeNumbersNumToString));
  };

  test('reads mixed numbers, fractions, glyphs, counted fractions, plain numbers and number words', () => {
    eq('1 1/2 cups flour', [num(1.5, 'cup', 'cups')]);
    eq('2½ T sugar', [num(2.5, 'tbsp', 'T')]);
    eq('two thirds cup', [num(2.0 / 3, 'cup', 'cup')]);
    eq('1,000 g and .5 t', [num(1000.0, 'g', 'g'), num(0.5, 'tsp', 't')]);
    eq('a dozen eggs', [num(12.0, null, 'eggs')]);
    eq('', []);
  });

  test('degrees, percent and inch marks', () => {
    expect(RecipeNumbers.of('350°F')[0]!.unit).toBe('degF');
    expect(RecipeNumbers.of('350 degrees Farenheit')[0]!.unit).toBe('degF');
    expect(RecipeNumbers.of('350 degrees')[0]!.unit).toBe('deg');
    expect(RecipeNumbers.of('180 c')[0]!.unit).toBe('degC');
    expect(RecipeNumbers.of('2 c')[0]!.unit).toBe('cup');
    expect(RecipeNumbers.of('50 %')[0]!.unit).toBe('pct');
    expect(RecipeNumbers.of('9" pan')[0]!.unit).toBe('inch');
  });

  test('a minus inside a sentence is a negative, a leading one is a bullet and "10 -18" is a range', () => {
    eq('freeze at -18 C', [num(-18.0, 'degC', 'C')]);
    expect(values('- 2 cups')).toEqual([2.0]);
    expect(values('10 -18')).toEqual([10.0, 18.0]);
    expect(values('x -\n5 g')).toEqual([-5.0]);
  });

  test('Java \\s is ASCII: a thin space does not join "1" and "½"', () => {
    expect(values('1 ½ cup')).toEqual([1.0, 0.5]);
    expect(values('1 ½ cup')).toEqual([1.5]);
  });

  test('ignore-case folds the long s, the Kelvin sign and the Turkish i the way Kotlin does', () => {
    eq('2 cupſ', [num(2.0, null, 'cupſ')]);
    eq('1 Kg', [num(1.0, 'kg', 'kg')]);
    eq('1 KG', [num(1.0, 'kg', 'kg')]);
    eq('ſix eggs', []);
    expect(RecipeNumbers.same('350 degreeſ F', '350 degrees F')).toBe(true);
  });

  test('a number word with a Turkish i matches and then is missing from the map: Kotlin throws, so does the port', () => {
    expect(() => RecipeNumbers.of('fıve eggs')).toThrow();
    expect(() => RecipeNumbers.of('2 THİRDS cup')).toThrow();
    expect(() => RecipeNumbers.same('5 eggs', 'fıve eggs')).toThrow();
    expect(values('FIVE eggs')).toEqual([5.0]);
  });

  test('a combining mark after a letter is part of the word (JDK 19+ \\b)', () => {
    eq('oné cup', []);
    expect(values('one cup')).toEqual([1.0]);
  });

  test('plain decodes entities and drops tags', () => {
    expect(RecipeNumbers.plain('&frac12;&nbsp;cup')).toBe('½ cup');
    expect(RecipeNumbers.plain('&#189; &#xBD; &#X00bd;')).toBe('½ ½ ½');
    expect(RecipeNumbers.plain('&#1114112;x')).toBe(' x');
    expect(RecipeNumbers.plain('&amp;frac12;')).toBe('&frac12;');
    expect(RecipeNumbers.plain('<b>2</b> eggs')).toBe(' 2  eggs');
    expect(RecipeNumbers.plain('1⁄2 −5 350˚F 350ºF a b')).toBe('1/2 -5 350°F 350°F a b');
    expect(RecipeNumbers.plain('&#xD800;')).toBe('\uD800');
  });

  test('Num is a value with a Kotlin toString', () => {
    expect(recipeNumbersNumEquals(num(0.5, 'cup', 'cups'), num(0.5, 'cup', 'cups'))).toBe(true);
    expect(recipeNumbersNumEquals(num(0.0, null, ''), num(-0.0, null, ''))).toBe(false);
    expect(recipeNumbersNumToString(num(1e7, null, ''))).toBe('Num(value=1.0E7, unit=null, word=)');
  });

  test('unitOf, words and misspelled', () => {
    expect(RecipeNumbers.unitOf.get('tablespoons')).toBe('tbsp');
    expect(RecipeNumbers.unitOf.get('c')).toBe('cup');
    expect(RecipeNumbers.unitOf.size).toBe(87);
    expect(RecipeNumbers.words.get('dozen')).toBe(12.0);
    expect(RecipeNumbers.misspelled('tabelspoons', 'tbsp')).toBe(true);
    expect(RecipeNumbers.misspelled('cupz', 'cup')).toBe(true);
    expect(RecipeNumbers.misspelled('cupzzz', 'cup')).toBe(false);
    expect(RecipeNumbers.misspelled('cps', 'cup')).toBe(false);
    expect(RecipeNumbers.editDistance('kitten', 'sitting')).toBe(3);
  });
});

describe('FoodClaims', () => {
  const claims = (t: string): string[] => [...FoodClaims.of(t)];
  test('finds diet and allergy words after lowercasing, joining dashes and squeezing ASCII spaces', () => {
    expect(claims('GLUTEN-FREE flour, Vegan')).toEqual(['gluten free', 'vegan']);
    expect(claims('nut‐free and  low   carb')).toEqual(['nut free', 'low carb']);
    expect(claims('keto-friendly')).toEqual(['keto']);
    expect(claims('free of nuts; allergies')).toEqual(['free of nuts', 'allergies']);
    expect(claims('dairy&nbsp;free')).toEqual(['dairy free']);
    expect(claims('gluten free')).toEqual([]);
    expect(claims('')).toEqual([]);
  });
  test('a combining dot from lowercasing İ joins the word that follows', () => {
    expect(claims('İVEGAN')).toEqual([]);
    expect(claims('İ VEGAN')).toEqual(['vegan']);
  });
  test('adds and same', () => {
    expect(FoodClaims.adds('2 cups flour', '2 cups gluten-free flour')).toBe(true);
    expect(FoodClaims.adds('2 cups gluten free flour', '2 cups gluten-free flour')).toBe(false);
    expect(FoodClaims.adds('vegan, keto', 'keto')).toBe(false);
    expect(FoodClaims.same('vegan, keto', 'keto, vegan')).toBe(true);
    expect(FoodClaims.same('vegan, keto', 'keto')).toBe(false);
  });
});
