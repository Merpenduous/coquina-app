// db review CP-3: a group's votes from the server's copy (groups/{g}/recipeVotes), one listener instead of one per recipe.
import { expect, test } from 'vitest';
import { GroupDocs } from '../../src/groups/groupDocs';

test('parseVotesCopy: null until the copy is built; then recipeId -> {uid: stars} across the bucket docs', () => {
  const b3 = { id: 'b3', data: { votes: { r1: { ann: 4, bob: 9, cat: 2.0 }, r2: { ann: 5 } } } };
  const b7 = { id: 'b7', data: { votes: { r9: { bob: 1 }, junk: 'x' } } };
  expect(GroupDocs.parseVotesCopy([b3, b7])).toBeNull();
  expect(GroupDocs.parseVotesCopy([{ id: 'meta', data: { built: false, v: 1 } }, b3])).toBeNull();
  expect(GroupDocs.parseVotesCopy([{ id: 'meta', data: { built: true, v: 2 } }, b3])).toBeNull();
  const m = GroupDocs.parseVotesCopy([{ id: 'meta', data: { built: true, v: 1 } }, b3, b7, { id: 'b9', data: {} }]);
  expect(m).not.toBeNull();
  expect(Object.fromEntries(m!)).toEqual({ r1: { ann: 4, cat: 2 }, r2: { ann: 5 }, r9: { bob: 1 } });
  expect(GroupDocs.votesCopyPath('g1')).toBe('groups/g1/recipeVotes');
});

// Todd (2026-12-02): "sounds good filter by people in family or group". The same bucket docs carry who said Sounds good.
test('parseSoundsGoodCopy: recipeId -> {uid: at} from every bucket, built or not; junk left out', () => {
  const b1 = { id: 'b1', data: { votes: { r1: { ann: 4 } }, soundsGood: { r1: { ann: 100, bob: 'x' }, r2: { cat: 5 }, r3: null, r4: { dan: null } } } };
  const b2 = { id: 'b2', data: { soundsGood: { r9: { bob: 7 } } } };
  const m = GroupDocs.parseSoundsGoodCopy([{ id: 'meta', data: { built: true, v: 1, soundsGood: { x: { y: 1 } } } }, b1, b2]);
  expect(Object.fromEntries(m)).toEqual({ r1: { ann: 100 }, r2: { cat: 5 }, r9: { bob: 7 } });
  expect(GroupDocs.parseSoundsGoodCopy([])).toEqual(new Map());
  // and a recipe parsed with them carries them (none = no field)
  const fields = GroupDocs.jsonFields({ title: 'Pie', ownerUid: 'ann', sharedAt: 1 });
  expect(GroupDocs.parseRecipe('g1', 'r1', fields, {}, { ann: 100 })?.soundsGood).toEqual({ ann: 100 });
  expect(GroupDocs.parseRecipe('g1', 'r1', fields, {})?.soundsGood).toBeUndefined();
});
