// Port of coquina_flutter lib/importer/recipekeeper/zip_contents.dart (Kotlin ZipContents.kt): the files of a zip, held
// in memory, with the limits checked while it was read.
//
// Kotlin reads with java.util.zip.ZipInputStream, which walks the LOCAL headers front to back (never the central
// directory), refuses encrypted entries and methods other than stored/deflated, verifies each entry's CRC and size,
// and stops at the first thing that is not a local header. LocalHeaderReader does the same, inflating with
// kotlin/inflate.ts, which reports the exact compressed bytes used (as Inflater does), so Dart's accepted difference
// (a stream ending up to two bytes short) does not arise here.
import { crc32, inflateRaw } from '../../kotlin/inflate';
import { kotlinLowercase, kotlinTrim } from '../../kotlin/strings';

export type ZipRejectedReason = 'NOT_A_ZIP' | 'TOO_LARGE' | 'TOO_MANY_ENTRIES' | 'UNSAFE_PATH';

/** Kotlin `ZipRejected`: the zip as a whole was refused. One bad recipe never causes this. */
export class ZipRejected extends Error {
  constructor(
    readonly reason: ZipRejectedReason,
    detail: string,
  ) {
    super(`${reason}: ${detail}`);
    this.name = 'ZipRejected';
  }
}

/** java.util.zip.ZipException. */
export class ZipFormatException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipException';
  }
}

const DRIVE = /^[A-Za-z]:(?! )/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

export class ZipContents {
  /** A Recipe Keeper export is a few MB of photos; 50 MB uncompressed is generous and stops zip bombs. */
  static readonly defaultMaxTotalBytes = 50 * 1024 * 1024;
  /** One html file plus a handful of photos per recipe; 5,000 entries is far beyond any real box. */
  static readonly defaultMaxEntries = 5000;

  /** Kotlin `associateBy { it.lowercase() }`: the LAST name with a given lower case wins. */
  private readonly lowerIndex = new Map<string, string>();

  private constructor(private readonly entries: Map<string, Uint8Array>) {
    for (const n of entries.keys()) this.lowerIndex.set(kotlinLowercase(n), n);
  }

  get names(): Set<string> {
    return new Set(this.entries.keys());
  }

  get totalBytes(): number {
    let n = 0;
    for (const b of this.entries.values()) n += b.length;
    return n;
  }

  /** Bytes of path (inside the zip), or null. Exact first, then case-insensitive. */
  bytes(path: string): Uint8Array | null {
    const key = ZipContents.normalise(path);
    if (key === null) return null;
    const exact = this.entries.get(key);
    if (exact !== undefined) return exact;
    const real = this.lowerIndex.get(kotlinLowercase(key));
    return real === undefined ? null : (this.entries.get(real) ?? null);
  }

  contains(path: string): boolean {
    return this.bytes(path) !== null;
  }

  /** The stored name for path (its real case), or null. */
  resolve(path: string): string | null {
    const key = ZipContents.normalise(path);
    if (key === null) return null;
    if (this.entries.has(key)) return key;
    return this.lowerIndex.get(kotlinLowercase(key)) ?? null;
  }

  /** Reads every file entry. Throws ZipRejected when the zip breaks a limit or names a file outside itself. */
  static read(input: Uint8Array, o: { maxTotalBytes?: number; maxEntries?: number } = {}): ZipContents {
    const maxTotal = o.maxTotalBytes ?? ZipContents.defaultMaxTotalBytes;
    const maxEntries = o.maxEntries ?? ZipContents.defaultMaxEntries;
    const out = new Map<string, Uint8Array>();
    let total = 0;
    let count = 0;
    try {
      const zip = new LocalHeaderReader(input);
      for (;;) {
        const entry = zip.nextEntry();
        if (entry === null) break;
        count++;
        if (count > maxEntries) throw new ZipRejected('TOO_MANY_ENTRIES', `more than ${maxEntries} entries`);
        const name = ZipContents.safeName(entry.name);
        if (name === null) throw new ZipRejected('UNSAFE_PATH', entry.name);
        if (entry.name.endsWith('/') || name.endsWith('/')) {
          zip.readData(entry, null); // ZipInputStream still reads (and checks) it when moving on
          continue;
        }
        // Count real inflated bytes: the sizes in the entry header are whatever the zip claims.
        const data = zip.readData(entry, (n) => {
          total += n;
          if (total > maxTotal) throw new ZipRejected('TOO_LARGE', `over ${maxTotal} bytes uncompressed`);
        });
        if (!out.has(name)) out.set(name, data);
      }
    } catch (e) {
      if (e instanceof ZipRejected) throw e;
      throw new ZipRejected('NOT_A_ZIP', e instanceof Error ? e.message : String(e));
    }
    if (out.size === 0) throw new ZipRejected('NOT_A_ZIP', 'no files in the zip');
    return new ZipContents(out);
  }

  /** For tests and callers that already hold the files. Names are checked the same way. */
  static of(files: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>): ZipContents {
    const m = new Map<string, Uint8Array>();
    const list = files instanceof Map ? [...files] : Object.entries(files);
    for (const [k, v] of list) {
      const name = ZipContents.safeName(k);
      if (name === null) throw new ZipRejected('UNSAFE_PATH', k);
      m.set(name, v);
    }
    return new ZipContents(m);
  }

  /** Normalised entry name, or null when it could escape the extraction folder: absolute paths, drive letters, "..",
   * NUL, or an empty name. Backslashes count as separators. */
  static safeName(raw: string): string | null {
    if (raw === '' || raw.includes('\u0000')) return null;
    const s = raw.replaceAll('\\', '/');
    if (s.startsWith('/')) return null;
    // "C:\x" and "C:x" name a drive; "B: my soup" is a title.
    if (DRIVE.test(s)) return null;
    const parts = s.split('/');
    if (parts.some((it) => it === '..')) return null;
    const cleaned = parts.filter((it) => it !== '' && it !== '.').join('/');
    if (cleaned === '') return null;
    return s.endsWith('/') ? `${cleaned}/` : cleaned;
  }

  /** Lookup form of a path the html references ("images/x.jpg", "./images/x.jpg"); null when unsafe. */
  static normalise(path: string): string | null {
    const n = ZipContents.safeName(kotlinTrim(path));
    return n === null ? null : n.replace(/\/+$/, '');
  }
}

interface LocalEntry {
  readonly name: string;
  readonly flag: number;
  readonly method: number;
  crc: number;
  csize: number;
  size: number;
  readonly dataStart: number;
}

/** ZipInputStream's walk over the local headers of a zip held in memory, for callers that check each entry themselves
 * (the file importer's Tandoor reader, a zip inside a zip). Throws ZipFormatException where ZipInputStream throws. */
export class ZipLocalReader {
  private readonly r: LocalHeaderReader;
  constructor(bytes: Uint8Array) {
    this.r = new LocalHeaderReader(bytes);
  }
  nextEntry(): { readonly name: string; readonly isDirectory: boolean; readonly raw: unknown } | null {
    const e = this.r.nextEntry();
    return e === null ? null : { name: e.name, isDirectory: e.name.endsWith('/'), raw: e };
  }
  /** onBytes(n, consumed) sees each inflated piece's length with the zip bytes taken so far, and may throw. */
  readData(e: { readonly raw: unknown }, onBytes: (n: number, consumed: number) => void): Uint8Array {
    return this.r.readData(e.raw as LocalEntry, null, onBytes);
  }
}

const LOC_SIG = 0x04034b50;
const EXT_SIG = 0x08074b50;
const ZIP64_MAGIC = 0xffffffff;

class LocalHeaderReader {
  private pos = 0;
  constructor(private readonly b: Uint8Array) {}

  private u16(at: number): number {
    return this.b[at]! | (this.b[at + 1]! << 8);
  }
  private u32(at: number): number {
    return (this.b[at]! | (this.b[at + 1]! << 8) | (this.b[at + 2]! << 16) | (this.b[at + 3]! << 24)) >>> 0;
  }
  private u64(at: number): number {
    return this.u32(at) + this.u32(at + 4) * 2 ** 32;
  }
  private need(at: number, n: number): void {
    if (at + n > this.b.length) throw new ZipFormatException('Unexpected end of ZLIB input stream');
  }

  /** ZipInputStream.getNextEntry: null at the end (fewer than 30 bytes left, or no local header signature). */
  nextEntry(): LocalEntry | null {
    const p = this.pos;
    if (p + 30 > this.b.length) return null;
    if (this.u32(p) !== LOC_SIG) return null;
    const flag = this.u16(p + 6);
    const nameLen = this.u16(p + 26);
    const extraLen = this.u16(p + 28);
    this.need(p + 30, nameLen);
    const nameBytes = this.b.subarray(p + 30, p + 30 + nameLen);
    if ((flag & 1) === 1) throw new ZipFormatException('encrypted ZIP entry not supported');
    let name: string;
    try {
      name = UTF8.decode(nameBytes); // ZipInputStream's default charset, strict
    } catch {
      throw new ZipFormatException('MALFORMED');
    }
    const method = this.u16(p + 8);
    let crc = 0;
    let csize = -1;
    let size = -1;
    if ((flag & 8) === 8) {
      if (method !== 8) throw new ZipFormatException('only DEFLATED entries can have EXT descriptor');
    } else {
      crc = this.u32(p + 14);
      csize = this.u32(p + 18);
      size = this.u32(p + 22);
    }
    const extraStart = p + 30 + nameLen;
    this.need(extraStart, extraLen);
    if (csize === ZIP64_MAGIC || size === ZIP64_MAGIC) {
      // Zip64 extended information (id 0x0001): size then csize, each only when its header field is the magic value.
      let off = extraStart;
      while (off + 4 <= extraStart + extraLen) {
        const id = this.u16(off);
        const len = this.u16(off + 2);
        if (id === 0x0001) {
          let q = off + 4;
          if (size === ZIP64_MAGIC && q + 8 <= off + 4 + len) {
            size = this.u64(q);
            q += 8;
          }
          if (csize === ZIP64_MAGIC && q + 8 <= off + 4 + len) csize = this.u64(q);
          break;
        }
        off += 4 + len;
      }
    }
    const e: LocalEntry = { name, flag, method, crc, csize, size, dataStart: extraStart + extraLen };
    this.pos = e.dataStart;
    return e;
  }

  /** Reads (and checks) the entry's data; leaves the reader at the next local header. */
  readData(e: LocalEntry, onBytes: ((n: number) => void) | null, onBytesAt: ((n: number, consumed: number) => void) | null = null): Uint8Array {
    switch (e.method) {
      case 0: {
        this.need(e.dataStart, e.size);
        const data = this.b.slice(e.dataStart, e.dataStart + e.size);
        onBytes?.(data.length);
        onBytesAt?.(data.length, e.dataStart + e.size);
        if (crc32(data) !== e.crc) throw new ZipFormatException('invalid entry CRC');
        this.pos = e.dataStart + e.size;
        return data;
      }
      case 8: {
        const hasDescriptor = (e.flag & 8) === 8;
        const end = hasDescriptor || e.csize < 0 ? this.b.length : e.dataStart + e.csize;
        if (end > this.b.length) throw new ZipFormatException('Unexpected end of ZLIB input stream');
        const { data, consumed } = inflateRaw(this.b, e.dataStart, end, (n, used) => {
          onBytes?.(n);
          onBytesAt?.(n, e.dataStart + used);
        });
        if (hasDescriptor) this.readDescriptor(e, consumed);
        else {
          if (consumed !== e.csize) throw new ZipFormatException('invalid entry compressed size');
          this.pos = e.dataStart + e.csize;
        }
        if (e.size !== data.length) throw new ZipFormatException(`invalid entry size (expected ${e.size} but got ${data.length} bytes)`);
        if (crc32(data) !== e.crc) throw new ZipFormatException('invalid entry CRC');
        return data;
      }
      default:
        throw new ZipFormatException('invalid compression method');
    }
  }

  /** The data descriptor right after a deflated stream whose length the header did not give (signed or not). */
  private readDescriptor(e: LocalEntry, consumed: number): void {
    const at = e.dataStart + consumed;
    if (at + 16 <= this.b.length && this.u32(at) === EXT_SIG && this.u32(at + 8) === consumed) {
      e.crc = this.u32(at + 4);
      e.csize = this.u32(at + 8);
      e.size = this.u32(at + 12);
      this.pos = at + 16;
      return;
    }
    if (at + 12 <= this.b.length && this.u32(at + 4) === consumed && this.u32(at) !== EXT_SIG) {
      e.crc = this.u32(at);
      e.csize = this.u32(at + 4);
      e.size = this.u32(at + 8);
      this.pos = at + 12;
      return;
    }
    throw new ZipFormatException('invalid entry compressed size');
  }
}
