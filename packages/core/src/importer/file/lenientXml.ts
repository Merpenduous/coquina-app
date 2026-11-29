// Port of coquina_flutter lib/importer/file/lenient_xml.dart (Kotlin LenientXml.kt): a streaming reader for XML that is
// not well formed (MX2 and FDX rarely are): unescaped quotes and ampersands, control characters, odd attribute names,
// missing end tags. It knows no DTD, fetches nothing and expands no declared entity; a file that declares one is
// refused. Flat, no recursion: depth costs nothing.
import { KotlinChar, kotlinLowercase } from '../../kotlin/strings';
import { Jsoup } from '../jsoup';
import type { ImportLimits } from './importModel';
import { ImportRefused } from './importSafety';
import type { Reader } from './javaIo';
import { JsonPull } from './jsonPull';
import type { Staging, StagingBlobWriter } from './photos';

export type XmlEvent =
  /** name and attribute names are lower case. */
  | { readonly kind: 'Start'; readonly name: string; readonly attrs: ReadonlyMap<string, string>; readonly closed: boolean }
  | { readonly kind: 'End'; readonly name: string }
  | { readonly kind: 'Text'; readonly text: string };

const LT = 0x3c;
const GT = 0x3e;
const SLASH = 0x2f;
const BANG = 0x21;
const QUESTION = 0x3f;
const UNDERSCORE = 0x5f;
const SPACE = 0x20;

/** Kotlin Char.equals(other, ignoreCase = true). */
function charEqualsIgnoreCase(a: number, b: number): boolean {
  if (a === b) return true;
  // Char.uppercaseChar / lowercaseChar: one char each (a mapping to more than one keeps the char).
  const upper = (c: number): number => {
    const s = String.fromCharCode(c).toUpperCase();
    return s.length === 1 ? s.charCodeAt(0) : c;
  };
  const lower = (c: number): number => {
    const s = String.fromCharCode(c).toLowerCase();
    return s.length === 1 ? s.charCodeAt(0) : c;
  };
  const ua = upper(a);
  const ub = upper(b);
  return ua === ub || lower(ua) === lower(ub);
}

const isNameChar = (c: number): boolean => KotlinChar.isLetterOrDigit(c) || c === UNDERSCORE || c === 0x2d || c === 0x2e || c === 0x3a;

/** Built-in and numeric character references only; a bare & stays as it is. */
const decodeRefs = (s: string): string => (s.includes('&') ? Jsoup.unescapeEntities(s, false) : s);

const fromCodes = (xs: readonly number[]): string => {
  let s = '';
  for (let i = 0; i < xs.length; i += 4096) s += String.fromCharCode(...xs.slice(i, i + 4096));
  return s;
};

export class LenientXml {
  private readonly buf = new Uint16Array(16 * 1024);
  private pos = 0;
  private end = 0;
  private cutShortFlag = false;

  constructor(
    private readonly reader: Reader,
    private readonly limits: ImportLimits,
    private readonly staging: Staging | null,
  ) {}

  /** The input ended inside a tag, a comment or a quoted value. */
  get cutShort(): boolean {
    return this.cutShortFlag;
  }

  /** Makes n characters available at pos if the input has them. */
  private ensure(n: number): boolean {
    if (this.end - this.pos >= n) return true;
    if (this.pos > 0) {
      this.buf.copyWithin(0, this.pos, this.end);
      this.end -= this.pos;
      this.pos = 0;
    }
    while (this.end - this.pos < n) {
      const r = this.reader.read(this.buf, this.end, this.buf.length - this.end);
      if (r < 0) return false;
      this.end += r;
    }
    return true;
  }

  /** The char at pos + i, or -1. */
  private peek(i = 0): number {
    return this.ensure(i + 1) ? this.buf[this.pos + i]! : -1;
  }

  private at(s: string): boolean {
    if (!this.ensure(s.length)) return false;
    for (let i = 0; i < s.length; i++) if (!charEqualsIgnoreCase(this.buf[this.pos + i]!, s.charCodeAt(i))) return false;
    return true;
  }

  next(): XmlEvent | null {
    for (;;) {
      const c = this.peek();
      if (c < 0) return null;
      if (c !== LT) return this.text();
      const d = this.peek(1);
      if (this.at('<!--')) this.skipPast('-->');
      else if (this.at('<![CDATA[')) {
        this.pos += 9;
        return { kind: 'Text', text: this.until(']]>', false) };
      } else if (d === BANG) this.doctype();
      else if (d === QUESTION) this.skipPast('?>');
      else if (d === SLASH) {
        this.pos += 2;
        const e: XmlEvent = { kind: 'End', name: this.name() };
        this.skipPast('>');
        return e;
      } else if (d >= 0 && (KotlinChar.isLetter(d) || d === UNDERSCORE) && this.startsTag()) {
        this.pos++;
        return this.start();
      } else return this.text();
    }
  }

  private skipPast(s: string): void {
    while (this.ensure(1)) {
      if (this.at(s)) {
        this.pos += s.length;
        return;
      }
      this.pos++;
    }
    this.cutShortFlag = true;
  }

  private nameAt(i: number): boolean {
    const c = this.peek(i);
    return c >= 0 && isNameChar(c);
  }

  private spaceAt(i: number): boolean {
    const c = this.peek(i);
    return c >= 0 && c <= SPACE;
  }

  /** At "<" and a letter: a tag, or words ("if <b and stir")? In a tag, a word after the name stands before "=". */
  private startsTag(): boolean {
    let i = 1;
    while (this.nameAt(i)) if (++i > 100) return true;
    const after = this.peek(i);
    if (after < 0 || after > SPACE) return true;
    while (this.spaceAt(i)) if (++i > 300) return true;
    const word = i;
    while (this.nameAt(i)) if (++i > 400) return true;
    if (i === word) return true;
    while (this.spaceAt(i)) if (++i > 500) return true;
    const c = this.peek(i);
    if (c < 0) return false;
    return !(isNameChar(c) || c === 0x2c || c === 0x29 || c === LT || c === GT || c === 0x3b);
  }

  /** Skipped, never read. Declared entities are the billion-laughs and outside-file tricks: refuse the file. */
  private doctype(): void {
    let brackets = 0;
    while (this.ensure(1)) {
      if (this.at('<!ENTITY')) throw new ImportRefused('UNSAFE_XML');
      const c = this.buf[this.pos++]!;
      if (c === 0x5b) brackets++;
      else if (c === 0x5d) brackets--;
      else if (c === GT && brackets <= 0) return;
    }
    this.cutShortFlag = true;
  }

  private name(): string {
    const sb: number[] = [];
    for (;;) {
      const c = this.peek();
      if (c < 0 || !isNameChar(c)) break;
      if (sb.length < 200) sb.push(c);
      this.pos++;
    }
    return kotlinLowercase(fromCodes(sb));
  }

  private skipSpace(): void {
    for (;;) {
      const c = this.peek();
      if (c < 0 || c > SPACE) return;
      this.pos++;
    }
  }

  private start(): XmlEvent {
    const name = this.name();
    const attrs = new Map<string, string>();
    for (;;) {
      this.skipSpace();
      const c = this.peek();
      if (c < 0) {
        this.cutShortFlag = true;
        return { kind: 'Start', name, attrs, closed: false };
      }
      if (c === GT) {
        this.pos++;
        return { kind: 'Start', name, attrs, closed: false };
      } else if (c === SLASH) {
        this.pos++;
        if (this.peek() === GT) {
          this.pos++;
          return { kind: 'Start', name, attrs, closed: true };
        }
      } else if (c === LT) {
        return { kind: 'Start', name, attrs, closed: false }; // a tag that was never closed
      } else if (!isNameChar(c)) {
        this.pos++;
      } else {
        const key = this.name();
        this.skipSpace();
        let value = '';
        if (this.peek() === 0x3d) {
          this.pos++;
          this.skipSpace();
          value = this.attributeValue();
        }
        if (attrs.size < 100 && !attrs.has(key)) attrs.set(key, value);
      }
    }
  }

  private attributeValue(): string {
    const q = this.peek();
    if (q < 0) return '';
    const sb: number[] = [];
    if (q !== 0x22 && q !== 0x27) {
      for (;;) {
        const c = this.peek();
        if (c < 0 || c <= SPACE || c === GT) break;
        if (sb.length < this.limits.maxFieldChars) sb.push(c);
        this.pos++;
      }
      return decodeRefs(fromCodes(sb));
    }
    this.pos++;
    for (;;) {
      const c = this.peek();
      if (c < 0) {
        this.cutShortFlag = true;
        break;
      }
      if (c === q && this.endsValue()) {
        this.pos++;
        break;
      }
      if (sb.length < this.limits.maxFieldChars) sb.push(c);
      this.pos++;
    }
    return decodeRefs(fromCodes(sb));
  }

  /** A quote ends the value only when what follows can follow a value: 6" pan inside a value does not. */
  private endsValue(): boolean {
    let i = 1;
    let c = this.peek(i);
    if (c < 0) return true;
    if (c === GT || c === QUESTION || (c === SLASH && this.peek(i + 1) === GT)) return true;
    if (c > SPACE) return false;
    while (c <= SPACE) {
      if (++i > 200) return true;
      c = this.peek(i);
      if (c < 0) return true;
    }
    if (c === GT || c === QUESTION || (c === SLASH && this.peek(i + 1) === GT)) return true;
    if (!isNameChar(c)) return false;
    while (isNameChar(c)) {
      if (++i > 300) return false;
      c = this.peek(i);
      if (c < 0) return true;
    }
    while (c <= SPACE) {
      if (++i > 400) return false;
      c = this.peek(i);
      if (c < 0) return true;
    }
    return c === 0x3d;
  }

  private text(): XmlEvent {
    return { kind: 'Text', text: this.until('<', true) };
  }

  /** Text up to stop ("<" is left for the next call); long picture data goes to the staging folder, other text is cut. */
  private until(stop: string, decode: boolean): string {
    let sb: number[] = [];
    let blob: StagingBlobWriter | null = null;
    let notPicture: boolean | null = null;
    try {
      let first = true;
      while (this.ensure(1)) {
        if (stop === '<') {
          // A "<" that starts no tag is text.
          if (!first && this.buf[this.pos] === LT) {
            const d = this.peek(1);
            if (d < 0 || d === SLASH || d === BANG || d === QUESTION || ((KotlinChar.isLetter(d) || d === UNDERSCORE) && this.startsTag())) break;
          }
        } else if (this.at(stop)) {
          this.pos += stop.length;
          break;
        }
        first = false;
        const c = this.buf[this.pos++]!;
        const w = blob;
        if (w === null && sb.length >= this.limits.maxStringChars) {
          // While text is dropped the buffer does not change, so neither does the answer: ask once.
          const staging = this.staging;
          const picture = staging !== null && (notPicture === null ? JsonPull.looksLikePicture(fromCodes(sb)) : false);
          if (!picture) notPicture = true;
          if (picture) {
            const text = fromCodes(sb);
            blob = staging.blobWriter();
            blob.append(text);
            sb = [];
          } else continue;
        }
        sb.push(c);
        if (w !== null && sb.length >= 16 * 1024) {
          w.append(fromCodes(sb));
          sb = [];
        }
      }
    } catch (e) {
      blob?.abort();
      throw e;
    }
    if (blob !== null) {
      blob.append(fromCodes(sb));
      return blob.finish();
    }
    return decode ? decodeRefs(fromCodes(sb)) : fromCodes(sb);
  }
}
