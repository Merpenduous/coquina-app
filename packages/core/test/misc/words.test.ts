// Bug hunt p4 (2026-12-03): "(1 recipes)" in My collection, and a "[" as the big letter of "[test] Toast"'s tile.
import { describe, expect, test } from 'vitest';
import { countNoun, tileLetter } from '../../src/misc/words';

describe('countNoun', () => {
  test('singular for exactly one, plural otherwise', () => {
    expect(countNoun(1, 'recipe')).toBe('1 recipe');
    expect(countNoun(0, 'recipe')).toBe('0 recipes');
    expect(countNoun(2, 'recipe')).toBe('2 recipes');
    expect(countNoun(1240, 'recipe')).toBe('1,240 recipes');
  });
  test('an irregular plural', () => {
    expect(countNoun(1, 'dish', 'dishes')).toBe('1 dish');
    expect(countNoun(3, 'dish', 'dishes')).toBe('3 dishes');
  });
});

describe('tileLetter', () => {
  test('the first letter or digit, upper case', () => {
    expect(tileLetter('toast')).toBe('T');
    expect(tileLetter('  banana bread')).toBe('B');
    expect(tileLetter('7-layer dip')).toBe('7');
    expect(tileLetter('épinards')).toBe('É');
  });
  test('leading brackets, quotes and punctuation are skipped', () => {
    expect(tileLetter('[test] Toast')).toBe('T');
    expect(tileLetter("(Mom's) chili")).toBe('M');
    expect(tileLetter('"Best" brownies')).toBe('B');
    expect(tileLetter('...and pasta')).toBe('A');
    expect(tileLetter('🍕 pizza night')).toBe('P');
  });
  test('no letter or digit: the first character; nothing: "?"', () => {
    expect(tileLetter('🍕')).toBe('🍕');
    expect(tileLetter('   ')).toBe('?');
    expect(tileLetter('')).toBe('?');
  });
});
