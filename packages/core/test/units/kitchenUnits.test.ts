// Bug hunt 2026-12-02 (phase 1, items 25 and 26): scaling to serve 1 read "½ eggs"; Metric read "470 ml flour" and
// "15 ml sugar". Now a counted thing scaled to one or less is singular, and Metric weighs dry goods it knows, pours
// liquids in ml, and leaves spoons and cups of anything else as written.
import { describe, expect, test } from 'vitest';
import { displayFull } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { CountedNouns, IngredientFormatter, KitchenMetric } from '../../src/units/units';

const show = (line: string, factor: number, system: 'US' | 'METRIC' = 'US'): string => displayFull(IngredientFormatter.display(IngredientParser.parse(line), factor, system));

describe('counted things', () => {
  test.each([
    ['2 eggs', 0.25, '½ egg'],
    ['2 eggs', 0.5, '1 egg'],
    ['2 large eggs', 0.5, '1 large egg'],
    ['4 tomatoes', 0.25, '1 tomato'],
    ['3 carrots, peeled', 1 / 3, '1 carrot, peeled'],
    ['2 eggs', 1, '2 eggs'],
    ['2 eggs', 2, '4 eggs'],
    ['1 egg', 0.5, '½ egg'],
  ])('%s × %s -> %s', (line, factor, want) => {
    expect(show(line, factor)).toBe(want);
  });

  test('only words it is sure of change', () => {
    expect(CountedNouns.singular('bay leaves')).toBe('bay leaf');
    expect(CountedNouns.singular('peaches')).toBe('peach');
    expect(CountedNouns.singular('Onions')).toBe('Onion');
    expect(CountedNouns.singular('molasses')).toBe('molasses');
    expect(CountedNouns.singular('Brussels sprouts')).toBe('Brussels sprout');
    expect(CountedNouns.singular('hummus')).toBe('hummus');
    expect(CountedNouns.singular('cookies')).toBe('cookie');
    expect(CountedNouns.singular('mystery berries')).toBe('mystery berry');
    expect(CountedNouns.singular('salt')).toBe('salt');
  });
});

describe('metric kitchen units', () => {
  test.each([
    ['2 cups all-purpose flour', 'METRIC', '250 g all-purpose flour'],
    ['1 tbsp sugar', 'METRIC', '13 g sugar'],
    ['1 cup brown sugar', 'METRIC', '215 g brown sugar'],
    ['1/2 cup butter', 'METRIC', '115 g butter'],
    ['1 cup milk', 'METRIC', '235 ml milk'],
    ['1 cup buttermilk', 'METRIC', '235 ml buttermilk'],
    ['2 tbsp olive oil', 'METRIC', '30 ml olive oil'],
    ['1 tbsp rice vinegar', 'METRIC', '15 ml rice vinegar'],
    ['1 cup sour cream', 'METRIC', '235 ml sour cream'],
    ['1 tsp ground cumin', 'METRIC', '1 tsp ground cumin'],
    ['1 cup chopped onion', 'METRIC', '1 cup chopped onion'],
    ['1 pint cherry tomatoes', 'METRIC', '470 ml cherry tomatoes'],
    ['8 cups flour', 'METRIC', '1 kg flour'],
    ['1 lb ground beef', 'METRIC', '450 g ground beef'],
    ['2 cups all-purpose flour', 'US', '2 cups all-purpose flour'],
  ])('%s in %s -> %s', (line, system, want) => {
    expect(show(line, 1, system as 'US' | 'METRIC')).toBe(want);
  });

  test('a liquid word beats a dry one; cream cheese is weighed, sour cream poured', () => {
    expect(KitchenMetric.gramsPerMl('rice vinegar')).toBeNull();
    expect(KitchenMetric.gramsPerMl('peanut butter')).toBeCloseTo(250 / 236.588);
    expect(KitchenMetric.gramsPerMl('cream cheese')).toBeCloseTo(232 / 236.588);
    expect(KitchenMetric.isLiquid('sour cream')).toBe(true);
    expect(KitchenMetric.isLiquid('cream cheese')).toBe(false);
    expect(KitchenMetric.isLiquid('crème fraîche')).toBe(false); // not known either way: spoons and cups stay
  });
});
