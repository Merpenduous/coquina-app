// The Firestore value checks of coquina_flutter test/services/sync/sync_wire_parity_test.dart: the Firestore value
// type of every field Kotlin writes, against what React Native Firebase will be handed here. The one accepted
// difference (see firestoreValues.ts): a Double whose value is integral goes out as an int64. A Long past 2^53 cannot
// be a JS number at all (the same deviation as the sync wire parity test), so those cases are left out.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { kx, KxObject } from '../../src/kotlin/jsonElement';
import { kotlinDoubleToString } from '../../src/kotlin/numbers';
import { FieldMerge, StampedDocs } from '../../src/sync/fieldMerge';
import { firestoreCodeOf, fromFirestore, jsonToFirestoreValue, modifiedMicrosOf, stampsModified, toFirestore } from '../../src/sync/firestoreValues';

interface Fixture {
  docs: { name: string; normalized: string | null; firestoreTypes?: Record<string, unknown> }[];
  literals: { text: string; firestore: { type: string; value?: string } }[];
}
const fixture = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'sync', 'sync_wire_parity.json'), 'utf8')) as Fixture;

/** What React Native Firebase stores a JS value as. */
function typeTree(v: unknown): unknown {
  if (v === null) return 'null';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isSafeInteger(v) && !Object.is(v, -0) ? 'long' : 'double';
  if (Array.isArray(v)) return v.map(typeTree);
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, typeTree(x)]));
}

/** Kotlin's tree with each integral double read as the int64 it is sent as here. */
function expected(kotlin: unknown, value: unknown): unknown {
  if (kotlin === 'double' && typeof value === 'number' && Number.isInteger(value) && !Object.is(value, -0)) return 'long';
  if (Array.isArray(kotlin)) return kotlin.map((k, i) => expected(k, (value as unknown[])[i]));
  if (typeof kotlin === 'object' && kotlin !== null) return Object.fromEntries(Object.entries(kotlin).map(([k, t]) => [k, expected(t, (value as Record<string, unknown>)[k])]));
  return kotlin;
}

test('every field goes to Firestore as the type Kotlin writes (integral doubles as int64)', () => {
  const docs = fixture.docs.filter((d) => d.normalized !== null && d.firestoreTypes !== undefined && d.name !== 'recipe-updatedAt-huge');
  expect(docs.length).toBeGreaterThan(20);
  const problems: string[] = [];
  let integralDoubles = 0;
  for (const d of docs) {
    const fields = new Map((kx.parse(d.normalized!) as KxObject).content);
    const data = toFirestore(StampedDocs.stamped(fields, 1));
    const want = d.firestoreTypes!;
    const got = Object.fromEntries(Object.keys(want).map((k) => [k, typeTree(data[k])]));
    const allowed = expected(want, Object.fromEntries(Object.keys(want).map((k) => [k, data[k]])));
    if (JSON.stringify(got) !== JSON.stringify(allowed)) problems.push(`${d.name}: ${JSON.stringify(got)} vs Kotlin ${JSON.stringify(want)}`);
    if (JSON.stringify(allowed) !== JSON.stringify(want)) integralDoubles++;
    expect(typeTree(data[FieldMerge.tsField])).toEqual(Object.fromEntries([...fields.keys()].map((k) => [k, 'long'])));
  }
  expect(problems).toEqual([]);
  expect(integralDoubles).toBeGreaterThan(0); // the deviation is real, and covered
});

test('raw JSON literals are typed as Kotlin types them, except integral doubles', () => {
  const unsafe = (t: string): boolean => /^-?[0-9]+$/.test(t) && !Number.isSafeInteger(Number(t));
  for (const l of fixture.literals.filter((x) => !unsafe(x.text))) {
    const v = jsonToFirestoreValue(kx.parse(l.text));
    const got =
      v === null ? { type: 'null' } : typeof v === 'string' ? { type: 'string', value: v } : typeof v === 'boolean' ? { type: 'bool', value: String(v) }
        : typeTree(v) === 'long' ? { type: 'long', value: String(v) } : { type: 'double', value: kotlinDoubleToString(v as number) };
    const want = l.firestore.type === 'double' && typeTree(v) === 'long' ? { type: 'long', value: String(v) } : l.firestore;
    expect(got, l.text).toEqual(want);
  }
});

test('fromFirestore: longs stay longs, doubles doubles, timestamps millis; _m and stray _ts keys go', () => {
  const d = fromFirestore({
    title: 'Soup',
    servings: 4,
    fraction: 0.25,
    at: { seconds: 2, nanoseconds: 500_000_000 },
    amount: { min: 1.5 },
    _ts: { title: 5, servings: 6.9, gone: 7 },
    _m: { seconds: 1, nanoseconds: 2000 },
  });
  expect(kx.toString(new KxObject(d.fields))).toBe('{"title":"Soup","servings":4,"fraction":0.25,"at":2500,"amount":{"min":1.5}}');
  expect([...d.ts]).toEqual([['title', 5], ['servings', 6]]);
  expect(modifiedMicrosOf({ seconds: 1, nanoseconds: 2000 })).toBe(1_000_002);
  expect(modifiedMicrosOf(null)).toBeNull();
  expect(stampsModified('users/u/recipes')).toBe(true);
  expect(stampsModified('groups/g/mealTrains')).toBe(false);
  expect(firestoreCodeOf({ code: 'firestore/permission-denied' })).toBe('permission-denied');
});
