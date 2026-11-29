// kotlinx.serialization.json's JsonElement tree, as the sync merge uses it (port of coquina_flutter
// lib/domain/kotlinx_json.dart). Kotlin, Dart and these phones merge the SAME Firestore documents, so the merge must
// give byte-identical answers, and two things decide that:
// - Equality: kotlinx compares primitives by (isString, content text): 1 == 1L, but 1 != 1.0, "1" != 1, 0.0 != -0.0
//   and NaN == NaN.
// - Text: the equal-stamp tie-break compares JsonElement.toString(): strings WITH quotes and kotlinx escaping, longs
//   without a decimal point, doubles as Kotlin prints them (1.0, 1.0E-4, 1.0E7), null as `null`, compact JSON.
//
// A JS number cannot say whether it is a Kotlin Long or Double, so that is fixed when an element is made: kx.long(4)
// is `4`, kx.double(4) is `4.0`. kx.from() reads a KDouble as a Double, an integral number or a bigint as a Long and
// any other number as a Double; a model's Double fields (amounts, pantry fraction) must be given as KDouble.
import { KDouble, kotlinJsonEncode } from './json';
import { kotlinDoubleToString } from './numbers';
import { kotlinEqualsIgnoreCase } from './strings';

/** kotlinx JsonLiteral: a string, number or boolean, kept as its text. */
export class KxLiteral {
  constructor(readonly content: string, readonly isString: boolean) {}
}
/** kotlinx JsonNull: a cleared field. One instance, kx.NULL. */
export class KxNull {
  readonly content = 'null';
  readonly isString = false;
}
/** kotlinx JsonArray. */
export class KxArray {
  constructor(readonly content: readonly JsonElement[]) {}
}
/** kotlinx JsonObject: fields in insertion order; equality ignores the order. */
export class KxObject {
  constructor(readonly content: ReadonlyMap<string, JsonElement>) {}
  get(key: string): JsonElement | undefined {
    return this.content.get(key);
  }
  has(key: string): boolean {
    return this.content.has(key);
  }
}
export type JsonPrimitive = KxLiteral | KxNull;
export type JsonElement = JsonPrimitive | KxArray | KxObject;

const NULL = new KxNull();
const isPrimitive = (e: JsonElement): e is JsonPrimitive => e instanceof KxLiteral || e instanceof KxNull;

/** A strict JSON reader that keeps integer literals as their text (so a Long past 2^53 survives) and re-prints any
 * other number in Kotlin's form. */
class Reader {
  private pos = 0;
  constructor(private readonly s: string) {}

  private fail(what: string): never {
    throw new SyntaxError(`${what} at ${this.pos}`);
  }
  private ws(): void {
    while (this.pos < this.s.length && ' \t\n\r'.includes(this.s[this.pos]!)) this.pos++;
  }
  document(): JsonElement {
    const e = this.value();
    this.ws();
    if (this.pos < this.s.length) this.fail('Unexpected text after JSON');
    return e;
  }
  private value(): JsonElement {
    this.ws();
    const c = this.s[this.pos];
    if (c === '{') return this.object();
    if (c === '[') return this.array();
    if (c === '"') return new KxLiteral(this.string(), true);
    for (const [word, e] of [['true', new KxLiteral('true', false)], ['false', new KxLiteral('false', false)], ['null', NULL]] as const) {
      if (this.s.startsWith(word, this.pos)) {
        this.pos += word.length;
        return e;
      }
    }
    const m = /^-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(this.s.substring(this.pos));
    if (m === null) this.fail('Unexpected character');
    this.pos += m[0].length;
    return m[1] === undefined && m[2] === undefined ? new KxLiteral(m[0], false) : new KxLiteral(kotlinDoubleToString(Number(m[0])), false);
  }
  private string(): string {
    const start = this.pos;
    this.pos++;
    for (;;) {
      if (this.pos >= this.s.length) this.fail('Unterminated string');
      const c = this.s[this.pos]!;
      if (c === '"') break;
      if (c === '\\') this.pos++;
      else if (c < ' ') this.fail('Control character in string');
      this.pos++;
    }
    this.pos++;
    return JSON.parse(this.s.substring(start, this.pos)) as string;
  }
  private array(): KxArray {
    this.pos++;
    const out: JsonElement[] = [];
    this.ws();
    if (this.s[this.pos] === ']') {
      this.pos++;
      return new KxArray(out);
    }
    for (;;) {
      out.push(this.value());
      this.ws();
      const c = this.s[this.pos++];
      if (c === ']') return new KxArray(out);
      if (c !== ',') this.fail('Expected , or ]');
    }
  }
  private object(): KxObject {
    this.pos++;
    const out = new Map<string, JsonElement>();
    this.ws();
    if (this.s[this.pos] === '}') {
      this.pos++;
      return new KxObject(out);
    }
    for (;;) {
      this.ws();
      if (this.s[this.pos] !== '"') this.fail('Expected a key');
      const key = this.string();
      this.ws();
      if (this.s[this.pos++] !== ':') this.fail('Expected :');
      out.set(key, this.value());
      this.ws();
      const c = this.s[this.pos++];
      if (c === '}') return new KxObject(out);
      if (c !== ',') this.fail('Expected , or }');
    }
  }
}

export const kx = {
  /** Kotlin's JsonNull object. */
  NULL: NULL as KxNull,
  str: (s: string): KxLiteral => new KxLiteral(s, true),
  bool: (b: boolean): KxLiteral => new KxLiteral(b ? 'true' : 'false', false),
  /** A Kotlin Long (or Int). */
  long: (n: number | bigint): KxLiteral => {
    if (typeof n === 'number' && !Number.isInteger(n)) throw new RangeError(`${n} is not a Long`);
    return new KxLiteral(String(n), false);
  },
  /** A Kotlin Double, printed as Kotlin prints it (4.0, 1.0E-4, NaN). */
  double: (d: number): KxLiteral => new KxLiteral(kotlinDoubleToString(d), false),
  arr: (xs: readonly JsonElement[]): KxArray => new KxArray([...xs]),
  obj: (fields: Readonly<Record<string, JsonElement>> | ReadonlyMap<string, JsonElement>): KxObject =>
    new KxObject(fields instanceof Map ? new Map(fields) : new Map(Object.entries(fields as Record<string, JsonElement>))),

  /** A plain JSON value as an element: null, string, boolean, KDouble (a Double), bigint or integral number (a Long),
   * any other number (a Double), array, Map or plain object (key order kept). An element is returned as it is. */
  from(value: unknown): JsonElement {
    if (value instanceof KxLiteral || value instanceof KxNull || value instanceof KxArray || value instanceof KxObject) return value;
    if (value === null || value === undefined) return NULL;
    if (typeof value === 'string') return kx.str(value);
    if (typeof value === 'boolean') return kx.bool(value);
    if (value instanceof KDouble) return kx.double(value.value);
    if (typeof value === 'bigint') return kx.long(value);
    if (typeof value === 'number') return Number.isInteger(value) ? kx.long(value) : kx.double(value);
    if (Array.isArray(value)) return new KxArray(value.map(kx.from));
    if (value instanceof Map) {
      const out = new Map<string, JsonElement>();
      for (const [k, v] of value as Map<unknown, unknown>) {
        if (typeof k !== 'string') throw new TypeError('JSON object keys must be strings');
        out.set(k, kx.from(v));
      }
      return new KxObject(out);
    }
    if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return new KxObject(new Map(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, kx.from(v)])));
    }
    throw new TypeError(`not a JSON value: ${String(value)}`);
  },

  /** Kotlin `Json.parseToJsonElement(text)` for text kotlinx wrote. A number literal from elsewhere is re-printed in
   * Kotlin's form (`1e3` becomes `1000.0`), where kotlinx would keep the original text. Throws for invalid JSON. */
  parse: (text: string): JsonElement => new Reader(text).document(),

  /** The compact JSON text kotlinx prints, byte for byte. */
  toString(e: JsonElement): string {
    if (e instanceof KxLiteral) return e.isString ? kotlinJsonEncode(e.content) : e.content;
    if (e instanceof KxNull) return 'null';
    if (e instanceof KxArray) return `[${e.content.map(kx.toString).join(',')}]`;
    return `{${[...e.content].map(([k, v]) => `${kotlinJsonEncode(k)}:${kx.toString(v)}`).join(',')}}`;
  },

  /** kotlinx equality: primitives by string-ness and content text; arrays in order; objects as maps. */
  equals(a: JsonElement | undefined, b: JsonElement | undefined): boolean {
    if (a === undefined || b === undefined) return false;
    if (a instanceof KxNull || b instanceof KxNull) return a instanceof KxNull && b instanceof KxNull;
    if (a instanceof KxLiteral) return b instanceof KxLiteral && a.isString === b.isString && a.content === b.content;
    if (a instanceof KxArray) return b instanceof KxArray && a.content.length === b.content.length && a.content.every((x, i) => kx.equals(x, b.content[i]));
    return b instanceof KxObject && a.content.size === b.content.size && [...a.content].every(([k, v]) => kx.equals(v, b.content.get(k)));
  },

  /** kotlinx `booleanOrNull` of a primitive: true/false ignoring case (strings too, and Java's case folding), else
   * null; null for arrays and objects. */
  booleanOrNull(e: JsonElement | undefined): boolean | null {
    if (e === undefined || !isPrimitive(e)) return null;
    if (kotlinEqualsIgnoreCase(e.content, 'true')) return true;
    if (kotlinEqualsIgnoreCase(e.content, 'false')) return false;
    return null;
  },

  /** kotlinx `contentOrNull`. */
  contentOrNull: (e: JsonPrimitive): string | null => (e instanceof KxNull ? null : e.content),

  /** For a model's fromJson (kotlinx decoding a JsonElement): an integer literal becomes a number (a bigint past 2^53,
   * which the model decoders refuse), any other number literal a KDouble, so an Int or Long field given `4.0` is
   * refused as kotlinx refuses it, while a Double field takes `4` or `4.0`. Strings, booleans, null, arrays and
   * objects as toPlain. */
  toModelJson(e: JsonElement): unknown {
    if (e instanceof KxNull) return null;
    if (e instanceof KxArray) return e.content.map(kx.toModelJson);
    if (e instanceof KxObject) return Object.fromEntries([...e.content].map(([k, v]) => [k, kx.toModelJson(v)]));
    if (e.isString) return e.content;
    const b = kx.booleanOrNull(e);
    if (b !== null) return b;
    if (/^-?[0-9]+$/.test(e.content)) {
      const big = BigInt(e.content);
      return Number.isSafeInteger(Number(big)) ? Number(big) : big;
    }
    const d = Number(e.content);
    return e.content.trim() !== '' && (!Number.isNaN(d) || e.content === 'NaN') ? new KDouble(d) : e.content;
  },

  /** Back to a plain JSON value (Kotlin FirestoreFieldSync.toFirestoreValue): string, then boolean, then an integer
   * literal as a number (a bigint when it does not fit a JS number exactly but fits 64 bits), else a number, else its
   * text. Objects become plain objects in the same key order. Feed that to a model's fromJson. */
  toPlain(e: JsonElement): unknown {
    if (e instanceof KxNull) return null;
    if (e instanceof KxArray) return e.content.map(kx.toPlain);
    if (e instanceof KxObject) return Object.fromEntries([...e.content].map(([k, v]) => [k, kx.toPlain(v)]));
    if (e.isString) return e.content;
    const b = kx.booleanOrNull(e);
    if (b !== null) return b;
    if (/^-?[0-9]+$/.test(e.content)) {
      const big = BigInt(e.content);
      if (big >= -0x8000000000000000n && big <= 0x7fffffffffffffffn) return Number.isSafeInteger(Number(big)) ? Number(big) : big;
    }
    const d = Number(e.content);
    return e.content.trim() !== '' && (!Number.isNaN(d) || e.content === 'NaN') ? d : e.content;
  },
};
