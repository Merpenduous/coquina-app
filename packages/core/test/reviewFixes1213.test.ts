// Review pass, 2026-12-13: one test per defect fixed in the core that day.
import { describe, expect, test } from 'vitest';
import { GroceryMerger } from '../src/grocery/merger';
import { itemFromText, restockFromGrocery, type RestockPantry } from '../src/grocery/groceryList';
import { TextUtils } from '../src/importer/textUtils';
import { pantryItem, recipe, type PantryItem } from '../src/model/models';
import { IngredientParser, PasteSplitter, TimerDetector } from '../src/parse/parsing';
import { DuplicateChecker } from '../src/tidy/duplicates';
import { IngredientFormatter } from '../src/units/units';

const shown = (line: string): string => IngredientFormatter.display(IngredientParser.parse(line)).amountText;

function pantryOf(start: PantryItem[]): RestockPantry & { items: PantryItem[] } {
  const p = {
    items: [...start],
    all: () => p.items,
    upsert: (rows: readonly PantryItem[]) => {
      for (const r of rows) {
        const i = p.items.findIndex((x) => x.id === r.id);
        if (i < 0) p.items.push(r);
        else p.items[i] = r;
      }
    },
    delete: (id: string) => {
      p.items = p.items.filter((x) => x.id !== id);
    },
  };
  return p as unknown as RestockPantry & { items: PantryItem[] };
}

describe('review fixes 2026-12-13', () => {
  test('a range is promoted to a bigger unit only when both ends are friendly', () => {
    expect(shown('4-5 tbsp ice water')).toBe('4–5 tbsp');
    expect(shown('8-9 tbsp butter')).toBe('8–9 tbsp');
    expect(shown('4-8 tbsp butter')).toBe('¼–½ cup');
    expect(shown('4 tbsp butter')).toBe('¼ cup');
    expect(shown('3-4 tsp sugar')).toBe('3–4 tsp');
  });

  test('timers: "a second bowl" is no timer; half an hour and an hour and a half', () => {
    expect(TimerDetector.find('In a second bowl, whisk the eggs.')).toEqual([]);
    expect(TimerDetector.find('Add a second layer of noodles.')).toEqual([]);
    expect(TimerDetector.find('Bake for half an hour.').map((t) => t.seconds)).toEqual([1800]);
    expect(TimerDetector.find('Simmer for an hour and a half.').map((t) => t.seconds)).toEqual([5400]);
    expect(TimerDetector.find('Rest for an hour.').map((t) => t.seconds)).toEqual([3600]);
    expect(TimerDetector.find('Wait a minute.').map((t) => t.seconds)).toEqual([60]);
    expect(TimerDetector.find('Microwave 30 seconds.').map((t) => t.seconds)).toEqual([30]);
  });

  test('a bare range in a recipe yield is servings', () => {
    expect(TextUtils.yieldOf('4-6')).toEqual({ servings: 4, yieldText: null });
    expect(TextUtils.yieldOf('4 to 6')).toEqual({ servings: 4, yieldText: null });
    expect(TextUtils.yieldOf('24 cookies')).toEqual({ servings: null, yieldText: 'Makes 24 cookies' });
  });

  test('plurals in -is merge with their singular', () => {
    expect(GroceryMerger.keyOf('zucchinis')).toBe(GroceryMerger.keyOf('zucchini'));
    expect(GroceryMerger.keyOf('kiwis')).toBe(GroceryMerger.keyOf('kiwi'));
    expect(GroceryMerger.keyOf('chilis')).toBe(GroceryMerger.keyOf('chili'));
  });

  test('duplicates: links that differ only in the query are not the same page', () => {
    const one = recipe('a', 'Lemon cake', { sourceUrl: 'https://example.com/recipe.php?id=1' });
    const two = recipe('b', 'Beef stew', { sourceUrl: 'https://example.com/recipe.php?id=2' });
    expect(DuplicateChecker.find(two, [one])).toBeNull();
    const again = recipe('c', 'Something else', { sourceUrl: 'http://www.example.com/recipe.php?id=1' });
    expect(DuplicateChecker.find(again, [one])?.reason).toBe('SAME_SOURCE_URL');
    const home = recipe('d', 'Soup', { sourceUrl: 'https://example.com/' });
    expect(DuplicateChecker.find(recipe('e', 'Bread', { sourceUrl: 'https://example.com' }), [home])).toBeNull();
  });

  test('pasted text without headings keeps a step that starts "Bake 45 minutes."', () => {
    const d = PasteSplitter.split('Quick Bread\n2 cups flour\n1 tsp salt\nMix everything together in a large bowl until combined.\nBake 45 minutes.');
    expect(d.steps).toContain('Bake 45 minutes.');
    expect(d.cookMinutes).toBeNull();
    const labelled = PasteSplitter.split('Quick Bread\nCook time: 45 minutes\nBake: 10 min\nPrep 5 minutes\nIngredients\n2 cups flour\nDirections\nMix.');
    expect(labelled.cookMinutes).toBe(10);
    expect(labelled.prepMinutes).toBe(5);
  });

  test('pasted ingredients: a lowercase line of its own is not glued onto the long line above', () => {
    const d = PasteSplitter.split(
      'Soup\nIngredients\n1 (28-ounce) can whole peeled tomatoes, crushed by hand\nkosher salt\n' +
        '2 tablespoons extra-virgin olive oil, plus more for drizzling\nfreshly ground black pepper\n' +
        '1 large yellow onion, peeled, halved and then very thinly sliced,\nthen rinsed\nDirections\nCook it.',
    );
    expect(d.ingredients).toEqual([
      '1 (28-ounce) can whole peeled tomatoes, crushed by hand',
      'kosher salt',
      '2 tablespoons extra-virgin olive oil, plus more for drizzling',
      'freshly ground black pepper',
      '1 large yellow onion, peeled, halved and then very thinly sliced, then rinsed',
    ]);
  });

  test('list quick-add: a number that is part of the name stays in the name', () => {
    for (const text of ['2% milk', '100% whole wheat bread', '7up', '9x13 foil pan', '80/20 ground beef']) {
      const item = itemFromText(text);
      expect(item.amount, text).toBeNull();
      expect(item.name.toLowerCase(), text).toBe(text.toLowerCase());
    }
    const lb = itemFromText('2lb chicken thighs');
    expect(lb.amount?.min).toBe(2);
    expect(lb.name).toBe('Chicken thighs');
    expect(itemFromText('1/2 lb butter').amount?.min).toBe(0.5);
    expect(itemFromText('3 lemons').amount?.min).toBe(3);
  });

  test('buying off the list fills the same or the more general pantry item, never a more specific one', () => {
    const p = pantryOf([pantryItem('juice', 'Apple juice', { level: 'OUT' }), pantryItem('milk', 'Milk', { level: 'OUT' })]);
    const apples = restockFromGrocery({ pantry: p }, itemFromText('Apples'))!;
    expect(apples.before).toBeNull();
    expect(p.items.find((x) => x.id === 'juice')!.level).toBe('OUT');
    expect(p.items.some((x) => x.name === 'Apples')).toBe(true);
    const milk = restockFromGrocery({ pantry: p }, itemFromText('Whole milk'))!;
    expect(milk.id).toBe('milk');
    expect(p.items.find((x) => x.id === 'milk')!.level).toBe('FULL');
  });
});
