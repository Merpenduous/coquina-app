// expo-file-system (File / Directory, sync methods) behind the core's FilePort. Paths are plain absolute paths, as
// AppPaths gives them; this turns them into file:// uris.
//
// expo-file-system lets the app WRITE only under files/ and cache/. The Flutter data the app takes over also lives in
// databases/ (recipe.db and its flutter-backup copy) and no_backup/ (the voice pack), where it refuses to create
// anything ("Missing 'WRITE' permission"). On Android those writes go to the CoquinaIntake module instead, which
// does them with java.io and only inside the app's own data folder. Reads, lists and deletes of files that already
// exist pass expo-file-system's check there, so they stay on it.
import type { FilePort } from '@coquina/core';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { PrivateFiles } from '../../modules/coquina-intake';

const uri = (path: string): string => (path.startsWith('file://') ? path : `file://${encodeURI(path)}`);
const parentOf = (path: string): string => path.replace(/\/[^/]*$/, '');
const plain = (u: string): string => decodeURI(u.replace(/^file:\/\//, '')).replace(/\/+$/, '');

let scoped: string[] | null = null;
/** False only on Android, for a path outside files/ and cache/ (where expo-file-system cannot create anything). */
function expoMayWrite(path: string): boolean {
  if (Platform.OS !== 'android' || PrivateFiles === null) return true;
  scoped ??= [plain(Paths.document.uri), plain(Paths.cache.uri)];
  const p = plain(path);
  return scoped.some((d) => p === d || p.startsWith(`${d}/`));
}

function ensureDir(path: string): void {
  if (!expoMayWrite(path)) {
    PrivateFiles!.privateMkdirs(plain(path));
    return;
  }
  const d = new Directory(uri(path));
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
}

export const expoFiles: FilePort = {
  read(path) {
    const f = new File(uri(path));
    return f.exists ? f.bytesSync() : null;
  },
  write(path, bytes) {
    if (!expoMayWrite(path)) return PrivateFiles!.privateWrite(plain(path), bytes);
    ensureDir(parentOf(path));
    const f = new File(uri(path));
    if (!f.exists) f.create();
    f.writeSync(bytes);
  },
  exists: (path) => new File(uri(path)).exists || new Directory(uri(path)).exists,
  isDirectory: (path) => new Directory(uri(path)).exists,
  rename(from, to) {
    if (!expoMayWrite(from) || !expoMayWrite(to)) return PrivateFiles!.privateRename(plain(from), plain(to));
    ensureDir(parentOf(to));
    const dir = new Directory(uri(from));
    if (dir.exists) dir.moveSync(new Directory(uri(to)));
    else new File(uri(from)).moveSync(new File(uri(to)), { overwrite: true });
  },
  copy(from, to) {
    if (!expoMayWrite(to)) return PrivateFiles!.privateCopy(plain(from), plain(to));
    ensureDir(parentOf(to));
    new File(uri(from)).copySync(new File(uri(to)), { overwrite: true });
  },
  delete(path) {
    const f = new File(uri(path));
    if (f.exists) f.delete();
    else {
      const d = new Directory(uri(path));
      if (d.exists) d.delete();
    }
  },
  mkdirs: (path) => ensureDir(path),
  list(path) {
    const d = new Directory(uri(path));
    return d.exists ? d.list().map((e) => e.name) : [];
  },
  size(path) {
    const f = new File(uri(path));
    return f.exists ? (f.size ?? 0) : 0;
  },
  modified(path) {
    const f = new File(uri(path));
    return f.exists ? (f.modificationTime ?? 0) : 0;
  },
  // expo-file-system cannot set a file's time: the photo cache then forgets the oldest download first.
  touch: () => {},
  // Pieces through a FileHandle, so a big export is never loaded or built whole (both under files/ or cache/).
  openRead(path) {
    const f = new File(uri(path));
    if (!f.exists) return null;
    const h = f.open(FileMode.ReadOnly);
    const length = h.size ?? f.size ?? 0;
    return {
      length,
      readAt(out, off, len, pos) {
        if (len <= 0 || pos >= length) return 0;
        h.offset = pos;
        const b = h.readBytesSync(len);
        out.set(b, off);
        return b.length;
      },
      close: () => h.close(),
    };
  },
  openWrite(path) {
    ensureDir(parentOf(path));
    const f = new File(uri(path));
    if (f.exists) f.delete();
    f.create();
    const h = f.open(FileMode.WriteOnly);
    return { write: (b) => h.writeBytesSync(b), close: () => h.close() };
  },
};
