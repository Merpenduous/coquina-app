// Bug hunt p4 (2026-12-03): the Family list held ONE item whose text was 19 lines, a pasted list. Each line is its own
// item now (List add, Pantry add, and the website's add boxes, against the same golden answers).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { GroceryController, StoreBookFile } from '../../src/grocery/groceryList';
import { PastedLines } from '../../src/grocery/pastedLines';
import { StoreBook } from '../../src/grocery/storeBook';
import { pantryItem } from '../../src/model/models';
import { newPantryItems } from '../../src/pantry/pantryScreen';
import { nodeSql } from '../data/nodeSql';

interface Golden {
  split: { name: string; text: string; expect: string[] }[];
  confirm: { lines: string[]; needs: boolean; title?: string; body?: string; button?: string }[];
}
const golden = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'grocery', 'pasted_lines_golden.json'), 'utf8')) as Golden;

test.each(golden.split.map((c) => [c.name, c] as const))('golden split: %s', (_n, c) => {
  expect(PastedLines.split(c.text)).toEqual(c.expect);
});

test('golden confirm: more than three lines ask "Add N items?"', () => {
  for (const c of golden.confirm) {
    expect(PastedLines.needsConfirm(c.lines), JSON.stringify(c)).toBe(c.needs);
    if (c.title !== undefined) expect(PastedLines.confirmTitle(c.lines.length)).toBe(c.title);
    if (c.body !== undefined) expect(PastedLines.confirmBody(c.lines)).toBe(c.body);
    if (c.button !== undefined) expect(PastedLines.confirmButton(c.lines.length)).toBe(c.button);
  }
});

const open: GroceryController[] = [];
afterEach(() => open.splice(0).forEach((c) => c.dispose()));

test('List add: a pasted list is one item per line, each read for its amount, all in the store shown', () => {
  const data = DataContainer.inMemory(nodeSql(), nodeSql());
  const book = new StoreBookFile();
  book.book.value = StoreBook.EMPTY.add('Aldi');
  const c = new GroceryController(data, book, () => 1000);
  open.push(c);
  c.show('Aldi');
  expect(c.addManual('• Cereal\n• 2 lb ground turkey\n\n• Red onions\n')).toBe(3);
  const items = data.grocery.all();
  expect(items.map((g) => g.name).sort()).toEqual(['Cereal', 'Ground turkey', 'Red onions']);
  expect(items.every((g) => g.store === 'Aldi')).toBe(true);
  expect(items.find((g) => g.name === 'Ground turkey')!.amount?.min).toBe(2);
  // One typed line: as before.
  expect(c.addManual('  milk ')).toBe(1);
  expect(c.addManual('   ')).toBe(0);
  expect(data.grocery.all().length).toBe(4);
});

test('Pantry add: one item per line, each on its own shelf unless picked; ones already there are left out', () => {
  const have = [pantryItem('p1', 'Butter', { category: 'FRIDGE' })];
  const isThere = (name: string): boolean => have.some((p) => p.name.toLowerCase() === name.toLowerCase());
  const got = newPantryItems('Butter\nMaple syrup\n- Cumin\nmaple syrup', null, 4, isThere);
  expect(got.items.map((p) => p.name)).toEqual(['Maple syrup', 'Cumin']);
  expect(got.already).toBe(2);
  expect(got.items.find((p) => p.name === 'Cumin')!.category).not.toBe('OTHER');
  const picked = newPantryItems('Rice\nBeans', 'PANTRY', 4, () => false);
  expect(picked.items.map((p) => p.category)).toEqual(['PANTRY', 'PANTRY']);
});
