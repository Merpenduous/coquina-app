// node:fs behind the core's FilePort, for tests on the PC.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FilePort } from '../../src/data/filePort';

export const nodeFiles: FilePort = {
  read: (p) => (existsSync(p) && statSync(p).isFile() ? new Uint8Array(readFileSync(p)) : null),
  write(p, b) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, b);
  },
  exists: (p) => existsSync(p),
  isDirectory: (p) => existsSync(p) && statSync(p).isDirectory(),
  rename: (a, b) => renameSync(a, b),
  copy(a, b) {
    mkdirSync(dirname(b), { recursive: true });
    copyFileSync(a, b);
  },
  delete: (p) => rmSync(p, { recursive: true, force: true }),
  mkdirs: (p) => void mkdirSync(p, { recursive: true }),
  list: (p) => (existsSync(p) && statSync(p).isDirectory() ? readdirSync(p) : []),
  size: (p) => (existsSync(p) ? statSync(p).size : 0),
  modified: (p) => (existsSync(p) ? Math.floor(statSync(p).mtimeMs) : 0),
  touch: (p, ms) => utimesSync(p, ms / 1000, ms / 1000),
};
