// Twin of coquina_flutter test/services/family/family_service_test.dart: joining swaps the plan and grocery tables to
// the family's (the person's own wait in a stash), writes then go to families/{fid}/..., "Add them" copies the person's
// own in, leaving puts their own back; snapshots and wishes; the switcher.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { FamilyTables } from '../../src/data/familyRoute';
import { FakeFamilyRemote } from '../../src/family/fakeFamilyRemote';
import { EmailInviteText, FAMILY_ENABLED, FamilyException, FamilyLinks, FamilySync, MealWishes, familyInviteToFromDoc, familyRecipe } from '../../src/family/family';
import { FamilyService } from '../../src/family/familyService';
import { groceryItem, recipe } from '../../src/model/models';
import { planEntry } from '../../src/model/plan';
import { IngredientParser } from '../../src/parse/parsing';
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

beforeEach(() => {
  remote = new FakeFamilyRemote('ann', 'Ann');
  auth = new FakeAuthService();
  auth.setUser(authUser('ann', 'ann@example.com', 'Ann', null));
  data = DataContainer.inMemory(nodeSql(), nodeSql(), { auth });
  family = new FamilyService(remote, auth, data.familyRoute, new FamilyTables(data.db), data.recipes, data.plan, data.grocery);
  family.start();
});
afterEach(() => family.close());

const outboxPaths = (): string[] => data.db.syncOutbox.nextAfter(0, 500).map((e) => e.collection);

test('the switch is on, and one pack covers the family', () => {
  expect(FAMILY_ENABLED).toBe(true);
  expect(FamilySync.policy).toBe('anyMemberEntitled');
  expect(FamilySync.syncs(false)).toBe(false);
  expect(FamilySync.syncs(true)).toBe(true);
});

test('an opened family invite link waits for the app; a group link is left for the groups', () => {
  expect(family.offerLink('coquina://family/ABCD2345')).toBe(true);
  expect(family.pendingCode.value).toBe('ABCD2345');
  expect(family.consumeCode()).toBe('ABCD2345');
  expect(family.pendingCode.value).toBeNull();
  expect(family.offerLink('coquina://join/ABCD2345')).toBe(false);
  expect(FamilyLinks.codeFrom('https://coquina.cooking/family/ABCD2345')).toBe('ABCD2345');
  expect(FamilyLinks.codeFrom('https://recipe-14bb2.web.app/family/ABCD2345')).toBe('ABCD2345');
  expect(FamilyLinks.codeFrom('https://coquina.classical.coffee/family/abcd-2345?x=1')).toBe('ABCD2345');
  expect(FamilyLinks.codeFrom('coquina://family/ABCD2345/')).toBe('ABCD2345');
  expect(FamilyLinks.codeFrom('https://recipe-14bb2.web.app/join/ABCD2345')).toBeNull();
  expect(FamilyLinks.codeFrom('coquina://family/nope')).toBeNull();
});

test('joining an entitled family: own plan and list stashed, tables empty, offer made; Add them copies them in', async () => {
  const soup = data.recipes.save(recipe('', 'Soup', { ingredients: [IngredientParser.parse('1 onion')] }));
  data.plan.upsert(planEntry('mine', 100, 'RECIPE', 'Soup', { recipeId: soup.id }));
  data.grocery.addItems([groceryItem('g1', 'milk', 'milk')]);
  remote.seed('f1', 'Clarks', { bob: 'Bob' }, true);
  remote.invites.set('ABCD2345', 'f1');
  remote.entitled = true;
  const before = outboxPaths().length;
  expect(await family.join('ABCD2345')).toBe('Clarks');
  await until(() => family.routed.value === 'f1', 'routed to the family');
  expect(data.plan.range(0, 1000)).toEqual([]);
  expect(data.grocery.all()).toEqual([]);
  expect(family.mergeOffer.value).toBe(true);
  expect(family.family.value!.members.map((m) => m.uid)).toEqual(expect.arrayContaining(['ann', 'bob']));

  await family.mergeMine();
  const plan = data.plan.range(0, 1000);
  expect(plan.map((e) => e.title)).toEqual(['Soup']);
  expect(plan[0]!.id).not.toBe('mine');
  expect(data.grocery.all().map((g) => g.name)).toEqual(['milk']);
  const after = outboxPaths().slice(before);
  expect(after.every((p) => p === 'families/f1/plan' || p === 'families/f1/grocery')).toBe(true);
  expect(after).toEqual(expect.arrayContaining(['families/f1/plan', 'families/f1/grocery']));
  await until(() => remote.recipes.get('f1')?.has(soup.id) ?? false, 'snapshot shared');
  expect(remote.recipes.get('f1')!.get(soup.id)!.ingredients).toEqual(['1 onion']);
  expect(family.mergeOffer.value).toBe(false);
});

test('a family nobody has a pack for does not take over the plan; leaving puts your own back', async () => {
  data.plan.upsert(planEntry('mine', 100, 'NOTE', 'Pizza night'));
  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' });
  await until(() => family.family.value !== null, 'family seen');
  expect(family.routed.value).toBeNull();
  expect(data.plan.range(0, 1000).map((e) => e.title)).toEqual(['Pizza night']);
  remote.entitled = true;
  await family.recheck();
  await until(() => family.routed.value === 'f1', 'routed after the purchase');
  expect(data.plan.range(0, 1000)).toEqual([]);
  data.plan.upsert(planEntry('fam', 101, 'NOTE', 'Tacos'));
  expect(outboxPaths()).toContain('families/f1/plan');
  await family.leave();
  await until(() => family.routed.value === null, 'back to your own');
  expect(data.plan.range(0, 1000).map((e) => e.title)).toEqual(['Pizza night']);
});

test('wishes: Sounds good shares the recipe; putting a wish on a day plans it and it stays Sounds good (round 4)', async () => {
  const pie = data.recipes.save(recipe('', 'Pie'));
  remote.seed('f1', 'Clarks', { ann: 'Ann' }, true);
  remote.entitled = true;
  await until(() => family.routed.value === 'f1', 'routed');
  const w = (await family.wish(pie))!;
  await until(() => family.wishes.value.length === 1, 'wish listed');
  expect(family.wishes.value[0]!.wishedByName).toBe('Ann');
  expect(remote.recipes.get('f1')!.get(pie.id)!.title).toBe('Pie');
  const before = remote.wishWrites;
  await family.planWish(w, 120);
  expect(data.plan.range(120, 120).map((x) => x.recipeId)).toEqual([pie.id]);
  // Planning writes nothing to the wish: it stays a Sounds good, and a second tap adds no second one.
  expect(remote.wishWrites).toBe(before);
  expect(MealWishes.planned(family.wishes.value[0]!)).toBe(false);
  await family.planWishes([w], 121);
  expect(data.plan.range(121, 121).map((x) => x.recipeId)).toEqual([pie.id]);
  expect((await family.wish(pie))!.id).toBe(w.id);
  expect(remote.wishWrites).toBe(before);
  // An older build's planned wish is still yours: no duplicate.
  await remote.putWish('f1', { ...w, plannedFor: 120, planEntryId: 'old' });
  await until(() => MealWishes.planned(family.wishes.value[0]!), 'older build marked it');
  expect((await family.wish(pie))!.id).toBe(w.id);
  expect(family.wishes.value).toHaveLength(1);
  await family.dropWish(family.wishes.value[0]!);
  await until(() => family.wishes.value.length === 0, 'wish dropped');
});

test("a family recipe you don't have opens from the snapshot, and Save to my box copies it", async () => {
  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' }, true);
  await remote.putRecipe('f1', familyRecipe('bobs-chili', 'Chili', { ingredients: ['2 cups beans'], steps: ['Simmer.'], sharedBy: 'bob' }));
  await until(() => family.snapshots.value.has('bobs-chili'), 'snapshot seen');
  const shown = family.recipeFor('bobs-chili')!;
  expect(shown.title).toBe('Chili');
  expect(shown.ingredients[0]!.raw).toBe('2 cups beans');
  const saved = family.saveToMyBox('bobs-chili')!;
  expect(saved.id).not.toBe('bobs-chili');
  expect(data.recipes.get(saved.id)!.steps[0]!.text).toBe('Simmer.');
});

test('signing in as someone else drops the routing without restoring the other account', async () => {
  remote.entitled = true;
  remote.seed('f1', 'Clarks', { ann: 'Ann' }, true);
  await until(() => family.routed.value === 'f1', 'routed');
  remote.uid = 'demo-uid';
  auth.setUser(authUser('demo-uid', null, 'Demo', null));
  await until(() => family.routed.value === null, 'routing dropped');
  expect(data.familyRoute.stashOf('ann')).not.toBeNull();
});

test('switcher: A to B to Just me and back; her own plan comes back intact; choices list both families', async () => {
  const soup = data.recipes.save(recipe('', 'Soup', { ingredients: [IngredientParser.parse('1 onion')] }));
  data.plan.upsert(planEntry('mine', 100, 'RECIPE', 'Soup', { recipeId: soup.id }));
  remote.seed('f1', 'Clarks', { bob: 'Bob' }, true);
  remote.seed('f2', 'Smiths', { cat: 'Cat' }, true);
  remote.invites.set('AAAA2345', 'f1');
  remote.invites.set('BBBB2345', 'f2');
  remote.entitled = true;
  await family.join('AAAA2345');
  await until(() => family.routed.value === 'f1', 'in f1');
  family.keepForLater();
  await family.join('BBBB2345');
  await until(() => family.routed.value === 'f2', 'joined f2 too');
  await until(() => family.choices.value.length === 2, 'two choices');
  expect(new Set(family.choices.value.map((c) => c.name))).toEqual(new Set(['Clarks', 'Smiths']));
  await family.switchTo('f1');
  await until(() => family.routed.value === 'f1', 'back to f1');
  expect(data.plan.range(0, 1000)).toEqual([]);
  await family.switchTo(null);
  await until(() => family.routed.value === null, 'just me');
  expect(data.plan.range(0, 1000).map((e) => e.id)).toEqual(['mine']);
  expect(family.choices.value.length).toBe(2);
  await family.switchTo('f2');
  await until(() => family.routed.value === 'f2', 'f2 again');
  expect(data.plan.range(0, 1000)).toEqual([]);
  expect(data.familyRoute.stashOf('ann')!.plan.map((r) => r.id)).toContain('mine');
});

test('switcher: leaving the current family moves to the other one; the other members never move', async () => {
  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' }, true);
  remote.invites.set('BBBB2345', 'f2');
  remote.seed('f2', 'Smiths', { cat: 'Cat' }, true);
  remote.memberOf.set('ann', 'f1');
  remote.entitled = true;
  await family.join('BBBB2345');
  await until(() => family.routed.value === 'f2', 'in f2');
  await family.switchTo('f1');
  await until(() => family.routed.value === 'f1', 'in f1');
  expect(remote.memberOf.get('bob')).toBe('f1');
  expect(remote.memberOf.get('cat')).toBe('f2');
  await family.leave();
  await until(() => family.routed.value === 'f2', 'moved on to f2');
  await until(() => family.choices.value.length === 1, 'one family left');
});

// 2026-12-01: in-app family invites (familyInvitesTo): Join lands in the family and clears the invite; No thanks clears it.
test('an in-app family invite shows for the invitee; Join joins and clears it; No thanks clears it', async () => {
  remote.seed('f1', 'Oaks', { bob: 'Bob' }, true);
  remote.uid = 'bob';
  remote.name = 'Bob';
  await remote.inviteTo('f1', 'ann');
  remote.uid = 'ann';
  remote.name = 'Ann';
  await until(() => family.invites.value.length === 1, 'the invite arrives');
  const inv = family.invites.value[0]!;
  expect(inv).toMatchObject({ familyId: 'f1', familyName: 'Oaks', fromName: 'Bob' });
  expect(await family.acceptInvite(inv)).toBe('Oaks');
  await until(() => family.invites.value.length === 0, 'the invite clears');
  await until(() => family.family.value?.id === 'f1', 'in the family');

  remote.seed('f2', 'Smiths', { cat: 'Cat' });
  remote.uid = 'cat';
  await remote.inviteTo('f2', 'ann');
  remote.uid = 'ann';
  await until(() => family.invites.value.length === 1, 'the second invite arrives');
  await family.dismissInvite(family.invites.value[0]!);
  await until(() => family.invites.value.length === 0, 'No thanks clears it');
  expect(remote.families.get('f2')!.members.map((m) => m.uid)).toEqual(['cat']);
});

// 2026-12-24: the website sends in-app invites to Friend Groups too; the app called them a family and welcomed you to one.
test('an in-app invite to a friend group is told apart from a family one, and joining it answers the group', async () => {
  const doc = { toUid: 'ann', familyId: 'g1', familyName: 'Life Together', fromName: 'Bob', code: 'ABCD2345' };
  expect(familyInviteToFromDoc('ann_g1', { ...doc, kind: 'friends' })?.friends).toBe(true);
  expect(familyInviteToFromDoc('ann_g1', doc)?.friends).toBe(false);
  const group = { friends: true as const, familyId: 'g1', name: 'Life Together' };
  remote.join = async () => group;
  expect(await family.acceptInvite(familyInviteToFromDoc('ann_g1', { ...doc, kind: 'friends' })!)).toEqual(group);
  expect(family.family.value).toBeNull();
});

test('inviting from the family: by person, and by email without saying whether the email has an account', async () => {
  await expect(family.inviteTo('cat')).rejects.toBeInstanceOf(FamilyException);
  remote.seed('f1', 'Oaks', { ann: 'Ann' }, true);
  await until(() => family.family.value?.id === 'f1', 'in the family');
  await family.inviteTo('cat');
  expect([...remote.invitesTo.keys()]).toEqual(['cat_f1']);
  remote.accounts.set('dan@example.com', 'dan');
  await family.inviteByEmail(' Dan@Example.com ');
  await family.inviteByEmail('nobody@example.com'); // same answer: resolves, nothing delivered
  expect([...remote.invitesTo.keys()].sort()).toEqual(['cat_f1', 'dan_f1']);
  await expect(family.inviteByEmail('not an email')).rejects.toSatisfy((e: unknown) => e instanceof FamilyException && e.message === EmailInviteText.BAD_EMAIL);
  expect(EmailInviteText.sent('dan@example.com')).toContain("If dan@example.com uses Coquina, they'll see your invite in the app.");
});

test("plan side (one place switcher, 2026-12-02): Me shows her own plan while she stays in the family; Family brings the family's back", async () => {
  const soup = data.recipes.save(recipe('', 'Soup'));
  data.plan.upsert(planEntry('mine', 100, 'RECIPE', 'Soup', { recipeId: soup.id }));
  remote.seed('f1', 'Clarks', { ann: 'Ann', bob: 'Bob' }, true);
  remote.entitled = true;
  await until(() => family.routed.value === 'f1', 'routed');
  data.plan.upsert(planEntry('fam', 101, 'NOTE', 'Pizza night'));
  family.setPlanSide('me');
  expect(family.planSide.value).toBe('me');
  expect(family.routed.value).toBeNull();
  // Still in the family: nothing went to the server, the family is current, its wishes still work.
  expect(family.family.value?.id).toBe('f1');
  expect(data.plan.range(0, 1000).map((e) => e.id)).toEqual(['mine']);
  // A wish can't land on her own plan by mistake; a family-box recipe planned now goes onto her own plan.
  const w = (await family.wish(soup))!;
  expect(await family.planWish(w, 120)).toBeNull();
  const own = (await family.planRecipe(recipe('box-1', 'Chili'), 121))!;
  expect(own.recipeId).toBe('box-1');
  expect(data.plan.range(0, 1000).map((e) => e.id).sort()).toEqual(['mine', own.id].sort());
  // The family doc changing again keeps her own plan showing.
  remote.seed('f1', 'Clarks!', { ann: 'Ann', bob: 'Bob' }, true);
  await until(() => family.family.value?.name === 'Clarks!', 'family doc changed');
  expect(family.routed.value).toBeNull();
  family.setPlanSide('family');
  expect(family.routed.value).toBe('f1');
  // Her own plan is in the stash again, with what she added while it showed.
  expect(data.familyRoute.stashOf('ann')!.plan.map((r) => r.id)).toEqual(expect.arrayContaining(['mine', own.id]));
  expect(family.mergeOffer.value).toBe(false);
});

test('plan side Me before the family arrives: the tables stay her own', async () => {
  family.setPlanSide('me');
  data.plan.upsert(planEntry('mine', 100, 'NOTE', 'Tacos'));
  remote.seed('f1', 'Clarks', { ann: 'Ann' }, true);
  remote.entitled = true;
  await until(() => family.family.value?.id === 'f1', 'family arrived');
  expect(family.routed.value).toBeNull();
  expect(data.plan.range(0, 1000).map((e) => e.id)).toEqual(['mine']);
});

test('picking a family (start, join, switch) tells the place switcher; a friend group does not', async () => {
  const chosen: (string | null)[] = [];
  family.close();
  family = new FamilyService(remote, auth, data.familyRoute, new FamilyTables(data.db), data.recipes, data.plan, data.grocery, { onChosen: (id) => chosen.push(id) });
  family.start();
  remote.seed('f1', 'Clarks', { bob: 'Bob' }, true);
  remote.invites.set('AAAA2345', 'f1');
  await family.join('AAAA2345');
  await family.switchTo(null);
  expect(chosen).toEqual(['Clarks', null]);
});

// Todd (2026-12-02): "sounds good filter by people in family or group". Rate's thumbs up on a friend group's recipe.
test('a friend group: Sounds good goes into its wishes once per person per recipe, and can be listened to', async () => {
  remote.seed('f1', 'Clarks', { ann: 'Ann' }, true);
  remote.entitled = true;
  await until(() => family.routed.value === 'f1', 'routed');
  const seen: string[][] = [];
  const h = family.listenWishesOf('pals', (ws) => seen.push(ws.map((w) => `${w.wishedBy}:${w.recipeId}`)));
  const w = (await family.wishIn('pals', { id: 'k1', title: 'Pie' }, 'Ann'))!;
  expect(w.id).toBe('sg-ann-k1');
  await until(() => seen.at(-1)?.join() === 'ann:k1', 'heard');
  // once per person per recipe: the same id again, or nothing when the caller already has it
  expect((await family.wishIn('pals', { id: 'k1', title: 'Pie' }, 'Ann'))!.id).toBe('sg-ann-k1');
  const writes = remote.wishWrites;
  expect((await family.wishIn('pals', { id: 'k1', title: 'Pie' }, 'Ann', [w]))!.id).toBe(w.id);
  expect(remote.wishWrites).toBe(writes);
  // not the family's own list, and no snapshot
  expect(family.wishes.value).toEqual([]);
  expect(remote.recipes.get('pals')?.get('k1')).toBeUndefined();
  h.close();
  // the current family's own list comes from what is already listened to
  const mine: number[] = [];
  const h2 = family.listenWishesOf('f1', (ws) => mine.push(ws.length));
  await family.wish(data.recipes.save(recipe('', 'Soup')));
  await until(() => mine.at(-1) === 1, 'family list');
  h2.close();
});
