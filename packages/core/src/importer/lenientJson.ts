// Port of coquina_flutter lib/importer/kotlinx_lenient_json.dart: kotlinx-serialization-json 1.13.0
// `Json { isLenient = true; allowTrailingComma = true; allowComments = true }.parseToJsonElement(text)`, the parser
// JsonLdExtractor reads every `<script type="application/ld+json">` with. A copy of kotlinx's JsonTreeReader over its
// StringJsonLexerWithComments: object keys may be unquoted, a trailing comma before `]` or `}` is allowed, and `//` and
// `/* */` comments are skipped. Values keep kotlinx's literal text (`1200` is a non-string literal "1200"). Throws
// LenientJsonError where kotlinx throws.
import { kx, KxArray, KxLiteral, KxObject, type JsonElement } from '../kotlin/jsonElement';

export class LenientJsonError extends Error {}

const OTHER = 0;
const STRING = 1;
const STRING_ESC = 2;
const WHITESPACE = 3;
const COMMA = 4;
const COLON = 5;
const BEGIN_OBJ = 6;
const END_OBJ = 7;
const BEGIN_LIST = 8;
const END_LIST = 9;
const EOF = 10;
const INVALID = 127;
const MAX_DEPTH = 400;

function classOf(c: number): number {
  if (c >= 0x7e) return OTHER;
  switch (c) {
    case 0x09:
    case 0x0a:
    case 0x0d:
    case 0x20:
      return WHITESPACE;
    case 0x2c:
      return COMMA;
    case 0x3a:
      return COLON;
    case 0x7b:
      return BEGIN_OBJ;
    case 0x7d:
      return END_OBJ;
    case 0x5b:
      return BEGIN_LIST;
    case 0x5d:
      return END_LIST;
    case 0x22:
      return STRING;
    case 0x5c:
      return STRING_ESC;
  }
  return c < 0x20 ? INVALID : OTHER;
}

/** kotlinx `Json.parseToJsonElement` with the importer's lenient configuration. */
export function parseLenientJson(text: string): JsonElement {
  return new LenientReader(text).readDocument();
}

class LenientReader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly s: string) {}

  private fail(message: string): never {
    throw new LenientJsonError(message);
  }

  /** StringJsonLexerWithComments.skipWhitespaces. */
  private skip(): number {
    const s = this.s;
    let current = this.pos;
    while (current < s.length) {
      const c = s.charCodeAt(current);
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) {
        current++;
        continue;
      }
      if (c === 0x2f && current + 1 < s.length) {
        const d = s.charCodeAt(current + 1);
        if (d === 0x2f) {
          const nl = s.indexOf('\n', current + 2);
          current = nl === -1 ? s.length : nl + 1;
          continue;
        }
        if (d === 0x2a) {
          const close = s.indexOf('*/', current + 2);
          if (close === -1) {
            this.pos = s.length;
            this.fail('Expected end of the block comment: "*/", but had EOF instead');
          }
          current = close + 2;
          continue;
        }
      }
      break;
    }
    this.pos = current;
    return current;
  }

  readDocument(): JsonElement {
    const result = this.read();
    if (this.consumeNextToken() !== EOF) this.fail('Expected EOF after parsing');
    return result;
  }

  private peekNextToken(): number {
    const p = this.skip();
    return p < this.s.length ? classOf(this.s.charCodeAt(p)) : EOF;
  }

  private consumeNextToken(): number {
    const p = this.skip();
    if (p >= this.s.length) return EOF;
    this.pos = p + 1;
    return classOf(this.s.charCodeAt(p));
  }

  private consumeExpected(expected: number): void {
    const p = this.skip();
    if (p >= this.s.length) this.fail('Unexpected EOF');
    this.pos = p + 1;
    if (this.s.charCodeAt(p) !== expected) this.fail('Unexpected JSON token');
  }

  private canConsumeValue(): boolean {
    const p = this.skip();
    if (p >= this.s.length) return false;
    const c = this.s.charCodeAt(p);
    return !(c === 0x7d || c === 0x5d || c === 0x3a || c === 0x2c);
  }

  private read(): JsonElement {
    switch (this.peekNextToken()) {
      case STRING:
        return new KxLiteral(this.consumeString(), true);
      case OTHER: {
        const text = this.consumeStringLenient();
        return text === 'null' ? kx.NULL : new KxLiteral(text, false);
      }
      case BEGIN_OBJ:
        return this.readObject();
      case BEGIN_LIST:
        return this.readArray();
      default:
        return this.fail('Cannot read Json element because of unexpected token');
    }
  }

  private enter(): void {
    if (++this.depth > MAX_DEPTH) this.fail('Json input is too nested');
  }

  private readObject(): KxObject {
    this.enter();
    let lastToken = this.consumeNextToken(); // '{'
    if (this.peekNextToken() === COMMA) this.fail('Unexpected leading comma');
    const result = new Map<string, JsonElement>();
    while (this.canConsumeValue()) {
      const key = this.consumeStringLenient();
      this.consumeExpected(0x3a);
      result.set(key, this.read());
      lastToken = this.consumeNextToken();
      if (lastToken === COMMA) continue;
      if (lastToken === END_OBJ) break;
      this.fail('Expected end of the object or comma');
    }
    if (lastToken === BEGIN_OBJ || lastToken === COMMA) this.consumeExpected(0x7d);
    this.depth--;
    return new KxObject(result);
  }

  private readArray(): KxArray {
    this.enter();
    let lastToken = this.consumeNextToken(); // '['
    if (this.peekNextToken() === COMMA) this.fail('Unexpected leading comma');
    const result: JsonElement[] = [];
    while (this.canConsumeValue()) {
      result.push(this.read());
      lastToken = this.consumeNextToken();
      if (lastToken === COMMA) continue;
      if (lastToken !== END_LIST) this.fail('Expected end of the array or comma');
      break;
    }
    if (lastToken === BEGIN_LIST || lastToken === COMMA) this.consumeExpected(0x5d);
    this.depth--;
    return new KxArray(result);
  }

  private consumeString(): string {
    const s = this.s;
    const p = this.skip();
    if (p >= s.length || s.charCodeAt(p) !== 0x22) this.fail('Expected quotation mark');
    this.pos = p + 1;
    let out = '';
    let last = this.pos;
    for (;;) {
      if (this.pos >= s.length) this.fail('Unexpected EOF');
      const c = s.charCodeAt(this.pos);
      if (c === 0x22) break;
      if (c !== 0x5c) {
        this.pos++;
        continue;
      }
      out += s.substring(last, this.pos);
      this.pos++;
      if (this.pos >= s.length) this.fail('Expected escape sequence to continue, got EOF');
      const e = s.charCodeAt(this.pos++);
      if (e === 0x75) {
        if (this.pos + 4 >= s.length) this.fail('Unexpected EOF during unicode escape');
        let code = 0;
        for (let i = 0; i < 4; i++) code = (code << 4) + this.hex(s.charCodeAt(this.pos + i));
        out += String.fromCharCode(code);
        this.pos += 4;
      } else {
        const ch = e === 0x62 ? 0x08 : e === 0x74 ? 0x09 : e === 0x6e ? 0x0a : e === 0x66 ? 0x0c : e === 0x72 ? 0x0d : e === 0x2f || e === 0x22 || e === 0x5c ? e : null;
        if (ch === null) this.fail('Invalid escaped char');
        out += String.fromCharCode(ch);
      }
      last = this.pos;
    }
    out += s.substring(last, this.pos);
    this.pos++;
    return out;
  }

  private hex(c: number): number {
    if (c >= 0x30 && c <= 0x39) return c - 0x30;
    if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
    if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
    return this.fail('Invalid toHexChar char');
  }

  private consumeStringLenient(): string {
    const s = this.s;
    const p = this.skip();
    if (p >= s.length) this.fail('EOF');
    const token = classOf(s.charCodeAt(p));
    if (token === STRING) return this.consumeString();
    if (token !== OTHER) this.fail('Expected beginning of the string');
    let end = p;
    while (end < s.length && classOf(s.charCodeAt(end)) === OTHER) end++;
    this.pos = end;
    return s.substring(p, end);
  }
}
