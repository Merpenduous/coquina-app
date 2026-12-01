// The one thing the core needs from a file system: whole-file reads and writes, synchronously, by absolute path. The
// phone plugs in expo-file-system (File / Directory, sync methods), tests plug in node:fs. Like SqlPort, keeping it this
// small is what lets the same settings, tidy store and takeover code run on both.
export interface FilePort {
  /** The file's bytes, or null when there is no such file. */
  read(path: string): Uint8Array | null;
  /** Writes the whole file, creating its folders. */
  write(path: string, bytes: Uint8Array): void;
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  /** Renames over an existing target. */
  rename(from: string, to: string): void;
  copy(from: string, to: string): void;
  delete(path: string): void;
  mkdirs(path: string): void;
  /** Names (not paths) in a folder; [] when it is not there. */
  list(path: string): string[];
  /** Bytes in the file (0 when there is none). Optional: only the photo cache asks. */
  size?(path: string): number;
  /** Last modified, epoch millis (0 when unknown). Optional, as size. */
  modified?(path: string): number;
  /** Sets the last-modified time where the platform allows it (a no-op elsewhere). Optional, as size. */
  touch?(path: string, ms: number): void;
  /** Opens a file to read pieces at any position, or null when there is no such file. Optional: a big zip (an export
   * with every photo) is then read piece by piece instead of whole. */
  openRead?(path: string): RandomReader | null;
  /** Creates (or empties) a file to write from the start in pieces, creating its folders. Optional: the export then
   * never holds the whole zip in memory. */
  openWrite?(path: string): PieceWriter;
}

/** A file open for reading: readAt reads len bytes at pos into out at off (fewer at the end), the number read. */
export interface RandomReader {
  readonly length: number;
  readAt(out: Uint8Array, off: number, len: number, pos: number): number;
  close(): void;
}

/** A file open for writing, front to back. */
export interface PieceWriter {
  write(bytes: Uint8Array): void;
  close(): void;
}

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export const FileText = {
  read(files: FilePort, path: string): string | null {
    const b = files.read(path);
    return b === null ? null : utf8Decoder.decode(b);
  },
  /** Kotlin's write-to-`.tmp`-then-rename, so a crash never leaves half a file under the real name. */
  writeAtomic(files: FilePort, path: string, bytes: Uint8Array | string): void {
    const tmp = `${path}.tmp`;
    files.write(tmp, typeof bytes === 'string' ? utf8.encode(bytes) : bytes);
    files.rename(tmp, path);
  },
};

/** A FilePort in memory (tests, and "memory only" stores). */
export function memoryFiles(): FilePort & { readonly files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const times = new Map<string, number>();
  const parent = (p: string): string => p.replace(/[\\/][^\\/]*$/, '');
  return {
    files,
    read: (p) => (files.has(p) ? Uint8Array.from(files.get(p)!) : null),
    write(p, b) {
      dirs.add(parent(p));
      files.set(p, Uint8Array.from(b));
    },
    exists: (p) => files.has(p) || dirs.has(p),
    isDirectory: (p) => dirs.has(p),
    rename(from, to) {
      const b = files.get(from);
      if (b === undefined) throw new Error(`no such file: ${from}`);
      files.delete(from);
      files.set(to, b);
    },
    copy(from, to) {
      const b = files.get(from);
      if (b === undefined) throw new Error(`no such file: ${from}`);
      files.set(to, Uint8Array.from(b));
    },
    delete: (p) => void files.delete(p),
    mkdirs: (p) => void dirs.add(p),
    list: (p) => [...files.keys()].filter((f) => parent(f) === p).map((f) => f.substring(p.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modified: (p) => times.get(p) ?? 0,
    touch: (p, ms) => void times.set(p, ms),
  };
}
