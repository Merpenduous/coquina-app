// Todd (2026-12-03): "groceries bought from family list go to family pantry". A check-off on the List fills the pantry
// of the list's own place (as its "at home" check does): the family's pantry for the family list, the person's own for
// theirs. Checking it back on undoes it in the pantry the check-off filled. Shopping mode checks off through the same
// GroceryController.setChecked, so it follows the same rule.
import { afterEach, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { withLevel } from '../../src/data/repositories';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { GroceryController, listPantry, StoreBookFile } from '../../src/grocery/groceryList';
import { AddWatch } from '../../src/grocery/shoppingMode';
import { groceryItem, pantryItem, type GroceryItem } from '../../src/model/models';
import { StampedDocs } from '../../src/sync/fieldMerge';
import { nodeSql } from '../data/nodeSql';

const open: GroceryController[] = [];
afterEach(() => open.splice(0).forEach((c) => c.dispose()));

const LIST: GroceryItem[] = [
  groceryItem('g1', 'milk', 'Milk', { category: 'DAIRY_EGGS', manual: true }),
  groceryItem('g2', 'eggs', 'Eggs', { category: 'DAIRY_EGGS', manual: true }),
];

function setup(listOf: string | null, opts: { pantryFamily?: string | null } = {}): { data: DataContainer; ctl: GroceryController } {
  const data = DataContainer.inMemory(nodeSql(), nodeSql());
  // The Pantry tab's family (the person's current family when it syncs); null = no family pantry shown.
  const pf = opts.pantryFamily === undefined ? listOf : opts.pantryFamily;
  if (pf !== null) data.pantryPlaces.setFamily({ id: pf, name: 'Fam' });
  if (listOf !== null) data.familyRoute.route('ann', listOf);
  data.grocery.addItems(LIST);
  const ctl = new GroceryController(data, new StoreBookFile(), () => 1000);
  open.push(ctl);
  return { data, ctl };
}

const line = (data: DataContainer, name: string): GroceryItem => data.grocery.all().find((g) => g.name === name)!;
const names = (items: readonly { readonly name: string }[]): string[] => items.map((p) => p.name).sort();
const putFamily = (data: DataContainer, fid: string, id: string, name: string, level: 'LOW' | 'FULL' = 'FULL'): void =>
  data.familyPantry.rows.put(fid, id, StampedDocs.stamped(SyncMappers.pantryFields(withLevel(pantryItem(id, name), level)), 500), false);

test('Me list: a check-off fills the person own pantry, never the family one', () => {
  const { data, ctl } = setup(null, { pantryFamily: 'fam1' });
  ctl.setChecked(line(data, 'Milk'), true);
  expect(names(data.pantry.all())).toEqual(['Milk']);
  expect(data.familyPantry.itemsOf('fam1')).toEqual([]);
});

test('Family list: a check-off fills the family pantry, not the person own', () => {
  const { data, ctl } = setup('fam1');
  data.pantry.upsert([withLevel(pantryItem('m1', 'Eggs'), 'LOW')]);
  ctl.setChecked(line(data, 'Milk'), true);
  ctl.setChecked(line(data, 'Eggs'), true);
  expect(names(data.familyPantry.itemsOf('fam1'))).toEqual(['Eggs', 'Milk']);
  // The person's own pantry is untouched (Eggs stays low there).
  expect(data.pantry.all().map((p) => [p.name, p.level])).toEqual([['Eggs', 'LOW']]);
  // Written to be synced to families/fam1/pantry.
  expect(data.familyPantry.rows.pending('fam1').length).toBe(2);
});

test('Family list: an item the family pantry has is filled there (same row, back to full)', () => {
  const { data, ctl } = setup('fam1');
  putFamily(data, 'fam1', 'f-milk', 'Milk', 'LOW');
  ctl.setChecked(line(data, 'Milk'), true);
  const fam = data.familyPantry.itemsOf('fam1');
  expect(fam.map((p) => [p.id, p.level])).toEqual([['f-milk', 'FULL']]);
});

test('Family list with an empty family pantry: the check-off is what fills it', () => {
  const { data, ctl } = setup('fam1');
  expect(data.familyPantry.itemsOf('fam1')).toEqual([]);
  ctl.setChecked(line(data, 'Milk'), true);
  expect(names(data.familyPantry.itemsOf('fam1'))).toEqual(['Milk']);
});

test('the check-back undoes in the same pantry: family list', () => {
  const { data, ctl } = setup('fam1');
  putFamily(data, 'fam1', 'f-eggs', 'Eggs', 'LOW');
  ctl.setChecked(line(data, 'Milk'), true);
  ctl.setChecked(line(data, 'Eggs'), true);
  ctl.setChecked(line(data, 'Milk'), false);
  ctl.setChecked(line(data, 'Eggs'), false);
  // The new one is gone (a tombstone), the one that was there is low again.
  expect(data.familyPantry.itemsOf('fam1').map((p) => [p.name, p.level])).toEqual([['Eggs', 'LOW']]);
  expect(data.pantry.all()).toEqual([]);
});

test('the check-back undoes in the same pantry: Me list', () => {
  const { data, ctl } = setup(null, { pantryFamily: 'fam1' });
  putFamily(data, 'fam1', 'f-milk', 'Milk', 'LOW');
  ctl.setChecked(line(data, 'Milk'), true);
  ctl.setChecked(line(data, 'Milk'), false);
  expect(data.pantry.all()).toEqual([]);
  expect(data.familyPantry.itemsOf('fam1').map((p) => [p.name, p.level])).toEqual([['Milk', 'LOW']]);
});

test('the check-back undoes where the check-off went even after the list switched place', () => {
  const { data, ctl } = setup('fam1');
  ctl.setChecked(line(data, 'Milk'), true);
  expect(names(data.familyPantry.itemsOf('fam1'))).toEqual(['Milk']);
  const milk = line(data, 'Milk');
  // The person switches the List to Me and back: the check-back still undoes in the family pantry.
  data.familyRoute.route('ann', null);
  data.pantry.upsert([pantryItem('m-milk', 'Milk')]);
  ctl.setChecked(milk, false);
  expect(data.familyPantry.itemsOf('fam1')).toEqual([]);
  expect(names(data.pantry.all())).toEqual(['Milk']);
});

test("the family list's family, even when the Pantry tab shows none (or another family)", () => {
  const none = setup('fam1', { pantryFamily: null });
  none.ctl.setChecked(line(none.data, 'Milk'), true);
  expect(names(none.data.familyPantry.itemsOf('fam1'))).toEqual(['Milk']);
  expect(none.data.pantry.all()).toEqual([]);
  none.ctl.setChecked(line(none.data, 'Milk'), false);
  expect(none.data.familyPantry.itemsOf('fam1')).toEqual([]);

  const other = setup('fam1', { pantryFamily: 'old' });
  other.ctl.setChecked(line(other.data, 'Eggs'), true);
  expect(names(other.data.familyPantry.itemsOf('fam1'))).toEqual(['Eggs']);
  expect(other.data.familyPantry.itemsOf('old')).toEqual([]);
});

test('Shopping mode check-offs follow the same rule (it is the same List and setChecked)', () => {
  const { data, ctl } = setup('fam1');
  // Shopping mode on: another member adds a line, which pops up; the shopper then buys it.
  const watch = new AddWatch();
  watch.see(data.grocery.all(), { me: 'ann', shared: true, shopping: true });
  data.grocery.addItems([groceryItem('g9', 'bread', 'Bread', { category: 'BAKERY', manual: true, addedBy: 'bob' })]);
  expect(watch.see(data.grocery.all(), { me: 'ann', shared: true, shopping: true }).map((a) => a.name)).toEqual(['Bread']);
  ctl.setChecked(line(data, 'Bread'), true);
  expect(names(data.familyPantry.itemsOf('fam1'))).toEqual(['Bread']);
  expect(data.pantry.all()).toEqual([]);
});

test('listPantry: the family pantry of that family for a family list, the own pantry for Me', () => {
  const data = DataContainer.inMemory(nodeSql(), nodeSql());
  expect(listPantry(data, null)).toBe(data.pantry);
  data.pantryPlaces.setFamily({ id: 'fam1', name: 'Fam' });
  expect(listPantry(data, 'fam1')).toBe(data.familyPantry);
  const other = listPantry(data, 'fam2');
  expect(other).not.toBe(data.familyPantry);
  expect(listPantry(data, 'fam2')).toBe(other);
  other.upsert([pantryItem('x', 'Salt')]);
  expect(names(data.familyPantry.itemsOf('fam2'))).toEqual(['Salt']);
  expect(data.familyPantry.itemsOf('fam1')).toEqual([]);
});
