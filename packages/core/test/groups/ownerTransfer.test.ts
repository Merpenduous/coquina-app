import { describe, expect, test } from 'vitest';
import { OwnerTransfer } from '../../src/groups/ownerTransfer';

describe('make owner', () => {
  test('offered only to the current owner, on someone else\'s row', () => {
    expect(OwnerTransfer.canOffer('me', 'me', 'sam')).toBe(true);
    expect(OwnerTransfer.canOffer('me', 'me', 'me')).toBe(false);
    expect(OwnerTransfer.canOffer('sam', 'me', 'jo')).toBe(false);
    expect(OwnerTransfer.canOffer(null, 'me', 'sam')).toBe(false);
    expect(OwnerTransfer.canOffer('me', null, 'sam')).toBe(false);
  });
  test('the request and the words', () => {
    expect(OwnerTransfer.request('class', 'g1', 'sam')).toEqual({ groupId: 'g1', newOwnerUid: 'sam', kind: 'class' });
    expect(OwnerTransfer.CALLABLE).toBe('transferGroupOwner');
    expect(OwnerTransfer.confirmTitle('Sam')).toBe('Make Sam the owner?');
    expect(OwnerTransfer.confirmBody('family')).toBe("You'll become a regular member and they'll approve recipes and manage the family.");
    expect(OwnerTransfer.confirmBody('friends')).toMatch(/manage the group/);
    expect(OwnerTransfer.confirmBody('class')).toMatch(/run the group/);
    expect(OwnerTransfer.done('Sam')).toBe('Sam is the owner now.');
  });
});
