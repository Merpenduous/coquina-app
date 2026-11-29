// Port of coquina_flutter lib/data/settings/preferences_proto.dart: a hand-written codec for Jetpack DataStore's
// Preferences file format (androidx.datastore 1.3.0, preferences.proto), so the Expo app reads and writes the SAME
// files/datastore/*.preferences_pb that the Kotlin and Flutter apps left on the phone:
//
//   message PreferenceMap { map<string, Value> preferences = 1; }
//   message Value { oneof valueName { bool boolean = 1; float float = 2; int32 integer = 3; int64 long = 4;
//                   string string = 5; StringSet string_set = 6; double double = 7; bytes bytes = 8; } }
//   message StringSet { repeated string strings = 1; }
//
// Reading follows the library: unknown fields are skipped, a later duplicate key wins (in its first place, as a
// LinkedHashMap put does), and a Value with no field set is corrupt ("Value not set."). Anything that is not valid
// protobuf throws PreferencesCorruptionError. Checked against the same fixtures as the Dart codec, which were written
// and read by the real library (test/fixtures/datastore).
//
// int64 values are bigint so every long (including Long.MIN_VALUE) round-trips exactly.

export class PreferencesCorruptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreferencesCorruptionError';
  }
}

export type PreferenceValue =
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'float'; readonly value: number }
  | { readonly kind: 'integer'; readonly value: number }
  | { readonly kind: 'long'; readonly value: bigint }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'stringSet'; readonly value: readonly string[] }
  | { readonly kind: 'double'; readonly value: number }
  | { readonly kind: 'bytes'; readonly value: Uint8Array };

export const pref = {
  boolean: (value: boolean): PreferenceValue => ({ kind: 'boolean', value }),
  float: (value: number): PreferenceValue => ({ kind: 'float', value: Math.fround(value) }),
  integer: (value: number): PreferenceValue => ({ kind: 'integer', value: value | 0 }),
  long: (value: bigint | number): PreferenceValue => ({ kind: 'long', value: BigInt.asIntN(64, BigInt(value)) }),
  string: (value: string): PreferenceValue => ({ kind: 'string', value }),
  /** In the order given, without repeats (DataStore reads a string set into a LinkedHashSet). */
  stringSet: (value: Iterable<string>): PreferenceValue => ({ kind: 'stringSet', value: [...new Set(value)] }),
  double: (value: number): PreferenceValue => ({ kind: 'double', value }),
  bytes: (value: Uint8Array): PreferenceValue => ({ kind: 'bytes', value: Uint8Array.from(value) }),
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

/** PreferenceMap bytes -> key -> value, in file order. */
export function decodePreferences(bytes: Uint8Array): Map<string, PreferenceValue> {
  const r = new Reader(bytes, 0, bytes.length);
  const out = new Map<string, PreferenceValue>();
  while (!r.atEnd) {
    const tag = r.tag();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const [key, value] = readEntry(r.sub(r.length()));
      out.set(key, value);
    } else {
      r.skip(wire);
    }
  }
  return out;
}

function readEntry(r: Reader): [string, PreferenceValue] {
  let key = '';
  let value: PreferenceValue | undefined;
  let sawValue = false;
  while (!r.atEnd) {
    const tag = r.tag();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      key = r.string();
    } else if (field === 2 && wire === 2) {
      sawValue = true;
      // protobuf merges repeated occurrences of a message field; for a oneof the last set field wins.
      value = readValue(r.sub(r.length()), value);
    } else {
      r.skip(wire);
    }
  }
  if (!sawValue || value === undefined) throw new PreferencesCorruptionError('Value not set.');
  return [key, value];
}

function readValue(r: Reader, merged: PreferenceValue | undefined): PreferenceValue | undefined {
  let v = merged;
  while (!r.atEnd) {
    const tag = r.tag();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 0) v = pref.boolean(r.varint() !== 0n);
    else if (field === 2 && wire === 5) v = pref.float(r.fixed32Float());
    else if (field === 3 && wire === 0) v = { kind: 'integer', value: Number(BigInt.asIntN(32, r.varint())) };
    else if (field === 4 && wire === 0) v = { kind: 'long', value: BigInt.asIntN(64, r.varint()) };
    else if (field === 5 && wire === 2) v = pref.string(r.string());
    else if (field === 6 && wire === 2) {
      const set = r.sub(r.length());
      // A repeated StringSet merge appends to the one already there.
      const strings: string[] = v?.kind === 'stringSet' ? [...v.value] : [];
      while (!set.atEnd) {
        const t = set.tag();
        if (t >>> 3 === 1 && (t & 7) === 2) strings.push(set.string());
        else set.skip(t & 7);
      }
      v = pref.stringSet(strings);
    } else if (field === 7 && wire === 1) v = pref.double(r.fixed64Double());
    else if (field === 8 && wire === 2) v = { kind: 'bytes', value: r.bytes(r.length()) };
    else r.skip(wire);
  }
  return v;
}

/** key -> value as PreferenceMap bytes, in map order, every entry with its key and value (as protobuf-lite does). */
export function encodePreferences(prefs: ReadonlyMap<string, PreferenceValue>): Uint8Array {
  const w = new Writer();
  for (const [key, value] of prefs) {
    const entry = new Writer();
    entry.tag(1, 2);
    entry.lengthDelimited(utf8Encoder.encode(key));
    entry.tag(2, 2);
    entry.lengthDelimited(encodeValue(value));
    w.tag(1, 2);
    w.lengthDelimited(entry.bytes());
  }
  return w.bytes();
}

function encodeValue(v: PreferenceValue): Uint8Array {
  const w = new Writer();
  switch (v.kind) {
    case 'boolean':
      w.tag(1, 0);
      w.varint(v.value ? 1n : 0n);
      break;
    case 'float':
      w.tag(2, 5);
      w.fixed32Float(v.value);
      break;
    case 'integer':
      // int32 negatives are sign-extended to ten varint bytes.
      w.tag(3, 0);
      w.varint(BigInt(v.value));
      break;
    case 'long':
      w.tag(4, 0);
      w.varint(v.value);
      break;
    case 'string':
      w.tag(5, 2);
      w.lengthDelimited(utf8Encoder.encode(v.value));
      break;
    case 'stringSet': {
      const set = new Writer();
      for (const s of v.value) {
        set.tag(1, 2);
        set.lengthDelimited(utf8Encoder.encode(s));
      }
      w.tag(6, 2);
      w.lengthDelimited(set.bytes());
      break;
    }
    case 'double':
      w.tag(7, 1);
      w.fixed64Double(v.value);
      break;
    case 'bytes':
      w.tag(8, 2);
      w.lengthDelimited(v.value);
      break;
  }
  return w.bytes();
}

class Reader {
  constructor(
    private readonly b: Uint8Array,
    private pos: number,
    private readonly end: number,
  ) {}

  get atEnd(): boolean {
    return this.pos >= this.end;
  }

  private byte(): number {
    if (this.pos >= this.end) throw new PreferencesCorruptionError('truncated message');
    return this.b[this.pos++]!;
  }

  /** A varint as its low 64 bits, unsigned (callers narrow it to int32 / int64 / bool). */
  varint(): bigint {
    let result = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const b = this.byte();
      if (shift < 64n) result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return BigInt.asUintN(64, result);
    }
    throw new PreferencesCorruptionError('malformed varint');
  }

  /** A field tag: protobuf tags are 32-bit, so a larger one is read as its low 32 bits like the Dart codec. */
  tag(): number {
    return Number(BigInt.asUintN(32, this.varint()));
  }

  length(): number {
    const n = BigInt.asIntN(64, this.varint());
    if (n < 0n || n > BigInt(this.end - this.pos)) throw new PreferencesCorruptionError(`bad length ${n}`);
    return Number(n);
  }

  sub(n: number): Reader {
    const r = new Reader(this.b, this.pos, this.pos + n);
    this.pos += n;
    return r;
  }

  bytes(n: number): Uint8Array {
    const out = this.b.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  string(): string {
    try {
      return utf8Decoder.decode(this.bytes(this.length()));
    } catch (e) {
      if (e instanceof PreferencesCorruptionError) throw e;
      throw new PreferencesCorruptionError(`invalid UTF-8: ${(e as Error).message}`);
    }
  }

  fixed32Float(): number {
    if (this.end - this.pos < 4) throw new PreferencesCorruptionError('truncated float');
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 4).getFloat32(0, true);
    this.pos += 4;
    return v;
  }

  fixed64Double(): number {
    if (this.end - this.pos < 8) throw new PreferencesCorruptionError('truncated double');
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 8).getFloat64(0, true);
    this.pos += 8;
    return v;
  }

  skip(wire: number): void {
    switch (wire) {
      case 0:
        this.varint();
        return;
      case 1:
        if (this.end - this.pos < 8) throw new PreferencesCorruptionError('truncated fixed64');
        this.pos += 8;
        return;
      case 2:
        this.pos += this.length();
        return;
      case 5:
        if (this.end - this.pos < 4) throw new PreferencesCorruptionError('truncated fixed32');
        this.pos += 4;
        return;
      default:
        throw new PreferencesCorruptionError(`unsupported wire type ${wire}`);
    }
  }
}

class Writer {
  private readonly chunks: number[] = [];

  tag(field: number, wire: number): void {
    this.varint(BigInt((field << 3) | wire));
  }

  /** Writes the unsigned 64-bit view of v. */
  varint(v: bigint): void {
    let x = BigInt.asUintN(64, v);
    while (x > 0x7fn) {
      this.chunks.push(Number(x & 0x7fn) | 0x80);
      x >>= 7n;
    }
    this.chunks.push(Number(x));
  }

  lengthDelimited(bytes: Uint8Array): void {
    this.varint(BigInt(bytes.length));
    for (const b of bytes) this.chunks.push(b);
  }

  fixed32Float(v: number): void {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setFloat32(0, v, true);
    for (const b of out) this.chunks.push(b);
  }

  fixed64Double(v: number): void {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setFloat64(0, v, true);
    for (const b of out) this.chunks.push(b);
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}
