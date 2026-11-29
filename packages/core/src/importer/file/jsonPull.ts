// Port of coquina_flutter lib/importer/file/json_pull.dart (Kotlin JsonPull.kt): a small streaming JSON reader, and the
// tree helpers the formats use. Values are kotlinx JsonElements (kotlin/jsonElement.ts).
import { kotlinToDoubleOrNull } from '../../kotlin/numbers';
import { KxArray, KxLiteral, KxNull, KxObject, kx, type JsonElement } from '../../kotlin/jsonElement';
import { KotlinChar, kotlinLowercase, kotlinTrimStart } from '../../kotlin/strings';
import type { ImportLimits } from './importModel';
import { JavaIOException, type Reader } from './javaIo';
import type { Staging, StagingBlobWriter } from './photos';

/** Kotlin JsonDamaged (an IOException). */
export class JsonDamaged extends JavaIOException {
  constructor(message: string) {
    super(message);
    this.name = 'JsonDamaged';
  }
}

const LBRACE = 0x7b;
const RBRACE = 0x7d;
const LBRACKET = 0x5b;
const RBRACKET = 0x5d;
const COMMA = 0x2c;
const COLON = 0x3a;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
/** Text one tree may hold in memory; photos do not count, they go to disk. */
const MAX_TREE_CHARS = 16000000;

/** Java Character.digit(c, 16): a Unicode decimal digit, or a Latin or fullwidth Latin letter a-f / A-F. */
function javaHexDigit(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  if (c >= 0xff21 && c <= 0xff26) return c - 0xff21 + 10;
  if (c >= 0xff41 && c <= 0xff46) return c - 0xff41 + 10;
  if (KotlinChar.isDigit(c)) {
    // Every Nd run is ten long and starts at its zero.
    let zero = c;
    while (zero > 0 && KotlinChar.isDigit(zero - 1) && c - zero < 9) zero--;
    return (c - zero) % 10;
  }
  return -1;
}

/** Never holds more than one element; never recurses past maxJsonDepth (deeper values are skipped without recursion);
 * a long string becomes a file in the staging folder when it is picture data, and is cut otherwise. Real line breaks
 * inside strings are accepted, because exports have them. */
export class JsonPull {
  private readonly buf = new Uint16Array(8192);
  private pos = 0;
  private end = 0;
  private nodes = 0;
  private chars = 0;
  /** Why the last element is not complete, or null. */
  trouble: string | null = null;

  constructor(
    private readonly reader: Reader,
    private readonly limits: ImportLimits,
    private readonly staging: Staging | null,
  ) {}

  private fill(): boolean {
    const r = this.reader.read(this.buf, 0, this.buf.length);
    this.end = r < 0 ? 0 : r;
    this.pos = 0;
    return this.end > 0;
  }
  private peekRaw(): number {
    return this.pos < this.end || this.fill() ? this.buf[this.pos]! : -1;
  }
  private nextRaw(): number {
    return this.pos < this.end || this.fill() ? this.buf[this.pos++]! : -1;
  }
  private peek(): number {
    for (;;) {
      const c = this.peekRaw();
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0xfeff) this.pos++;
      else return c;
    }
  }
  private expect(c: string): void {
    if (this.peek() !== c.charCodeAt(0)) throw new JsonDamaged(`expected ${c}`);
    this.pos++;
  }

  /** The next character that is not white space, or null at the end. */
  peekChar(): string | null {
    const c = this.peek();
    return c < 0 ? null : String.fromCharCode(c);
  }

  /** Calls onItem before each element of an array; it must consume exactly one value. */
  array(onItem: (index: number) => void): void {
    this.expect('[');
    if (this.peek() === RBRACKET) {
      this.pos++;
      return;
    }
    let i = 0;
    for (;;) {
      onItem(i++);
      const c = this.peek();
      if (c === COMMA) {
        this.pos++;
        if (this.peek() === RBRACKET) {
          this.pos++;
          return;
        }
      } else if (c === RBRACKET) {
        this.pos++;
        return;
      } else throw new JsonDamaged('array');
    }
  }

  /** Calls onKey before each value of an object; it must consume exactly one value. */
  obj(onKey: (key: string) => void): void {
    this.expect('{');
    if (this.peek() === RBRACE) {
      this.pos++;
      return;
    }
    for (;;) {
      if (this.peek() !== QUOTE) throw new JsonDamaged('key');
      const key = this.string(1000, false);
      this.expect(':');
      onKey(key);
      const c = this.peek();
      if (c === COMMA) {
        this.pos++;
        if (this.peek() === RBRACE) {
          this.pos++;
          return;
        }
      } else if (c === RBRACE) {
        this.pos++;
        return;
      } else throw new JsonDamaged('object');
    }
  }

  /** One whole value as a tree. Sets trouble when part of it was left out. fresh false: the caller keeps the earlier
   * values too, so the size limits go on counting. */
  element(fresh = true): JsonElement {
    if (fresh) {
      this.nodes = 0;
      this.chars = 0;
    }
    this.trouble = null;
    return this.value(0);
  }

  private value(depth: number): JsonElement {
    const c = this.peek();
    if (depth > this.limits.maxJsonDepth) {
      this.trouble = 'It is nested too deeply.';
      this.skip();
      return kx.NULL;
    }
    if (++this.nodes > this.limits.maxJsonNodes) {
      this.trouble = 'It is too big.';
      this.skip();
      return kx.NULL;
    }
    switch (c) {
      case LBRACE: {
        const map = new Map<string, JsonElement>();
        this.obj((k) => {
          map.set(k, this.value(depth + 1));
        });
        return new KxObject(map);
      }
      case LBRACKET: {
        const list: JsonElement[] = [];
        this.array(() => {
          list.push(this.value(depth + 1));
        });
        return new KxArray(list);
      }
      case QUOTE:
        return new KxLiteral(this.string(this.limits.maxStringChars, true), true);
      case -1:
        throw new JsonDamaged('ends early');
      default:
        return this.literal();
    }
  }

  private literal(): JsonElement {
    let s = '';
    for (;;) {
      const c = this.peekRaw();
      if (c < 0) break;
      if (!KotlinChar.isLetterOrDigit(c) && c !== 0x2d && c !== 0x2b && c !== 0x2e) break;
      s += String.fromCharCode(c);
      this.pos++;
      if (s.length > 64) throw new JsonDamaged('literal');
    }
    switch (s) {
      case 'true':
        return kx.bool(true);
      case 'false':
        return kx.bool(false);
      case 'null':
        return kx.NULL;
      default:
        if (s === '' || !(s.charCodeAt(0) === 0x2d || KotlinChar.isDigit(s.charCodeAt(0))) || kotlinToDoubleOrNull(s) === null) throw new JsonDamaged('literal');
        return new KxLiteral(s, false); // kotlinx JsonUnquotedLiteral
    }
  }

  /** Reads past one value of any depth, keeping nothing. */
  skip(): void {
    let depth = 0;
    for (;;) {
      const c = this.peek();
      if (c === -1) throw new JsonDamaged('ends early');
      if (c === LBRACE || c === LBRACKET) {
        depth++;
        this.pos++;
      } else if (c === RBRACE || c === RBRACKET) {
        depth--;
        this.pos++;
      } else if (c === COMMA || c === COLON) {
        if (depth === 0) throw new JsonDamaged('value');
        this.pos++;
      } else if (c === QUOTE) this.skipString();
      else if (KotlinChar.isLetterOrDigit(c) || c === 0x2d) this.literal();
      else throw new JsonDamaged('value');
      if (depth <= 0) return;
    }
  }

  private skipString(): void {
    this.pos++;
    for (;;) {
      const c = this.nextRaw();
      if (c === -1) throw new JsonDamaged('string');
      if (c === BACKSLASH) {
        if (this.nextRaw() < 0) throw new JsonDamaged('string');
      } else if (c === QUOTE) return;
    }
  }

  private string(max: number, spool: boolean): string {
    this.pos++; // opening quote
    let sb: number[] = [];
    const parts: string[] = [];
    const flushSb = (): string => {
      let s = '';
      for (let i = 0; i < sb.length; i += 4096) s += String.fromCharCode(...sb.slice(i, i + 4096));
      return s;
    };
    let blob: StagingBlobWriter | null = null;
    let dropping = false;
    try {
      for (;;) {
        let c = this.nextRaw();
        if (c < 0) throw new JsonDamaged('string');
        if (c === QUOTE) break;
        if (c === BACKSLASH) c = this.escape();
        if (dropping) continue;
        sb.push(c & 0xffff);
        if (blob === null && ++this.chars > MAX_TREE_CHARS) {
          dropping = true;
          this.trouble = 'It is too big.';
        }
        if (blob !== null) {
          if (sb.length >= 16 * 1024) {
            blob.append(flushSb());
            sb = [];
          }
        } else if (sb.length + parts.reduce((n, p) => n + p.length, 0) >= max) {
          const text = parts.join('') + flushSb();
          if (spool && this.staging !== null && JsonPull.looksLikePicture(text)) {
            blob = this.staging.blobWriter();
            blob.append(text);
            sb = [];
            parts.length = 0;
          } else {
            dropping = true;
            this.trouble = 'Some of its text is too long and was cut.';
          }
        } else if (sb.length >= 16 * 1024) {
          parts.push(flushSb());
          sb = [];
        }
      }
    } catch (e) {
      blob?.abort();
      throw e;
    }
    if (blob === null) return parts.join('') + flushSb();
    blob.append(flushSb());
    const token = blob.finish();
    if (token === '') this.trouble = 'A photo is too big and was left out.';
    return token;
  }

  private escape(): number {
    const e = this.nextRaw();
    switch (e) {
      case 0x6e:
        return 0x0a;
      case 0x72:
        return 0x0d;
      case 0x74:
        return 0x09;
      case 0x62:
        return 0x08;
      case 0x66:
        return 0x0c;
      case 0x75: {
        let v = 0;
        for (let i = 0; i < 4; i++) {
          const r = this.nextRaw();
          const d = javaHexDigit(r < 0 ? 0 : r);
          if (d < 0) throw new JsonDamaged('escape');
          v = v * 16 + d;
        }
        return v;
      }
      case -1:
        throw new JsonDamaged('escape');
      default:
        return e;
    }
  }

  /** Base64 or a data: image, judged on its first characters. */
  static looksLikePicture(s: string): boolean {
    const head = kotlinTrimStart(s.substring(0, s.length < 300 ? s.length : 300));
    if (head.substring(0, 11).toLowerCase() === 'data:image/') return true;
    const first = head.substring(0, 64);
    if (first.length !== 64) return false;
    for (let i = 0; i < first.length; i++) {
      const c = first.charCodeAt(i);
      const ok = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2f || c === 0x0a || c === 0x0d;
      if (!ok) return false;
    }
    return true;
  }
}

// ------------------------------------------------------------------------------------------------ tree helpers

const isPrimitive = (v: JsonElement | undefined): v is KxLiteral | KxNull => v instanceof KxLiteral || v instanceof KxNull;

/** Kotlin's JsonObject.any/text/nameOf/items/objects/texts/flag/isString extension functions. */
export const Jo = {
  /** The first of names that is there and not null. */
  any(o: KxObject, names: readonly string[]): JsonElement | null {
    for (const n of names) {
      const v = o.content.get(n);
      if (v !== undefined && !(v instanceof KxNull)) return v;
    }
    return null;
  },
  /** A string or number as text; null for anything else. */
  text(o: KxObject, names: readonly string[]): string | null {
    const v = Jo.any(o, names);
    return v !== null && isPrimitive(v) ? v.content : null;
  },
  nameOf(o: KxObject, key: string): string | null {
    const v = Jo.any(o, [key]);
    if (v !== null && isPrimitive(v)) return v.content;
    if (v instanceof KxObject) return Jo.text(v, ['name']);
    return null;
  },
  items(o: KxObject, names: readonly string[]): readonly JsonElement[] {
    const v = Jo.any(o, names);
    return v instanceof KxArray ? v.content : [];
  },
  objects(o: KxObject, names: readonly string[]): KxObject[] {
    return Jo.items(o, names).filter((it): it is KxObject => it instanceof KxObject);
  },
  /** Strings of an array (or one string); objects give their name. */
  texts(o: KxObject, names: readonly string[]): string[] {
    const v = Jo.any(o, names);
    if (v !== null && isPrimitive(v)) return [v.content];
    if (v instanceof KxArray) {
      const out: string[] = [];
      for (const it of v.content) {
        if (it instanceof KxLiteral) out.push(it.content);
        else if (it instanceof KxObject) {
          const n = Jo.text(it, ['name']);
          if (n !== null) out.push(n);
        }
      }
      return out;
    }
    return [];
  },
  flag(o: KxObject, name: string): boolean {
    const t = Jo.text(o, [name]);
    return t !== null && ['true', '1', 'yes'].includes(kotlinLowercase(t));
  },
  isString(o: KxObject, name: string): boolean {
    const v = o.content.get(name);
    return v instanceof KxLiteral && v.isString;
  },
};
