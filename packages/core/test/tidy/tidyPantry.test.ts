// Tidy up's pantry (Todd 2026-12-02: "make the app's Tidy up include the full pantry clean-up"): Tidy pantry runs the
// full Clean up pantry (not only the merge), on the pantry on screen (Me or Family); Tidy everything ends with the same
// preview only when it has changes; each has its own Undo.
import { describe, expect, test } from 'vitest';
import { aiQuota } from '../../src/cloud/cloudContracts';
import { DataContainer } from '../../src/data/dataContainer';
import { pantryItem, type PantryItem } from '../../src/model/models';
import { pantryCleanUpEditKey, planPantryCleanUp } from '../../src/pantry/pantryCleanUp';
import { PantryTidy } from '../../src/tidy/pantryTidy';
import { EverythingPlans, type EverythingState } from '../../src/tidy/tidyEverything';
import { applyPantryCleanUpOn, everythingPantryStep, everythingPantryStepDue, shownPantry } from '../../src/tidy/tidyPantry';
import { TidyUpWords } from '../../src/tidy/tidyUpWords';
import { nodeSql } from '../data/nodeSql';

const fresh = (): DataContainer => DataContainer.inMemory(nodeSql(), nodeSql());

const SEED: PantryItem[] = [
  pantryItem('a', 'McCormick Ground Cumin', { category: 'SPICES' }),
  pantryItem('b', 'Ground cumin', { category: 'SPICES', level: 'LOW', fraction: 0.2 }),
  pantryItem('c', 'McCormick Montreal Chicken Seasoning', { category: 'FRIDGE' }),
  pantryItem('d', "Lawry's Seasoned Salt 8 oz", { category: 'SPICES', note: 'top shelf' }),
  pantryItem('e', 'Pepper', { category: 'SPICES' }),
];

const rows = (l: readonly PantryItem[]) => l.map((p) => [p.id, p.name, p.brand, p.quantity, p.category] as const).sort();

function inFamily(): DataContainer {
  const d = fresh();
  d.pantryPlaces.setFamily({ id: 'fam1', name: 'The Clarks' });
  d.pantryPlaces.show('family');
  return d;
}

describe('Tidy pantry runs the full Clean up pantry', () => {
  test('brands out of names, sizes to Size, the right shelf, the same thing combined: not only the merge', () => {
    const data = fresh();
    data.pantry.upsert(SEED);
    // The old Tidy pantry merged and nothing else.
    expect(PantryTidy.merges(data.pantry.all())).toEqual([]);
    const { side } = shownPantry(data);
    expect(side).toBe('me');
    const r = applyPantryCleanUpOn(data, side, planPantryCleanUp(data.pantry.all()), new Set());
    expect(r).toMatchObject({ side: 'me', edited: 3, merged: 1, stale: false });
    const now = data.pantry.all();
    expect(now.map((p) => [p.name, p.brand, p.quantity, p.category]).sort()).toEqual(
      [
        ['Ground Cumin', 'McCormick', null, 'SPICES'],
        ['Montreal Chicken Seasoning', 'McCormick', null, 'SPICES'],
        ['Seasoned Salt', "Lawry's", '8 oz', 'SPICES'],
        ['Pepper', null, null, 'SPICES'],
      ].sort(),
    );
    // Duplicates combined as containers: one cumin, two containers.
    expect(now.find((p) => p.name === 'Ground Cumin')!.containers?.length).toBe(2);
    // Your own pantry: one Tidy batch, so it is in Recent changes.
    expect(r.batchId).not.toBeNull();
    expect(data.tidy.undoable().map((b) => b.id)).toContain(r.batchId);
  });

  test('unticked changes are left as they are', () => {
    const data = fresh();
    data.pantry.upsert(SEED);
    const plan = planPantryCleanUp(data.pantry.all());
    const off = new Set(plan.edits.filter((e) => e.before.id !== 'd').map(pantryCleanUpEditKey));
    applyPantryCleanUpOn(data, 'me', planPantryCleanUp(data.pantry.all(), off), off);
    expect(data.pantry.all().map((p) => p.name).sort()).toEqual(['Ground cumin', 'McCormick Ground Cumin', 'McCormick Montreal Chicken Seasoning', 'Pepper', 'Seasoned Salt']);
  });

  test('the Family pantry when the Pantry tab shows it: written there, the person\'s own left alone', () => {
    const data = inFamily();
    data.pantry.upsert([pantryItem('m', 'McCormick Paprika', { category: 'SPICES' })]);
    data.familyPantry.upsert(SEED);
    const { side, pantry } = shownPantry(data);
    expect(side).toBe('family');
    const r = applyPantryCleanUpOn(data, side, planPantryCleanUp(pantry.all()), new Set());
    expect(r).toMatchObject({ side: 'family', batchId: null, edited: 3, merged: 1, stale: false });
    expect(data.familyPantry.all().map((p) => p.name).sort()).toEqual(['Ground Cumin', 'Montreal Chicken Seasoning', 'Pepper', 'Seasoned Salt']);
    expect(data.pantry.all().map((p) => p.name)).toEqual(['McCormick Paprika']);
  });

  test('a row changed since the preview: nothing is written', () => {
    const data = fresh();
    data.pantry.upsert(SEED);
    const plan = planPantryCleanUp(data.pantry.all());
    data.pantry.upsert([{ ...data.pantry.all().find((p) => p.id === 'c')!, note: 'changed on another phone' }]);
    expect(applyPantryCleanUpOn(data, 'me', plan, new Set())).toMatchObject({ stale: true, batchId: null, changes: [] });
    expect(data.pantry.all().find((p) => p.id === 'a')!.name).toBe('McCormick Ground Cumin');
  });
});

describe('Undo', () => {
  test('your own pantry: every row back, and the batch leaves Recent changes', () => {
    const data = fresh();
    data.pantry.upsert(SEED);
    const before = rows(data.pantry.all());
    const r = applyPantryCleanUpOn(data, 'me', planPantryCleanUp(data.pantry.all()), new Set());
    expect(r.undo()).toEqual({ restored: r.changes.length, leftAlone: 0 });
    expect(rows(data.pantry.all())).toEqual(before);
    expect(data.tidy.undoable().map((b) => b.id)).not.toContain(r.batchId);
  });

  test('the Family pantry: its own Undo puts every row back', () => {
    const data = inFamily();
    data.familyPantry.upsert(SEED);
    const before = rows(data.familyPantry.all());
    const r = applyPantryCleanUpOn(data, 'family', planPantryCleanUp(data.familyPantry.all()), new Set());
    expect(r.undo()).toEqual({ restored: r.changes.length, leftAlone: 0 });
    expect(rows(data.familyPantry.all())).toEqual(before);
  });

  test('a row changed again since is left as it is now', () => {
    for (const data of [fresh(), inFamily()]) {
      const { side, pantry } = shownPantry(data);
      pantry.upsert(SEED);
      const r = applyPantryCleanUpOn(data, side, planPantryCleanUp(pantry.all()), new Set());
      const pepperless = pantry.all().find((p) => p.name === 'Seasoned Salt')!;
      pantry.upsert([{ ...pepperless, note: 'moved to the cupboard' }]);
      const u = r.undo();
      expect([side, u.leftAlone]).toEqual([side, 1]);
      expect(u.restored).toBe(r.changes.length - 1);
      expect(pantry.all().find((p) => p.id === 'd')!.note).toBe('moved to the cupboard');
    }
  });

  test('nothing written: Undo does nothing', () => {
    const data = fresh();
    data.pantry.upsert([pantryItem('e', 'Pepper', { category: 'SPICES' })]);
    const r = applyPantryCleanUpOn(data, 'me', planPantryCleanUp(data.pantry.all()), new Set());
    expect(r.changes).toEqual([]);
    expect(r.undo()).toEqual({ restored: 0, leftAlone: 0 });
  });
});

/** A Tidy everything state for the step's timing (only the fields it reads matter). */
function state(o: Partial<EverythingState>): EverythingState {
  return {
    stage: 'PICK', loaded: true, level: 'simplify', plan: EverythingPlans.empty(), readiness: null, phase: 'cleanUp', progress: [0, 0],
    stopping: false, cleanRows: [], organizeRows: [], simplifyRows: [], skipped: [], stopped: null, used: 0, busy: false,
    applied: null, undone: null, error: null, redo: false, redoExtra: 0, background: null, ready: null, otherTool: null, notice: null, ...o,
  };
}

describe('Tidy everything\'s pantry step', () => {
  test('only when the pantry on screen has changes; skipped silently otherwise', () => {
    const data = fresh();
    expect(everythingPantryStep(data.pantry.all())).toBeNull(); // empty pantry
    data.pantry.upsert([pantryItem('e', 'Pepper', { category: 'SPICES' })]);
    expect(everythingPantryStep(data.pantry.all())).toBeNull(); // nothing to change
    expect(everythingPantryStep(null)).toBeNull(); // no pantry (a box's Tidy up)
    data.pantry.upsert(SEED);
    const step = everythingPantryStep(data.pantry.all());
    expect(step).toEqual(planPantryCleanUp(data.pantry.all())); // the same planner as Clean up pantry
    expect(step!.edits.length + step!.merges.length).toBe(4);
    // Applied: the step has nothing left, so the next run skips it.
    applyPantryCleanUpOn(data, 'me', step!, new Set());
    expect(everythingPantryStep(data.pantry.all())).toBeNull();
  });

  test('the Family pantry when it is on screen, not the person\'s own', () => {
    const data = inFamily();
    data.pantry.upsert(SEED);
    expect(everythingPantryStep(shownPantry(data).pantry.all())).toBeNull();
    data.familyPantry.upsert([pantryItem('a', 'McCormick Ground Cumin', { category: 'SPICES' })]);
    expect(everythingPantryStep(shownPantry(data).pantry.all())!.edits.map((e) => e.after.name)).toEqual(['Ground Cumin']);
  });

  test('comes after the recipe steps: never while recipes are sent or a review waits', () => {
    const recipe = { id: 'r1' } as EverythingState['plan']['cleanUp'][number];
    const withRecipes = EverythingPlans.empty();
    const planned = { ...withRecipes, cleanUp: [recipe] };
    const row = { recipe, value: [], accepted: true };
    expect(everythingPantryStepDue(state({ stage: 'PICK', plan: planned }))).toBe(false);
    expect(everythingPantryStepDue(state({ stage: 'PICK', loaded: false }))).toBe(false);
    expect(everythingPantryStepDue(state({ stage: 'PICK' }))).toBe(true); // every recipe already tidy: the pantry is the only step
    expect(everythingPantryStepDue(state({ stage: 'RUNNING', plan: planned }))).toBe(false);
    expect(everythingPantryStepDue(state({ stage: 'REVIEW', simplifyRows: [row] }))).toBe(false);
    expect(everythingPantryStepDue(state({ stage: 'REVIEW' }))).toBe(true); // nothing came back to apply
    expect(everythingPantryStepDue(state({ stage: 'REVIEW', busy: true }))).toBe(false);
    expect(everythingPantryStepDue(state({ stage: 'DONE' }))).toBe(true);
  });
});

describe('Tidy up\'s words', () => {
  test('Tidy everything names the pantry only where there is one; Tidy pantry says what the full clean-up does', () => {
    expect(TidyUpWords.everything(true).body).toContain('pantry');
    expect(TidyUpWords.everything(false).body).not.toContain('pantry');
    expect(TidyUpWords.pantry).toMatchObject({ title: 'Tidy pantry', cost: 'Free, works offline' });
    for (const w of ['brands', 'sizes', 'shelf', 'listed twice']) expect(TidyUpWords.pantry.body).toContain(w);
  });

  // Todd 2026-12-02: Organize costs 3 actions per 20 recipes (ACTION_COSTS on the server); it said "1 use per 20".
  test('the prices are in actions, at the server\'s price; a family account\'s stay its own uses', () => {
    expect(TidyUpWords.organize.cost).toBe('3 actions per 20 recipes');
    expect(TidyUpWords.cleanUp.cost).toBe('1 action per recipe');
    expect(TidyUpWords.everything(true).cost).toBe('Shows the actions before it starts. The pantry part is free.');
    expect(TidyUpWords.everything(false).cost).toBe('Shows the actions before it starts');
    const priced = TidyUpWords.forQuota(aiQuota(0, 0, null, false, { balance: 10, costs: { organize: 4 } }));
    expect(priced.organize.cost).toBe('4 actions per 20 recipes');
    expect(priced.pantry).toEqual(TidyUpWords.pantry);
    expect(TidyUpWords.forQuota(null).organize).toEqual(TidyUpWords.organize);
    const family = TidyUpWords.forQuota(aiQuota(0, 30, null, true, { plusSource: 'FAMILY', costs: { organize: 3 } }));
    expect([family.organize.cost, family.cleanUp.cost]).toEqual(['1 advanced feature use per 20 recipes', '1 advanced feature use per recipe']);
    expect(family.everything(false).cost).toBe('Shows the uses before it starts');
    for (const w of [TidyUpWords, priced]) expect(JSON.stringify([w.organize, w.cleanUp, w.everything(true)])).not.toMatch(/\buses?\b/);
  });
});
