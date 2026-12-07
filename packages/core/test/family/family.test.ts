// The family domain (Flutter-only, no Kotlin twin and no parity JSON). The switch and link cases are copied from
// coquina_flutter test/services/family/family_service_test.dart; the docs and fake-remote cases are written against
// family.dart and fake_family_remote.dart as they read, since the Dart service test drives them only through the app.
import { describe, expect, test } from 'vitest';
import { FakeFamilyRemote } from '../../src/family/fakeFamilyRemote';
import {
  FAMILY_ENABLED,
  familyInvite,
  familyInviteShareText,
  FamilyException,
  FamilyLinks,
  FamilyRecipes,
  FamilySync,
  familyRecipe,
  mealWish,
  MealWishes,
  type Family,
  type FamilyChoice,
  type MealWish,
} from '../../src/family/family';
import { ingredient, step } from '../../src/model/units';
import { recipe } from '../../src/model/models';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('family', () => {
  test('the switch: on since the deploy (1.0.31), and one pack covers the family', () => {
    expect(FAMILY_ENABLED).toBe(true);
    expect(FamilySync.policy).toBe('anyMemberEntitled');
    expect(FamilySync.syncs(false)).toBe(false);
    expect(FamilySync.syncs(true)).toBe(true);
  });

  test('family invite links: the web address, its earlier ones, and the app link', () => {
    expect(FamilyLinks.LINK_BASE).toBe('https://coquina.cooking/family/');
    expect(FamilyLinks.codeFrom('https://coquina.cooking/family/ABCD2345')).toBe('ABCD2345');
    expect(FamilyLinks.codeFrom('HTTPS://COQUINA.COOKING/FAMILY/abcd-2345#x')).toBe('ABCD2345');
    // Links handed out before the move (2026-12-03) keep working.
    expect(FamilyLinks.codeFrom('https://recipe-14bb2.web.app/family/ABCD2345')).toBe('ABCD2345');
    expect(FamilyLinks.codeFrom('https://coquina.classical.coffee/family/abcd-2345?x=1')).toBe('ABCD2345');
    expect(FamilyLinks.codeFrom('coquina://family/ABCD2345/')).toBe('ABCD2345');
    expect(FamilyLinks.codeFrom('https://recipe-14bb2.web.app/join/ABCD2345')).toBeNull();
    expect(FamilyLinks.codeFrom('coquina://family/nope')).toBeNull();
    expect(FamilyLinks.codeFrom(null)).toBeNull();
    // The base is matched lower-cased, the code is taken from the original text.
    expect(FamilyLinks.codeFrom('COQUINA://FAMILY/abcd2345')).toBe('ABCD2345');
  });

  test('share text', () => {
    expect(familyInviteShareText(familyInvite('ABCD2345', 0, 'https://coquina.cooking/family/ABCD2345'), 'Clarks')).toBe(
      'Join our family "Clarks" on Coquina: one meal plan and one grocery list for all of us. Open ' +
        'https://coquina.cooking/family/ABCD2345 on your phone, or enter the code ABCD 2345 in Coquina ' +
        '(Groups > Join with a code). Get Coquina: https://play.google.com/store/apps/details?id=digital.bluegrass.coquina',
    );
  });

  test('family recipe: of, doc round trip, toRecipe', () => {
    const r = recipe('r1', 'Soup', {
      photo: '/data/user/0/photo.jpg',
      servings: 4,
      ingredients: [ingredient('2 cups stock')],
      steps: [step('Boil it.')],
    });
    const fr = FamilyRecipes.of(r, 'u1', 99);
    expect(fr.photoUrl).toBeNull();
    expect(fr.ingredients).toEqual(['2 cups stock']);
    expect(FamilyRecipes.of(recipe('r', 'x', { photo: 'https://p/x.jpg' }), 'u', 1).photoUrl).toBe('https://p/x.jpg');
    const doc = FamilyRecipes.toDoc(fr);
    // 2026-12-02: the whole recipe rides along as one `copy` text (FamilyRecipes.whole); the rest is the Dart twin's.
    const { copy, ...plain } = doc;
    expect(plain).toEqual({ id: 'r1', title: 'Soup', ingredients: ['2 cups stock'], steps: ['Boil it.'], servings: 4, sharedBy: 'u1', sharedAt: 99 });
    expect(typeof copy).toBe('string');
    expect(FamilyRecipes.fromDoc('r1', doc)).toEqual(fr);
    expect(FamilyRecipes.fromDoc('r1', { title: '  ' })).toBeNull();
    expect(FamilyRecipes.fromDoc('r1', { title: 3 })).toBeNull();
    // Lenient reads: non-strings dropped from lists, a double truncated, an empty string is null.
    expect(FamilyRecipes.fromDoc('x', { title: 'T', ingredients: ['a', 1, 'b'], servings: 2.7, sourceUrl: '', sharedAt: 'n' })).toEqual(
      familyRecipe('x', 'T', { ingredients: ['a', 'b'], servings: 2 }),
    );
    // Without the whole copy (an older app's snapshot): read from the snapshot's own lines.
    const back = FamilyRecipes.toRecipe({ ...fr, copy: null });
    expect(back.id).toBe('r1');
    expect(back.ingredients[0]!.raw).toBe('2 cups stock');
    expect(back.ingredients[0]!.amount?.min).toBe(2);
    expect(back.steps.map((s) => s.text)).toEqual(['Boil it.']);
    // With it: the recipe exactly as shared (its own ingredient objects, not re-read from text).
    const whole = FamilyRecipes.toRecipe(fr);
    expect(whole.id).toBe('r1');
    expect(whole.ingredients).toEqual(r.ingredients);
    expect(whole.servings).toBe(4);
  });

  test('meal wishes: fields and fromDoc', () => {
    const w = mealWish('w1', 'r1', 'Soup', 'u1', { wishedByName: 'Ann', wishedAt: 5 });
    expect(MealWishes.planned(w)).toBe(false);
    expect(MealWishes.fields(w)).toEqual({
      id: 'w1', recipeId: 'r1', title: 'Soup', wishedBy: 'u1', wishedByName: 'Ann', wishedAt: 5, plannedFor: null, planEntryId: null,
    });
    expect(MealWishes.fromDoc('w1', MealWishes.fields(w))).toEqual(w);
    expect(MealWishes.fromDoc('w1', { ...MealWishes.fields(w), isDeleted: true })).toBeNull();
    expect(MealWishes.fromDoc('w1', { recipeId: 'r1', title: 'Soup' })).toBeNull();
    const planned = MealWishes.fromDoc('w2', { recipeId: 'r', title: 't', wishedBy: 'u', plannedFor: 20000, planEntryId: 'p1', wishedByName: 7 })!;
    expect(planned.plannedFor).toBe(20000);
    expect(MealWishes.planned(planned)).toBe(true);
    expect(planned.wishedByName).toBe('');
  });
});

describe('FakeFamilyRemote', () => {
  test('create, invite, join, listeners fire after a microtask and only on change', async () => {
    const ann = new FakeFamilyRemote('ann', 'Ann');
    const seen: (string | null)[] = [];
    ann.listenFamily('ann', (f: Family | null) => seen.push(f === null ? null : `${f.name}:${f.members.map((m) => m.uid).join(',')}`), () => {});
    expect(seen).toEqual([]);
    await tick();
    expect(seen).toEqual([null]);
    const fid = await ann.create('  ');
    await tick();
    expect(seen).toEqual([null, 'Our family:ann']);
    const inv = await ann.invite();
    expect(inv.link).toBe(FamilyLinks.LINK_BASE + inv.code);
    // Same server, someone else calling.
    ann.uid = 'bob';
    ann.name = 'Bob';
    expect(await ann.join(inv.code.toLowerCase())).toBe('Our family');
    await ann.join(inv.code); // already a member: no change
    await tick();
    expect(seen).toEqual([null, 'Our family:ann', 'Our family:ann,bob']);
    await expect(ann.join('ZZZZ2345')).rejects.toSatisfy((e: unknown) => e instanceof FamilyException && e.code === 'not-found');
    ann.offline = true;
    await expect(ann.invite()).rejects.toSatisfy((e: unknown) => e instanceof FamilyException && e.code === 'unavailable');
    ann.offline = false;
    await ann.rename(fid, 'Clarks');
    await ann.setAdvancedOff(fid, true);
    ann.entitled = true;
    expect(await ann.refreshEntitlement()).toBe(true);
    expect(ann.families.get(fid)).toMatchObject({ name: 'Clarks', advancedOff: true, entitled: true });
  });

  test('switcher: several families, Just me, leaving moves to the other one, at most five', async () => {
    const r = new FakeFamilyRemote('me', 'Me');
    r.seed('A', 'Alphas', { me: 'Me', x: 'X' });
    r.seed('B', 'Betas', { me: 'Me' });
    expect(r.memberOf.get('me')).toBe('B');
    const choices: FamilyChoice[][] = [];
    r.listenChoices('me', (c) => choices.push(c));
    await tick();
    expect(choices[choices.length - 1]).toEqual([
      { id: 'A', name: 'Alphas' },
      { id: 'B', name: 'Betas' },
    ]);
    await r.switchTo(null);
    expect(r.memberOf.has('me')).toBe(false);
    await r.switchTo('A');
    expect(r.memberOf.get('me')).toBe('A');
    await expect(r.switchTo('Z')).rejects.toBeInstanceOf(FamilyException);
    await r.leave();
    expect(r.memberOf.get('me')).toBe('B');
    expect(r.families.get('A')!.members.map((m) => m.uid)).toEqual(['x']);
    expect(r.memberOf.get('x')).toBe('A');
    await r.leave({ familyId: 'B' });
    expect(r.families.has('B')).toBe(false);
    expect(r.memberOf.has('me')).toBe(false);
    for (let i = 0; i < 5; i++) await r.create(`F${i}`);
    await expect(r.create('six')).rejects.toSatisfy((e: unknown) => (e as FamilyException).code === 'resource-exhausted');
  });

  test('recipes and wishes, newest first, close stops them', async () => {
    const r = new FakeFamilyRemote('me');
    const fid = await r.create('Us');
    const wishes: MealWish[][] = [];
    const sub = r.listenWishes(fid, (w) => wishes.push(w));
    const maps: number[] = [];
    r.listenRecipes(fid, (m) => maps.push(m.size));
    await r.putWish(fid, mealWish('w1', 'r1', 'Soup', 'me', { wishedAt: 1 }));
    await r.putWish(fid, mealWish('w2', 'r2', 'Pie', 'me', { wishedAt: 2 }));
    await r.putRecipe(fid, familyRecipe('r1', 'Soup'));
    await tick();
    expect(wishes[wishes.length - 1]!.map((w) => w.id)).toEqual(['w2', 'w1']);
    expect(maps[maps.length - 1]).toBe(1);
    await r.putWish(fid, mealWish('w2', 'r2', 'Pie', 'me'), true);
    await tick();
    expect(wishes[wishes.length - 1]!.map((w) => w.id)).toEqual(['w1']);
    sub.close();
    const count = wishes.length;
    await r.putWish(fid, mealWish('w3', 'r3', 'Cake', 'me'));
    await tick();
    expect(wishes.length).toBe(count);
  });
});
