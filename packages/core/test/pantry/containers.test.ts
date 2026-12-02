// Several containers of one thing (Todd 2026-12-01: "add something that allows for multiple copies of something, with
// bars for each item. (say I have two containers of pepper, etc)").
import { describe, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { kx } from '../../src/kotlin/jsonElement';
import { nodeSql } from '../data/nodeSql';
import { pantryItem, pantryItemFromJson, pantryItemToJson, toBars, toCounted, withCount, type PantryItem } from '../../src/model/models';
import {
  addContainer,
  amountsOf,
  asksContainerChoice,
  containerBars,
  containerCount,
  defaultScanChoice,
  drainAmounts,
  overallBars,
  overallLevel,
  reconcileContainers,
  refillContainer,
  scanAgain,
  scannedSlot,
  setContainerBars,
  usedUpContainer,
  withContainers,
} from '../../src/pantry/containers';
import { PantryDraw, reconciled, withFraction } from '../../src/pantry/draw';
import { PantryTidy, pantryMergeSummary } from '../../src/tidy/pantryTidy';
import { recipe } from '../../src/model/models';
import { IngredientParser } from '../../src/parse/parsing';

const pepper = (f: Partial<PantryItem> = {}): PantryItem => pantryItem('pepper', 'Black pepper', { category: 'SPICES', ...f });

describe('overall level', () => {
  test('out only when every container is used up', () => {
    expect(overallLevel([])).toBe('OUT');
    expect(overallLevel([0, 0])).toBe('OUT');
    expect(overallLevel([0.2])).toBe('LOW');
    expect(overallLevel([0.2, 0.2])).toBe('HALF');
  });

  test('low is the single-item threshold across all containers (one bar in all)', () => {
    expect(overallBars([0.2])).toBe(1);
    expect(overallLevel([0.2])).toBe('LOW');
    expect(overallLevel([0.2, 0.2])).not.toBe('LOW'); // two bars in all: no longer low
    expect(overallLevel([0.4])).toBe('HALF');
    expect(overallLevel([1, 0.4])).toBe('FULL');
    expect(overallLevel([0.4, 0.2])).toBe('HALF');
  });

  test('one container looks and stores exactly as before', () => {
    const one = withContainers(pepper(), [0.6]);
    expect(one).toMatchObject({ containers: null, level: 'HALF', fraction: 0.6 });
    expect(pantryItemToJson(one, true)).not.toHaveProperty('containers');
    expect(containerCount(pepper())).toBe(1);
    expect(containerCount(pepper({ level: 'OUT', fraction: 0 }))).toBe(0);
  });

  test('several: level and fraction are the bars across them in fifths, at most full (what an older phone shows)', () => {
    expect(withContainers(pepper(), [1, 0.4])).toMatchObject({ containers: [1, 0.4], level: 'FULL', fraction: 1 });
    expect(withContainers(pepper(), [0.4, 0.2])).toMatchObject({ level: 'HALF', fraction: 0.6 });
    expect(containerBars(0.01)).toBe(1);
    expect(containerBars(0)).toBe(0);
  });
});

describe('adding and removing containers', () => {
  test('Add another container: a new full one; ×2 then ×3', () => {
    const two = addContainer(pepper({ level: 'HALF', fraction: 0.4 }));
    expect(two.containers).toEqual([0.4, 1]);
    expect(containerCount(two)).toBe(2);
    expect(addContainer(two).containers).toEqual([0.4, 1, 1]);
  });

  test('Add another to something out is just one full container', () => {
    expect(addContainer(pepper({ level: 'OUT', fraction: 0 }))).toMatchObject({ containers: null, level: 'FULL', fraction: 1 });
  });

  test('a counted item gets one more instead', () => {
    expect(addContainer(withCount(pepper(), 2))).toMatchObject({ count: 3, containers: null });
  });

  test('Used up removes that container; the last one going makes it Out', () => {
    const two = withContainers(pepper(), [1, 0.4]);
    const one = usedUpContainer(two, 1);
    expect(one).toMatchObject({ containers: null, level: 'FULL', fraction: 1 });
    expect(usedUpContainer(one, 0)).toMatchObject({ containers: null, level: 'OUT', fraction: 0 });
    expect(usedUpContainer(two, 5)).toBe(two);
  });

  test('tapping bars sets that container only; none is used up', () => {
    const two = withContainers(pepper(), [1, 0.4]);
    expect(setContainerBars(two, 1, 1).containers).toEqual([1, 0.2]);
    expect(setContainerBars(two, 0, 3).containers).toEqual([0.6, 0.4]);
    expect(setContainerBars(two, 0, 0)).toMatchObject({ containers: null, fraction: 0.4 });
  });

  test('Same one, full again fills the container in use (the emptiest)', () => {
    expect(refillContainer(withContainers(pepper(), [1, 0.4, 0.6])).containers).toEqual([1, 1, 0.6]);
    expect(refillContainer(pepper({ level: 'OUT', fraction: 0 }))).toMatchObject({ level: 'FULL', containers: null });
  });

  test('switching to a count drops the containers; withFraction is one container again', () => {
    const two = withContainers(pepper(), [1, 0.4]);
    expect(withCount(two, 2).containers).toBeNull();
    expect(withFraction(two, 0.6)).toMatchObject({ containers: null, fraction: 0.6 });
  });

  test('Count it / Use bars keep how many: two containers are 2 cans, 3 cans are 3 full containers', () => {
    expect(toCounted(withContainers(pepper(), [1, 0.4]))).toMatchObject({ count: 2, containers: null });
    expect(toCounted(pepper({ level: 'HALF', fraction: 0.4 }))).toMatchObject({ count: 1 });
    expect(toBars(withCount(pepper(), 3))).toMatchObject({ count: null, containers: [1, 1, 1], level: 'FULL', fraction: 1 });
    expect(toBars(withCount(pepper(), 1))).toMatchObject({ count: null, containers: null, level: 'FULL' });
    expect(toBars(withCount(pepper(), 0))).toMatchObject({ count: null, containers: null, level: 'OUT' });
  });
});

describe('cooking draws from the container in use', () => {
  test('emptiest first, then the next', () => {
    expect(drainAmounts([1, 0.1], 0.05)).toEqual([1, 0.05]);
    expect(drainAmounts([1, 0.1], 0.3)).toEqual([0.8]);
    expect(drainAmounts([0.1], 0.3)).toEqual([]);
  });

  test('PantryDraw on an item with containers drains the one in use; one with none is untouched', () => {
    const two = withContainers(pantryItem('cumin', 'Ground cumin', { category: 'SPICES' }), [1, 0.5]);
    const r = recipe('r', 'Chili', { ingredients: [IngredientParser.parse('2 tbsp ground cumin', null)] });
    const [use] = PantryDraw.draw(r, [two], 1000);
    expect(use!.after.containers![0]).toBe(1);
    expect(use!.after.containers![1]).toBeLessThan(0.5);
    expect(use!.after.level).toBe('FULL');
  });
});

describe('older phones and the website (no containers)', () => {
  test('a doc with no containers field reads as one container, as before', () => {
    const p = pantryItemFromJson({ id: 'x', name: 'Salt', level: 'HALF', fraction: 0.6 });
    expect(p.containers).toBeNull();
    expect(reconciled(p)).toEqual(p);
  });

  test('a bad containers value never makes the item unreadable', () => {
    expect(pantryItemFromJson({ id: 'x', name: 'Salt', containers: 'two' }).containers).toBeNull();
    expect(pantryItemFromJson({ id: 'x', name: 'Salt', containers: [1, 'a'] }).containers).toBeNull();
  });

  test('containers round-trip through the sync JSON with their level and fraction', () => {
    const two = withContainers(pepper(), [1, 0.4]);
    const fields = SyncMappers.pantryFields(two);
    expect(kx.toString(fields.get('containers')!)).toBe('[1.0,0.4]');
    expect(SyncMappers.decodePantry('pepper', fields)).toEqual(two);
  });

  test('an older phone that used a bar (level / fraction only) uses it from the container in use', () => {
    const two = withContainers(pepper(), [0.6, 0.4]); // 5 bars in all: an older phone shows full
    expect(two.fraction).toBe(1);
    const tapped = reconciled({ ...two, level: 'FULL', fraction: 0.8 });
    expect(tapped).toMatchObject({ containers: [0.6, 0.2] });
    expect(reconciled(reconciled({ ...two, level: 'FULL', fraction: 0.8 }))).toEqual(tapped); // repeatable
  });

  test('an older phone that marked it Out: all used up', () => {
    const two = withContainers(pepper(), [1, 0.4]);
    expect(reconciled({ ...two, level: 'OUT', fraction: 0 })).toMatchObject({ level: 'OUT', containers: null });
  });

  test('an older phone that filled it: put back into the container in use', () => {
    const two = withContainers(pepper(), [0.2, 0.2]); // 2 bars: 0.4
    expect(reconciled({ ...two, level: 'FULL', fraction: 1 })).toMatchObject({ containers: [0.8, 0.2] });
  });

  test('a rename from an older phone keeps the containers', () => {
    const two = withContainers(pepper(), [1, 0.4]);
    expect(reconcileContainers({ ...two, name: 'Pepper' })).toMatchObject({ name: 'Pepper', containers: [1, 0.4] });
  });

  test('a count wins over containers', () => {
    expect(reconciled({ ...withContainers(pepper(), [1, 0.4]), count: 2, level: 'FULL' })).toMatchObject({ count: 2, containers: null });
  });
});

describe('scanner choice', () => {
  test('asks only for a bars item that is not out; the default is another one', () => {
    expect(asksContainerChoice(null)).toBe(false);
    expect(asksContainerChoice(pepper())).toBe(true);
    expect(asksContainerChoice(pepper({ level: 'OUT', fraction: 0 }))).toBe(false);
    expect(asksContainerChoice(withCount(pepper(), 2))).toBe(false);
    expect(defaultScanChoice(pepper())).toBe('another');
    expect(defaultScanChoice(pepper({ level: 'OUT', fraction: 0 }))).toBe('same');
  });

  test('another one adds a full container (the amount step sets it); same one fills the one in use', () => {
    const half = pepper({ level: 'HALF', fraction: 0.4, usesSinceRestock: 4 });
    expect(scanAgain(half, 'another')).toMatchObject({ containers: [0.4, 1], usesSinceRestock: 0 });
    expect(scannedSlot(half, 'another')).toBe(1);
    expect(scanAgain(half, 'same')).toMatchObject({ containers: null, fraction: 1 });
    expect(scannedSlot(half, 'same')).toBe(0);
    const two = withContainers(pepper(), [1, 0.4]);
    expect(scanAgain(two, 'another').containers).toEqual([1, 0.4, 1]);
    expect(scannedSlot(two, 'same')).toBe(1);
  });
});

describe('Tidy pantry', () => {
  test('merging duplicate rows keeps every container', () => {
    const a = withContainers(pantryItem('a', 'Paprika', { category: 'SPICES' }), [1, 0.4]);
    const b = pantryItem('b', 'paprika', { category: 'SPICES', level: 'HALF', fraction: 0.6 });
    const m = PantryTidy.merges([a, b])[0]!;
    expect(amountsOf(m.merged)).toEqual([1, 0.4, 0.6]);
  });

  // Todd (2026-12-01): "on the tidy pantry, do not merge duplicate items, because we added something to measure them".
  test('two bar rows at 5 and 2 bars: one item with containers [5, 2]', () => {
    const m = PantryTidy.merges([
      pantryItem('a', 'Black pepper', { category: 'SPICES', note: "8 oz pack · Lawry's" }),
      pantryItem('b', 'black pepper', { category: 'SPICES', level: 'HALF', fraction: 0.4, note: "Lawry's · use by May" }),
    ])[0]!;
    expect(m.merged).toMatchObject({ id: 'a', containers: [1, 0.4], level: 'FULL', fraction: 1, note: "8 oz pack · Lawry's · use by May" });
    expect(amountsOf(m.merged).map(containerBars)).toEqual([5, 2]);
    expect(pantryMergeSummary(m)).toBe('Black pepper ×2 → one item with 2 containers');
  });

  test('a row with containers [5, 3] and a row at 1 bar: [5, 3, 1]', () => {
    const m = PantryTidy.merges([
      withContainers(pepper({ id: 'a' }), [1, 0.6]),
      pepper({ id: 'b', level: 'LOW', fraction: 0.2 }),
    ])[0]!;
    expect(amountsOf(m.merged).map(containerBars)).toEqual([5, 3, 1]);
  });

  test('a row that is out adds no container; all out stays out', () => {
    const m = PantryTidy.merges([pepper({ id: 'a', level: 'HALF', fraction: 0.6 }), pepper({ id: 'b', level: 'OUT', fraction: 0 })])[0]!;
    expect(m.merged).toMatchObject({ containers: null, fraction: 0.6 });
    expect(pantryMergeSummary(m)).toBe('Black pepper ×2 → one item with 1 container');
    const out = PantryTidy.merges([pepper({ id: 'a', level: 'OUT', fraction: 0 }), pepper({ id: 'b', level: 'OUT', fraction: 0 })])[0]!;
    expect(out.merged).toMatchObject({ containers: null, level: 'OUT' });
  });

  test('counted 2 + 3 = 5; a bars row with some left beside a count is one more (as before)', () => {
    const m = PantryTidy.merges([withCount(pepper({ id: 'a' }), 2), withCount(pepper({ id: 'b' }), 3)])[0]!;
    expect(m.merged).toMatchObject({ count: 5, containers: null });
    expect(pantryMergeSummary(m)).toBe('Black pepper ×2 → one item, ×5 (cans / boxes)');
    expect(PantryTidy.merges([withCount(pepper({ id: 'a' }), 2), pepper({ id: 'b', level: 'LOW', fraction: 0.2 })])[0]!.merged.count).toBe(3);
  });
});

describe('on the phone', () => {
  test('containers live in their own table; the pantry table keeps its shape', () => {
    const data = DataContainer.inMemory(nodeSql(), nodeSql());
    data.pantry.upsert([pepper()]);
    data.pantry.addContainer(data.pantry.all()[0]!);
    expect(data.pantry.all()[0]).toMatchObject({ containers: [1, 1], level: 'FULL' });
    expect(data.pantry.setContainerBars(data.pantry.all()[0]!, 1, 2)).toBe('FULL');
    expect(data.pantry.all()[0]!.containers).toEqual([1, 0.4]);
    // A tap uses one bar of the container in use.
    data.pantry.tap(data.pantry.all()[0]!);
    expect(data.pantry.all()[0]!.containers).toEqual([1, 0.2]);
    data.pantry.tap(data.pantry.all()[0]!);
    expect(data.pantry.all()[0]).toMatchObject({ containers: null, level: 'FULL', fraction: 1 });
    expect(data.pantry.usedUpContainer(data.pantry.all()[0]!, 0)).toBe('OUT');
    const cols = data.db.sql.all('PRAGMA table_info(pantry)').map((r) => String(r['name']));
    expect(cols).not.toContain('containers');
    expect(data.db.sql.all('PRAGMA user_version')[0]).toMatchObject({ user_version: 6 });
  });
});
