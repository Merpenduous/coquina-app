import { describe, expect, test } from 'vitest';
import { countByAdder, memberRecipeCountFor, memberRecipeCountText } from '../../src/groups/memberRecipeCounts';

describe('member recipe counts', () => {
  test('counts per adder and ignores recipes with no adder', () => {
    const c = countByAdder(['a', 'b', 'a', null, undefined, '', 'a']);
    expect(c.get('a')).toBe(3);
    expect(c.get('b')).toBe(1);
    expect(c.size).toBe(2);
  });
  test('the words', () => {
    expect(memberRecipeCountText(0)).toBe('No recipes yet');
    expect(memberRecipeCountText(1)).toBe('1 recipe');
    expect(memberRecipeCountText(12)).toBe('12 recipes');
  });
  test('a member with none, and unknown counts show nothing', () => {
    const c = countByAdder(['a']);
    expect(memberRecipeCountFor(c, 'a')).toBe('1 recipe');
    expect(memberRecipeCountFor(c, 'zed')).toBe('No recipes yet');
    expect(memberRecipeCountFor(null, 'a')).toBeNull();
  });
});
