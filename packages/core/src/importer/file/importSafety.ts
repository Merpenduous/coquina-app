// Port of coquina_flutter lib/importer/file/safety.dart (Kotlin Safety.kt): the import's control flow (stop, refuse,
// keep what was read), the shared byte and time budget, and the copy of a picked file into private storage.
import type { FilePort } from '../../data/filePort';
import type { ImportLimits, RefusalReason } from './importModel';
import { FilterInputStream, JavaIOException, isIOException, type InputStream } from './javaIo';

/** Stops the whole import; never swallowed by the per-recipe guards. These are answers, not bugs. */
export abstract class ImportControl extends Error {
  constructor(readonly detailText: string | null = null) {
    super(detailText ?? '');
  }
}

export class ImportCancelled extends ImportControl {
  constructor() {
    super(null);
    this.name = 'ImportCancelled';
  }
}

export class ImportRefused extends ImportControl {
  constructor(
    readonly reason: RefusalReason,
    readonly detail: string | null = null,
  ) {
    super(detail);
    this.name = 'ImportRefused';
  }
  /** About one file of a zip, not the zip. */
  get oneFileOnly(): boolean {
    return this.reason === 'DAMAGED' || this.reason === 'UNSAFE_XML' || ['page size', 'row size', 'columns', 'text size'].includes(this.detail ?? '');
  }
}

/** Keep what was read so far; why is shown. */
export class StopReading extends ImportControl {
  constructor(readonly why: string) {
    super(why);
    this.name = 'StopReading';
  }
}

/** One entry or recipe is over a limit or unreadable: skip it, name it, go on. The message is shown. An IOException,
 * as in Kotlin. */
export class ItemRejected extends JavaIOException {
  constructor(message: string) {
    super(message);
    this.name = 'ItemRejected';
  }
}

/** Kotlin's catch (e: RuntimeException): anything but the import's own answers and IOExceptions. */
export const isRuntimeFailure = (e: unknown): boolean => !(e instanceof ImportControl) && !isIOException(e);

const nowMicros = (): number => (typeof performance !== 'undefined' ? performance.now() * 1000 : Date.now() * 1000);

/** Shared by every level of nesting of one import. */
export class Budget {
  private bytes = 0;
  private entries = 0;
  private readonly end: number;
  constructor(
    private readonly limits: ImportLimits,
    private readonly cancelled: () => boolean,
  ) {
    this.end = nowMicros() + limits.maxSeconds * 1_000_000;
  }
  check(): void {
    if (this.cancelled()) throw new ImportCancelled();
    if (nowMicros() - this.end > 0) throw new StopReading('This file takes too long to read, so we stopped. Anything later is missing.');
  }
  spend(n: number): void {
    this.bytes += n;
    if (this.bytes > this.limits.maxInflatedBytes) throw new ImportRefused('LIMIT', 'unpacked size');
  }
  entry(): void {
    if (++this.entries > this.limits.maxEntries) throw new ImportRefused('LIMIT', 'number of files');
  }
}

/** Counts real bytes as they are read; header sizes are never believed. packed = compressed bytes behind them. */
export class BudgetStream extends FilterInputStream {
  private total = 0;
  constructor(
    input: InputStream,
    private readonly budget: Budget,
    private readonly limits: ImportLimits,
    private readonly max: number,
    private readonly packed: (() => number) | null = null,
  ) {
    super(input);
  }
  private count(n: number): void {
    if (n <= 0) return;
    this.total += n;
    this.budget.spend(n);
    if (this.total > this.max) throw new ItemRejected('It is too big.');
    if (this.packed !== null && this.total > this.limits.ratioFloorBytes) {
      const p = this.packed();
      if (Math.trunc(this.total / (p < 1 ? 1 : p)) > this.limits.maxRatio) throw new ImportRefused('LIMIT', 'compression ratio');
    }
  }
  override readByte(): number {
    const b = this.input.readByte();
    if (b >= 0) this.count(1);
    return b;
  }
  override read(b: Uint8Array, off: number, len: number): number {
    this.budget.check();
    const n = this.input.read(b, off, len);
    this.count(n);
    return n;
  }
  override skip(n: number): number {
    const buf = new Uint8Array(n < 1 ? 1 : n > 8192 ? 8192 : n);
    let left = n;
    while (left > 0) {
      const r = this.read(buf, 0, left < buf.length ? left : buf.length);
      if (r < 0) break;
      left -= r;
    }
    return n - left;
  }
}

export class CountingStream extends FilterInputStream {
  count = 0;
  override readByte(): number {
    const b = this.input.readByte();
    if (b >= 0) this.count++;
    return b;
  }
  override read(b: Uint8Array, off: number, len: number): number {
    const n = this.input.read(b, off, len);
    if (n > 0) this.count += n;
    return n;
  }
}

export type ImportCopyResult = 'OK' | 'TOO_BIG' | 'CANCELLED' | 'FAILED';

/** Copies a picked or shared stream into a private file, counting as it goes (a provider's size is only a hint). Leaves
 * no partial file behind. Does not close input. */
export function importCopy(files: FilePort, input: InputStream, to: string, o: { maxBytes?: number; cancelled?: () => boolean } = {}): ImportCopyResult {
  const maxBytes = o.maxBytes ?? 250 * 2 ** 20;
  let result: ImportCopyResult;
  try {
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(64 * 1024);
    let total = 0;
    let r: ImportCopyResult | null = null;
    while (r === null) {
      if (o.cancelled?.() === true) {
        r = 'CANCELLED';
        break;
      }
      const n = input.read(buf, 0, buf.length);
      if (n < 0) {
        r = 'OK';
        break;
      }
      total += n;
      if (total > maxBytes) r = 'TOO_BIG';
      else chunks.push(buf.slice(0, n));
    }
    if (r === 'OK') {
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      files.write(to, out);
    }
    result = r;
  } catch {
    // A content provider may throw anything.
    result = 'FAILED';
  }
  if (result !== 'OK') {
    try {
      if (files.exists(to)) files.delete(to);
    } catch {
      // File.delete() returns false
    }
  }
  return result;
}
