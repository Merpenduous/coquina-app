// Port of coquina_flutter lib/importer/file/java_io.dart: the java.io / java.util.zip pieces the file importer is
// written against, synchronous. Kotlin reads every import through blocking streams: a zip entry or a gzip member is
// inflated a little at a time, each byte is counted as it comes out, and text is decoded as it is read. That keeps a
// zip bomb from ever being held in memory, so the same shape is kept: InputStream and Reader are synchronous pull
// streams, and Inflater pulls compressed bytes on demand and stops exactly where the deflate stream ends.
//
// | Java                                         | here                                               |
// |----------------------------------------------|----------------------------------------------------|
// | IOException, EOFException, ZipException      | JavaIOException, EOFException, ZipException        |
// | InputStream, FilterInputStream               | InputStream, FilterInputStream                     |
// | ByteArrayInputStream, FileInputStream        | ByteArrayInputStream, FileInputStream (FilePort)   |
// | Inflater + InflaterInputStream               | Inflater, InflaterInputStream                      |
// | GZIPInputStream                              | GZIPInputStream                                    |
// | Base64.getDecoder().wrap(in)                 | Base64DecodingStream                               |
// | Reader, InputStreamReader + REPLACE, StringReader | Reader, DecodingReader, StringReader          |
// | Charset (the decoders the importer uses)     | JavaCharset                                        |
//
// FileInputStream reads the file through the FilePort in one go (a FilePort has no partial reads); the importer checks
// a file's size before it opens it.
import type { FilePort } from '../../data/filePort';
import { crc32 } from '../../kotlin/inflate';
import { JAVA_SINGLE_BYTE_HIGH } from './javaSingleByte';

/** java.io.IOException. */
export class JavaIOException extends Error {
  constructor(message: string | null = null) {
    super(message ?? '');
    this.name = 'JavaIOException';
    this.detail = message;
  }
  readonly detail: string | null;
  /** Java's toString: "ClassName: message" or the class name. */
  override toString(): string {
    return this.detail === null ? this.name : `${this.name}: ${this.detail}`;
  }
}
/** java.io.EOFException. */
export class EOFException extends JavaIOException {
  constructor(message: string | null = null) {
    super(message);
    this.name = 'EOFException';
  }
}
/** java.util.zip.ZipException. */
export class ZipException extends JavaIOException {
  constructor(message: string | null = null) {
    super(message);
    this.name = 'ZipException';
  }
}
/** java.util.zip.DataFormatException. */
export class DataFormatException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataFormatException';
  }
}

export const isIOException = (e: unknown): e is JavaIOException => e instanceof JavaIOException;

// ------------------------------------------------------------------------------------------------ byte streams

/** java.io.InputStream: synchronous, -1 at the end. */
export abstract class InputStream {
  private readonly one = new Uint8Array(1);

  /** Up to len bytes into b at off; the number read, or -1 at the end. 0 only when len is 0. */
  abstract read(b: Uint8Array, off: number, len: number): number;

  /** One byte (0..255), or -1 at the end. */
  readByte(): number {
    for (;;) {
      const n = this.read(this.one, 0, 1);
      if (n < 0) return -1;
      if (n === 1) return this.one[0]!;
    }
  }

  /** Reads and drops. */
  skip(n: number): number {
    if (n <= 0) return 0;
    const buf = new Uint8Array(Math.min(n, 2048));
    let left = n;
    while (left > 0) {
      const r = this.read(buf, 0, Math.min(left, buf.length));
      if (r < 0) break;
      left -= r;
    }
    return n - left;
  }

  /** An estimate of what can be read without blocking: here, 0 only when nothing more will come. */
  available(): number {
    return 0;
  }

  close(): void {}
}

export class FilterInputStream extends InputStream {
  constructor(readonly input: InputStream) {
    super();
  }
  read(b: Uint8Array, off: number, len: number): number {
    return this.input.read(b, off, len);
  }
  override readByte(): number {
    return this.input.readByte();
  }
  override skip(n: number): number {
    return this.input.skip(n);
  }
  override available(): number {
    return this.input.available();
  }
  override close(): void {
    this.input.close();
  }
}

export class ByteArrayInputStream extends InputStream {
  private pos: number;
  private readonly end: number;
  constructor(
    private readonly b: Uint8Array,
    offset = 0,
    length: number | null = null,
  ) {
    super();
    this.pos = offset;
    this.end = offset + (length ?? b.length - offset);
  }
  read(out: Uint8Array, off: number, len: number): number {
    if (len === 0) return 0;
    if (this.pos >= this.end) return -1;
    const n = Math.min(len, this.end - this.pos);
    out.set(this.b.subarray(this.pos, this.pos + n), off);
    this.pos += n;
    return n;
  }
  override readByte(): number {
    return this.pos < this.end ? this.b[this.pos++]! : -1;
  }
  override skip(n: number): number {
    const k = Math.max(0, Math.min(n, this.end - this.pos));
    this.pos += k;
    return k;
  }
  override available(): number {
    return this.end - this.pos;
  }
}

/** java.io.FileInputStream over a FilePort (the whole file is read when the stream is made). */
export class FileInputStream extends ByteArrayInputStream {
  constructor(files: FilePort, path: string) {
    const bytes = files.read(path);
    if (bytes === null) throw new JavaIOException(`${path} (No such file or directory)`);
    super(bytes);
  }
}

/** java.io.BufferedInputStream (8 KB). */
export class BufferedInputStream extends FilterInputStream {
  private readonly buf = new Uint8Array(8192);
  private pos = 0;
  private count = 0;
  private fill(): boolean {
    const n = this.input.read(this.buf, 0, this.buf.length);
    this.pos = 0;
    this.count = n < 0 ? 0 : n;
    return this.count > 0;
  }
  override readByte(): number {
    if (this.pos >= this.count && !this.fill()) return -1;
    return this.buf[this.pos++]!;
  }
  override read(b: Uint8Array, off: number, len: number): number {
    if (len === 0) return 0;
    if (this.pos >= this.count) {
      if (len >= this.buf.length) return this.input.read(b, off, len);
      if (!this.fill()) return -1;
    }
    const n = Math.min(len, this.count - this.pos);
    b.set(this.buf.subarray(this.pos, this.pos + n), off);
    this.pos += n;
    return n;
  }
  override skip(n: number): number {
    if (n <= 0) return 0;
    const inBuffer = Math.min(n, this.count - this.pos);
    this.pos += inBuffer;
    return inBuffer + (n > inBuffer ? this.input.skip(n - inBuffer) : 0);
  }
  override available(): number {
    return this.count - this.pos + this.input.available();
  }
}

/** Runs block with c, then closes it (Kotlin `use`). */
export function useStream<C extends { close(): void }, R>(c: C, block: (c: C) => R): R {
  try {
    return block(c);
  } finally {
    c.close();
  }
}

/** Reads the whole stream. */
export function readAllBytes(s: InputStream): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const buf = new Uint8Array(8192);
  for (;;) {
    const n = s.read(buf, 0, buf.length);
    if (n < 0) break;
    chunks.push(buf.slice(0, n));
    total += n;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ inflate

const KIND_CODES = 0;
const KIND_LENS = 1;
const KIND_DISTS = 2;
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

/** A lookup table indexed by the next maxBits input bits (LSB first); each entry is symbol << 4 | code length, 0 where
 * no code applies. Null when the lengths do not make a code zlib accepts. */
function build(lens: Uint8Array, start: number, n: number, kind: number): [Int32Array, number] | null {
  const count = new Int32Array(16);
  for (let i = 0; i < n; i++) count[lens[start + i]!]!++;
  let maxBits = 15;
  while (maxBits >= 1 && count[maxBits] === 0) maxBits--;
  if (maxBits === 0) {
    // No codes at all: only a distance tree may be empty (any use of it is then an error).
    if (kind === KIND_CODES || kind === KIND_LENS) return null;
    return [new Int32Array(2), 1];
  }
  let left = 1;
  for (let len = 1; len <= 15; len++) {
    left <<= 1;
    left -= count[len]!;
    if (left < 0) return null; // over-subscribed
  }
  if (left > 0 && (kind === KIND_CODES || maxBits !== 1)) return null; // incomplete
  const next = new Int32Array(16);
  let code = 0;
  count[0] = 0;
  for (let len = 1; len <= 15; len++) {
    code = (code + count[len - 1]!) << 1;
    next[len] = code;
  }
  const table = new Int32Array(1 << maxBits);
  for (let sym = 0; sym < n; sym++) {
    const len = lens[start + sym]!;
    if (len === 0) continue;
    const c = next[len]!++;
    let rev = 0;
    for (let k = 0; k < len; k++) rev |= ((c >> k) & 1) << (len - 1 - k);
    const entry = (sym << 4) | len;
    for (let idx = rev; idx < table.length; idx += 1 << len) table[idx] = entry;
  }
  return [table, maxBits];
}

let fixedLitTable: Int32Array | null = null;
let fixedDistTable: Int32Array | null = null;
const fixedTables = (): [Int32Array, Int32Array] => {
  if (fixedLitTable === null || fixedDistTable === null) {
    const l = new Uint8Array(288);
    for (let i = 0; i < 288; i++) l[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
    fixedLitTable = build(l, 0, 288, KIND_LENS)![0];
    // As zlib builds it: 32 five-bit codes, of which 30 and 31 are invalid when used.
    fixedDistTable = build(new Uint8Array(32).fill(5), 0, 32, KIND_DISTS)![0];
  }
  return [fixedLitTable, fixedDistTable];
};

const WSIZE = 1 << 16;
const WMASK = WSIZE - 1;

/** A raw deflate decoder that pulls its input from fill (the next chunk, or null at the end) and stops exactly where
 * the stream ends. Throws EOFException when the input ends first, DataFormatException (with zlib's words) when the
 * data is not deflate. Output is produced only as fast as it is asked for, so a bomb costs nothing until it is read. */
export class Inflater {
  private inBuf: Uint8Array = new Uint8Array(0);
  private inPos = 0;
  private eof = false;
  // The bit buffer holds at most 32 bits; a JS number keeps them exactly.
  private bits = 0;
  private nbits = 0;
  private readonly win = new Uint8Array(WSIZE);
  private produced = 0;
  private delivered = 0;
  private done = false;
  private lastBlock = false;
  private mode = 0; // 0: block header, 1: stored, 2: huffman
  private stored = 0;
  private copyLen = 0;
  private copyDist = 0;
  private lit: Int32Array | null = null;
  private litBits = 0;
  private dist: Int32Array | null = null;
  private distBits = 0;

  constructor(private readonly fill: () => Uint8Array | null) {}

  /** The stream's end was reached and all of it was delivered. */
  get finished(): boolean {
    return this.done && this.delivered === this.produced;
  }

  /** Bytes written so far (Java getBytesWritten). */
  get bytesWritten(): number {
    return this.delivered;
  }

  /** After finished: the input bytes past the end of the deflate stream that were already taken from the source. */
  takeRemaining(): Uint8Array {
    const out: number[] = [];
    const drop = this.nbits & 7;
    this.bits = Math.floor(this.bits / 2 ** drop);
    this.nbits -= drop;
    while (this.nbits >= 8) {
      out.push(this.bits & 0xff);
      this.bits = Math.floor(this.bits / 256);
      this.nbits -= 8;
    }
    this.bits = 0;
    this.nbits = 0;
    const rest = this.inPos < this.inBuf.length ? this.inBuf.subarray(this.inPos) : new Uint8Array(0);
    this.inPos = this.inBuf.length;
    const r = new Uint8Array(out.length + rest.length);
    r.set(out);
    r.set(rest, out.length);
    return r;
  }

  private more(): boolean {
    if (this.eof) return false;
    for (;;) {
      const next = this.fill();
      if (next === null) {
        this.eof = true;
        return false;
      }
      if (next.length > 0) {
        this.inBuf = next;
        this.inPos = 0;
        return true;
      }
    }
  }

  private pushByte(): void {
    this.bits += this.inBuf[this.inPos++]! * 2 ** this.nbits;
    this.nbits += 8;
  }

  /** At least n bits in the buffer, or throws at the end of input. */
  private need(n: number): void {
    while (this.nbits < n) {
      if (this.inPos >= this.inBuf.length && !this.more()) throw new EOFException('Unexpected end of ZLIB input stream');
      this.pushByte();
    }
  }

  /** As many bits as are there, up to n, without failing at the end. */
  private want(n: number): void {
    while (this.nbits < n) {
      if (this.inPos >= this.inBuf.length && !this.more()) return;
      this.pushByte();
    }
  }

  private low(n: number): number {
    return this.bits % 2 ** n;
  }

  private dropBits(n: number): void {
    this.bits = Math.floor(this.bits / 2 ** n);
    this.nbits -= n;
  }

  private take(n: number): number {
    this.need(n);
    const v = this.low(n);
    this.dropBits(n);
    return v;
  }

  private decode(table: Int32Array, maxBits: number): number {
    this.want(maxBits);
    const e = table[this.low(maxBits)]!;
    const len = e & 15;
    if (len === 0) {
      // A code that no symbol has, or the input ended inside one.
      if (this.nbits < maxBits && this.eof) throw new EOFException('Unexpected end of ZLIB input stream');
      throw new DataFormatException('invalid code');
    }
    if (len > this.nbits) throw new EOFException('Unexpected end of ZLIB input stream');
    this.dropBits(len);
    return e >> 4;
  }

  /** Up to len bytes of output into b at off: the number written, or -1 once the stream has ended. */
  inflate(b: Uint8Array, off: number, len: number): number {
    if (len === 0) return 0;
    if (this.delivered === this.produced) {
      if (this.done) return -1;
      this.run(Math.min(len, WSIZE >> 1));
      if (this.delivered === this.produced) return -1;
    }
    const n = Math.min(len, this.produced - this.delivered);
    const start = this.delivered & WMASK;
    const first = Math.min(n, WSIZE - start);
    b.set(this.win.subarray(start, start + first), off);
    if (first < n) b.set(this.win.subarray(0, n - first), off + first);
    this.delivered += n;
    return n;
  }

  private put(byte: number): void {
    this.win[this.produced & WMASK] = byte;
    this.produced++;
  }

  /** Produces up to want bytes (at most half the window ahead of what was delivered, so nothing unread is lost). */
  private run(want: number): void {
    const target = this.produced + want;
    while (this.produced < target) {
      if (this.copyLen > 0) {
        const n = Math.min(this.copyLen, target - this.produced);
        let from = this.produced - this.copyDist;
        for (let i = 0; i < n; i++) {
          this.win[this.produced & WMASK] = this.win[from & WMASK]!;
          this.produced++;
          from++;
        }
        this.copyLen -= n;
        continue;
      }
      if (this.mode === 0) {
        if (this.lastBlock) {
          this.done = true;
          return;
        }
        this.lastBlock = this.take(1) === 1;
        const type = this.take(2);
        if (type === 0) {
          this.dropBits(this.nbits & 7);
          const l = this.take(16);
          const nl = this.take(16);
          if (l !== (~nl & 0xffff)) throw new DataFormatException('invalid stored block lengths');
          this.stored = l;
          this.mode = 1;
        } else if (type === 1) {
          const [lit, dist] = fixedTables();
          this.lit = lit;
          this.litBits = 9;
          this.dist = dist;
          this.distBits = 5;
          this.mode = 2;
        } else if (type === 2) {
          this.dynamic();
          this.mode = 2;
        } else {
          throw new DataFormatException('invalid block type');
        }
      } else if (this.mode === 1) {
        if (this.stored === 0) {
          this.mode = 0;
          continue;
        }
        // Whole bytes left in the bit buffer come first.
        if (this.nbits >= 8) {
          this.put(this.low(8));
          this.dropBits(8);
          this.stored--;
          continue;
        }
        if (this.inPos >= this.inBuf.length && !this.more()) throw new EOFException('Unexpected end of ZLIB input stream');
        const n = Math.min(Math.min(this.stored, this.inBuf.length - this.inPos), target - this.produced);
        for (let i = 0; i < n; i++) this.put(this.inBuf[this.inPos++]!);
        this.stored -= n;
      } else {
        const sym = this.decode(this.lit!, this.litBits);
        if (sym < 256) this.put(sym);
        else if (sym === 256) this.mode = 0;
        else {
          const li = sym - 257;
          if (li >= 29) throw new DataFormatException('invalid literal/length code');
          const length = LEN_BASE[li]! + this.take(LEN_EXTRA[li]!);
          const ds = this.decode(this.dist!, this.distBits);
          if (ds >= 30) throw new DataFormatException('invalid distance code');
          const d = DIST_BASE[ds]! + this.take(DIST_EXTRA[ds]!);
          if (d > this.produced || d > 32768) throw new DataFormatException('invalid distance too far back');
          this.copyLen = length;
          this.copyDist = d;
        }
      }
    }
  }

  private dynamic(): void {
    const hlit = this.take(5) + 257;
    const hdist = this.take(5) + 1;
    const hclen = this.take(4) + 4;
    if (hlit > 286 || hdist > 30) throw new DataFormatException('too many length or distance symbols');
    const clens = new Uint8Array(19);
    for (let i = 0; i < hclen; i++) clens[ORDER[i]!] = this.take(3);
    const ct = build(clens, 0, 19, KIND_CODES);
    if (ct === null) throw new DataFormatException('invalid code lengths set');
    const lens = new Uint8Array(hlit + hdist);
    let i = 0;
    while (i < hlit + hdist) {
      const sym = this.decode(ct[0], ct[1]);
      if (sym < 16) {
        lens[i++] = sym;
        continue;
      }
      let len = 0;
      let rep: number;
      if (sym === 16) {
        if (i === 0) throw new DataFormatException('invalid bit length repeat');
        len = lens[i - 1]!;
        rep = 3 + this.take(2);
      } else if (sym === 17) rep = 3 + this.take(3);
      else rep = 11 + this.take(7);
      if (i + rep > hlit + hdist) throw new DataFormatException('invalid bit length repeat');
      while (rep-- > 0) lens[i++] = len;
    }
    if (lens[256] === 0) throw new DataFormatException('invalid code -- missing end-of-block');
    const lt = build(lens, 0, hlit, KIND_LENS);
    if (lt === null) throw new DataFormatException('invalid literal/lengths set');
    const dt = build(lens, hlit, hdist, KIND_DISTS);
    if (dt === null) throw new DataFormatException('invalid distances set');
    this.lit = lt[0];
    this.litBits = lt[1];
    this.dist = dt[0];
    this.distBits = dt[1];
  }
}

/** java.util.zip.InflaterInputStream over a raw deflate stream ("nowrap", as zip entries are stored). Inflate errors
 * become ZipException, as in Java. */
export class InflaterInputStream extends InputStream {
  readonly inf: Inflater;
  private readonly buf: Uint8Array;
  private eof = false;
  constructor(
    readonly input: InputStream,
    bufferSize = 512,
    /** For available: ZipFile's stream answers with the entry's size less what was read. */
    readonly declaredSize: number | null = null,
  ) {
    super();
    this.buf = new Uint8Array(bufferSize);
    this.inf = new Inflater(() => {
      const n = this.input.read(this.buf, 0, this.buf.length);
      return n < 0 ? null : this.buf.slice(0, n);
    });
  }
  read(b: Uint8Array, off: number, len: number): number {
    if (len === 0) return 0;
    if (this.eof) return -1;
    try {
      const n = this.inf.inflate(b, off, len);
      if (n < 0) {
        this.eof = true;
        return -1;
      }
      return n;
    } catch (e) {
      if (e instanceof DataFormatException) throw new ZipException(e.message);
      throw e;
    }
  }
  override available(): number {
    if (this.eof) return 0;
    if (this.declaredSize !== null) return Math.max(0, this.declaredSize - this.inf.bytesWritten);
    return 1;
  }
  override close(): void {
    this.input.close();
  }
}

class SequenceStream extends InputStream {
  private first = true;
  constructor(
    private readonly a: InputStream,
    private readonly b: InputStream,
  ) {
    super();
  }
  read(out: Uint8Array, off: number, len: number): number {
    if (this.first) {
      const n = this.a.read(out, off, len);
      if (n >= 0) return n;
      this.first = false;
    }
    return this.b.read(out, off, len);
  }
}

class RecordingStream extends InputStream {
  count = 0;
  constructor(private readonly inner: InputStream) {
    super();
  }
  read(b: Uint8Array, off: number, len: number): number {
    const n = this.inner.read(b, off, len);
    if (n > 0) this.count += n;
    return n;
  }
}

const FHCRC = 2;
const FEXTRA = 4;
const FNAME = 8;
const FCOMMENT = 16;

/** java.util.zip.GZIPInputStream: the header is read when it is made (so a stream that is not gzip throws here), the
 * trailer's CRC and size are checked, and further members are read on. */
export class GZIPInputStream extends InputStream {
  private inf: Inflater;
  private readonly buf = new Uint8Array(512);
  private pending: Uint8Array = new Uint8Array(0);
  private crc = 0;
  private eos = false;

  constructor(readonly input: InputStream) {
    super();
    GZIPInputStream.readHeader(input);
    this.inf = new Inflater(() => this.fromInput());
  }

  private fromInput(): Uint8Array | null {
    if (this.pending.length > 0) {
      const p = this.pending;
      this.pending = new Uint8Array(0);
      return p;
    }
    const n = this.input.read(this.buf, 0, this.buf.length);
    return n < 0 ? null : this.buf.slice(0, n);
  }

  /** Java readHeader: the header's length. */
  static readHeader(s: InputStream): number {
    const seen: number[] = [];
    const ubyte = (): number => {
      const b = s.readByte();
      if (b < 0) throw new EOFException();
      seen.push(b);
      return b;
    };
    const ushort = (): number => ubyte() | (ubyte() << 8);
    if (ushort() !== 0x8b1f) throw new ZipException('Not in GZIP format');
    if (ubyte() !== 8) throw new ZipException('Unsupported compression method');
    const flg = ubyte();
    for (let i = 0; i < 6; i++) ubyte();
    let n = 10;
    if ((flg & FEXTRA) === FEXTRA) {
      const len = ushort();
      for (let i = 0; i < len; i++) ubyte();
      n += len + 2;
    }
    if ((flg & FNAME) === FNAME) {
      do n++;
      while (ubyte() !== 0);
    }
    if ((flg & FCOMMENT) === FCOMMENT) {
      do n++;
      while (ubyte() !== 0);
    }
    if ((flg & FHCRC) === FHCRC) {
      const want = crc32(Uint8Array.from(seen)) & 0xffff;
      if (ushort() !== want) throw new ZipException('Corrupt GZIP header');
      n += 2;
    }
    return n;
  }

  read(b: Uint8Array, off: number, len: number): number {
    if (len === 0) return 0;
    for (;;) {
      if (this.eos) return -1;
      let n: number;
      try {
        n = this.inf.inflate(b, off, len);
      } catch (e) {
        if (e instanceof DataFormatException) throw new ZipException(e.message);
        throw e;
      }
      if (n >= 0) {
        this.crc = crc32(b, off, off + n, this.crc);
        return n;
      }
      if (this.readTrailer()) {
        this.eos = true;
        return -1;
      }
    }
  }

  /** True at the real end; false when another member follows (and is set up). */
  private readTrailer(): boolean {
    const rest = this.inf.takeRemaining();
    const t = new SequenceStream(new ByteArrayInputStream(rest), this.input);
    const ubyte = (): number => {
      const b = t.readByte();
      if (b < 0) throw new EOFException();
      return b;
    };
    const uint = (): number => (ubyte() | (ubyte() << 8) | (ubyte() << 16) | (ubyte() << 24)) >>> 0;
    const crc = uint();
    const size = uint();
    if (crc !== this.crc >>> 0 || size !== this.inf.bytesWritten % 2 ** 32) throw new ZipException('Corrupt GZIP trailer');
    const left = rest.length - 8;
    if (this.input.available() > 0 || left > 26) {
      const rec = new RecordingStream(new SequenceStream(new ByteArrayInputStream(rest, Math.min(8, rest.length)), this.input));
      try {
        GZIPInputStream.readHeader(rec);
      } catch (e) {
        if (isIOException(e)) return true;
        throw e;
      }
      // What the header reading took from the leftover is gone; the rest of the leftover is input again.
      const fromRest = Math.max(0, rest.length - 8);
      const used = rec.count;
      this.pending = used < fromRest ? rest.slice(8 + used) : new Uint8Array(0);
      this.crc = 0;
      this.inf = new Inflater(() => this.fromInput());
      return false;
    }
    return true;
  }

  override available(): number {
    return this.eos ? 0 : 1;
  }
  override close(): void {
    this.input.close();
  }
}

const B64 = (() => {
  const t = new Int8Array(256).fill(-1);
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < abc.length; i++) t[abc.charCodeAt(i)] = i;
  return t;
})();

/** Base64.getDecoder().wrap(input): the basic alphabet, padding optional, nothing read after it; any other character,
 * or one character left over at the end, throws. */
export class Base64DecodingStream extends InputStream {
  private bits = 0;
  private nextin = 18;
  private nextout = -8;
  private eof = false;
  constructor(readonly input: InputStream) {
    super();
  }
  read(b: Uint8Array, off: number, len: number): number {
    if (len === 0) return 0;
    if (this.eof && this.nextout < 0) return -1;
    const old = off;
    while (this.nextout >= 0) {
      if (len === 0) return off - old;
      b[off++] = (this.bits >> this.nextout) & 0xff;
      len--;
      this.nextout -= 8;
    }
    this.bits = 0;
    while (len > 0) {
      let v = this.input.readByte();
      if (v === -1) {
        this.eof = true;
        if (this.nextin !== 18) {
          if (this.nextin === 12) throw new JavaIOException('Base64 stream has one un-decoded dangling byte.');
          b[off++] = (this.bits >> 16) & 0xff;
          len--;
          if (this.nextin === 0) {
            if (len === 0) {
              this.bits >>= 8;
              this.nextout = 0;
            } else b[off++] = (this.bits >> 8) & 0xff;
          }
        }
        return off === old ? -1 : off - old;
      }
      if (v === 0x3d) {
        if (this.nextin === 18 || this.nextin === 12 || (this.nextin === 6 && this.input.readByte() !== 0x3d)) {
          throw new JavaIOException(`Illegal base64 ending sequence:${this.nextin}`);
        }
        b[off++] = (this.bits >> 16) & 0xff;
        len--;
        if (this.nextin === 0) {
          if (len === 0) {
            this.bits >>= 8;
            this.nextout = 0;
          } else b[off++] = (this.bits >> 8) & 0xff;
        }
        this.eof = true;
        break;
      }
      v = B64[v]!;
      if (v === -1) throw new JavaIOException('Illegal base64 character');
      this.bits |= v << this.nextin;
      if (this.nextin === 0) {
        this.nextin = 18;
        this.nextout = 16;
        while (this.nextout >= 0) {
          b[off++] = (this.bits >> this.nextout) & 0xff;
          len--;
          this.nextout -= 8;
          if (len === 0 && this.nextout >= 0) return off - old;
        }
        this.bits = 0;
      } else this.nextin -= 6;
    }
    return off - old;
  }
  override close(): void {
    this.input.close();
  }
}

// ------------------------------------------------------------------------------------------------ characters

/** A streaming decoder of one JavaCharset. */
export interface JavaCharsetDecoder {
  feed(b: Uint8Array, from: number, to: number): string;
  end(): string;
}

/** Java's UTF-8 decoder with REPLACE: each maximal invalid subpart becomes one U+FFFD (the Unicode / WHATWG rule
 * Java follows); a byte order mark is kept as U+FEFF. */
class Utf8Decoder implements JavaCharsetDecoder {
  private need = 0;
  private cp = 0;
  private lower = 0x80;
  private upper = 0xbf;
  feed(b: Uint8Array, from: number, to: number): string {
    let out = '';
    const push = (c: number): void => {
      out += c > 0xffff ? String.fromCharCode(0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 0x3ff)) : String.fromCharCode(c);
    };
    for (let i = from; i < to; i++) {
      const byte = b[i]!;
      if (this.need === 0) {
        if (byte <= 0x7f) push(byte);
        else if (byte >= 0xc2 && byte <= 0xdf) {
          this.need = 1;
          this.cp = byte & 0x1f;
        } else if (byte >= 0xe0 && byte <= 0xef) {
          if (byte === 0xe0) this.lower = 0xa0;
          if (byte === 0xed) this.upper = 0x9f;
          this.need = 2;
          this.cp = byte & 0x0f;
        } else if (byte >= 0xf0 && byte <= 0xf4) {
          if (byte === 0xf0) this.lower = 0x90;
          if (byte === 0xf4) this.upper = 0x8f;
          this.need = 3;
          this.cp = byte & 0x07;
        } else push(0xfffd);
        continue;
      }
      if (byte < this.lower || byte > this.upper) {
        this.need = 0;
        this.cp = 0;
        this.lower = 0x80;
        this.upper = 0xbf;
        push(0xfffd);
        i--; // this byte starts afresh
        continue;
      }
      this.lower = 0x80;
      this.upper = 0xbf;
      this.cp = (this.cp << 6) | (byte & 0x3f);
      if (--this.need === 0) {
        push(this.cp);
        this.cp = 0;
      }
    }
    return out;
  }
  end(): string {
    if (this.need === 0) return '';
    this.need = 0;
    this.cp = 0;
    this.lower = 0x80;
    this.upper = 0xbf;
    return '�';
  }
}

/** Java's UTF-16LE / UTF-16BE decoder with REPLACE: an unpaired surrogate and an odd last byte become U+FFFD. */
class Utf16Decoder implements JavaCharsetDecoder {
  private odd = -1;
  private high = -1;
  constructor(private readonly bigEndian: boolean) {}
  private unit(u: number): string {
    let out = '';
    if (this.high >= 0) {
      if (u >= 0xdc00 && u <= 0xdfff) {
        out = String.fromCharCode(this.high, u);
        this.high = -1;
        return out;
      }
      out += '�';
      this.high = -1;
    }
    if (u >= 0xd800 && u <= 0xdbff) this.high = u;
    else if (u >= 0xdc00 && u <= 0xdfff) out += '�';
    else out += String.fromCharCode(u);
    return out;
  }
  feed(b: Uint8Array, from: number, to: number): string {
    let out = '';
    let i = from;
    if (this.odd >= 0 && i < to) {
      const a = this.odd;
      const c = b[i++]!;
      this.odd = -1;
      out += this.unit(this.bigEndian ? (a << 8) | c : (c << 8) | a);
    }
    for (; i + 1 < to; i += 2) out += this.unit(this.bigEndian ? (b[i]! << 8) | b[i + 1]! : (b[i + 1]! << 8) | b[i]!);
    if (i < to) this.odd = b[i]!;
    return out;
  }
  end(): string {
    let out = '';
    if (this.high >= 0) {
      out += '�';
      this.high = -1;
    }
    if (this.odd >= 0) {
      out += '�';
      this.odd = -1;
    }
    return out;
  }
}

class SingleByteDecoder implements JavaCharsetDecoder {
  constructor(private readonly table: Uint16Array) {}
  feed(b: Uint8Array, from: number, to: number): string {
    let out = '';
    for (let i = from; i < to; i += 4096) {
      const end = Math.min(to, i + 4096);
      const chars = new Array<number>(end - i);
      for (let k = i; k < end; k++) chars[k - i] = this.table[b[k]!]!;
      out += String.fromCharCode(...chars);
    }
    return out;
  }
  end(): string {
    return '';
  }
}

/** The decoders the importer uses, with Java's REPLACE behaviour (what cannot be decoded becomes U+FFFD). */
export class JavaCharset {
  private static readonly cache = new Map<string, JavaCharset | null>();

  private constructor(
    /** Java's canonical name. */
    readonly name: string,
    private readonly make: () => JavaCharsetDecoder,
  ) {}

  static readonly utf8 = new JavaCharset('UTF-8', () => new Utf8Decoder());
  static readonly utf16le = new JavaCharset('UTF-16LE', () => new Utf16Decoder(false));
  static readonly utf16be = new JavaCharset('UTF-16BE', () => new Utf16Decoder(true));
  static get iso88591(): JavaCharset {
    return JavaCharset.singleByte('ISO-8859-1')!;
  }
  static get windows1252(): JavaCharset {
    return JavaCharset.singleByte('windows-1252')!;
  }

  /** Java's canonical names for the single-byte charsets a recipe program plausibly wrote. */
  private static canonical(lower: string): string | null {
    if (lower === 'iso-8859-1') return 'ISO-8859-1';
    if (/^windows-125[0-8]$/.test(lower)) return lower;
    const m = /^iso-8859-([0-9]{1,2})$/.exec(lower);
    if (m !== null && ['2', '3', '4', '5', '6', '7', '8', '9', '11', '13', '15', '16'].includes(m[1]!)) return `ISO-8859-${m[1]}`;
    return null;
  }

  /** Charset.forName(name) for single-byte charsets only (what TextSource.declared accepts), else null. */
  static singleByte(name: string): JavaCharset | null {
    const lower = name.toLowerCase();
    if (JavaCharset.cache.has(lower)) return JavaCharset.cache.get(lower)!;
    const canonical = JavaCharset.canonical(lower);
    const high = canonical === null ? undefined : JAVA_SINGLE_BYTE_HIGH[canonical];
    let made: JavaCharset | null = null;
    if (canonical !== null && high !== undefined) {
      const t = new Uint16Array(256);
      for (let b = 0; b < 256; b++) t[b] = b < 0x80 ? b : high[b - 0x80]!;
      made = new JavaCharset(canonical, () => new SingleByteDecoder(t));
    }
    JavaCharset.cache.set(lower, made);
    return made;
  }

  /** A fresh streaming decoder. */
  decoder(): JavaCharsetDecoder {
    return this.make();
  }

  /** Java String(bytes, offset, length, charset). */
  decode(bytes: Uint8Array, offset = 0, length: number | null = null): string {
    const d = this.decoder();
    return d.feed(bytes, offset, offset + (length ?? bytes.length - offset)) + d.end();
  }

  toString(): string {
    return this.name;
  }
}

/** java.io.Reader: UTF-16 code units, -1 at the end. */
export abstract class Reader {
  /** Up to len chars into cbuf at off; the number read, or -1 at the end. */
  abstract read(cbuf: Uint16Array, off: number, len: number): number;
  private readonly one = new Uint16Array(1);
  /** One char, or -1 at the end. */
  readChar(): number {
    for (;;) {
      const n = this.read(this.one, 0, 1);
      if (n < 0) return -1;
      if (n === 1) return this.one[0]!;
    }
  }
  close(): void {}
}

export class StringReader extends Reader {
  private pos = 0;
  constructor(private readonly s: string) {
    super();
  }
  read(cbuf: Uint16Array, off: number, len: number): number {
    if (len === 0) return 0;
    if (this.pos >= this.s.length) return -1;
    const n = Math.min(len, this.s.length - this.pos);
    for (let i = 0; i < n; i++) cbuf[off + i] = this.s.charCodeAt(this.pos + i);
    this.pos += n;
    return n;
  }
}

/** BufferedReader(InputStreamReader(input, charset.newDecoder().onMalformedInput(REPLACE)...)). */
export class DecodingReader extends Reader {
  private readonly decoder: JavaCharsetDecoder;
  private readonly bytes = new Uint8Array(8192);
  private chars = '';
  private pos = 0;
  private done = false;
  constructor(
    readonly input: InputStream,
    charset: JavaCharset,
  ) {
    super();
    this.decoder = charset.decoder();
  }
  read(cbuf: Uint16Array, off: number, len: number): number {
    if (len === 0) return 0;
    while (this.pos >= this.chars.length) {
      if (this.done) return -1;
      const n = this.input.read(this.bytes, 0, this.bytes.length);
      if (n < 0) {
        this.chars = this.decoder.end();
        this.done = true;
      } else this.chars = this.decoder.feed(this.bytes, 0, n);
      this.pos = 0;
    }
    const n = Math.min(len, this.chars.length - this.pos);
    for (let i = 0; i < n; i++) cbuf[off + i] = this.chars.charCodeAt(this.pos + i);
    this.pos += n;
    return n;
  }
  override close(): void {
    this.input.close();
  }
}
