// Twin of the parts of coquina_flutter test/services/export/cookbook_pdf_test.dart that are not the PDF engine's.
import { expect, test } from 'vitest';
import { Cookbook, cookbookOptions } from '../../src/export/cookbook';
import { recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';

test('pick_allFavoritesOrATag_inTitleOrder_myBoxOnly', () => {
  const box = [recipe('1', 'Soup', { tags: ['Winter'] }), recipe('2', 'apple pie', { favorite: true, tags: ['dessert'] }), recipe('3', 'Their cake', { boxId: 'group-1', favorite: true })];
  const ids = (o: Parameters<typeof Cookbook.pick>[1]): string[] => Cookbook.pick(box, o).map((r) => r.id);
  expect(ids(cookbookOptions('x'))).toEqual(['2', '1']);
  expect(ids(cookbookOptions('x', { pick: 'FAVORITES' }))).toEqual(['2']);
  expect(ids(cookbookOptions('x', { pick: 'TAG', tag: 'WINTER ' }))).toEqual(['1']);
  expect(Cookbook.tagsIn(box)).toEqual(['dessert', 'Winter']);
});

test('fileName_isSafe', () => {
  expect(Cookbook.fileName("Mom's / best: recipes!")).toBe('Moms-best-recipes.pdf');
  expect(Cookbook.fileName('  ')).toBe('Cookbook.pdf');
});

test('theBook_hasACoverContentsAndEachRecipeOnItsOwnPage_escaped', () => {
  const r = recipe('a', 'Crème brûlée <best>', {
    servings: 4,
    prepMinutes: 15,
    cookMinutes: 75,
    description: 'Silky & rich',
    ingredients: [ingredient('½ cup sugar', { section: 'Custard' }), ingredient('2 eggs', { section: 'Custard' })],
    steps: [step('Heat the cream.'), step('Bake.', { section: 'Oven' })],
    notes: 'Chill overnight.',
    sourceName: 'Grandma',
  });
  const html = Cookbook.html([r, recipe('b', '')], cookbookOptions(''), new Date(2026, 10, 29), () => 'data:image/jpeg;base64,AAA');
  expect(html).toContain('<h1>Our cookbook</h1>');
  expect(html).toContain('2 recipes');
  expect(html).toContain('November 2026');
  expect(html).toContain('Crème brûlée &lt;best&gt;');
  expect(html).not.toContain('<best>');
  expect(html).toContain('Serves 4&nbsp;&nbsp;·&nbsp;&nbsp;Prep 15 min&nbsp;&nbsp;·&nbsp;&nbsp;Cook 1 hr 15 min');
  expect(html).toContain('Silky &amp; rich');
  expect(html.match(/<h4>Custard<\/h4>/g)?.length).toBe(1);
  expect(html).toContain('<li>½ cup sugar</li>');
  expect(html).toContain('1.&nbsp;&nbsp;Heat the cream.');
  expect(html).toContain('<h4>Oven</h4><p class="step">2.&nbsp;&nbsp;Bake.</p>');
  expect(html).toContain('From Grandma');
  expect(html).toContain('Untitled recipe');
  expect(html.match(/class="page/g)?.length).toBe(3);
  expect(html.match(/<img /g)?.length).toBe(2);
  expect(Cookbook.html([r], cookbookOptions('x', { photos: false }), new Date(), () => 'data:x')).not.toContain('<img ');
});

test('anEmptyBook_isJustTheCover', () => {
  const html = Cookbook.html([], cookbookOptions('Mine'), new Date(2026, 0, 1));
  expect(html).toContain('0 recipes');
  expect(html).not.toContain('Contents');
});

test('totalOnlyWithoutPrepOrCook_andYieldWithoutServings', () => {
  expect(Cookbook.metaOf(recipe('x', 'x', { totalMinutes: 60, yieldText: ' 2 loaves ' }))).toEqual(['2 loaves', 'Total 1 hr']);
});

test('a group book takes every recipe given, and its title follows the group', () => {
  const box = [recipe('1', 'Soup', { boxId: 'friends:f1', tags: ['Winter'] }), recipe('2', 'apple pie', { boxId: 'group-1', tags: ['dessert'] })];
  expect(Cookbook.pick(box, cookbookOptions('x'), { shared: true }).map((r) => r.id)).toEqual(['2', '1']);
  expect(Cookbook.pick(box, cookbookOptions('x'))).toEqual([]);
  expect(Cookbook.pick(box, cookbookOptions('x', { pick: 'TAG', tag: 'winter' }), { shared: true }).map((r) => r.id)).toEqual(['1']);
  expect(Cookbook.tagsIn(box, { shared: true })).toEqual(['dessert', 'Winter']);
  expect(Cookbook.groupTitle('Life Together', false)).toBe('Life Together Cookbook');
  expect(Cookbook.groupTitle('Supper Club cookbook', false)).toBe('Supper Club cookbook');
  expect(Cookbook.groupTitle(' ', false)).toBe('Our Cookbook');
  expect(Cookbook.groupTitle('The Clarks', true)).toBe('Clark Family Cookbook');
  expect(Cookbook.groupTitle('The Joneses', true)).toBe('Jones Family Cookbook');
  expect(Cookbook.groupTitle('Smith Family', true)).toBe('Smith Family Cookbook');
  expect(Cookbook.groupTitle('', true)).toBe('Our Family Cookbook');
});
