// Twin of coquina_flutter test/domain/sync/field_merge_test.dart: the Kotlin FieldMergeTest cases plus the kotlinx
// parity values the merge depends on (JsonElement.toString, equality, booleanOrNull), every one printed on the JVM
// (JDK 21, kotlinx-serialization-json 1.13.0) by a probe compiled against the real FieldMerge.kt.
import { describe, expect, test } from 'vitest';
import { KDouble, kotlinJsonEncode } from '../../src/kotlin/json';
import { kx, KxLiteral, KxObject, type JsonElement } from '../../src/kotlin/jsonElement';
import { FieldMerge, StampedDocs, type StampedDoc } from '../../src/sync/fieldMerge';

const s = kx.str;
const L = kx.long;
const D = kx.double;
const B = kx.bool;
const N = kx.NULL;
const doc = (f: [string, JsonElement, number][]): StampedDoc => StampedDocs.of(new Map(f.map(([k, v]) => [k, v])), new Map(f.map(([k, , t]) => [k, t])));
const show = StampedDocs.toString;
const text = (e: JsonElement | undefined): string => kx.toString(e!);
const fieldsText = (m: ReadonlyMap<string, JsonElement>): string => `{${[...m].map(([k, v]) => `${k}=${kx.toString(v)}`).join(', ')}}`;

describe('FieldMergeTest', () => {
  test('concurrentEditsToDifferentFieldsBothSurvive', () => {
    const base = doc([['title', s('Soup'), 1], ['notes', s(''), 1]]);
    const phoneA = FieldMerge.merge(base, StampedDocs.stamped({ title: s('Tomato soup') }, 10));
    const phoneB = FieldMerge.merge(base, StampedDocs.stamped({ notes: s('Add basil') }, 11));
    const merged = FieldMerge.merge(phoneA, phoneB);
    expect(text(merged.fields.get('title'))).toBe('"Tomato soup"');
    expect(text(merged.fields.get('notes'))).toBe('"Add basil"');
    expect(StampedDocs.tsOf(merged, 'title')).toBe(10);
    expect(StampedDocs.tsOf(merged, 'notes')).toBe(11);
  });

  test('sameFieldNewerWinsInEitherOrder', () => {
    const older = doc([['title', s('Old'), 5]]);
    const newer = doc([['title', s('New'), 6]]);
    expect(text(FieldMerge.merge(older, newer).fields.get('title'))).toBe('"New"');
    expect(text(FieldMerge.merge(newer, older).fields.get('title'))).toBe('"New"');
  });

  test('equalTimestampsTieBreakIsCommutative; mergeIsIdempotent', () => {
    const a = doc([['title', s('Apple'), 7]]);
    const b = doc([['title', s('Banana'), 7]]);
    expect(StampedDocs.equals(FieldMerge.merge(a, b), FieldMerge.merge(b, a))).toBe(true);
    const c = doc([['title', s('A'), 3], ['rating', L(4), 9]]);
    expect(StampedDocs.equals(FieldMerge.merge(c, c), c)).toBe(true);
  });

  test('deleteNewerThanEditStaysDeleted', () => {
    const edit = doc([['title', s('Edited'), 10]]);
    const del = StampedDocs.deleted(20);
    const merged = FieldMerge.merge(edit, del);
    expect(StampedDocs.isDeleted(merged)).toBe(true);
    expect(text(merged.fields.get('title'))).toBe('"Edited"');
    expect(StampedDocs.isDeleted(FieldMerge.merge(del, edit))).toBe(true);
  });

  test('editNewerThanDeleteRevives', () => {
    const del = doc([['title', s('Soup'), 1], [FieldMerge.deleted, B(true), 20]]);
    const edit = StampedDocs.stamped({ title: s('Better soup') }, 30);
    const merged = FieldMerge.merge(del, edit);
    expect(StampedDocs.isDeleted(merged)).toBe(false);
    expect(StampedDocs.tsOf(merged, FieldMerge.deleted)).toBe(30);
    expect(StampedDocs.equals(FieldMerge.merge(edit, del), merged)).toBe(true);
  });

  test('deleteStampedSameTimeAsFieldsStaysDeleted', () => {
    const tomb = StampedDocs.stamped({ title: s('x'), [FieldMerge.deleted]: B(true) }, 5);
    expect(StampedDocs.isDeleted(FieldMerge.merge(StampedDocs.empty, tomb))).toBe(true);
  });

  test('clearedFieldWinsWhenNewer', () => {
    const merged = FieldMerge.merge(doc([['rating', L(4), 5]]), StampedDocs.stamped({ rating: N }, 6));
    expect(merged.fields.get('rating')).toBe(N);
    const applied = FieldMerge.applyTo({ rating: L(4), title: s('t') }, merged);
    expect(applied.has('rating')).toBe(false);
    expect(text(applied.get('title'))).toBe('"t"');
  });

  test('missingTimestampCountsAsOldest', () => {
    const legacy = StampedDocs.of({ title: s('Legacy') });
    expect(text(FieldMerge.merge(legacy, doc([['title', s('Local'), 1]])).fields.get('title'))).toBe('"Local"');
  });

  test('diffReportsChangedAddedAndCleared', () => {
    const before = new Map<string, JsonElement>([['title', s('A')], ['rating', L(3)], ['notes', s('n')]]);
    const after = new Map<string, JsonElement>([['title', s('A')], ['rating', L(4)], ['tags', s('x')]]);
    expect(fieldsText(FieldMerge.diff(before, after))).toBe('{rating=4, tags="x", notes=null}');
    expect(FieldMerge.diff(null, after)).toBe(after);
    expect(FieldMerge.diff(after, after).size).toBe(0);
  });

  test('coalesceKeepsLatestWritePerField', () => {
    const c = FieldMerge.coalesce([[{ title: s('One'), notes: s('a') }, 1], [{ title: s('Two') }, 2]]);
    expect(show(c)).toBe('StampedDoc(fields={title="Two", notes="a"}, ts={title=2, notes=1})');
  });

  test('changesListsOnlyWhatBaseLacks', () => {
    const remote = doc([['title', s('R'), 10], ['notes', s('n'), 1]]);
    const merged = FieldMerge.merge(remote, doc([['title', s('L'), 5], ['notes', s('newer'), 20]]));
    const toServer = FieldMerge.changes(remote, merged);
    expect([...toServer.fields.keys()]).toEqual(['notes']);
    expect(StampedDocs.tsOf(toServer, 'notes')).toBe(20);
    expect(StampedDocs.isEmpty(FieldMerge.changes(merged, merged))).toBe(true);
  });
});

describe('kotlinx parity (JVM reference values)', () => {
  test('toString', () => {
    const texts: [string, JsonElement, string][] = [
      ['str', s('Apple'), '"Apple"'], ['empty', s(''), '""'], ['quote', s('a"b'), '"a\\"b"'], ['backslash', s('back\\slash'), '"back\\\\slash"'],
      ['controls', s('line\nbreak\ttab\r\b\f'), '"line\\nbreak\\ttab\\r\\b\\f"'], ['lowctl', s('\u0001\u001f\u0000'), '"\\u0001\\u001f\\u0000"'],
      ['raw', s('/ \u007f   é \u{1F600}'), '"/ \u007f   é \u{1F600}"'], ['lone', s('\uD800x'), '"\uD800x"'],
      ['int4', L(4), '4'], ['longneg', L(-7), '-7'], ['longmax', L(9223372036854775807n), '9223372036854775807'],
      ['d1', D(1.0), '1.0'], ['d1em4', D(0.0001), '1.0E-4'], ['d0001', D(0.001), '0.001'], ['d1e7', D(1.0e7), '1.0E7'], ['d9999999', D(9999999.0), '9999999.0'],
      ['d100', D(100.0), '100.0'], ['dneg0', D(-0.0), '-0.0'], ['d0', D(0.0), '0.0'], ['d15', D(1.5), '1.5'], ['d03', D(0.1 + 0.2), '0.30000000000000004'],
      ['dmin', D(Number.MIN_VALUE), '4.9E-324'], ['dmax', D(Number.MAX_VALUE), '1.7976931348623157E308'], ['d1e21', D(1.0e21), '1.0E21'],
      ['dmixed', D(123456.789), '123456.789'], ['dnan', D(NaN), 'NaN'], ['dinf', D(-Infinity), '-Infinity'],
      ['true', B(true), 'true'], ['false', B(false), 'false'], ['null', N, 'null'],
      ['arr', kx.arr([s('a'), L(1), D(2.5), N, B(true)]), '["a",1,2.5,null,true]'],
      ['obj', kx.obj({ min: D(1.0), max: N }), '{"min":1.0,"max":null}'],
      ['nested', kx.obj({ 'k"ey': kx.arr([kx.obj({}), kx.arr([])]), n: D(1.0e-4) }), '{"k\\"ey":[{},[]],"n":1.0E-4}'],
      ['emptyArr', kx.arr([]), '[]'], ['emptyObj', kx.obj({}), '{}'],
    ];
    for (const [name, e, expected] of texts) expect(kx.toString(e), name).toBe(expected);
    expect(kx.from(null)).toBe(N);
    expect(kx.contentOrNull(N)).toBeNull();
    expect(kx.contentOrNull(s('null'))).toBe('null');
  });

  test('equality is by string-ness and content text, so the number type counts', () => {
    const cases: [string, JsonElement, JsonElement, boolean][] = [
      ['int-long', L(1), L(1), true], ['int-double', L(1), D(1.0), false], ['str-int', s('1'), L(1), false], ['zero-negzero', D(0.0), D(-0.0), false],
      ['nan-nan', D(NaN), D(NaN), true], ['null-null', N, kx.from(null), true], ['strNull-null', s('null'), N, false],
      ['obj-order', kx.obj({ a: L(1), b: L(2) }), kx.obj({ b: L(2), a: L(1) }), true], ['arr-order', kx.arr([L(1), L(2)]), kx.arr([L(2), L(1)]), false],
      ['true-parsed', B(true), kx.parse('true'), true], ['double-parsed', D(1.0e7), kx.parse('1.0E7'), true], ['str-true-bool', s('true'), B(true), false],
    ];
    for (const [name, x, y, equal] of cases) {
      expect(kx.equals(x, y), name).toBe(equal);
      expect(kx.equals(y, x), name).toBe(equal);
    }
  });

  test('isDeleted reads kotlinx booleanOrNull', () => {
    const flags: [string, JsonElement, boolean, boolean | null][] = [
      ['bool-true', B(true), true, true], ['bool-false', B(false), false, false], ['str-true', s('true'), true, true], ['str-TRUE', s('TRUE'), true, true],
      ['str-True', s('True'), true, true], ['str-false-longs', s('falſe'), false, false], ['str-space-true', s(' true'), false, null],
      ['str-true-space', s('true '), false, null], ['str-fullwidth', s('ｔrue'), false, null], ['str-FALSE', s('FALSE'), false, false],
      ['str-empty', s(''), false, null], ['int-1', L(1), false, null], ['null', N, false, null],
      ['obj', kx.obj({ x: B(true) }), false, null], ['arr', kx.arr([B(true)]), false, null],
    ];
    for (const [name, v, deleted, bool] of flags) {
      expect(StampedDocs.isDeleted(StampedDocs.of({ [FieldMerge.deleted]: v })), name).toBe(deleted);
      expect(kx.booleanOrNull(v), name).toBe(bool);
    }
  });

  test('equal stamps: the higher kotlinx text wins, in either order', () => {
    const ties: [string, JsonElement, JsonElement, string][] = [
      ['quote-vs-bang', s('Soup'), s('Soup!'), '"Soup"'], ['quote-vs-space', s('Soup'), s('Soup '), '"Soup"'], ['plain-prefix', s('Soup'), s('Soupy'), '"Soupy"'],
      ['escquote-vs-hash', s('a"'), s('a#'), '"a\\""'], ['ctl-vs-A', s('\u0001'), s('A'), '"\\u0001"'], ['newline-vs-bang', s('line\nx'), s('line!x'), '"line\\nx"'],
      ['tab-vs-hash', s('a\tb'), s('a#b'), '"a\\tb"'], ['long10-vs-9.5', L(10), D(9.5), '9.5'], ['long1-vs-1.0', L(1), D(1.0), '1.0'],
      ['1em4-vs-0.001', D(0.0001), D(0.001), '1.0E-4'], ['1e7-vs-1.5', D(1.0e7), D(1.5), '1.5'], ['1e7-vs-9999999', D(1.0e7), D(9999999.0), '9999999.0'],
      ['negzero-vs-zero', D(-0.0), D(0.0), '0.0'], ['0.3-vs-0.1+0.2', D(0.3), D(0.1 + 0.2), '0.30000000000000004'],
      ['null-vs-str', N, s('x'), 'null'], ['null-vs-emptystr', N, s(''), 'null'], ['null-vs-long', N, L(5), 'null'], ['null-vs-true', N, B(true), 'true'],
      ['null-vs-false', N, B(false), 'null'], ['null-vs-obj', N, kx.obj({ a: L(1) }), '{"a":1}'], ['null-vs-arr', N, kx.arr([L(1)]), 'null'],
      ['true-vs-strtrue', B(true), s('true'), 'true'], ['true-vs-false', B(true), B(false), 'true'], ['str4-vs-long4', s('4'), L(4), '4'],
      ['ff61-vs-emoji', s('｡'), s('\u{1F600}'), '"｡"'], ['eacute-vs-z', s('é'), s('z'), '"é"'],
      ['obj-max-null-vs-2', kx.obj({ min: D(1.0), max: N }), kx.obj({ min: D(1.0), max: D(2.0) }), '{"min":1.0,"max":null}'],
      ['obj-keyorder', kx.obj({ a: L(1), b: L(2) }), kx.obj({ b: L(2), a: L(1) }), '{"b":2,"a":1}'],
      ['arr-longer', kx.arr([s('a'), s('b')]), kx.arr([s('a')]), '["a"]'], ['arr-vs-str', kx.arr([s('a')]), s('a'), '["a"]'],
    ];
    const one = (v: JsonElement): StampedDoc => StampedDocs.of({ f: v }, { f: 7 });
    for (const [name, x, y, winner] of ties) {
      expect(text(FieldMerge.merge(one(x), one(y)).fields.get('f')), name).toBe(winner);
      expect(text(FieldMerge.merge(one(y), one(x)).fields.get('f')), name).toBe(winner);
    }
    const undeleted = StampedDocs.stamped({ [FieldMerge.deleted]: B(false) }, 5);
    expect(show(FieldMerge.merge(StampedDocs.deleted(5), undeleted))).toBe('StampedDoc(fields={isDeleted=true}, ts={isDeleted=5})');
    expect(show(FieldMerge.merge(undeleted, StampedDocs.deleted(5)))).toBe('StampedDoc(fields={isDeleted=true}, ts={isDeleted=5})');
  });

  test('docs: key order, stamped, legacy, lastChange', () => {
    const a = StampedDocs.of({ title: s('A'), notes: s('x') }, { title: 1, notes: 2 });
    const b = StampedDocs.of({ rating: L(4), title: s('B') }, { rating: 3, title: 1 });
    expect(show(FieldMerge.merge(a, b))).toBe('StampedDoc(fields={title="B", notes="x", rating=4}, ts={title=1, notes=2, rating=3})');
    expect(show(FieldMerge.merge(b, a))).toBe('StampedDoc(fields={rating=4, title="B", notes="x"}, ts={rating=3, title=1, notes=2})');
    expect(show(StampedDocs.stamped({ title: s('x'), [FieldMerge.deleted]: B(true) }, 5))).toBe('StampedDoc(fields={title="x", isDeleted=true}, ts={title=5, isDeleted=5})');
    expect(show(StampedDocs.deleted(9))).toBe('StampedDoc(fields={isDeleted=true}, ts={isDeleted=9})');
    expect(show(StampedDocs.empty)).toBe('StampedDoc(fields={}, ts={})');
    const legacy = StampedDocs.of({ title: s('Legacy'), n: D(2.0) });
    const self = FieldMerge.merge(legacy, legacy);
    expect(show(self)).toBe('StampedDoc(fields={title="Legacy", n=2.0}, ts={title=0, n=0})');
    expect(StampedDocs.equals(self, legacy)).toBe(false);
    const extraTs = StampedDocs.of({ title: s('T') }, { title: 4, ghost: 99 });
    expect(StampedDocs.lastChange(extraTs)).toBe(99);
    expect(show(FieldMerge.merge(extraTs, extraTs))).toBe('StampedDoc(fields={title="T"}, ts={title=4})');
    expect(StampedDocs.lastChange(StampedDocs.empty)).toBe(0);
    expect(StampedDocs.lastChange(StampedDocs.of({ a: s('x') }, { a: -5 }))).toBe(-5);
  });

  test('revive', () => {
    const del = StampedDocs.of(new Map<string, JsonElement>([['title', s('Soup')], [FieldMerge.deleted, s('true')], ['notes', s('n')]]), new Map([['title', 1], [FieldMerge.deleted, 20], ['notes', 25]]));
    const edit = StampedDocs.of({ rating: L(3), title: s('New') }, { rating: 40, title: 30 });
    expect(show(FieldMerge.merge(del, edit))).toBe('StampedDoc(fields={title="New", isDeleted=false, notes="n", rating=3}, ts={title=30, isDeleted=40, notes=25, rating=40})');
    expect(show(FieldMerge.merge(edit, del))).toBe('StampedDoc(fields={rating=3, title="New", isDeleted=false, notes="n"}, ts={rating=40, title=30, isDeleted=40, notes=25})');
    expect(show(FieldMerge.merge(del, StampedDocs.empty))).toBe('StampedDoc(fields={title="Soup", isDeleted=false, notes="n"}, ts={title=1, isDeleted=25, notes=25})');
    const zero = StampedDocs.of({ title: s('x'), [FieldMerge.deleted]: B(true) });
    expect(show(FieldMerge.merge(zero, StampedDocs.empty))).toBe('StampedDoc(fields={title="x", isDeleted=true}, ts={title=0, isDeleted=0})');
    expect(show(FieldMerge.merge(StampedDocs.deleted(3), StampedDocs.empty))).toBe('StampedDoc(fields={isDeleted=true}, ts={isDeleted=3})');
    const undelete = StampedDocs.of({ [FieldMerge.deleted]: B(false) }, { [FieldMerge.deleted]: 50 });
    expect(show(FieldMerge.merge(del, undelete))).toBe('StampedDoc(fields={title="Soup", isDeleted=false, notes="n"}, ts={title=1, isDeleted=50, notes=25})');
  });

  test('changes, diff, applyTo and coalesce count the number type, the stamp and the order', () => {
    const base = StampedDocs.of({ amount: L(1), n: L(4), s: s('1') }, { amount: 5, n: 5, s: 5 });
    const merged = StampedDocs.of({ amount: D(1.0), n: L(4), s: L(1) }, { amount: 5, n: 5, s: 5 });
    expect(show(FieldMerge.changes(base, merged))).toBe('StampedDoc(fields={amount=1.0, s=1}, ts={amount=5, s=5})');
    const stampOnly = StampedDocs.of({ amount: L(1), n: L(4), s: s('1'), new: N }, { amount: 6, n: 5, s: 5 });
    expect(show(FieldMerge.changes(base, stampOnly))).toBe('StampedDoc(fields={amount=1, new=null}, ts={amount=6, new=0})');
    const before = new Map<string, JsonElement>([['a', L(1)], ['b', N], ['c', s('x')], ['e', D(0.0)]]);
    const after = new Map<string, JsonElement>([['a', D(1.0)], ['d', N], ['e', D(-0.0)]]);
    expect(fieldsText(FieldMerge.diff(before, after))).toBe('{a=1.0, d=null, e=-0.0, c=null}');
    expect(fieldsText(FieldMerge.diff(new Map([['x', N]]), new Map([['x', N]])))).toBe('{}');
    const applied = FieldMerge.applyTo({ a: s('1'), b: s('2'), c: s('3') }, StampedDocs.of(new Map<string, JsonElement>([['b', N], ['d', L(1)], ['a', s('z')], ['zz', N]])));
    expect(kx.toString(applied)).toBe('{"a":"z","c":"3","d":1}');
    expect(show(FieldMerge.coalesce([[{ t: s('B') }, 1], [{ t: s('A') }, 1]]))).toBe('StampedDoc(fields={t="B"}, ts={t=1})');
    expect(show(FieldMerge.coalesce([[{ t: s('A') }, 1], [{ t: s('B') }, 1]]))).toBe('StampedDoc(fields={t="B"}, ts={t=1})');
    expect(show(FieldMerge.coalesce([[{ t: s('new'), u: s('1') }, 9], [{ t: s('old') }, 3]]))).toBe('StampedDoc(fields={t="new", u="1"}, ts={t=9, u=9})');
    expect(show(FieldMerge.coalesce([]))).toBe('StampedDoc(fields={}, ts={})');
  });
});

describe('JsonElement conversions', () => {
  const plain = { i: 4, d: new KDouble(4.0), s: '4', b: true, n: null, l: [1, 1.5, 'x\u0001'], m: { max: null, min: new KDouble(1.0e7) } };
  const want = '{"i":4,"d":4.0,"s":"4","b":true,"n":null,"l":[1,1.5,"x\\u0001"],"m":{"max":null,"min":1.0E7}}';

  test('from keeps a Long apart from a Double', () => {
    const e = kx.from(plain) as KxObject;
    expect(kx.toString(e)).toBe(want);
    expect(kx.equals(e.get('i'), e.get('d'))).toBe(false);
  });

  test('toPlain round trips', () => {
    const back = kx.toPlain(kx.from(plain)) as Record<string, unknown>;
    expect([back['i'], back['d'], back['s'], back['b'], back['n']]).toEqual([4, 4, '4', true, null]);
    expect('n' in back).toBe(true);
    expect(Object.keys(back)).toEqual(Object.keys(plain));
    expect(kotlinJsonEncode({ a: 1, b: new KDouble(1) })).toBe('{"a":1,"b":1.0}');
  });

  test('toPlain of literals; a raw literal keeps its text', () => {
    expect(kx.toPlain(new KxLiteral('TRUE', false))).toBe(true);
    expect(kx.toPlain(new KxLiteral('-0', false))).toBe(0);
    expect(typeof kx.toPlain(new KxLiteral('9223372036854775808', false))).toBe('number');
    expect(kx.toPlain(new KxLiteral('1.0E-4', false))).toBe(1.0e-4);
    expect(kx.toPlain(new KxLiteral('true', true))).toBe('true');
    expect(kx.toPlain(N)).toBeNull();
    expect(kx.toString(new KxLiteral('1e3', false))).toBe('1e3');
    expect(kx.equals(new KxLiteral('1e3', false), D(1000.0))).toBe(false);
    expect(kx.equals(new KxLiteral('1.0', false), D(1.0))).toBe(true);
  });

  test('parse reads kotlinx text', () => {
    const t = '{"k\\"ey":[{},[]],"n":1.0E-4,"big":1.0E21,"s":"a\\u0001b","x":null,"l":9007199254740993}';
    expect(kx.toString(kx.parse(t))).toBe(t);
    expect(kx.toString(kx.parse('1e3'))).toBe('1000.0');
    expect(() => kx.parse('{"a":}')).toThrow();
    expect(() => kx.parse('[1,]')).toThrow();
  });

  test('from rejects what is not JSON', () => {
    expect(() => kx.from(new Date(0))).toThrow();
    expect(() => kx.from(new Map([[1, 'a']]))).toThrow();
    expect(kx.from(N)).toBe(N);
  });
});
