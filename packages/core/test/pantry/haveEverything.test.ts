import { describe, expect, test } from 'vitest';
import { ingredient } from '../../src/model/units';
import { pantryItem, recipe } from '../../src/model/models';
import { HaveEverything, HaveEverythingRunner } from '../../src/pantry/haveEverything';

const pancakes = recipe('p', 'Pancakes', { ingredients: [ingredient('Flour'), ingredient('Eggs'), ingredient('Milk')] });
const crepes = recipe('c', 'Crepes', { ingredients: [ingredient('Flour'), ingredient('Eggs'), ingredient('Butter')] });
const empty = recipe('e', 'Nothing listed');
const pantry = [pantryItem('1', 'Flour'), pantryItem('2', 'Eggs'), pantryItem('3', 'Milk', { level: 'LOW' })];

describe('Have everything', () => {
  test('only recipes with every ingredient in the pantry; low still counts, one short does not, none listed never', () => {
    const ready = HaveEverything.readyIds([pancakes, crepes, empty], pantry);
    expect([...ready]).toEqual(['p']);
    expect(HaveEverything.only([crepes, pancakes], ready).map((r) => r.id)).toEqual(['p']);
  });

  test('an item that ran out is not had; an empty pantry has nothing', () => {
    expect(HaveEverything.readyIds([pancakes], [pantryItem('1', 'Flour'), pantryItem('2', 'Eggs'), pantryItem('3', 'Milk', { level: 'OUT' })]).size).toBe(0);
    expect(HaveEverything.readyIds([pancakes], []).size).toBe(0);
  });

  test('the runner drops an older answer when a newer update comes in', () => {
    const queued: (() => void)[] = [];
    const seen: string[][] = [];
    const r = new HaveEverythingRunner((s) => seen.push([...s]), (f) => queued.push(f));
    r.update([pancakes, crepes], pantry);
    r.update([pancakes, crepes], [...pantry, pantryItem('4', 'Butter')]);
    queued.forEach((f) => f());
    expect(seen).toEqual([['c', 'p']]);
  });
});
