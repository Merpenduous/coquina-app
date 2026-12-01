// Todd, 2026-12-01: "make sure our export backs up the photos in the zip". A box the size of his (951 recipes) goes out
// with every photo it can have (on this phone, or only in the account's photo backup through cloudPhoto), written to
// disk piece by piece so the zip never sits in memory whole, and comes back through Import from a file, read piece by
// piece too, with each photo on its recipe again.
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import type { FilePort } from '../../src/data/filePort';
import { CoquinaBackup, CoquinaExport } from '../../src/importer/file/coquinaBoxWriter';
import { CoquinaImport, FileImports } from '../../src/importer/file/fileImports';
import { RecipeFileImporter } from '../../src/importer/file/recipeFileImporter';
import { recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

const root = mkdtempSync(join(tmpdir(), 'cq-export-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** nodeFiles that can also read and write in pieces, and counts whole reads of big files. */
function piecedFiles(): FilePort & { bigWholeReads: string[] } {
  const bigWholeReads: string[] = [];
  return {
    ...nodeFiles,
    bigWholeReads,
    read(p) {
      if (existsSync(p) && statSync(p).isFile() && statSync(p).size > 20 * 2 ** 20) bigWholeReads.push(p);
      return nodeFiles.read(p);
    },
    openRead(p) {
      if (!existsSync(p)) return null;
      const fd = openSync(p, 'r');
      return {
        length: fstatSync(fd).size,
        readAt: (out, off, len, pos) => readSync(fd, out, off, len, pos),
        close: () => closeSync(fd),
      };
    },
    openWrite(p) {
      mkdirSync(dirname(p), { recursive: true });
      const fd = openSync(p, 'w');
      return { write: (b) => void writeSync(fd, b), close: () => closeSync(fd) };
    },
  };
}

const JPEG_HEAD = readFileSync(join(__dirname, '..', 'fixtures', 'importer-file', 'importer_file_parity.json'), 'utf8');
const jpeg = new Uint8Array(Buffer.from((JSON.parse(JPEG_HEAD) as { jpeg64: string }).jpeg64, 'base64'));

/** A real JPEG padded to about 150 KB (a backed-up photo's usual size), different for each n. */
function photo(n: number): Uint8Array {
  const b = new Uint8Array(150 * 1024);
  b.set(jpeg, 0);
  for (let i = jpeg.length; i < b.length; i += 4096) b[i] = (n * 31 + i) & 0xff;
  b[b.length - 1] = n & 0xff;
  return b;
}

const N = 951;

test(`a ${N}-recipe box goes out with its photos in pieces and comes back whole`, async () => {
  const files = piecedFiles();
  const c = DataContainer.inMemory(nodeSql(), nodeSql());
  const uid = 'u1';
  const cacheDir = join(root, 'cache');
  const photosDir = join(root, 'files', 'recipe-photos');
  // Every third photo is on this phone, every third only in the backup (cached on this phone for one in two of those),
  // and every third recipe has none. Recipe 5's photo file is gone and its backup can't be fetched.
  const expected = new Map<string, Uint8Array>();
  let downloads = 0;
  const cloud = new Map<string, Uint8Array>();
  const cached = new Map<string, string>();
  for (let i = 0; i < N; i++) {
    const id = `r${i}`;
    let p: string | null = null;
    let ref: string | null = null;
    if (i === 5) {
      p = join(photosDir, 'gone.jpg');
      ref = `users/${uid}/recipes/${id}/dead.jpg`;
    } else if (i % 3 === 0) {
      p = join(photosDir, `${id}.jpg`);
      files.write(p, photo(i));
      expected.set(id, photo(i));
    } else if (i % 3 === 1) {
      ref = `users/${uid}/recipes/${id}/h${i}.jpg`;
      cloud.set(ref, photo(i));
      if (i % 2 === 0) {
        const f = join(cacheDir, 'cloud-photos', `h${i}.jpg`);
        files.write(f, photo(i));
        cached.set(ref, f);
      }
      expected.set(id, photo(i));
    }
    c.recipes.save(
      recipe(id, `Recipe ${i}`, {
        ingredients: [ingredient('2 cups flour'), ingredient('1 egg')],
        steps: [step('Mix it.'), step('Bake it.')],
        photo: p,
        photoRef: ref,
        createdAt: 1600000000000 + i,
        updatedAt: 1600000000000 + i,
      }),
    );
  }
  const cloudPhoto = async (ref: string): Promise<string | null> => {
    const here = cached.get(ref);
    if (here !== undefined) return here;
    const bytes = cloud.get(ref);
    if (bytes === undefined) return null;
    downloads++;
    const f = join(cacheDir, 'cloud-photos', `${ref.split('/').pop()}`);
    files.write(f, bytes);
    cached.set(ref, f);
    return f;
  };

  // ---- export
  // What the export keeps alive, not garbage that hasn't been collected yet: memory is measured right after a full
  // collection. Without one the peak swung with the collector's timing (one CI run read 69 MB against a 49 MB limit),
  // and a failing check on main holds back the over-the-air update. global.gc is only there with --expose-gc, which
  // vitest isn't started with, so the flag is switched on here and gc taken from a fresh context.
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const live = (): number => {
    gc();
    const m = process.memoryUsage();
    return m.heapUsed + m.arrayBuffers;
  };
  const heapBefore = live();
  let heapPeak = 0;
  let lastBytes = 0;
  let samples = 0;
  const job = CoquinaExport.gather(c, { files, cacheDir, now: new Date(2026, 11, 1, 9, 0), app: 'test', options: { plan: true, pantry: true, grocery: true } });
  const r = await CoquinaExport.write(files, job, {
    cloudPhoto,
    progress: (_done, _total, bytes) => {
      lastBytes = bytes;
      // Every 20th step: a full collection each time would make this test slow, and a whole zip held in memory would
      // still show on every sample.
      if (++samples % 20 === 0) heapPeak = Math.max(heapPeak, live());
    },
  });
  heapPeak = Math.max(heapPeak, live());
  const onDisk = statSync(job.outPath).size;
  const photosWanted = expected.size;
  expect(r.recipes).toBe(N);
  expect(r.photos).toBe(photosWanted);
  expect(r.photosMissing).toBe(1);
  expect(r.bytes).toBe(onDisk);
  expect(lastBytes).toBeGreaterThan(photosWanted * 150 * 1024);
  expect(downloads).toBe([...cloud.keys()].length - [...cloud.keys()].filter((k) => Number(k.match(/h(\d+)/)![1]) % 2 === 0).length);
  expect(existsSync(`${job.outPath}.part`)).toBe(false);
  // The zip (about 48 MB here, 140 MB for a box where every recipe has a photo) never sat in memory whole.
  console.log(`export: ${N} recipes, ${r.photos} photos, ${(onDisk / 2 ** 20).toFixed(1)} MB, heap grew ${((heapPeak - heapBefore) / 2 ** 20).toFixed(1)} MB`);
  expect(heapPeak - heapBefore).toBeLessThan(onDisk / 2);

  // ---- restore on a fresh phone
  const c2 = DataContainer.inMemory(nodeSql(), nodeSql());
  const photosDir2 = join(root, 'phone2', 'recipe-photos');
  const imports = new FileImports({
    recipes: c2.recipes,
    files,
    journal: join(root, 'phone2', 'file-imports.json'),
    photosDir: photosDir2,
    copiesDir: join(root, 'phone2', 'file-import'),
    clock: () => 1700000001000,
    uid: () => null,
  });
  const o = new RecipeFileImporter(files).open(job.outPath, 'Coquina-2026-12-01.zip', join(root, 'phone2', 'work'));
  if (o.kind !== 'Ready') throw new Error(JSON.stringify(o));
  const s = o.session;
  expect(s.format).toBe('COQUINA');
  expect(s.recipes.length).toBe(N);
  expect(files.bigWholeReads).toEqual([]);
  const recipes = s.recipes;
  expect(
    imports.start({
      session: s,
      recipes,
      leftOut: 0,
      label: FileImports.label(s.format, recipes.length),
      afterSave: (ids) => CoquinaImport.apply({ recipes: c2.recipes, plan: c2.plan, pantry: c2.pantry, grocery: c2.grocery, files, cookPhotosDir: join(root, 'phone2', 'cook-photos') }, s, recipes, ids),
    }),
  ).toBe(true);
  for (let i = 0; i < 6000 && imports.run?.result == null; i++) await new Promise((res) => setTimeout(res, 20));
  const result = imports.run!.result!;
  expect(result.error).toBeNull();
  expect(result.imported).toBe(N);
  let restored = 0;
  for (const back of c2.recipes.all()) {
    const want = expected.get(back.id);
    if (want === undefined) {
      expect(back.photo).toBeNull();
      continue;
    }
    expect(back.photo).not.toBeNull();
    const path = back.photo!.replace(/^file:\/\//, '');
    expect(new Uint8Array(readFileSync(path))).toEqual(want);
    restored++;
  }
  expect(restored).toBe(photosWanted);
  expect(files.bigWholeReads).toEqual([]);
  s.close();
}, 300_000);

test('a cancelled export leaves no file behind', async () => {
  const files = piecedFiles();
  const c = DataContainer.inMemory(nodeSql(), nodeSql());
  for (let i = 0; i < 5; i++) c.recipes.save(recipe(`x${i}`, `X ${i}`, { createdAt: i, updatedAt: i }));
  const cacheDir = join(root, 'cancel');
  const job = CoquinaExport.gather(c, { files, cacheDir, now: new Date(2026, 11, 1), app: 'test', options: { plan: false, pantry: false, grocery: false } });
  let n = 0;
  await expect(CoquinaExport.write(files, job, { cancelled: () => ++n > 3 })).rejects.toThrow('cancelled');
  expect(existsSync(job.outPath)).toBe(false);
  expect(existsSync(`${job.outPath}.part`)).toBe(false);
});

test('the backup reminder comes now and then, never for a small or unchanged box', () => {
  const day = 24 * 60 * 60 * 1000;
  const now = 1_800_000_000_000;
  const due = (o: Partial<Parameters<typeof CoquinaBackup.reminderDue>[0]>): boolean =>
    CoquinaBackup.reminderDue({ now, lastBackupAt: null, nudgedAt: null, recipes: 951, lastChange: now - day, ...o });
  expect(due({})).toBe(true); // never backed up
  expect(due({ recipes: 10 })).toBe(false);
  expect(due({ nudgedAt: now - 5 * day })).toBe(false);
  expect(due({ nudgedAt: now - 31 * day })).toBe(true);
  expect(due({ lastBackupAt: now - 10 * day })).toBe(false); // recent
  expect(due({ lastBackupAt: now - 40 * day, lastChange: now - 50 * day })).toBe(false); // nothing changed since
  expect(due({ lastBackupAt: now - 40 * day })).toBe(true);
});
