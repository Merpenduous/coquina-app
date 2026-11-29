// Port of coquina_flutter lib/importer/file/photos.dart (Kotlin Photos.kt): telling a picture from its bytes, and the
// private work folder of one import (files on a FilePort; names are made here, nothing from the import file becomes a
// path).
import type { FilePort } from '../../data/filePort';
import { kotlinToIntOrNull } from '../../kotlin/numbers';
import { kotlinTrim } from '../../kotlin/strings';
import { ImportedPhoto, type ImportLimits } from './importModel';
import { ImportControl } from './importSafety';
import { Base64DecodingStream, BufferedInputStream, ByteArrayInputStream, FileInputStream, InputStream, useStream } from './javaIo';

type Kind = 'jpeg' | 'png' | 'gif' | 'webp' | 'heic';

/** b[i], throwing past the end as Kotlin's array does (a typed array would answer undefined). */
const u = (b: Uint8Array, i: number): number => {
  if (i < 0 || i >= b.length) throw new RangeError(`index ${i}`);
  return b[i]!;
};
const ascii = (b: Uint8Array, i: number, n: number): string => (i + n <= b.length ? String.fromCharCode(...b.subarray(i, i + n)) : '');
const be16 = (b: Uint8Array, i: number): number => (u(b, i) << 8) | u(b, i + 1);
/** Kotlin Int: may be negative. */
const be32 = (b: Uint8Array, i: number): number => ((be16(b, i) << 16) | be16(b, i + 2)) | 0;
const le16 = (b: Uint8Array, i: number): number => u(b, i) | (u(b, i + 1) << 8);
const le24 = (b: Uint8Array, i: number): number => le16(b, i) | (u(b, i + 2) << 16);

function kindOf(b: Uint8Array): Kind | null {
  if (b.length < 12) return null;
  if (u(b, 0) === 0xff && u(b, 1) === 0xd8 && u(b, 2) === 0xff) return 'jpeg';
  if (u(b, 0) === 0x89 && ascii(b, 1, 3) === 'PNG') return 'png';
  if (ascii(b, 0, 4) === 'GIF8') return 'gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  if (ascii(b, 4, 4) === 'ftyp' && ['heic', 'heix', 'mif1', 'hevc', 'msf1'].includes(ascii(b, 8, 4))) return 'heic';
  return null;
}

/** The biggest size box ("ispe") in the header; 0 when there is none. */
function heicPixels(b: Uint8Array): number {
  let max = 0;
  const end = Math.min(b.length, 256 * 1024) - 16;
  for (let i = 4; i < end; i++) {
    if (b[i] !== 0x69 || ascii(b, i, 4) !== 'ispe') continue;
    const w = be32(b, i + 8) >>> 0;
    const h = be32(b, i + 12) >>> 0;
    max = Math.max(max, w > 1000000 || h > 1000000 ? Number.MAX_SAFE_INTEGER : w * h);
  }
  return max;
}

function jpegSize(b: Uint8Array): [number, number] | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (u(b, i) !== 0xff || u(b, i + 1) === 0xff) {
      i++;
      continue;
    }
    const m = u(b, i + 1);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [be16(b, i + 7), be16(b, i + 5)];
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      i += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) return null;
    i += 2 + Math.max(be16(b, i + 2), 2);
  }
  return null;
}

function dimensions(k: Kind, b: Uint8Array): [number, number] | null {
  switch (k) {
    case 'png':
      return [be32(b, 16), be32(b, 20)];
    case 'gif':
      return [le16(b, 6), le16(b, 8)];
    case 'webp':
      switch (ascii(b, 12, 4)) {
        case 'VP8X':
          return [le24(b, 24) + 1, le24(b, 27) + 1];
        case 'VP8 ':
          return [le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff];
        case 'VP8L': {
          const v = (le16(b, 21) | (le16(b, 23) << 16)) | 0;
          return [(v & 0x3fff) + 1, (((v >>> 0) >>> 14) & 0x3fff) + 1];
        }
        default:
          return null;
      }
    case 'jpeg':
      return jpegSize(b);
    case 'heic':
      return null;
  }
}

export interface ImageSniffApi {
  isImage(b: Uint8Array): boolean;
  acceptable(b: Uint8Array, maxPixels: number): boolean;
}

/** Says what a picture is from its first bytes; the name and the claimed type are ignored. SVG is never a picture. */
export const ImageSniff: ImageSniffApi = {
  isImage: (b) => kindOf(b) !== null,
  /** A picture we know, not above maxPixels by its own header. */
  acceptable(b, maxPixels) {
    const k = kindOf(b);
    if (k === null) return false;
    if (k === 'heic') return heicPixels(b) <= maxPixels;
    let size: [number, number] | null;
    try {
      size = dimensions(k, b);
    } catch {
      size = null;
    }
    if (size === null) return false;
    return size[0] > 0 && size[1] > 0 && size[0] * size[1] <= maxPixels;
  },
};

const randomBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256);
  return b;
};

export function uuid4(): string {
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}`;
}

/** Up to n bytes from the stream's start (SafeZip.readUpTo). */
export function readUpTo(input: InputStream, n: number): Uint8Array {
  const out = new Uint8Array(n);
  let got = 0;
  while (got < n) {
    const r = input.read(out, got, n - got);
    if (r < 0) break;
    got += r;
  }
  return out.slice(0, got);
}

/** String.byteInputStream(ISO_8859_1): what Latin-1 cannot hold becomes '?', once per code point. */
function latin1Bytes(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    out.push(c <= 0xff ? c : 0x3f);
  }
  return Uint8Array.from(out);
}

/** Line breaks inside base64. */
class NoSpace extends InputStream {
  constructor(private readonly inner: InputStream) {
    super();
  }
  override readByte(): number {
    for (;;) {
      const c = this.inner.readByte();
      if (c !== 10 && c !== 13 && c !== 32 && c !== 9) return c;
    }
  }
  read(b: Uint8Array, off: number, len: number): number {
    let n = 0;
    while (n < len) {
      const c = this.readByte();
      if (c < 0) break;
      b[off + n++] = c;
    }
    return n === 0 && len > 0 ? -1 : n;
  }
}

export interface StagingApi {
  close(): void;
}

/** Private files of one import. */
export class Staging implements StagingApi {
  private readonly dir: string;
  /** Marks a string as "the text is in blob n"; unguessable, so a file cannot forge it. */
  private readonly mark = `${uuid4()}:`;
  private readonly blobs: string[] = [];
  private readonly made = new Set<string>();
  used = 0;
  private counter = 0;
  fullFlag = false;

  constructor(
    readonly files: FilePort,
    parent: string,
    readonly limits: ImportLimits,
  ) {
    this.dir = `${parent}/import-${uuid4()}`;
  }

  /** A picture was left out because the work folder is full. */
  get full(): boolean {
    return this.fullFlag;
  }

  newFile(ext: string): string {
    const p = `${this.dir}/${this.counter++}.${ext}`;
    this.made.add(p);
    return p;
  }

  isToken(s: string): boolean {
    return s.startsWith(this.mark);
  }

  mentionsToken(s: string): boolean {
    return s.includes(this.mark);
  }

  /** Drops long strings already turned into photos; call after each recipe. */
  dropBlobs(): void {
    for (const f of this.blobs) {
      try {
        this.used -= this.files.size?.(f) ?? this.files.read(f)?.length ?? 0;
        this.files.delete(f);
      } catch {
        // a file that is not there
      }
    }
    this.blobs.length = 0;
  }

  blobWriter(): StagingBlobWriter {
    return new StagingBlobWriter(this);
  }

  /** @internal */
  addBlob(path: string): number {
    this.blobs.push(path);
    return this.blobs.length - 1;
  }

  /** @internal */
  get markText(): string {
    return this.mark;
  }

  /** A base64 string, a data: image, or a blob token -> a stored picture, or null. */
  base64(value: string | null | undefined): ImportedPhoto | null {
    const t = value == null ? null : kotlinTrim(value);
    if (t === null || t === '') return null;
    try {
      if (this.isToken(t)) {
        const index = kotlinToIntOrNull(t.substring(this.mark.length));
        const f = index === null || index < 0 || index >= this.blobs.length ? null : this.blobs[index]!;
        if (f === null) return null;
        const head = useStream(new FileInputStream(this.files, f), (it) => readUpTo(it, 5));
        return useStream(new BufferedInputStream(new FileInputStream(this.files, f)), (it) => this.decode(it, String.fromCharCode(...head)));
      }
      if (t.length > Math.trunc((this.limits.maxPhotoBytes * 4) / 3) + 4096) return null;
      return this.decode(new ByteArrayInputStream(latin1Bytes(t)), t.substring(0, 5));
    } catch (e) {
      if (e instanceof ImportControl) throw e;
      return null;
    }
  }

  private decode(input: InputStream, head: string): ImportedPhoto | null {
    if (head.toLowerCase() === 'data:' && !this.skipDataHeader(input)) return null;
    return this.store(new Base64DecodingStream(new NoSpace(input)));
  }

  private skipDataHeader(input: InputStream): boolean {
    let sb = '';
    while (sb.length < 200) {
      const c = input.readByte();
      if (c < 0) return false;
      if (c === 0x2c) return sb.toLowerCase().startsWith('data:image/') && sb.toLowerCase().endsWith(';base64');
      sb += String.fromCharCode(c);
    }
    return false;
  }

  /** Copies at most one photo's worth; kept only when it really is a picture. */
  store(input: InputStream): ImportedPhoto | null {
    const f = this.newFile('img');
    let kept = false;
    try {
      let total = 0;
      let head = new Uint8Array(0);
      const chunks: Uint8Array[] = [];
      const buf = new Uint8Array(32 * 1024);
      for (;;) {
        const n = input.read(buf, 0, buf.length);
        if (n < 0) break;
        total += n;
        if (total > this.limits.maxPhotoBytes) return null;
        if (head.length < 64) {
          const add = buf.subarray(0, Math.min(n, 64));
          const next = new Uint8Array(head.length + add.length);
          next.set(head);
          next.set(add, head.length);
          head = next;
        }
        if (head.length >= 12 && !ImageSniff.isImage(head)) return null;
        if (this.used + total > this.limits.maxStagedBytes) {
          this.fullFlag = true;
          return null;
        }
        chunks.push(buf.slice(0, n));
      }
      if (!ImageSniff.isImage(head)) return null;
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      try {
        this.files.write(f, out);
      } catch {
        this.fullFlag = true;
        return null;
      }
      this.used += total;
      kept = true;
      return new ImportedPhoto(f, null);
    } finally {
      if (!kept) {
        try {
          if (this.files.exists(f)) this.files.delete(f);
        } catch {
          // File.delete() returns false
        }
      }
    }
  }

  close(): void {
    for (const f of this.made) {
      try {
        if (this.files.exists(f)) this.files.delete(f);
      } catch {
        // File.delete() returns false
      }
    }
    try {
      if (this.files.exists(this.dir)) this.files.delete(this.dir);
    } catch {
      // File.delete() returns false
    }
  }
}

/** A long string of picture data, kept apart from the recipe text (written when finished). */
export class StagingBlobWriter {
  private readonly file: string;
  private readonly parts: string[] = [];
  private readonly cap: number;
  private n = 0;
  private broken = false;
  constructor(private readonly s: Staging) {
    this.file = s.newFile('b64');
    this.cap = Math.trunc((s.limits.maxPhotoBytes * 4) / 3) + 4096;
  }

  append(text: string): void {
    if (this.broken) return;
    this.n += text.length;
    if (this.n > this.cap || this.s.used + this.n > this.s.limits.maxStagedBytes) {
      this.broken = true;
      return;
    }
    this.parts.push(text);
  }

  /** The token to use in place of the text; "" when it was too big. */
  finish(): string {
    if (this.broken) {
      this.delete();
      return '';
    }
    let bytes: Uint8Array;
    try {
      bytes = new TextEncoder().encode(this.parts.join(''));
      this.s.files.write(this.file, bytes);
    } catch {
      // The phone is full. That is no fault of the file: the photo is left out and the recipe stays.
      this.broken = true;
      this.s.fullFlag = true;
      this.delete();
      return '';
    }
    this.parts.length = 0;
    this.s.used += bytes.length;
    return `${this.s.markText}${this.s.addBlob(this.file)}`;
  }

  private delete(): void {
    try {
      if (this.s.files.exists(this.file)) this.s.files.delete(this.file);
    } catch {
      // File.delete() returns false
    }
  }

  abort(): void {
    this.parts.length = 0;
    this.delete();
  }
}
