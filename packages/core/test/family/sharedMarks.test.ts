// Your own marks on family and group recipes (2026-12-01): kept per person, against the box and recipe.
import { expect, test } from 'vitest';
import { NO_MARKS, SharedMarkKeys, SharedMarks, type PersonalMarks, type SharedMarksRemote } from '../../src/family/sharedMarks';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { recipe } from '../../src/model/models';

class FakeRemote implements SharedMarksRemote {
  docs = new Map<string, Map<string, PersonalMarks>>();
  puts: [string, string, PersonalMarks | null][] = [];
  private cbs = new Map<string, (m: Map<string, PersonalMarks>) => void>();
  listen(uid: string, cb: (m: Map<string, PersonalMarks>) => void) {
    this.cbs.set(uid, cb);
    cb(new Map(this.docs.get(uid) ?? []));
    return { close: () => void this.cbs.delete(uid) };
  }
  async put(uid: string, key: string, marks: PersonalMarks | null) {
    this.puts.push([uid, key, marks]);
  }
}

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
