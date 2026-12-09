// The Plan tab's hold menu (Todd, 2026-12-02): Open recipe / Move to another day / Remove, with Undo.
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { PlanRepository } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncMappers, SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import { FieldMerge, StampedDocs } from '../../src/sync/fieldMerge';
import { planEntry, type PlanEntry } from '../../src/model/plan';
import { PlanEntryMenu } from '../../src/plan/entryMenu';
import { kx } from '../../src/kotlin/jsonElement';
import { nodeSql } from '../data/nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function plan(uid: string | null = null, familyId: string | null = null) {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  let t = 1000;
  const clock = () => ++t;
  return { db, plan: new PlanRepository(db, clock, new SyncOutboxWriter(db, () => uid, clock, familyId === null ? null : () => familyId)) };
}

// 20424 = Tuesday, Dec 2 2025.
const TUE = 20424;
const soup: PlanEntry = planEntry('e1', TUE, 'RECIPE', 'Chicken soup', { recipeId: 'r1', servings: 6, note: 'double the carrots', makesExtra: true, course: 'DINNER' });

test('the menu: Open recipe only for a meal with a recipe, then Move to another day, Leftovers, then Remove', () => {
  expect(PlanEntryMenu.choices(soup).map((c) => c.label)).toEqual(['Open recipe', 'Move to another day', 'Leftovers on another day', 'Remove']);
  const byName = planEntry('n1', TUE, 'NOTE', 'Grilled cheese', { course: 'LUNCH' });
  expect(PlanEntryMenu.choices(byName).map((c) => c.action)).toEqual(['move', 'leftovers', 'remove']);
});

// Todd (2026-12-08): "lock recipes from getting moved ... if you mark them as 'I made this'. Give the option to add to
// another day though".
test('a made meal: Add to another day in place of Move, and a line saying why', () => {
  expect(PlanEntryMenu.choices(soup, true).map((c) => c.label)).toEqual(['Open recipe', 'Add to another day', 'Leftovers on another day', 'Remove']);
  expect(PlanEntryMenu.choices(soup, true).some((c) => c.action === 'move')).toBe(false);
  expect(PlanEntryMenu.madeNote(soup, true)).toBe('You made this on Tuesday, so it stays on that day.');
  expect(PlanEntryMenu.madeNote(soup, false)).toBeUndefined();
});

test('the picker: titles, buttons and Undo lines for Move, Add to another day and Leftovers', () => {
  expect(PlanEntryMenu.pickTitle('move')).toBe('Move to another day');
  expect(PlanEntryMenu.pickTitle('again')).toBe('Add to another day');
  expect(PlanEntryMenu.pickTitle('leftovers')).toBe('Leftovers on another day');
  expect(['move', 'again', 'leftovers'].map((m) => PlanEntryMenu.pickConfirm(m as 'move'))).toEqual(['Move', 'Add', 'Add']);
  expect(PlanEntryMenu.addedText(TUE + 2, 'LUNCH')).toBe('Added to Thursday lunch');
  expect(PlanEntryMenu.leftoversText(TUE + 1, 'DINNER')).toBe('Leftovers on Wednesday dinner');
  expect(PlanEntryMenu.leftoversTitle(soup)).toBe('Leftover Chicken soup');
  expect(PlanEntryMenu.leftoversTitle({ kind: 'LEFTOVERS', title: 'Leftover Chicken soup' })).toBe('Leftover Chicken soup');
});

test('Add to another day and Leftovers open on the day after the meal, and never on the meal itself', () => {
  const today = 20000;
  // Made today: tomorrow, same meal; the strip is Add to a day's two weeks from today.
  expect(PlanEntryMenu.pickStart('again', { epochDay: today, course: 'LUNCH' }, today, 14)).toEqual({ first: today, count: 14, day: today + 1, slot: 'LUNCH' });
  // A meal last week: today.
  expect(PlanEntryMenu.pickStart('leftovers', { epochDay: today - 5, course: null }, today, 14)).toEqual({ first: today, count: 14, day: today, slot: 'DINNER' });
  // Far ahead: the strip runs a week past the day after it.
  expect(PlanEntryMenu.pickStart('leftovers', { epochDay: today + 30, course: 'DINNER' }, today, 14)).toEqual({ first: today, count: 38, day: today + 31, slot: 'DINNER' });
  // Move is unchanged.
  expect(PlanEntryMenu.pickStart('move', { epochDay: today + 7, course: 'DINNER' }, today, 14)).toEqual(PlanEntryMenu.moveStart({ epochDay: today + 7, course: 'DINNER' }, today, 14));
  expect(PlanEntryMenu.pickOk(soup, TUE, 'DINNER')).toBe(false);
  expect(PlanEntryMenu.pickOk({ epochDay: TUE, course: null }, TUE, 'DINNER')).toBe(false);
  expect(PlanEntryMenu.pickOk(soup, TUE, 'LUNCH')).toBe(true);
  expect(PlanEntryMenu.pickOk(soup, TUE + 1, 'DINNER')).toBe(true);
});

test('the words: Removed Tuesday dinner, Moved to Thursday lunch; no meal set reads as dinner', () => {
  expect(PlanEntryMenu.weekday(0)).toBe('Thursday');
  expect(PlanEntryMenu.weekday(-1)).toBe('Wednesday');
  expect(PlanEntryMenu.removedText(soup)).toBe('Removed Tuesday dinner');
  expect(PlanEntryMenu.removedText({ epochDay: TUE + 5, course: 'BREAKFAST' })).toBe('Removed Sunday breakfast');
  expect(PlanEntryMenu.removedText({ epochDay: TUE, course: null })).toBe('Removed Tuesday dinner');
  expect(PlanEntryMenu.movedText(TUE + 2, 'LUNCH')).toBe('Moved to Thursday lunch');
  expect(PlanEntryMenu.title(soup)).toBe('Tuesday dinner: Chicken soup');
});

test('remove then restore brings back the exact entry: same id, day, meal, recipe, servings, note, makes extra', () => {
  const c = plan();
  c.plan.upsert(soup);
  c.plan.upsert(planEntry('e2', TUE, 'NOTE', 'Salad', { course: 'LUNCH' }));
  const gone = c.plan.remove('e1');
  expect(gone).toEqual(soup);
  expect(c.plan.range(TUE, TUE).map((e) => e.id)).toEqual(['e2']);
  expect(c.plan.remove('e1')).toBeNull();
  c.plan.restore(gone!);
  expect(c.plan.range(TUE, TUE).find((e) => e.id === 'e1')).toEqual(soup);
});

test('remove keeps an unset meal unset, so Undo writes back exactly what was stored', () => {
  const c = plan();
  const old = planEntry('o1', TUE, 'RECIPE', 'Old soup', { recipeId: 'r9', course: null });
  c.plan.upsert(old);
  // Read through the plan, it shows the recipe's default slot; the stored row has none.
  expect(c.plan.range(TUE, TUE)[0]!.course).toBe('DINNER');
  const gone = c.plan.remove('o1')!;
  expect(gone.course).toBeNull();
  c.plan.restore(gone);
  expect(c.db.plan.get('o1')!.course).toBeNull();
});

test('move puts the same entry on another day and meal, leaves the meals there alone, and Undo puts it back', () => {
  const c = plan();
  c.plan.upsert(soup);
  const thu = planEntry('e3', TUE + 2, 'RECIPE', 'Tacos', { recipeId: 'r3', course: 'LUNCH' });
  c.plan.upsert(thu);
  const before = c.plan.move('e1', TUE + 2, 'LUNCH');
  expect(before).toEqual(soup);
  expect(c.plan.range(TUE, TUE)).toEqual([]);
  const there = c.plan.range(TUE + 2, TUE + 2);
  expect(there.find((e) => e.id === 'e3')).toEqual(thu);
  expect(there.find((e) => e.id === 'e1')).toEqual({ ...soup, epochDay: TUE + 2, course: 'LUNCH' });
  c.plan.restore(before!);
  expect(c.plan.range(TUE, TUE)).toEqual([soup]);
  expect(c.plan.move('missing', TUE, 'DINNER')).toBeNull();
});

test('signed in: Remove queues a tombstone and Undo queues the whole entry after it, which revives it everywhere', () => {
  const c = plan('u1');
  c.plan.upsert(soup);
  const sent = c.db.syncOutbox.nextAfter(0, 100).length;
  const gone = c.plan.remove('e1')!;
  c.plan.restore(gone);
  const q = c.db.syncOutbox.nextAfter(0, 100).slice(sent);
  expect(q.map((e) => [e.collection, e.docId])).toEqual([
    ['users/u1/plan', 'e1'],
    ['users/u1/plan', 'e1'],
  ]);
  expect(q[0]!.fieldsJson).toBe('{"isDeleted":true}');
  expect(q[1]!.createdAt).toBeGreaterThan(q[0]!.createdAt);
  // What the server and every phone compute from the three writes (FieldMerge, the same everywhere).
  const fields = SyncMappers.planFields(gone);
  let doc = StampedDocs.stamped(fields, 1);
  doc = FieldMerge.merge(doc, StampedDocs.deleted(q[0]!.createdAt));
  expect(StampedDocs.isDeleted(doc)).toBe(true);
  doc = FieldMerge.merge(doc, StampedDocs.stamped(fields, q[1]!.createdAt));
  expect(StampedDocs.isDeleted(doc)).toBe(false);
  expect(kx.toString(doc.fields.get('servings')!)).toBe('6');
});

test("the family's shared plan: Remove and Undo go to the family's plan", () => {
  const c = plan('u1', 'fam1');
  c.plan.upsert(soup);
  const sent = c.db.syncOutbox.nextAfter(0, 100).length;
  c.plan.restore(c.plan.remove('e1')!);
  const paths = c.db.syncOutbox.nextAfter(0, 100).slice(sent).map((e) => e.collection);
  expect(paths).toHaveLength(2);
  expect(new Set(paths)).toEqual(new Set([paths[0]]));
  expect(paths[0]).toContain('fam1');
});

// Bug hunt 2026-12-03 (verify p2, new issue 2): Move to another day opened on Today with the meal's day off screen.
test("Move to another day opens on the meal's own day and meal", () => {
  const today = 20000;
  // Thursday dinner, a week ahead: within the two weeks Add to a day offers.
  expect(PlanEntryMenu.moveStart({ epochDay: today + 7, course: 'DINNER' }, today, 14)).toEqual({ first: today, count: 14, day: today + 7, slot: 'DINNER' });
  // No meal set: Dinner, as the Plan tab shows it.
  expect(PlanEntryMenu.moveStart({ epochDay: today + 1, course: null }, today, 14).slot).toBe('DINNER');
  expect(PlanEntryMenu.moveStart({ epochDay: today, course: 'LUNCH' }, today, 14)).toEqual({ first: today, count: 14, day: today, slot: 'LUNCH' });
  // Before today (last Monday's): the strip starts there, so the meal's day is in it.
  expect(PlanEntryMenu.moveStart({ epochDay: today - 3, course: 'SNACK' }, today, 14)).toEqual({ first: today - 3, count: 17, day: today - 3, slot: 'SNACK' });
  // Further ahead than two weeks: the strip runs on to a week past it.
  const far = PlanEntryMenu.moveStart({ epochDay: today + 30, course: 'BREAKFAST' }, today, 14);
  expect(far).toEqual({ first: today, count: 37, day: today + 30, slot: 'BREAKFAST' });
  expect(far.day).toBeGreaterThanOrEqual(far.first);
  expect(far.day).toBeLessThan(far.first + far.count);
});
