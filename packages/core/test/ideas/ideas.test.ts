// Twin of the unit tests in coquina_flutter test/features/ideas/ideas_screen_test.dart (the ideas board's rules).
import { expect, test } from 'vitest';
import { IDEA_NAME_NOTE, IDEA_NO_NAME, idea, IdeaLimits, IdeaProblem, Ideas, IdeaVote, InMemoryIdeasRemote } from '../../src/ideas/ideas';

test('first names only, and the limits', () => {
  expect(IdeaLimits.firstName('Sam Example')).toBe('Sam');
  expect(IdeaLimits.firstName('  Jo   Fakename  ')).toBe('Jo');
  expect(IdeaLimits.firstName(null)).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.firstName(undefined)).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.firstName('   ')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.firstName('x'.repeat(40))).toBe('x'.repeat(IdeaLimits.nameMax));
  expect(IdeaLimits.problem('ab', '')).not.toBeNull();
  expect(IdeaLimits.problem('Dark mode', 'x'.repeat(501))).not.toBeNull();
  expect(IdeaLimits.problem('Dark mode', '')).toBeNull();
});

test('the neutral label fits the rules (1 to 30 characters) and names no email', () => {
  expect(IDEA_NO_NAME).toBe('A Coquina cook');
  expect(IDEA_NO_NAME.length).toBeGreaterThanOrEqual(1);
  expect(IDEA_NO_NAME.length).toBeLessThanOrEqual(IdeaLimits.nameMax);
  expect(IDEA_NAME_NOTE).toContain(IDEA_NO_NAME);
  expect(IDEA_NAME_NOTE).not.toMatch(/email/i);
});

test('never any part of an email: a display name that is an email address posts as the neutral label', () => {
  expect(IdeaLimits.firstName('sam.example@example.com')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.firstName('sam.example@example.com Example')).toBe(IDEA_NO_NAME);
});

test('display time: stored email-derived labels (and blanks) show as the neutral label; real first names show', () => {
  // What the retired email label wrote: two characters, "...", two characters, or "Anon".
  expect(IdeaLimits.shownName('sa...le')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('fa...e1')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('Anon')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('é😀...😀z')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('someone@example.com')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('   ')).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName(null)).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName(undefined)).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName(42)).toBe(IDEA_NO_NAME);
  expect(IdeaLimits.shownName('Sam')).toBe('Sam');
  expect(IdeaLimits.shownName('Coquina team')).toBe('Coquina team');
  expect(IdeaLimits.shownName(IDEA_NO_NAME)).toBe(IDEA_NO_NAME);
  // Not the retired shape: kept.
  expect(IdeaLimits.shownName('Jo...')).toBe('Jo...');
  expect(IdeaLimits.shownName('Annie')).toBe('Annie');
});

test('reading an idea doc applies the display-time name', () => {
  const at = (firstName: unknown) => Ideas.fromFields('a', { title: 'A', uid: 'u', firstName, up: 0, down: 0, score: 0, hidden: false }, null).firstName;
  expect(at('sa...le')).toBe(IDEA_NO_NAME);
  expect(at('Anon')).toBe(IDEA_NO_NAME);
  expect(at(undefined)).toBe(IDEA_NO_NAME);
  expect(at('Sam')).toBe('Sam');
  expect(Ideas.fromFields('b', { title: 'B', votes: 1, hidden: false }, null).firstName).toBe(IDEA_NO_NAME);
});

test('Top sorts by score then newest; Newest by time', () => {
  const l = [idea('a', 'A', 'u', 'U', 1, { up: 2 }), idea('b', 'B', 'u', 'U', 3, { up: 9, down: 4 }), idea('c', 'C', 'u', 'U', 2, { up: 3, down: 1 }), idea('e', 'E', 'u', 'U', 8, { up: 6, down: 7 })];
  expect(Ideas.score(l[1]!)).toBe(5);
  expect(Ideas.score(l[3]!)).toBe(-1);
  expect(IdeaLimits.sorted(l, false).map((i) => i.id)).toEqual(['b', 'c', 'a', 'e']);
  expect(IdeaLimits.sorted(l, true).map((i) => i.id)).toEqual(['e', 'b', 'c', 'a']);
  expect(IdeaLimits.sorted([...l, idea('d', 'D', 'u', 'U', 9)], true)[0]!.id).toBe('d');
});

test('one vote each: the same arrow clears it, the other switches it; the counts follow', () => {
  expect(IdeaVote.next(0, 1)).toBe(1);
  expect(IdeaVote.next(1, 1)).toBe(0);
  expect(IdeaVote.next(1, -1)).toBe(-1);
  expect(IdeaVote.next(-1, -1)).toBe(0);
  expect(IdeaVote.next(-1, 1)).toBe(1);
  expect(IdeaVote.delta(0, 1)).toEqual([1, 0]);
  expect(IdeaVote.delta(1, -1)).toEqual([-1, 1]);
  expect(IdeaVote.delta(-1, 0)).toEqual([0, -1]);
  const s = Ideas.withVote(idea('a', 'A', 'u', 'U', 1, { up: 2, down: 1, oldShape: true }), 1, -1);
  expect([s.up, s.down, Ideas.score(s), s.oldShape]).toEqual([1, 2, -1, false]);
  expect(IdeaVote.of(null)).toBe(1);
  expect(IdeaVote.of(1)).toBe(1);
  expect(IdeaVote.of(-1)).toBe(-1);
  expect(IdeaVote.of('x')).toBe(0);
});

test('reading idea docs: the new shape, and the old one (up = votes, down = 0)', () => {
  const n = Ideas.fromFields('a', { title: 'A', uid: 'u', firstName: 'U', votes: -1, up: 2, down: 3, score: -1, hidden: false }, null);
  expect([n.up, n.down, Ideas.score(n), n.oldShape]).toEqual([2, 3, -1, false]);
  const o = Ideas.fromFields('b', { title: 'B', votes: 4, hidden: false }, null);
  expect([o.up, o.down, Ideas.score(o), o.oldShape]).toEqual([4, 0, 4, true]);
});

test('the in-memory board refuses a vote that is not the one on record, and hidden ideas', async () => {
  const r = new InMemoryIdeasRemote();
  await r.post('ann', 'Ann', 'Bigger timers', '');
  const it = () => [...r.ideas.values()][0]!;
  await r.vote('bob', it(), 0, 1);
  await expect(r.vote('bob', it(), 0, 1)).rejects.toBeInstanceOf(IdeaProblem);
  await expect(r.vote('bob', it(), 1, 1)).rejects.toBeInstanceOf(IdeaProblem);
  await r.vote('cy', it(), 0, -1);
  expect([it().up, it().down, Ideas.score(it())]).toEqual([1, 1, 0]);
  expect(await r.myVotes('bob', [it().id])).toEqual(new Map([[it().id, 1]]));
  expect((await r.myVotes('dee', [it().id])).size).toBe(0);
  await r.setHidden(it().id, true);
  await expect(r.vote('bob', it(), 1, 0)).rejects.toBeInstanceOf(IdeaProblem);
});

test('feedback text as an idea: first line the title, the rest the detail, within the limits', () => {
  expect(IdeaLimits.fromText('  Dark mode for Cook mode  ')).toEqual(['Dark mode for Cook mode', '']);
  expect(IdeaLimits.fromText('Bigger timers\nThey are hard to see\nfrom the stove.')).toEqual(['Bigger timers', 'They are hard to see\nfrom the stove.']);
  const [t, d] = IdeaLimits.fromText(`${'word '.repeat(30)}end`);
  expect(t.length).toBeLessThanOrEqual(IdeaLimits.titleMax);
  expect(t.endsWith('…')).toBe(true);
  expect(d.startsWith('…')).toBe(true);
  expect(d.endsWith('end')).toBe(true);
  const [, long] = IdeaLimits.fromText(`Title\n${'x'.repeat(2000)}`);
  expect(long.length).toBeLessThanOrEqual(IdeaLimits.detailMax);
  expect(IdeaLimits.problem(t, d)).toBeNull();
});
