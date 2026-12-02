// One place switcher for Recipes, Plan and Pantry (Todd, 2026-12-02).
import { expect, test } from 'vitest';
import { Places, StartPlaces, type PlaceSources } from '../../src/library/places';
import { SettingsStore } from '../../src/settings/settingsStore';

const all: PlaceSources = {
  family: true,
  familyShares: true,
  friends: [{ id: 'bk', name: 'Book Club' }],
  classes: [{ id: 'g1', name: 'Knife Skills' }],
};

test("each tab lists the places that have that thing, in the Recipes tab's order", () => {
  expect(Places.list('recipes', all).map((p) => [p.ref, p.label])).toEqual([
    ['', 'Me (my recipes)'],
    ['family', 'Family'],
    ['friends:bk', 'Book Club'],
    ['g1', 'Knife Skills'],
  ]);
  expect(Places.list('plan', all).map((p) => p.ref)).toEqual(['', 'family']);
  expect(Places.list('pantry', all).map((p) => p.label)).toEqual(['Me (my pantry)', 'Family']);
  // A family that doesn't share (nobody has a pack) has a recipe box but no shared plan or pantry.
  const noShare = { ...all, familyShares: false };
  expect(Places.list('recipes', noShare).map((p) => p.ref)).toContain('family');
  expect(Places.list('plan', noShare).map((p) => p.ref)).toEqual(['']);
});

test('a tab without the shared choice shows Me with a quiet note, and the choice stays', () => {
  expect(Places.shown('plan', 'friends:bk', all)).toEqual({ place: Places.list('plan', all)[0], note: 'Book Club has no shared plan. Showing yours.' });
  expect(Places.shown('pantry', 'g1', all).note).toBe('Knife Skills has no shared pantry. Showing yours.');
  expect(Places.shown('plan', 'family', all)).toEqual({ place: Places.list('plan', all)[1], note: null });
  expect(Places.shown('recipes', 'friends:bk', all).place.ref).toBe('friends:bk');
  expect(Places.shown('plan', 'family', { ...all, familyShares: false }).note).toBe(
    "The family's plan is shared once a pack turns family sharing on. Showing yours.",
  );
  // Still loading (a group not listed yet): Me, no note.
  expect(Places.shown('plan', 'friends:zz', all)).toEqual({ place: Places.list('plan', all)[0], note: null });
  expect(Places.shown('recipes', 'friends:zz', all).note).toBeNull();
  expect(Places.shown('pantry', '', all).note).toBeNull();
});

test("the header button's tap: Me <-> the shared place last shown", () => {
  const list = Places.list('recipes', all);
  expect(Places.toggle(list, '', null)).toBe('family');
  expect(Places.toggle(list, '', 'g1')).toBe('g1');
  expect(Places.toggle(list, '', 'gone')).toBe('family');
  expect(Places.toggle(list, 'friends:bk', 'friends:bk')).toBe('');
  expect(Places.toggle(Places.list('plan', { ...all, familyShares: false }), '', null)).toBeNull();
});

test("the List (Todd 2026-12-02: the same pill button as the others) lists the plan's places and follows the same choice", () => {
  expect(Places.list('list', all).map((p) => [p.ref, p.label])).toEqual([
    ['', 'Me (my list)'],
    ['family', 'Family'],
  ]);
  expect(Places.list('list', { ...all, familyShares: false }).map((p) => p.ref)).toEqual(['']);
  expect(Places.shown('list', 'family', all).place.ref).toBe('family');
  expect(Places.shown('list', 'friends:bk', all).note).toBe('Book Club has no shared list. Showing yours.');
  expect(Places.shown('list', 'family', { ...all, familyShares: false }).note).toBe(
    "The family's list is shared once a pack turns family sharing on. Showing yours.",
  );
  expect(Places.toggle(Places.list('list', all), '', null)).toBe('family');
});

test('which plan and list the tables hold for each choice', () => {
  expect(Places.planSide('family')).toBe('family');
  expect(['', 'friends:bk', 'g1'].map(Places.planSide)).toEqual(['me', 'me', 'me']);
});

test('cold start: the startup box when chosen, else where the person left off', () => {
  expect(StartPlaces.atStart(null, 'family')).toBe('family');
  expect(StartPlaces.atStart('', 'family')).toBe('');
  expect(StartPlaces.atStart('g1', '')).toBe('g1');
  const s = SettingsStore.inMemory();
  expect(s.defaultBoxChosen.value).toBeNull();
  expect(s.defaultBox.value).toBe('');
  s.setDefaultBox('');
  expect(s.defaultBoxChosen.value).toBe('');
  s.setDefaultBox('family');
  expect(s.defaultBox.value).toBe('family');
  s.setDefaultBox(null);
  expect(s.defaultBoxChosen.value).toBeNull();
});

test('a family that is not current any more is still offered everywhere (picking it makes it current again)', () => {
  const away: PlaceSources = { family: false, familyShares: false, familyAway: true, friends: [], classes: [] };
  expect(Places.list('recipes', away).map((p) => p.ref)).toEqual(['', 'family']);
  expect(Places.list('plan', away).map((p) => p.ref)).toEqual(['', 'family']);
  expect(Places.list('pantry', away).map((p) => p.ref)).toEqual(['', 'family']);
  expect(Places.list('plan', { ...away, familyAway: false }).map((p) => p.ref)).toEqual(['']);
});
