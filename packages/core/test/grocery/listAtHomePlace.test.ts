// Bug hunt p4 (2026-12-03): the Family list said "Skipped 19 things you have at home" while the Family pantry was empty:
// "at home" was always checked against the person's own (Me) pantry. Now it is the pantry of the list's own place: the
// family's pantry for the family list, the person's own for theirs. An empty pantry skips nothing.
import { afterEach, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { GroceryController, StoreBookFile } from '../../src/grocery/groceryList';
import { groceryItem, pantryItem, type GroceryItem } from '../../src/model/models';
import { StampedDocs } from '../../src/sync/fieldMerge';
import { nodeSql } from '../data/nodeSql';

const open: GroceryController[] = [];
afterEach(() => open.splice(0).forEach((c) => c.dispose()));

const LIST: GroceryItem[] = [
  groceryItem('g1', 'butter', 'Butter', { category: 'DAIRY_EGGS' }),
  groceryItem('g2', 'bread', 'Bread', { category: 'BAKERY' }),
  groceryItem('g3', 'onion', 'Onions', { category: 'PRODUCE' }),
];

interface Case {
  readonly name: string;
  /** The list showing: null = the person's own, else the family's. */
  readonly listOf: string | null;
  readonly mePantry: readonly string[];
  /** The family's pantry, by family id. */
  readonly familyPantry: Readonly<Record<string, readonly string[]>>;
  readonly skipped: readonly string[];
}

const cases: Case[] = [
  { name: 'Me list: the Me pantry', listOf: null, mePantry: ['Butter', 'Bread'], familyPantry: { fam1: ['Onions'] }, skipped: ['Bread', 'Butter'] },
  { name: 'Family list: the family pantry, not the Me one', listOf: 'fam1', mePantry: ['Butter', 'Bread'], familyPantry: { fam1: ['Onions'] }, skipped: ['Onions'] },
  { name: 'the bug: Family list with an empty family pantry skips nothing', listOf: 'fam1', mePantry: ['Butter', 'Bread', 'Onions'], familyPantry: {}, skipped: [] },
  { name: "Family list: another family's pantry on the phone doesn't count", listOf: 'fam1', mePantry: [], familyPantry: { old: ['Butter'] }, skipped: [] },
  { name: 'Me list with an empty Me pantry skips nothing, whatever the family has', listOf: null, mePantry: [], familyPantry: { fam1: ['Butter', 'Bread', 'Onions'] }, skipped: [] },
];

function setup(c: Case): { data: DataContainer; ctl: GroceryController } {
  const data = DataContainer.inMemory(nodeSql(), nodeSql());
  data.pantry.upsert(c.mePantry.map((n, i) => pantryItem(`m${i}`, n)));
  for (const [fid, names] of Object.entries(c.familyPantry)) {
    names.forEach((n, i) => data.familyPantry.rows.put(fid, `f${i}`, StampedDocs.stamped(SyncMappers.pantryFields(pantryItem(`f${i}`, n)), 1000), false));
  }
  if (c.listOf !== null) data.familyRoute.route('ann', c.listOf);
  data.grocery.addItems(LIST);
  const ctl = new GroceryController(data, new StoreBookFile(), () => 1000);
  open.push(ctl);
  return { data, ctl };
}

const skippedNames = (ctl: GroceryController): string[] => ctl.state.value.skipped.map((r) => r.item.name).sort();

test.each(cases.map((c) => [c.name, c] as const))('at home on the List: %s', (_n, c) => {
  const { ctl } = setup(c);
  expect(skippedNames(ctl)).toEqual([...c.skipped].sort());
});

test('switching the list between Me and Family follows that place pantry, live', () => {
  const { data, ctl } = setup(cases[0]!);
  expect(skippedNames(ctl)).toEqual(['Bread', 'Butter']);
  data.familyRoute.route('ann', 'fam1');
  expect(skippedNames(ctl)).toEqual(['Onions']);
  // A change to the family pantry shows at once.
  data.familyPantry.rows.put('fam1', 'f9', StampedDocs.stamped(SyncMappers.pantryFields(pantryItem('f9', 'Bread')), 2000), false);
  expect(skippedNames(ctl)).toEqual(['Bread', 'Onions']);
  data.familyRoute.route('ann', null);
  expect(skippedNames(ctl)).toEqual(['Bread', 'Butter']);
});
