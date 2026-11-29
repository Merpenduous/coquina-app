// Port of coquina_flutter lib/importer/file/safe_text.dart (Kotlin SafeText.kt): text of unknown encoding read as a
// stream, bounded lines, and plain-text cleaning.
import { isKotlinWhitespace, JavaRegex, kotlinLowercase, kotlinTrim, substringBefore } from '../../kotlin/strings';
import { TextUtils } from '../textUtils';
import { DecodingReader, JavaCharset, type InputStream, type Reader, useStream } from './javaIo';
import { readUpTo } from './photos';

const DECLARED = new RegExp(`(?:encoding|charset)${JavaRegex.whitespace}{0,4}=${JavaRegex.whitespace}{0,4}["']?([A-Za-z0-9_-]{2,20})`, 'i');

/** Text that can be opened more than once: the first pass finds its encoding, the second reads it. */
export class TextSource {
  /** Decided on the whole text, never line by line. */
  readonly charset: JavaCharset;
  /** True when it was not UTF-8 / UTF-16 and a Western encoding was assumed. */
  readonly guessed: boolean;
  readonly looksBinary: boolean;
  private readonly bomLength: number;

  constructor(private readonly openRaw: () => InputStream) {
    const head = useStream(openRaw(), (it) => readUpTo(it, 64 * 1024));
    const bom = TextSource.bomOf(head);
    this.bomLength = bom?.[1] ?? 0;
    const known = bom?.[0] ?? TextSource.bareUtf16(head);
    if (known !== null && known !== JavaCharset.utf8) {
      this.charset = known;
      this.guessed = false;
    } else if (useStream(openRaw(), (it) => TextSource.strictUtf8(it))) {
      this.charset = JavaCharset.utf8;
      this.guessed = false;
    } else {
      this.charset = TextSource.declared(head) ?? JavaCharset.windows1252;
      this.guessed = true;
    }
    const sample = this.charset.decode(head, this.bomLength, head.length - this.bomLength);
    let control = 0;
    let nul = 0;
    for (let i = 0; i < sample.length; i++) {
      const c = sample.charCodeAt(i);
      if (c === 0) nul++;
      if (c < 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09 && c !== 0x0c && c !== 0x1a) control++;
    }
    // MX2 files carry a few control characters; a binary file is full of them, and of NULs.
    this.looksBinary = nul > 2 || control * 50 > sample.length;
  }

  /** Malformed UTF-8 cannot occur here (it was checked); other encodings show the replacement character. */
  reader(): Reader {
    const input = this.openRaw();
    for (let i = 0; i < this.bomLength; i++) input.readByte();
    return new DecodingReader(input, this.charset);
  }

  head(chars = 64 * 1024): string {
    return useStream(this.reader(), (r) => {
      const buf = new Uint16Array(chars);
      let n = 0;
      while (n < chars) {
        const got = r.read(buf, n, chars - n);
        if (got < 0) break;
        n += got;
      }
      let s = '';
      for (let i = 0; i < n; i += 4096) s += String.fromCharCode(...buf.subarray(i, Math.min(n, i + 4096)));
      return s;
    });
  }

  private static bomOf(b: Uint8Array): [JavaCharset, number] | null {
    const u = (i: number): number => (i < b.length ? b[i]! : -1);
    if (u(0) === 0xef && u(1) === 0xbb && u(2) === 0xbf) return [JavaCharset.utf8, 3];
    if (u(0) === 0xff && u(1) === 0xfe) return [JavaCharset.utf16le, 2];
    if (u(0) === 0xfe && u(1) === 0xff) return [JavaCharset.utf16be, 2];
    return null;
  }

  /** ASCII-ish text stored as UTF-16 without a mark: every other byte is zero. */
  private static bareUtf16(b: Uint8Array): JavaCharset | null {
    const n = Math.trunc((b.length < 256 ? b.length : 256) / 2);
    if (n < 4) return null;
    let even = 0;
    let odd = 0;
    for (let i = 0; i < n; i++) {
      if (b[2 * i] === 0) even++;
      if (b[2 * i + 1] === 0) odd++;
    }
    if (odd > n * 0.8 && even === 0) return JavaCharset.utf16le;
    if (even > n * 0.8 && odd === 0) return JavaCharset.utf16be;
    return null;
  }

  /** The whole stream is well-formed UTF-8 (Java's decoder with REPORT). */
  static strictUtf8(input: InputStream): boolean {
    const buf = new Uint8Array(16 * 1024);
    let need = 0;
    let lo = 0x80;
    let hi = 0xbf;
    for (;;) {
      const n = input.read(buf, 0, buf.length);
      if (n < 0) return need === 0;
      for (let i = 0; i < n; i++) {
        const b = buf[i]!;
        if (need > 0) {
          if (b < lo || b > hi) return false;
          need--;
          lo = 0x80;
          hi = 0xbf;
          continue;
        }
        if (b < 0x80) continue;
        if (b >= 0xc2 && b <= 0xdf) need = 1;
        else if (b === 0xe0) {
          need = 2;
          lo = 0xa0;
        } else if ((b >= 0xe1 && b <= 0xec) || b === 0xee || b === 0xef) need = 2;
        else if (b === 0xed) {
          need = 2;
          hi = 0x9f;
        } else if (b === 0xf0) {
          need = 3;
          lo = 0x90;
        } else if (b >= 0xf1 && b <= 0xf3) need = 3;
        else if (b === 0xf4) {
          need = 3;
          hi = 0x8f;
        } else return false;
      }
    }
  }

  /** Only single-byte families a recipe program plausibly wrote; everything else falls to windows-1252. */
  private static declared(head: Uint8Array): JavaCharset | null {
    const text = JavaCharset.iso88591.decode(head, 0, head.length < 2048 ? head.length : 2048);
    const m = DECLARED.exec(text);
    const name = m === null ? null : kotlinLowercase(m[1]!);
    if (name === null) return null;
    // Browsers read "iso-8859-1" as windows-1252 too.
    if (!name.startsWith('windows-125') && !(name.startsWith('iso-8859-') && name !== 'iso-8859-1')) return null;
    return JavaCharset.singleByte(name);
  }
}

/** Lines of any ending (CRLF, CR, LF), each cut at max characters so one endless line cannot fill memory. */
export class BoundedLines {
  private readonly buf = new Uint16Array(8192);
  private pos = 0;
  private end = 0;
  private skipLf = false;
  private cutFlag = false;
  constructor(
    private readonly reader: Reader,
    private readonly max: number,
  ) {}

  /** At least one line was longer than the limit. */
  get cut(): boolean {
    return this.cutFlag;
  }

  next(): string | null {
    const parts: string[] = [];
    let length = 0;
    let any = false;
    let runStart = -1;
    const flushRun = (to: number): void => {
      if (runStart >= 0 && to > runStart) parts.push(String.fromCharCode(...this.buf.subarray(runStart, to)));
      runStart = -1;
    };
    for (;;) {
      if (this.pos >= this.end) {
        flushRun(this.end);
        const r = this.reader.read(this.buf, 0, this.buf.length);
        this.end = r < 0 ? 0 : r;
        this.pos = 0;
        if (this.end === 0) return any ? parts.join('') : null;
      }
      const c = this.buf[this.pos++]!;
      if (this.skipLf) {
        this.skipLf = false;
        if (c === 0x0a) continue;
      }
      any = true;
      if (c === 0x0a) {
        flushRun(this.pos - 1);
        return parts.join('');
      }
      if (c === 0x0d) {
        flushRun(this.pos - 1);
        this.skipLf = true;
        return parts.join('');
      }
      if (length < this.max) {
        if (runStart < 0) runStart = this.pos - 1;
        length++;
      } else {
        flushRun(this.pos - 1);
        this.cutFlag = true;
      }
    }
  }
}

const isSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdfff;
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const unwanted = (c: number): boolean =>
  (c < 0x20 && c !== 0x0a && c !== 0x09 && c !== 0x0d) ||
  (c >= 0x7f && c <= 0x9f) ||
  c === 0xad ||
  c === 0x200b ||
  c === 0x200e ||
  c === 0x200f ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x2069) ||
  c === 0xfeff ||
  c === 0xfffe ||
  c === 0xffff;
const WHOLE_NUMBER = /^[0-9]{1,9}\.0{1,20}$/;

export const Txt = {
  /** Drops control characters (except tab and newline), zero-width, soft-hyphen and direction-changing characters, and
   * half of a broken pair. The joiners U+200C and U+200D stay. */
  strip(s: string): string {
    let clean = true;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (unwanted(c) || isSurrogate(c)) {
        clean = false;
        break;
      }
    }
    if (clean) return s;
    let b = '';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      const lone = (isHigh(c) && !(i + 1 < s.length && isLow(s.charCodeAt(i + 1)))) || (isLow(c) && (i === 0 || !isHigh(s.charCodeAt(i - 1))));
      if (!unwanted(c) && !lone) b += s[i];
    }
    return b;
  },

  /** At most max characters, never half of a pair. */
  cut(s: string, max: number): string {
    const t = s.substring(0, max);
    return t.length < s.length && t.length > 0 && isHigh(t.charCodeAt(t.length - 1)) ? t.substring(0, t.length - 1) : t;
  },

  /** One plain-text line: tags and entities gone, spaces collapsed. */
  line(raw: string | null | undefined, max: number): string {
    return kotlinTrim(Txt.cut(plain(Txt.strip((raw ?? '').substring(0, max * 4 + 1000))), max));
  },

  lines(raw: string | null | undefined, maxField: number): string[] {
    const out: string[] = [];
    for (const l of TextUtils.linesOf(Txt.strip((raw ?? '').substring(0, maxField)))) {
      const a = again(l);
      if (a !== '') out.push(a);
    }
    return out;
  },

  /** http(s) with a host and no user name; anything else (file:, content:, javascript:, intent:) is not a link. */
  link(raw: string | null | undefined): string | null {
    const s = kotlinTrim(raw ?? '');
    if (s.length < 8 || s.length > 2000) return null;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (isKotlinWhitespace(c) || c < 0x20) return null;
    }
    const low = s.substring(0, 8).toLowerCase();
    if (!low.startsWith('http://') && !low.startsWith('https://')) return null;
    const u = TextUtils.resolveUrl(s, '');
    if (u === null) return null;
    const i = u.indexOf('://');
    const host = substringBefore(i < 0 ? u : u.substring(i + 3), '/');
    return host.includes('@') ? null : u;
  },

  /** "8.0" -> "8"; other numbers exactly as given. */
  number(raw: string | null | undefined): string {
    const s = kotlinTrim(raw ?? '');
    return WHOLE_NUMBER.test(s) ? substringBefore(s, '.') : s;
  },
};

/** Characters that were hidden behind entities ("&#x202E;") come out of the cleaning, so look once more. */
function again(s: string): string {
  const it = Txt.strip(s);
  return it.length === s.length ? s : TextUtils.clean(it);
}

const plain = (s: string): string => again(TextUtils.clean(s));
