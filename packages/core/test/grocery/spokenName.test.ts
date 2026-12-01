// Todd 2026-12-01: "add say it". What recognizers give back for an item's name, tidied into a name.
import { describe, expect, test } from 'vitest';
import { SCANNED_NAME_MAX, spokenName, spokenNameSuggestions } from '../../src/grocery/spokenName';

describe('spoken name', () => {
  test('lead-ins and container words go; the name reads like a label', () => {
    expect(spokenName("It's a can of black beans.")).toBe('Black Beans');
    expect(spokenName('this is cream of mushroom soup')).toBe('Cream of Mushroom Soup');
    expect(spokenName('um a box of cheerios please')).toBe('Cheerios');
    expect(spokenName('ground cumin')).toBe('Ground Cumin');
    expect(spokenName("Bush's Best baked beans")).toBe("Bush's Best baked beans");
    expect(spokenName('  ')).toBe('');
    expect(spokenName('a')).toBe('');
    // Only the article goes when nothing follows the container word.
    expect(spokenName('the can')).toBe('Can');
  });

  test('guesses: tidied, no repeats, at most three', () => {
    expect(spokenNameSuggestions(['black beans', 'Black beans.', 'black bean', 'back beans', 'blackbeans'])).toEqual(['Black Beans', 'Black Bean', 'Back Beans']);
    expect(spokenNameSuggestions([])).toEqual([]);
    expect(spokenNameSuggestions(['', 'uh'])).toEqual(['Uh']);
  });

  test('names up to 50 characters are kept; longer ones are cut at a word', () => {
    expect(SCANNED_NAME_MAX).toBe(50);
    const long = 'pepperidge farm goldfish cheddar baked snack crackers family size';
    expect(spokenName(long)).toBe('Pepperidge Farm Goldfish Cheddar Baked Snack');
    expect(spokenName('ground cumin from the spice aisle at the big store')).toBe('Ground Cumin From the Spice Aisle At the Big Store'); // 50: whole
  });
});
