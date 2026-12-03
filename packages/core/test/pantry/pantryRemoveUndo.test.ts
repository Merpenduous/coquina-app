// Bug hunt 2026-12-02 (phase 1, item 1): Pantry > hold an item > Remove, then Undo on "Removed Milk." left the item
// gone. Remove now hands back the item exactly as stored, and Undo restores it (same id, count, containers, brand and
// size), in your own pantry and the family's, and the screen's observer sees it come back.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { pantryItem, type PantryItem } from '../../src/model/models';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

const open: { close(): void }[] = [];
let dir: string;
let t = 10_000;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-pantry-undo-'));
  t = 10_000;
});
afterEach(() => {
  open.splice(0).forEach((d) => d.close());
  rmSync(dir, { recursive: true, force: true });
});

function openData(): DataContainer {
  const sql = nodeSql(join(dir, 'recipe.db'));
  const scratch = nodeSql();
  open.push(sql, scratch);
  return DataContainer.open(sql, scratch, nodeFiles, { filesDir: join(dir, 'files') }, { clock: () => ++t }).container;
}

const milk = (): PantryItem => ({ ...pantryItem('', 'Milk', { category: 'FRIDGE' }), brand: 'Kroger', quantity: '1 gal' });

for (const side of ['me', 'family'] as const) {
  test(`${side}: Remove then Undo brings the item back exactly, and the screen sees it`, () => {
    const d = openData();
    if (side === 'family') {
      d.pantryPlaces.setFamily({ id: 'fam1', name: 'The Clarks' });
      d.pantryPlaces.show('family');
    }
    const pantry = d.pantryPlaces.current();
    pantry.upsert([milk(), pantryItem('', 'Eggs', { category: 'FRIDGE' })]);
    const eggs = pantry.all().find((p) => p.name === 'Eggs')!;
    pantry.setCount(eggs, 6);
    const seen: string[][] = [];
    const sub = pantry.observe((l) => seen.push(l.map((p) => p.name).sort()));
    for (const name of ['Milk', 'Eggs']) {
      const it = pantry.all().find((p) => p.name === name)!;
      const gone = pantry.remove(it.id);
      expect(gone).toEqual(it);
      expect(pantry.all().some((p) => p.id === it.id)).toBe(false);
      expect(pantry.remove(it.id)).toBeNull(); // already gone
      pantry.restore(gone!);
      const back = pantry.all().find((p) => p.id === it.id)!;
      expect({ ...back, updatedAt: 0 }).toEqual({ ...it, updatedAt: 0 });
    }
    expect(seen.at(-1)).toEqual(['Eggs', 'Milk']);
    expect(seen).toContainEqual(['Eggs']); // Milk was gone in between
    sub.close();
  });
}

test('an Undo after the item was removed twice over (a second Remove) still brings it back once', () => {
  const d = openData();
  d.pantry.upsert([milk()]);
  const it = d.pantry.all()[0]!;
  const gone = d.pantry.remove(it.id)!;
  d.pantry.restore(gone);
  d.pantry.restore(gone);
  expect(d.pantry.all().filter((p) => p.name === 'Milk')).toHaveLength(1);
});
