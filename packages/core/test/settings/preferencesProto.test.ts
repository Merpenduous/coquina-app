// Twin of coquina_flutter test/data/settings_store_test.dart "codec against the real library": the same fixtures,
// written and read by androidx.datastore 1.3.0 and by the Dart codec, must decode and re-encode byte for byte here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  decodePreferences,
  encodePreferences,
  pref,
  PreferencesCorruptionError,
  type PreferenceValue,
} from '../../src/settings/preferencesProto';

const fixtures = join(__dirname, '..', 'fixtures', 'datastore');
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(fixtures, name)));

/** Java's Double/Float toString for the values in these fixtures (whole numbers print with ".0"). */
function javaNumber(v: number): string {
  if (Object.is(v, -0)) return '-0.0';
  return Number.isInteger(v) ? `${v}.0` : String(v);
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** DataStoreFixtures.java's `read` lines: "key = Kind:value", keys sorted, sets sorted, bytes signed. */
function javaLines(prefs: Map<string, PreferenceValue>): string[] {
  const show = (v: PreferenceValue): string => {
    switch (v.kind) {
      case 'boolean':
        return `Boolean:${v.value}`;
      case 'float':
        return `Float:${javaNumber(v.value)}`;
      case 'integer':
        return `Integer:${v.value}`;
      case 'long':
        return `Long:${v.value}`;
      case 'string':
        return `String:${v.value}`;
      case 'stringSet':
        return `set[${[...v.value].sort(compare).join(', ')}]`;
      case 'double':
        return `Double:${javaNumber(v.value)}`;
      case 'bytes':
        return `bytes[${[...v.value].map((b) => (b << 24) >> 24).join(', ')}]`;
    }
  };
  return [...prefs].map(([k, v]) => `${k} = ${show(v)}`).sort(compare);
}

function libraryReadings(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const raw of readFileSync(join(fixtures, 'dart_written', 'read_by_datastore_1.3.0.txt'), 'utf8').split('\n')) {
    const line = raw.replace(/\r/g, '');
    if (line.startsWith('#') || line.trim() === '') continue;
    if (line.startsWith('FILE ')) {
      current = [];
      out.set(line.substring(5), current);
    } else {
      current!.push(line.trim());
    }
  }
  return out;
}

/** The map the Dart test writes as all_types_dart.preferences_pb. */
const allTypes = (): Map<string, PreferenceValue> =>
  new Map<string, PreferenceValue>([
    ['b', pref.boolean(false)],
    ['f', pref.float(3.25)],
    ['i', pref.integer(-7)],
    ['l', pref.long(-1764000000123n)],
    ['s', pref.string('Tomato \u{1F345} soup & "stew"')],
    ['set', pref.stringSet(['z', 'y', ''])],
    ['d', pref.double(-0.0)],
    ['bytes', pref.bytes(Uint8Array.from([255, 0, 128]))],
  ]);

describe('codec against the real library', () => {
  test('every Kotlin-written and Dart-written file decodes and re-encodes to the same bytes', () => {
    for (const name of [
      'all_types.preferences_pb',
      'empty.preferences_pb',
      'entitlement.preferences_pb',
      'settings.preferences_pb',
      'settings_explicit.preferences_pb',
      'dart_written/all_types_dart.preferences_pb',
      'dart_written/settings_edited.preferences_pb',
    ]) {
      const bytes = fixture(name);
      expect(encodePreferences(decodePreferences(bytes)), name).toEqual(bytes);
    }
  });

  test('all_types decodes to what the library reads, keeping file and set order', () => {
    const all = decodePreferences(fixture('all_types.preferences_pb'));
    expect(javaLines(all)).toEqual(libraryReadings().get('all_types.preferences_pb'));
    expect(all.get('long_min')).toEqual(pref.long(-9223372036854775808n));
    expect(all.get('int_neg')).toEqual(pref.integer(-42));
    expect(all.get('float')).toEqual(pref.float(-1.5));
    expect(all.get('set')).toEqual(pref.stringSet(['b', 'a', 'é']));
    expect(all.get('string_unicode')).toEqual(pref.string('Café 🍅 ½'));
    expect([...all.keys()][0]).toBe('bool_false');
  });

  test('a file encoded here is byte-identical to the Dart-written one the library read back', () => {
    expect(encodePreferences(allTypes())).toEqual(fixture('dart_written/all_types_dart.preferences_pb'));
    const lib = libraryReadings();
    expect(lib.get('all_types_dart.preferences_pb')).toEqual(javaLines(allTypes()));
    const edited = decodePreferences(fixture('dart_written/settings_edited.preferences_pb'));
    expect(lib.get('settings_edited.preferences_pb')).toEqual(javaLines(edited));
  });

  test('unknown fields are skipped and a later duplicate key wins', () => {
    const family = [...'family'].map((c) => c.charCodeAt(0));
    const bytes = Uint8Array.from([
      0x10, 0x05, // field 2 (unknown to PreferenceMap), varint 5
      ...fixture('entitlement.preferences_pb'),
      0x0a, 0x0c, 0x0a, 0x06, ...family, 0x12, 0x02, 0x08, 0x00, // family = false again
    ]);
    const got = decodePreferences(bytes);
    expect(got.get('family')).toEqual(pref.boolean(false));
    expect(got.get('source')).toEqual(pref.string('PLAY'));
  });

  test('corrupt input throws PreferencesCorruptionError', () => {
    // An entry with a key and no value.
    expect(() => decodePreferences(Uint8Array.from([0x0a, 0x03, 0x0a, 0x01, 0x78]))).toThrow(PreferencesCorruptionError);
    // A length past the end.
    expect(() => decodePreferences(Uint8Array.from([0x0a, 0x7f, 0x00]))).toThrow(PreferencesCorruptionError);
    // Wire type 7 does not exist.
    expect(() => decodePreferences(Uint8Array.from([0x0f]))).toThrow(PreferencesCorruptionError);
    // Invalid UTF-8 in a key.
    expect(() => decodePreferences(Uint8Array.from([0x0a, 0x05, 0x0a, 0x01, 0xff, 0x12, 0x00]))).toThrow(
      PreferencesCorruptionError,
    );
  });

  test('a later duplicate key wins in its first place', () => {
    const w = (k: string, v: boolean) => new Map<string, PreferenceValue>([[k, pref.boolean(v)]]);
    const bytes = new Uint8Array([
      ...encodePreferences(w('a', true)),
      ...encodePreferences(w('b', true)),
      ...encodePreferences(w('a', false)),
    ]);
    const got = decodePreferences(bytes);
    expect([...got.keys()]).toEqual(['a', 'b']);
    expect(got.get('a')).toEqual(pref.boolean(false));
  });
});
