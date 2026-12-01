// Port of coquina_flutter lib/importer/file/safe_zip.dart (Kotlin SafeZip.kt): a zip read entry by entry through its
// central directory, as JDK 21's java.util.zip.ZipFile does: the end record is found from the back (a record whose
// comment length does not reach the end of the file counts only when a central and a local header stand where it
// points), the whole central directory is read, an entry that is encrypted, uses another method than stored / deflated
// or overruns the directory is refused, and names are decoded as UTF-8 (or Latin-1 for entries without the UTF-8 flag)
// strictly. A lookup by name finds the LAST entry of that name. Data is read from the local header's offset; a deflated
// entry is inflated as it is read (with the one zero byte of slack ZipFile adds). No CRC is verified, as ZipFile.
// The zip's bytes come from the FilePort in one read.
import type { FilePort } from '../../data/filePort';
import { kotlinEqualsIgnoreCase, kotlinLowercase } from '../../kotlin/strings';
import { ZipContents } from '../recipekeeper/zipContents';
import type { ImportLimits } from './importModel';
import { Budget, BudgetStream, ImportRefused, ItemRejected } from './importSafety';
import { InflaterInputStream, InputStream, JavaIOException, ZipException, useStream } from './javaIo';
import { ImageSniff, readUpTo } from './photos';

export interface SafeZipApi {
  photo(name: string, max: number): Uint8Array | null;
  close(): void;
}

class StrictUtf8Error extends Error {}

/** Strict UTF-8 (throws on anything malformed) that keeps a leading byte order mark as U+FEFF. */
export function strictUtf8(b: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < b.length) {
    const c = b[i]!;
    if (c < 0x80) {
      out += String.fromCharCode(c);
      i++;
      continue;
    }
    let need: number;
    let cp: number;
    let lower = 0x80;
    let upper = 0xbf;
    if (c >= 0xc2 && c <= 0xdf) {
      need = 1;
      cp = c & 0x1f;
    } else if (c >= 0xe0 && c <= 0xef) {
      need = 2;
      cp = c & 0x0f;
      if (c === 0xe0) lower = 0xa0;
      if (c === 0xed) upper = 0x9f;
    } else if (c >= 0xf0 && c <= 0xf4) {
      need = 3;
      cp = c & 0x07;
      if (c === 0xf0) lower = 0x90;
      if (c === 0xf4) upper = 0x8f;
    } else throw new StrictUtf8Error();
    i++;
    for (let k = 0; k < need; k++) {
      const d = b[i];
      if (d === undefined || d < lower || d > upper) throw new StrictUtf8Error();
      lower = 0x80;
      upper = 0xbf;
      cp = (cp << 6) | (d & 0x3f);
      i++;
    }
    out += String.fromCodePoint(cp);
  }
  return out;
}

const latin1 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, Math.min(b.length, i + 4096)));
  return s;
};

const u16 = (b: Uint8Array, i: number): number => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number): number => (u16(b, i) | (u16(b, i + 2) << 16)) >>> 0;
const u64 = (b: Uint8Array, i: number): number => u32(b, i) + u32(b, i + 4) * 2 ** 32;

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly csize: number;
  readonly size: number;
  /** Absolute offset of the local header. */
  readonly locOffset: number;
}

const ENDHDR = 22;
const CENHDR = 46;
const LOCHDR = 30;
const ENDSIG = 0x06054b50;
const CENSIG = 0x02014b50;
const LOCSIG = 0x04034b50;
const ZIP64_LOCSIG = 0x07064b50;
const ZIP64_ENDSIG = 0x06064b50;
const MAX_CEN = 0x7fffffff - 2;

const zerror = (msg: string): never => {
  throw new ZipException(msg);
};

/** Where a zip's bytes come from: all of them in memory, or a file read piece by piece (a big export with photos is
 * never loaded whole). readAt reads len bytes at pos into out at off (fewer at the end of the file): the number read. */
export interface ZipSource {
  readonly length: number;
  readAt(out: Uint8Array, off: number, len: number, pos: number): number;
  close?(): void;
}

export function bytesSource(b: Uint8Array): ZipSource {
  return {
    length: b.length,
    readAt(out, off, len, pos) {
      if (pos < 0 || pos >= b.length) return 0;
      const n = Math.min(len, b.length - pos);
      out.set(b.subarray(pos, pos + n), off);
      return n;
    },
  };
}

/** java.util.zip.ZipFile (JDK 21) over the zip's bytes. */
class ZipFile {
  closed = false;
  private constructor(
    readonly src: ZipSource,
    readonly entries: ZipEntry[],
    private readonly byName: Map<string, ZipEntry>,
  ) {}

  get size(): number {
    return this.entries.length;
  }

  /** Reads len bytes at pos into out at off (fewer at the end of the file): the number read. */
  readFullyAt(out: Uint8Array, off: number, len: number, pos: number): number {
    if (pos < 0 || pos >= this.src.length) return 0;
    return this.src.readAt(out, off, Math.min(len, this.src.length - pos), pos);
  }

  static open(b: ZipSource, utf8Names: boolean): ZipFile {
    const entries = ZipFile.readCen(b, utf8Names);
    const byName = new Map<string, ZipEntry>();
    for (const e of entries) byName.set(e.name, e); // the last of equal names wins
    return new ZipFile(b, entries, byName);
  }

  private static readCen(b: ZipSource, utf8Names: boolean): ZipEntry[] {
    const ziplen = b.length;
    if (ziplen <= 0) zerror('zip file is empty');
    const at = (out: Uint8Array, off: number, len: number, pos: number): number => {
      if (pos < 0 || pos >= ziplen) return 0;
      return b.readAt(out, off, Math.min(len, ziplen - pos), pos);
    };
    // findEND
    const buf = new Uint8Array(128);
    const minHdr = Math.max(0, ziplen - (0xffff + ENDHDR));
    const minPos = minHdr - (buf.length - ENDHDR);
    let endpos = -1;
    let cenlen = 0;
    let cenoff = 0;
    outer: for (let pos = ziplen - buf.length; pos >= minPos; pos -= buf.length - ENDHDR) {
      let off = 0;
      if (pos < 0) {
        off = -pos;
        buf.fill(0, 0, off);
      }
      const len = buf.length - off;
      if (at(buf, off, len, pos + off) !== len) zerror('zip END header not found');
      for (let i = buf.length - ENDHDR; i >= 0; i--) {
        if (u32(buf, i) !== ENDSIG) continue;
        const ecenlen = u32(buf, i + 12);
        const ecenoff = u32(buf, i + 16);
        const eendpos = pos + i;
        const comlen = u16(buf, i + 20);
        if (eendpos + ENDHDR + comlen !== ziplen) {
          const s = new Uint8Array(4);
          const cenpos = eendpos - ecenlen;
          const locpos = cenpos - ecenoff;
          if (cenpos < 0 || locpos < 0 || at(s, 0, 4, cenpos) !== 4 || u32(s, 0) !== CENSIG || at(s, 0, 4, locpos) !== 4 || u32(s, 0) !== LOCSIG) continue;
        }
        // ZipFile reads the comment the record announces, and fails when the file ends first.
        if (comlen > 0 && eendpos + ENDHDR + comlen > ziplen) zerror('zip comment read failed');
        endpos = eendpos;
        cenlen = ecenlen;
        cenoff = ecenoff;
        // A Zip64 end record, when its locator stands right before.
        if (endpos >= 20) {
          const loc64 = new Uint8Array(20);
          if (at(loc64, 0, 20, endpos - 20) === 20 && u32(loc64, 0) === ZIP64_LOCSIG) {
            const end64pos = u64(loc64, 8);
            const end64 = new Uint8Array(56);
            if (end64pos >= 0 && end64pos < ziplen && at(end64, 0, 56, end64pos) === 56 && u32(end64, 0) === ZIP64_ENDSIG) {
              const cenlen64 = u64(end64, 40);
              const cenoff64 = u64(end64, 48);
              if (!((cenlen64 !== cenlen && cenlen !== 0xffffffff) || (cenoff64 !== cenoff && cenoff !== 0xffffffff))) {
                cenlen = cenlen64;
                cenoff = cenoff64;
                endpos = end64pos;
              }
            }
          }
        }
        break outer;
      }
    }
    if (endpos < 0) zerror('zip END header not found');
    if (endpos === 0) return [];
    if (cenlen > endpos) zerror('invalid END header (bad central directory size)');
    const cenpos = endpos - cenlen;
    const locpos = cenpos - cenoff;
    if (locpos < 0) zerror('invalid END header (bad central directory offset)');
    if (cenlen > MAX_CEN) zerror('invalid END header (central directory size too large)');
    const cen = new Uint8Array(cenlen + ENDHDR);
    if (at(cen, 0, cen.length, cenpos) !== cenlen + ENDHDR) zerror('read CEN tables failed');
    const out: ZipEntry[] = [];
    let pos = 0;
    const limit = cen.length - ENDHDR;
    while (pos + CENHDR <= limit) {
      if (u32(cen, pos) !== CENSIG) zerror('invalid CEN header (bad signature)');
      const flag = u16(cen, pos + 8);
      const method = u16(cen, pos + 10);
      if ((flag & 1) !== 0) zerror('invalid CEN header (encrypted entry)');
      if (method !== 0 && method !== 8) zerror(`invalid CEN header (bad compression method: ${method})`);
      const nlen = u16(cen, pos + 28);
      const elen = u16(cen, pos + 30);
      const clen = u16(cen, pos + 32);
      const headerSize = CENHDR + nlen + clen + elen;
      if (headerSize > 0xffff || pos > cen.length - headerSize) zerror('invalid CEN header (bad header size)');
      let csize = u32(cen, pos + 20);
      let size = u32(cen, pos + 24);
      let off = u32(cen, pos + 42);
      const nameStart = pos + CENHDR;
      const nameBytes = cen.subarray(nameStart, nameStart + nlen);
      let name: string;
      const utf8 = utf8Names || (flag & 0x800) !== 0;
      try {
        name = utf8 ? strictUtf8(nameBytes) : latin1(nameBytes);
        if (clen > 0 && utf8) strictUtf8(cen.subarray(nameStart + nlen + elen, nameStart + nlen + elen + clen));
      } catch (e) {
        if (e instanceof StrictUtf8Error) zerror('invalid CEN header (bad entry name or comment)');
        throw e;
      }
      // Zip64 sizes and offset in the extra field.
      if (elen > 0 && (csize === 0xffffffff || size === 0xffffffff || off === 0xffffffff)) {
        let e = nameStart + nlen;
        const end = e + elen;
        while (e + 4 <= end) {
          const id = u16(cen, e);
          const sz = u16(cen, e + 2);
          if (id === 0x0001) {
            let p = e + 4;
            if (size === 0xffffffff && p + 8 <= e + 4 + sz) {
              size = u64(cen, p);
              p += 8;
            }
            if (csize === 0xffffffff && p + 8 <= e + 4 + sz) {
              csize = u64(cen, p);
              p += 8;
            }
            if (off === 0xffffffff && p + 8 <= e + 4 + sz) off = u64(cen, p);
            break;
          }
          e += 4 + sz;
        }
      }
      out.push({ name: name!, method, csize, size, locOffset: locpos + off });
      pos += headerSize;
    }
    if (pos + ENDHDR !== cen.length) zerror('invalid CEN header (bad header size)');
    return out;
  }

  /** ZipFile.getInputStream: looked up by name, so of equal names the last one's data is read. */
  getInputStream(entry: ZipEntry): InputStream {
    if (this.closed) throw new JavaIOException('zip file closed');
    const e = this.byName.get(entry.name) ?? entry;
    const data = new EntryData(this, e);
    switch (e.method) {
      case 0:
        return data;
      case 8: {
        let size = e.size + 2;
        if (size > 65536) size = 8192;
        if (size <= 0) size = 4096;
        return new InflaterInputStream(new Slack(data), size, e.size);
      }
      default:
        throw new ZipException('invalid compression method');
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.src.close?.();
    } catch {
      // nothing more
    }
  }
}

/** ZipFile's ZipFileInputStream: the entry's compressed bytes, from the data offset its local header gives. */
class EntryData extends InputStream {
  private rem: number;
  private pos = -1;
  constructor(
    private readonly zip: ZipFile,
    private readonly e: ZipEntry,
  ) {
    super();
    this.rem = e.csize;
  }
  private init(): void {
    const loc = new Uint8Array(LOCHDR);
    if (this.zip.readFullyAt(loc, 0, loc.length, this.e.locOffset) !== loc.length) throw new ZipException('ZipFile error reading zip file');
    if (u32(loc, 0) !== LOCSIG) throw new ZipException('ZipFile invalid LOC header (bad signature)');
    this.pos = this.e.locOffset + LOCHDR + u16(loc, 26) + u16(loc, 28);
  }
  read(b: Uint8Array, off: number, len: number): number {
    if (this.zip.closed) throw new JavaIOException('zip file closed');
    if (this.pos < 0) this.init();
    if (this.rem === 0) return -1;
    if (len <= 0) return 0;
    const want = Math.min(len, this.rem);
    const n = this.zip.readFullyAt(b, off, want, this.pos);
    if (n <= 0) return -1;
    this.pos += n;
    this.rem -= n;
    return n;
  }
  override available(): number {
    return this.rem;
  }
}

/** ZipFileInflaterInputStream.fill(): when the compressed bytes run out, one zero byte is given to the inflater, and
 * only then is the input at its end. */
class Slack extends InputStream {
  private given = false;
  constructor(private readonly inner: InputStream) {
    super();
  }
  read(b: Uint8Array, off: number, len: number): number {
    const n = this.inner.read(b, off, len);
    if (n >= 0 || this.given || len === 0) return n;
    this.given = true;
    b[off] = 0;
    return 1;
  }
  override available(): number {
    return this.inner.available();
  }
  override close(): void {
    this.inner.close();
  }
}

/** Entry names are only lookup keys: no path is ever built from one. */
export class SafeZip implements SafeZipApi {
  readonly names: readonly string[];
  /** First of two names that differ only in case wins, as the first of two equal names does. */
  private readonly lower = new Map<string, string>();

  private constructor(
    private readonly zip: ZipFile,
    private readonly entries: Map<string, ZipEntry>,
    private readonly budget: Budget,
    private readonly limits: ImportLimits,
  ) {
    this.names = [...entries.keys()];
    for (const n of this.names) if (!this.lower.has(kotlinLowercase(n))) this.lower.set(kotlinLowercase(n), n);
  }

  resolve(path: string): string | null {
    const key = ZipContents.normalise(path);
    if (key === null) return null;
    return this.entries.has(key) ? key : (this.lower.get(kotlinLowercase(key)) ?? null);
  }

  open(name: string, max: number | null = null): InputStream {
    const e = this.entries.get(name);
    if (e === undefined) throw new ItemRejected('It is missing from the zip.');
    const packed = e.csize;
    return new BudgetStream(this.zip.getInputStream(e), this.budget, this.limits, max ?? this.limits.maxEntryBytes, packed > 0 ? () => packed : null);
  }

  /** First bytes, for telling what an entry is; null when it can't be read. */
  head(name: string, n = 32): Uint8Array | null {
    try {
      const e = this.entries.get(name);
      if (e === undefined) return null;
      return useStream(this.zip.getInputStream(e), (it) => readUpTo(it, n));
    } catch {
      return null;
    }
  }

  /** Not charged to the budget (a preview reads the same picture again and again); capped per picture. */
  photo(name: string, max: number): Uint8Array | null {
    const key = this.resolve(name);
    if (key === null) return null;
    const e = this.entries.get(key);
    if (e === undefined) return null;
    const b = useStream(this.zip.getInputStream(e), (it) => readUpTo(it, max + 1));
    return b.length <= max ? b : null;
  }

  isPhoto(name: string): boolean {
    const h = this.head(name, 64);
    return h !== null && ImageSniff.isImage(h);
  }

  close(): void {
    this.zip.close();
  }

  static readUpTo = readUpTo;

  /** Kotlin SafeZip.open(file, budget, limits). */
  static openFile(files: FilePort, path: string, budget: Budget, limits: ImportLimits): SafeZip {
    const bytes = files.read(path);
    if (bytes === null) throw new ImportRefused('DAMAGED');
    return SafeZip.openBytes(bytes, budget, limits);
  }

  static openBytes(bytes: Uint8Array, budget: Budget, limits: ImportLimits): SafeZip {
    return SafeZip.openSource(bytesSource(bytes), budget, limits);
  }

  /** The zip read piece by piece from src; src is closed with the SafeZip (or at once when it can't be opened). */
  static openSource(src: ZipSource, budget: Budget, limits: ImportLimits): SafeZip {
    let zip: ZipFile;
    try {
      SafeZip.preflight(src, limits);
      try {
        zip = ZipFile.open(src, true);
      } catch {
        // Names that are not UTF-8.
        try {
          zip = ZipFile.open(src, false);
        } catch {
          throw new ImportRefused('DAMAGED');
        }
      }
    } catch (e) {
      try {
        src.close?.();
      } catch {
        // nothing more
      }
      throw e;
    }
    try {
      if (zip.size > limits.maxEntries) throw new ImportRefused('LIMIT', 'number of files');
      const map = new Map<string, ZipEntry>();
      for (const e of zip.entries) {
        budget.entry();
        if (SafeZip.isOnlyDots(e.name)) continue; // "./" is a folder that names nothing
        const name = ZipContents.safeName(e.name);
        if (name === null) throw new ImportRefused('UNSAFE');
        if (e.name.endsWith('/') || name.endsWith('/') || SafeZip.isJunk(name)) continue;
        if (!map.has(name)) map.set(name, e);
      }
      if (map.size === 0) throw new ImportRefused('NO_RECIPES');
      return new SafeZip(zip, map, budget, limits);
    } catch (e) {
      zip.close();
      throw e;
    }
  }

  private static isOnlyDots(raw: string): boolean {
    return raw.startsWith('.') && raw.replaceAll('\\', '/').split('/').every((it) => it === '' || it === '.');
  }

  static isJunk(name: string): boolean {
    const base = name.substring(name.lastIndexOf('/') + 1);
    return `/${name}`.includes('/__MACOSX/') || base.startsWith('._') || base === '.DS_Store' || kotlinEqualsIgnoreCase(base, 'Thumbs.db') || kotlinEqualsIgnoreCase(base, 'desktop.ini');
  }

  /** Looks at the end-of-directory record before anything loads the whole directory. */
  private static preflight(src: ZipSource, limits: ImportLimits): void {
    const length = src.length;
    const n = Math.min(length, 65557);
    const tail = new Uint8Array(n);
    if (src.readAt(tail, 0, n, length - n) !== n) throw new ImportRefused('DAMAGED');
    const b = new Uint8Array(Math.min(length, 8));
    src.readAt(b, 0, b.length, 0);
    let found = false;
    for (let i = n - 22; i >= 0; i--) {
      if (u32(tail, i) !== 0x06054b50) continue;
      found = true;
      // Every candidate must be small, so a fake record in the comment cannot hide a big one.
      if (u16(tail, i + 10) > limits.maxEntries || u32(tail, i + 12) > limits.maxCentralDirectoryBytes) throw new ImportRefused('LIMIT', 'number of files');
    }
    if (!found) throw new ImportRefused('DAMAGED');
    if (b.length >= 8 && (b[6]! & 1) === 1) throw new ImportRefused('ENCRYPTED');
  }
}
