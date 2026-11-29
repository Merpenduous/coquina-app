// java.util.zip.Inflater(nowrap = true) for what ZipInputStream needs: raw DEFLATE (RFC 1951) over bytes in memory,
// reporting every piece of output as it is produced (so a caller's size limit stops a zip bomb mid-stream) and the
// exact number of input bytes the stream used (Inflater.getBytesRead), which the zip reader checks against the entry
// header or uses to find the data descriptor. Plus CRC-32 (java.util.zip.CRC32).

export class InflateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InflateError';
  }
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A canonical Huffman code: counts per length and symbols in code order. */
interface Huffman {
  readonly counts: Int32Array;
  readonly symbols: Int32Array;
}

function huffman(lengths: ArrayLike<number>, n: number): Huffman {
  const counts = new Int32Array(16);
  for (let i = 0; i < n; i++) counts[lengths[i]!]!++;
  counts[0] = 0;
  // Over-subscribed codes are refused (zlib: "invalid code lengths set"); incomplete ones are allowed.
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left <<= 1;
    left -= counts[len]!;
    if (left < 0) throw new InflateError('invalid code lengths set');
  }
  const offs = new Int32Array(16);
  for (let len = 1; len < 15; len++) offs[len + 1] = offs[len]! + counts[len]!;
  const symbols = new Int32Array(n);
  for (let i = 0; i < n; i++) if (lengths[i] !== 0) symbols[offs[lengths[i]!]!++] = i;
  return { counts, symbols };
}

let fixedLit: Huffman | null = null;
let fixedDist: Huffman | null = null;
function fixed(): [Huffman, Huffman] {
  if (fixedLit === null || fixedDist === null) {
    const l = new Uint8Array(288);
    for (let i = 0; i < 144; i++) l[i] = 8;
    for (let i = 144; i < 256; i++) l[i] = 9;
    for (let i = 256; i < 280; i++) l[i] = 7;
    for (let i = 280; i < 288; i++) l[i] = 8;
    fixedLit = huffman(l, 288);
    fixedDist = huffman(new Uint8Array(30).fill(5), 30);
  }
  return [fixedLit, fixedDist];
}

/** Growable output with a sliding back-reference view of everything written. */
class Output {
  buf = new Uint8Array(1 << 15);
  length = 0;
  constructor(private readonly onBytes: ((n: number, consumed: number) => void) | null, private readonly consumed: () => number) {}
  private ensure(n: number): void {
    if (this.length + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.length + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  byte(b: number): void {
    this.ensure(1);
    this.buf[this.length++] = b;
    this.onBytes?.(1, this.consumed());
  }
  copy(src: Uint8Array, from: number, n: number): void {
    this.ensure(n);
    this.buf.set(src.subarray(from, from + n), this.length);
    this.length += n;
    this.onBytes?.(n, this.consumed());
  }
  back(distance: number, count: number): void {
    if (distance > this.length) throw new InflateError('invalid distance too far back');
    this.ensure(count);
    let from = this.length - distance;
    for (let i = 0; i < count; i++) this.buf[this.length++] = this.buf[from++]!;
    this.onBytes?.(count, this.consumed());
  }
  bytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** Inflates the raw DEFLATE stream at input[start..end). onBytes(n, consumedSoFar) sees each piece and may throw.
 * Returns the data and how many input bytes the stream used (to the end of its last byte, as Inflater counts). */
export function inflateRaw(
  input: Uint8Array,
  start = 0,
  end = input.length,
  onBytes: ((n: number, consumed: number) => void) | null = null,
): { data: Uint8Array; consumed: number } {
  let pos = start;
  let bitBuf = 0;
  let bitCnt = 0;
  const consumed = (): number => pos - start;
  const out = new Output(onBytes, consumed);
  const bits = (need: number): number => {
    while (bitCnt < need) {
      if (pos >= end) throw new InflateError('Unexpected end of ZLIB input stream');
      bitBuf |= input[pos++]! << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << need) - 1);
    bitBuf >>>= need;
    bitCnt -= need;
    return v;
  };
  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len]!;
      if (code - count < first) return h.symbols[index + (code - first)]!;
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new InflateError('invalid code');
  };
  const codes = (lit: Huffman, dist: Huffman): void => {
    for (;;) {
      const sym = decode(lit);
      if (sym < 256) out.byte(sym);
      else if (sym === 256) return;
      else {
        const s = sym - 257;
        if (s >= 29) throw new InflateError('invalid literal/length code');
        const len = LENGTH_BASE[s]! + bits(LENGTH_EXTRA[s]!);
        const ds = decode(dist);
        if (ds >= 30) throw new InflateError('invalid distance code');
        out.back(DIST_BASE[ds]! + bits(DIST_EXTRA[ds]!), len);
      }
    }
  };
  let last = 0;
  do {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0; // to a byte boundary
      if (pos + 4 > end) throw new InflateError('Unexpected end of ZLIB input stream');
      const len = input[pos]! | (input[pos + 1]! << 8);
      const nlen = input[pos + 2]! | (input[pos + 3]! << 8);
      pos += 4;
      if (len !== (~nlen & 0xffff)) throw new InflateError('invalid stored block lengths');
      if (pos + len > end) throw new InflateError('Unexpected end of ZLIB input stream');
      out.copy(input, pos, len);
      pos += len;
    } else if (type === 1) {
      const [l, d] = fixed();
      codes(l, d);
    } else if (type === 2) {
      const nlen = bits(5) + 257;
      const ndist = bits(5) + 1;
      const ncode = bits(4) + 4;
      if (nlen > 286 || ndist > 30) throw new InflateError('too many length or distance symbols');
      const cl = new Uint8Array(19);
      for (let i = 0; i < ncode; i++) cl[CL_ORDER[i]!] = bits(3);
      const clh = huffman(cl, 19);
      const lengths = new Uint8Array(nlen + ndist);
      for (let i = 0; i < nlen + ndist; ) {
        const sym = decode(clh);
        if (sym < 16) lengths[i++] = sym;
        else {
          let rep = 0;
          let val = 0;
          if (sym === 16) {
            if (i === 0) throw new InflateError('invalid bit length repeat');
            val = lengths[i - 1]!;
            rep = 3 + bits(2);
          } else if (sym === 17) rep = 3 + bits(3);
          else rep = 11 + bits(7);
          if (i + rep > nlen + ndist) throw new InflateError('invalid bit length repeat');
          while (rep-- > 0) lengths[i++] = val;
        }
      }
      if (lengths[256] === 0) throw new InflateError('invalid code -- missing end-of-block');
      codes(huffman(lengths.subarray(0, nlen), nlen), huffman(lengths.subarray(nlen), ndist));
    } else {
      throw new InflateError('invalid block type');
    }
  } while (last === 0);
  // Unused bits of the last byte read belong to that byte: the stream ends with it.
  return { data: out.bytes(), consumed: pos - start - Math.floor(bitCnt / 8) };
}

let crcTable: Uint32Array | null = null;

/** java.util.zip.CRC32 of the bytes (as an unsigned 32-bit number); `start` continues an earlier crc. */
export function crc32(data: Uint8Array, from = 0, to = data.length, start = 0): number {
  if (crcTable === null) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = (start ^ 0xffffffff) >>> 0;
  for (let i = from; i < to; i++) c = crcTable[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
