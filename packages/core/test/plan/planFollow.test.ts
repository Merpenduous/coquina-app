// Plan entries follow a recipe moved into a box (Todd, 2026-12-02: "plan entries moved to family box should point at
// family box"): plan/planFollow.ts over the real plan table, the family route's stash and FamilyService's snapshots.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { FamilyTables } from '../../src/data/familyRoute';
import { LocalSyncStore } from '../../src/data/localSyncStore';
import { FakeFamilyRemote } from '../../src/family/fakeFamilyRemote';
import { FamilyService } from '../../src/family/familyService';
import { recipe } from '../../src/model/models';
import { planEntry } from '../../src/model/plan';
import { IngredientParser } from '../../src/parse/parsing';
import { PlanFollow, planBoxItemFor } from '../../src/plan/planFollow';
import { nodeSql } from '../data/nodeSql';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 2));
async function until(ok: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await tick();
  }
  throw new Error(`timed out waiting for ${what}`);
}

let remote: FakeFamilyRemote;
let auth: FakeAuthService;
let data: DataContainer;
let family: FamilyService;
let follow: PlanFollow;

beforeEach(() => {
  remote = new FakeFamilyRemote('ann', 'Ann');
  auth = new FakeAuthService();
  auth.setUser(authUser('ann', 'ann@example.com', 'Ann', null));
  data = DataContainer.inMemory(nodeSql(), nodeSql(), { auth });
  family = new FamilyService(remote, auth, data.familyRoute, new FamilyTables(data.db), data.recipes, data.plan, data.grocery);
  family.start();
  follow = new PlanFollow({
    plan: data.plan,
    route: data.familyRoute,
    uid: () => 'ann',
    now: () => 1700000005000,
    recipes: data.recipes,
    shareSnapshot: (fid, r, id) => void family.shareSnapshotAs(fid, r, id),
  });
});
afterEach(() => family.close());

const ids = (from = 0, to = 1000): (string | null)[] => data.plan.range(from, to).map((e) => e.recipeId);
const outboxPaths = (): string[] => data.db.syncOutbox.nextAfter(0, 500).map((e) => e.collection);

test("the person's own plan: every entry on the moved recipe names its box id; other entries stay; sync sends the change", () => {
  const soup = data.recipes.save(recipe('', 'Soup'));
  const pie = data.recipes.save(recipe('', 'Pie'));
  data.plan.upsertAll([
    planEntry('e1', 100, 'RECIPE', 'Soup', { recipeId: soup.id, course: 'DINNER' }),
    planEntry('e2', 107, 'RECIPE', 'Soup', { recipeId: soup.id, servings: 6 }),
    planEntry('e3', 101, 'RECIPE', 'Pie', { recipeId: pie.id }),
    planEntry('e4', 102, 'NOTE', 'Pizza night'),
  ]);
  const before = outboxPaths().length;
  expect(follow.moved(soup.id, 'boxSoup', 'g1')).toEqual({ own: 2, shared: 0 });
  const plan = data.plan.range(0, 1000);
  expect(plan.map((e) => [e.id, e.recipeId])).toEqual([['e1', 'boxSoup'], ['e3', pie.id], ['e4', null], ['e2', 'boxSoup']]);
  // Nothing else about them changes.
  expect(plan.find((e) => e.id === 'e2')!.servings).toBe(6);
  expect(plan.find((e) => e.id === 'e1')!.title).toBe('Soup');
  expect(outboxPaths().slice(before)).toEqual(['users/ann/plan', 'users/ann/plan']);
  // Again: nothing left to change.
  expect(follow.moved(soup.id, 'boxSoup', 'g1')).toEqual({ own: 0, shared: 0 });
});

test("a move into the family's box while its plan is showing: the family's plan follows, the snapshot goes up under the box id, and the person's own (stashed) plan follows when they come back to it", async () => {
  const soup = data.recipes.save(recipe('', 'Soup', { ingredients: [IngredientParser.parse('1 onion')] }));
  data.plan.upsert(planEntry('mine', 100, 'RECIPE', 'Soup', { recipeId: soup.id }));
  data.plan.upsert(planEntry('mine2', 101, 'NOTE', 'Leftovers'));
  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' }, true);
  remote.entitled = true;
  await until(() => family.routed.value === 'f1', 'routed to the family');
  // Bob planned Ann's soup on the family's plan (its snapshot is under her own id).
  data.plan.upsert(planEntry('fam', 103, 'RECIPE', 'Soup', { recipeId: soup.id }));
  await until(() => remote.recipes.get('f1')?.has(soup.id) ?? false, 'snapshot of the own recipe');

  expect(follow.moved(soup.id, 'boxSoup', 'f1')).toEqual({ own: 1, shared: 1 });
  expect(ids()).toEqual(['boxSoup']);
  expect(outboxPaths()).toContain('families/f1/plan');
  await until(() => remote.recipes.get('f1')?.has('boxSoup') ?? false, 'snapshot under the box id');
  expect(remote.recipes.get('f1')!.get('boxSoup')!.ingredients).toEqual(['1 onion']);
  // Older apps and the website open it from that snapshot; this one too when the box can't be reached.
  await until(() => family.snapshots.value.has('boxSoup'), 'snapshot seen');
  expect(family.recipeFor('boxSoup')!.title).toBe('Soup');

  await family.leave();
  await until(() => family.routed.value === null, 'back to your own');
  expect(data.plan.range(0, 1000).map((e) => [e.id, e.recipeId])).toEqual([['mine', 'boxSoup'], ['mine2', null]]);
  // Marked to sync: the route change sends it whole (FirestoreSyncService.enqueueUnsynced).
  expect(new LocalSyncStore(data.db).pendingRows('PLAN').map(([id]) => id)).toContain('mine');
});

test("a move into a Friend Group's box while the family's plan is showing: only the person's own plan follows", async () => {
  const soup = data.recipes.save(recipe('', 'Soup'));
  data.plan.upsert(planEntry('mine', 100, 'RECIPE', 'Soup', { recipeId: soup.id }));
  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' }, true);
  remote.entitled = true;
  await until(() => family.routed.value === 'f1', 'routed to the family');
  data.plan.upsert(planEntry('fam', 103, 'RECIPE', 'Soup', { recipeId: soup.id }));

  expect(follow.moved(soup.id, 'groupSoup', 'g1')).toEqual({ own: 1, shared: 0 });
  // The rest of the family can't open the group's box: their entry keeps the snapshot it has.
  expect(ids()).toEqual([soup.id]);
  await tick();
  expect(remote.recipes.get('f1')?.has('groupSoup') ?? false).toBe(false);
  await family.leave();
  await until(() => family.routed.value === null, 'back to your own');
  expect(ids()).toEqual(['groupSoup']);
});

test('Copy all on leaving: the own plan names the copy; with the family plan showing, only the stashed own plan does', async () => {
  data.plan.upsert(planEntry('mine', 100, 'RECIPE', 'Soup', { recipeId: 'boxSoup' }));
  expect(follow.copiedBack('boxSoup', 'copy1')).toEqual({ own: 1, shared: 0 });
  expect(ids()).toEqual(['copy1']);

  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' }, true);
  remote.entitled = true;
  await until(() => family.routed.value === 'f1', 'routed to the family');
  data.plan.upsert(planEntry('fam', 103, 'RECIPE', 'Pie', { recipeId: 'boxPie' }));
  data.familyRoute.repointOwnPlan('ann', 'copy1', 'boxPie', 1); // the stash holds an entry on boxPie now
  expect(follow.copiedBack('boxPie', 'copy2')).toEqual({ own: 1, shared: 0 });
  // The family keeps its entry on the box recipe.
  expect(ids()).toEqual(['boxPie']);
  await family.leave();
  await until(() => family.routed.value === null, 'back to your own');
  expect(ids()).toEqual(['copy2']);
});

test('the stash: deleted rows, other recipes and a missing stash are left alone', () => {
  expect(data.familyRoute.repointOwnPlan('nobody', 'a', 'b', 1)).toBe(0);
  data.familyRoute.route('ann', 'f1', {
    stash: {
      plan: [
        { id: 'x', fieldsJson: JSON.stringify({ id: 'x', epochDay: 1, kind: 'RECIPE', title: 'A', recipeId: 'a', extra: 'kept' }), deleted: false, pending: false, updatedAt: 5 },
        { id: 'y', fieldsJson: JSON.stringify({ id: 'y', epochDay: 1, kind: 'RECIPE', title: 'A', recipeId: 'a' }), deleted: true, pending: false, updatedAt: 5 },
        { id: 'z', fieldsJson: JSON.stringify({ id: 'z', epochDay: 1, kind: 'RECIPE', title: 'B', recipeId: 'b2' }), deleted: false, pending: false, updatedAt: 5 },
      ],
      grocery: [],
    },
  });
  expect(data.familyRoute.repointOwnPlan('ann', 'a', 'boxA', 9)).toBe(1);
  const rows = data.familyRoute.stashOf('ann')!.plan;
  expect(JSON.parse(rows[0]!.fieldsJson)).toEqual({ id: 'x', epochDay: 1, kind: 'RECIPE', title: 'A', recipeId: 'boxA', extra: 'kept' });
  expect([rows[0]!.pending, rows[0]!.updatedAt]).toEqual([true, 9]);
  expect(rows[1]!.fieldsJson).toContain('"recipeId":"a"');
  expect(rows[2]!.pending).toBe(false);
});

test("stashedPlan: the person's own plan read from the stash (get today's meals ready looks at it too), deleted rows left out", () => {
  expect(data.familyRoute.stashedPlan('ann')).toEqual([]);
  data.familyRoute.route('ann', 'f1', {
    stash: {
      plan: [
        { id: 'x', fieldsJson: JSON.stringify({ id: 'x', epochDay: 7, kind: 'RECIPE', title: 'A', recipeId: 'a', course: 'LUNCH' }), deleted: false, pending: false, updatedAt: 5 },
        { id: 'y', fieldsJson: JSON.stringify({ id: 'y', epochDay: 7, kind: 'RECIPE', title: 'B', recipeId: 'b' }), deleted: true, pending: false, updatedAt: 5 },
        { id: 'z', fieldsJson: '{not json', deleted: false, pending: false, updatedAt: 5 },
      ],
      grocery: [],
    },
  });
  expect(data.familyRoute.stashedPlan('ann').map((e) => [e.id, e.epochDay, e.recipeId, e.course])).toEqual([['x', 7, 'a', 'LUNCH']]);
  expect(data.familyRoute.stashedPlan('nobody')).toEqual([]);
});

test('planBoxItemFor: the first box (family, then Friend Groups) whose recipes include the id', () => {
  const boxes = [
    { box: 'family', items: [{ key: 'a' }, { key: 'b' }] },
    { box: 'g1', items: [{ key: 'b' }, { key: 'c' }] },
  ];
  expect(planBoxItemFor('b', boxes)).toEqual({ box: 'family', item: { key: 'b' } });
  expect(planBoxItemFor('c', boxes)!.box).toBe('g1');
  expect(planBoxItemFor('mine', boxes)).toBeNull();
  expect(planBoxItemFor('a', [])).toBeNull();
});
