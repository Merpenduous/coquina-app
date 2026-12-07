// Your own marks on family and group recipes (2026-12-01): kept per person, against the box and recipe.
import { expect, test } from 'vitest';
import { NO_MARKS, SharedMarkKeys, SharedMarks, type PersonalMarks, type SharedMarksRemote } from '../../src/family/sharedMarks';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe } from '../../src/model/models';

class FakeRemote implements SharedMarksRemote {
  docs = new Map<string, Map<string, PersonalMarks>>();
  puts: [string, string, PersonalMarks | null][] = [];
  timed: boolean[] = [];
  private cbs = new Map<string, (m: Map<string, PersonalMarks>) => void>();
  listen(uid: string, cb: (m: Map<string, PersonalMarks>) => void) {
    this.cbs.set(uid, cb);
    cb(new Map(this.docs.get(uid) ?? []));
    return { close: () => void this.cbs.delete(uid) };
  }
  async put(uid: string, key: string, marks: PersonalMarks | null, withTime = false) {
    this.puts.push([uid, key, marks]);
    this.timed.push(withTime);
  }
}

// Todd (2026-12-06): your time to make it on a family or group recipe is yours to edit (firestore.rules sharedMarkOk).
test('your time is written only when it changes; clearing it to 0 and 0 reads as none', () => {
  const remote = new FakeRemote();
  remote.docs.set('ann', new Map([['f_F_1', { ...NO_MARKS, rating: 4 }]]));
  const m = new SharedMarks(remote, new MutableStateFlow<string | null>('ann'));
  m.start();
  void m.set('f_F_1', { makeSecondsTotal: 2700, makeTimedCount: 1 });
  expect(SharedMarkKeys.apply(recipe('x', 'Soup'), m.get('f_F_1')).makeSecondsTotal).toBe(2700);
  void m.set('f_F_1', { favorite: true });
  void m.set('f_F_1', { makeSecondsTotal: 0, makeTimedCount: 0 });
  expect(remote.timed).toEqual([true, false, true]);
  expect(SharedMarkKeys.from({ makeSecondsTotal: 0, makeTimedCount: 0 }).makeTimedCount).toBeUndefined();
});

test('keys, reading a doc, and applying marks to the shared copy', () => {
  expect(SharedMarkKeys.family('F1', 'abc')).toBe('f_F1_abc');
  expect(SharedMarkKeys.group('G1', 'r1')).toBe('g_G1_r1');
  expect(SharedMarkKeys.from({ rating: 4, easeRating: 9, favorite: true, notes: 'less salt' })).toEqual({ rating: 4, easeRating: null, favorite: true, notes: 'less salt' });
  expect(SharedMarkKeys.from(null)).toEqual(NO_MARKS);
  const r = SharedMarkKeys.apply(recipe('x', 'Soup'), { rating: 5, easeRating: 3, favorite: true, notes: 'n' });
  expect([r.rating, r.easeRating, r.favorite, r.notes]).toEqual([5, 3, true, 'n']);
});

test("follows the signed-in person; a change shows at once and is saved; emptied marks are deleted; someone else's never show", () => {
  const remote = new FakeRemote();
  remote.docs.set('ann', new Map([['f_F_1', { ...NO_MARKS, rating: 3 }]]));
  const uid = new MutableStateFlow<string | null>(null);
  const m = new SharedMarks(remote, uid);
  m.start();
  expect(m.marks.value.size).toBe(0);
  uid.value = 'ann';
  expect(m.get('f_F_1').rating).toBe(3);
  void m.set('f_F_1', { favorite: true });
  expect(m.get('f_F_1')).toEqual({ ...NO_MARKS, rating: 3, favorite: true });
  void m.set('f_F_1', { rating: null, favorite: false });
  expect(m.marks.value.has('f_F_1')).toBe(false);
  expect(remote.puts).toEqual([
    ['ann', 'f_F_1', { ...NO_MARKS, rating: 3, favorite: true }],
    ['ann', 'f_F_1', null],
  ]);
  uid.value = 'bob';
  expect(m.marks.value.size).toBe(0);
  uid.value = null;
  return expect(m.set('f_F_1', { favorite: true })).rejects.toThrow(/Sign in/);
});

// Todd (2026-12-02): "moving to family box should move everything": the server puts the mover's cook history beside
// their marks (lib/moveCarry.js); it reads back, shows on the recipe as they see it, and is never thrown away.
test('cook history a move brought: read, applied, kept through a change of marks, never counted as empty', () => {
  const doc = { rating: 5, easeRating: null, favorite: false, notes: 'x'.repeat(5000), cookedCount: 3, makeSecondsTotal: 3600, makeTimedCount: 2, at: 1 };
  const m = SharedMarkKeys.from(doc);
  expect(m).toEqual({ rating: 5, easeRating: null, favorite: false, notes: 'x'.repeat(5000), cookedCount: 3, makeSecondsTotal: 3600, makeTimedCount: 2 });
  // no half a make-time pair, no junk
  expect(SharedMarkKeys.from({ cookedCount: -1, makeSecondsTotal: 60, makeTimedCount: 0 })).toEqual(NO_MARKS);
  const r = SharedMarkKeys.apply(recipe('x', 'Soup', { cookedCount: 0 }), m);
  expect([r.cookedCount, r.makeSecondsTotal, r.makeTimedCount]).toEqual([3, 3600, 2]);
  // marks without cook history leave the recipe's own as they are
  expect(SharedMarkKeys.apply(recipe('x', 'Soup', { cookedCount: 7 }), NO_MARKS).cookedCount).toBe(7);
  // only cook history: still something to keep
  expect(SharedMarkKeys.isEmpty({ ...NO_MARKS, cookedCount: 1 })).toBe(false);
  expect(SharedMarkKeys.isEmpty(NO_MARKS)).toBe(true);

  const remote = new FakeRemote();
  remote.docs.set('ann', new Map([['f_F_1', { ...NO_MARKS, cookedCount: 3 }]]));
  const marks = new SharedMarks(remote, new MutableStateFlow<string | null>('ann'));
  marks.start();
  // taking the last star away doesn't delete the doc while cook history is on it
  void marks.set('f_F_1', { rating: null });
  expect(remote.puts.at(-1)).toEqual(['ann', 'f_F_1', { ...NO_MARKS, cookedCount: 3 }]);
  expect(marks.get('f_F_1').cookedCount).toBe(3);
});
