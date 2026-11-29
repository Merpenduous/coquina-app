// expo-file-system (File / Directory, sync methods) behind the core's FilePort. Paths are plain absolute paths, as
// AppPaths gives them; this turns them into file:// uris.
import type { FilePort } from '@coquina/core';
import { Directory, File } from 'expo-file-system';

const uri = (path: string): string => (path.startsWith('file://') ? path : `file://${encodeURI(path)}`);
const parentOf = (path: string): string => path.replace(/\/[^/]*$/, '');

function ensureDir(path: string): void {
  const d = new Directory(uri(path));
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
}

export const expoFiles: FilePort = {
  read(path) {
    const f = new File(uri(path));
    return f.exists ? f.bytesSync() : null;
  },
  write(path, bytes) {
    ensureDir(parentOf(path));
    const f = new File(uri(path));
    if (!f.exists) f.create();
    f.writeSync(bytes);
  },
  exists: (path) => new File(uri(path)).exists || new Directory(uri(path)).exists,
  isDirectory: (path) => new Directory(uri(path)).exists,
  rename(from, to) {
    ensureDir(parentOf(to));
    const dir = new Directory(uri(from));
    if (dir.exists) dir.moveSync(new Directory(uri(to)));
    else new File(uri(from)).moveSync(new File(uri(to)), { overwrite: true });
  },
  copy(from, to) {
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
};
