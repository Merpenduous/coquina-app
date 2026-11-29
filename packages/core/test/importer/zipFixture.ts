// Test zips: what java.util.zip.ZipOutputStream writes (deflated, UTF-8 names, CRC and sizes in a signed data
// descriptor after each entry, then the central directory), and a plain one with sizes in the header (stored or
// deflated), as most other zip tools write. Port of the javaZip helper in the Dart recipe_keeper_fixture.dart.
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../src/kotlin/inflate';

class Bytes {
  private parts: number[] = [];
  get length(): number {
    return this.parts.length;
  }
  u16(v: number): void {
    this.parts.push(v & 0xff, (v >>> 8) & 0xff);
  }
  u32(v: number): void {
    this.parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  }
  add(b: ArrayLike<number>): void {
    for (let i = 0; i < b.length; i++) this.parts.push(b[i]!);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

function write(files: Iterable<[string, Uint8Array]>, mode: 'java' | 'stored' | 'deflated'): Uint8Array {
  const out = new Bytes();
  const central = new Bytes();
  let count = 0;
  const dosTime = 0x6000;
  const dosDate = 0x5978;
  for (const [name, data] of files) {
    const nameBytes = new TextEncoder().encode(name);
    const offset = out.length;
    const method = mode === 'stored' ? 0 : 8;
    const body = method === 0 ? data : new Uint8Array(deflateRawSync(data));
    const crc = crc32(data);
    const flag = mode === 'java' ? 0x0808 : 0x0800;
    out.u32(0x04034b50);
    out.u16(20);
    out.u16(flag);
    out.u16(method);
    out.u16(dosTime);
    out.u16(dosDate);
    out.u32(mode === 'java' ? 0 : crc);
    out.u32(mode === 'java' ? 0 : body.length);
    out.u32(mode === 'java' ? 0 : data.length);
    out.u16(nameBytes.length);
    out.u16(0);
    out.add(nameBytes);
    out.add(body);
    if (mode === 'java') {
      out.u32(0x08074b50);
      out.u32(crc);
      out.u32(body.length);
      out.u32(data.length);
    }
    central.u32(0x02014b50);
    central.u16(20);
    central.u16(20);
    central.u16(flag);
    central.u16(method);
    central.u16(dosTime);
    central.u16(dosDate);
    central.u32(crc);
    central.u32(body.length);
    central.u32(data.length);
    central.u16(nameBytes.length);
    central.u16(0);
    central.u16(0);
    central.u16(0);
    central.u16(0);
    central.u32(0);
    central.u32(offset);
    central.add(nameBytes);
    count++;
  }
  const cdStart = out.length;
  const cd = central.bytes();
  out.add(cd);
  out.u32(0x06054b50);
  out.u16(0);
  out.u16(0);
  out.u16(count);
  out.u16(count);
  out.u32(cd.length);
  out.u32(cdStart);
  out.u16(0);
  return out.bytes();
}

const entriesOf = (files: Record<string, Uint8Array | string>): [string, Uint8Array][] =>
  Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? new TextEncoder().encode(v) : v]);

/** As java.util.zip.ZipOutputStream writes it. */
export const javaZip = (files: Record<string, Uint8Array | string>): Uint8Array => write(entriesOf(files), 'java');
/** Sizes in the local headers (most zip tools). */
export const plainZip = (files: Record<string, Uint8Array | string>, stored = false): Uint8Array => write(entriesOf(files), stored ? 'stored' : 'deflated');
