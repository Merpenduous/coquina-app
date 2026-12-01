// Port of CoquinaBoxWriter in coquina_flutter lib/importer/file/coquina_box.dart and services/export/coquina_export.dart
// (Todd's change 1.0.15): writes the .coquina export (layout in coquinaBox.ts) that CoquinaBoxReader reads back.
//
// TS differences: there is no deflater here, so every entry is STORED (pictures were stored in Dart too; the JSON is
// bigger than Dart's, and any zip reader opens it). Where the FilePort can write in pieces (the phone), each entry goes
// to disk as soon as it is made, so a box of 951 recipes with their photos never sits in memory whole; elsewhere the
// zip is built in memory and written in one go. The file is written as `<name>.part` and renamed at the end, so a
// cancelled or failed export leaves nothing behind. The writer yields to the event loop after each recipe so the screen
// can draw and Cancel can land.
//
// Photos (Todd, 2026-12-01: "make sure our export backs up the photos in the zip"): a photo on this phone goes in as
// it is. A recipe whose photo is only in the account's photo backup (photoRef, a phone that never had it or lost it)
// gets the copy this phone has cached, else the one downloaded through cloudPhoto (which caches it too). Each recipe's
// `photo` names its entry (photos/recipes/<n>.<ext>), so a restore or another app can pair them; a photo that can't be
// had is left out and counted, and the recipe still goes in.
import type { FilePort, PieceWriter } from '../../data/filePort';
import type { CookLog } from '../../data/repositories';
import { crc32 } from '../../kotlin/inflate';
import { kotlinJsonEncode } from '../../kotlin/json';
import { kotlinIsBlank } from '../../kotlin/strings';
import { groceryItemToJson, MY_BOX, pantryItemToJson, recipeToJson, type GroceryItem, type PantryItem, type Recipe } from '../../model/models';
import { planEntryToJson, type PlanEntry } from '../../model/plan';
import { photoFilePath, photoIsLocal } from '../../photo/photoPath';
import { CoquinaBox, cookLogToJson } from './coquinaBox';
import { DEFAULT_IMPORT_LIMITS } from './importModel';

/** The ticks on the sheet before an export. Recipes, ratings, notes, cooks and photos always go. grocery = the grocery
 * list and the stores. */
export interface CoquinaExportOptions {
  readonly plan: boolean;
  readonly pantry: boolean;
  readonly grocery: boolean;
}

/** Everything one export writes. exportedAt epoch ms. */
export interface CoquinaExportJob {
  readonly outPath: string;
  readonly app: string;
  readonly exportedAt: number;
  readonly recipes: readonly Recipe[];
  readonly cooks: readonly CookLog[];
  readonly plan: readonly PlanEntry[] | null;
  readonly pantry: readonly PantryItem[] | null;
  readonly grocery: readonly GroceryItem[] | null;
  readonly stores: Readonly<Record<string, unknown>> | null;
}

export interface CoquinaWriteResult {
  readonly recipes: number;
  readonly cooks: number;
  readonly photos: number;
  /** Recipes and cooks that have a photo which could not be put in the file (gone, too big, or offline). */
  readonly photosMissing: number;
  readonly bytes: number;
}

/** How write gets photos that are not on this phone. */
export interface CoquinaPhotoSource {
  /** The local file of a backed-up photo (photoRef): this phone's cached copy, else downloaded; null when it can't be
   * had now. */
  cloudPhoto?: (ref: string) => Promise<string | null>;
}

/** Cancel was tapped: no file was left behind. */
export class CoquinaExportCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CoquinaExportCancelled';
  }
}

const PHOTO_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif']);
const utf8 = new TextEncoder();
const breathe = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A zip of STORED entries with UTF-8 names (general purpose bit 11). Entries go to out as they are added; only the
 * central directory (about 80 bytes an entry) is kept until finish. */
class StoredZip {
  private readonly central: Uint8Array[] = [];
  private offset = 0;
  private count = 0;
  private readonly time: number;
  private readonly date: number;

  constructor(
    modified: Date,
    private readonly out: (bytes: Uint8Array) => void,
  ) {
    this.time = (modified.getHours() << 11) | (modified.getMinutes() << 5) | Math.floor(modified.getSeconds() / 2);
    this.date = (Math.max(0, modified.getFullYear() - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();
  }

  get size(): number {
    return this.offset;
  }

  add(name: string, data: Uint8Array): void {
    // A plain zip can't describe more than 4 GiB or 65535 entries.
    if (this.offset + data.length + 30 + name.length * 3 > 0xffffffff || this.count >= 0xffff) throw new Error('export too big');
    const n = utf8.encode(name);
    const crc = crc32(data) >>> 0;
    const local = new Uint8Array(30 + n.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 10, true); // version needed: stored
    l.setUint16(6, 0x0800, true); // UTF-8 names
    l.setUint16(8, 0, true); // stored
    l.setUint16(10, this.time, true);
    l.setUint16(12, this.date, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true);
    l.setUint32(22, data.length, true);
    l.setUint16(26, n.length, true);
    l.setUint16(28, 0, true);
    local.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const v = new DataView(c.buffer);
    v.setUint32(0, 0x02014b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 10, true);
    v.setUint16(8, 0x0800, true);
    v.setUint16(10, 0, true);
    v.setUint16(12, this.time, true);
    v.setUint16(14, this.date, true);
    v.setUint32(16, crc, true);
    v.setUint32(20, data.length, true);
    v.setUint32(24, data.length, true);
    v.setUint16(28, n.length, true);
    v.setUint32(42, this.offset, true);
    c.set(n, 46);
    this.out(local);
    this.out(data);
    this.central.push(c);
    this.offset += local.length + data.length;
    this.count++;
  }

  /** Writes the central directory and the end record: the zip's whole length. */
  finish(): number {
    const cdSize = this.central.reduce((s, c) => s + c.length, 0);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, this.count, true);
    e.setUint16(10, this.count, true);
    e.setUint32(12, cdSize, true);
    e.setUint32(16, this.offset, true);
    // One write for the directory, not one per entry.
    const dir = new Uint8Array(cdSize + 22);
    let at = 0;
    for (const p of this.central) {
      dir.set(p, at);
      at += p.length;
    }
    dir.set(end, at);
    this.out(dir);
    return this.offset + dir.length;
  }
}

/** Where the zip's bytes go: the file in pieces (openWrite), or memory written in one go at the end. */
function zipOutput(files: FilePort, path: string): { write: (b: Uint8Array) => void; done: () => void; abort: () => void } {
  if (files.openWrite !== undefined) {
    const w: PieceWriter = files.openWrite(path);
    let open = true;
    const close = (): void => {
      if (!open) return;
      open = false;
      w.close();
    };
    return {
      write: (b) => w.write(b),
      done: close,
      abort: () => {
        try {
          close();
        } catch {
          // still delete it
        }
        try {
          if (files.exists(path)) files.delete(path);
        } catch {
          // a cache file
        }
      },
    };
  }
  const parts: Uint8Array[] = [];
  return {
    write: (b) => void parts.push(b),
    done: () => {
      const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
      let at = 0;
      for (const p of parts) {
        all.set(p, at);
        at += p.length;
      }
      parts.length = 0;
      files.write(path, all);
    },
    abort: () => void (parts.length = 0),
  };
}

const DAY = 24 * 60 * 60 * 1000;

/** Todd (2026-12-01, "do option 1"): the backup is this zip, saved wherever the share sheet reaches (Google Drive,
 * iCloud Drive, Files, Dropbox, OneDrive, email), with a gentle reminder now and then. */
export const CoquinaBackup = {
  /** Days between reminders, and how old the last backup must be before one. */
  remindEveryDays: 30,
  /** A box this small isn't worth a reminder yet. */
  minRecipes: 25,

  /** Whether to remind now: enough recipes, something changed since the last backup (or there never was one), the last
   * backup is a month old, and the last reminder was a month ago. Never blocks anything; the screen decides when. */
  reminderDue(o: { now: number; lastBackupAt: number | null; nudgedAt: number | null; recipes: number; lastChange: number }): boolean {
    if (o.recipes < CoquinaBackup.minRecipes) return false;
    const every = CoquinaBackup.remindEveryDays * DAY;
    if (o.nudgedAt !== null && o.now - o.nudgedAt < every) return false;
    if (o.lastBackupAt === null) return true;
    return o.lastChange > o.lastBackupAt && o.now - o.lastBackupAt >= every;
  },
};

export const CoquinaExport = {
  /** Under cacheDir: old exports are removed first (the share sheet has a copy by then, and they only take room). */
  folder: 'exports',

  /** Only "my" recipes (Recipe.boxId == myBox), not group boxes, which belong to other people. */
  gather(
    d: { recipes: { all(): Recipe[]; allCooks(): CookLog[] }; plan: { range(a: number, b: number): PlanEntry[] }; pantry: { all(): PantryItem[] }; grocery: { all(): GroceryItem[] } },
    o: { files: FilePort; cacheDir: string; now: Date; app: string; options: CoquinaExportOptions; stores?: () => Readonly<Record<string, unknown>> | null },
  ): CoquinaExportJob {
    const out = `${o.cacheDir}/${CoquinaExport.folder}`;
    try {
      if (o.files.exists(out)) o.files.delete(out);
    } catch {
      // a file still open in a share target: kept, written beside
    }
    const recipes = d.recipes
      .all()
      .filter((r) => r.boxId === MY_BOX)
      .sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
      outPath: `${out}/${CoquinaBox.fileName(o.now)}`,
      app: o.app,
      exportedAt: o.now.getTime(),
      recipes,
      cooks: d.recipes.allCooks(),
      plan: o.options.plan ? d.plan.range(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) : null,
      pantry: o.options.pantry ? d.pantry.all() : null,
      grocery: o.options.grocery ? d.grocery.all() : null,
      stores: o.options.grocery && o.stores !== undefined ? o.stores() : null,
    };
  },

  /** Writes job. progress gets (recipes done, recipes, bytes so far) after each recipe; cancelled is asked between
   * recipes. Throws CoquinaExportCancelled after a cancel; nothing is left behind then, nor after a failure. */
  async write(
    files: FilePort,
    job: CoquinaExportJob,
    o: { progress?: (done: number, total: number, bytes: number) => void; cancelled?: () => boolean } & CoquinaPhotoSource = {},
  ): Promise<CoquinaWriteResult> {
    const part = `${job.outPath}.part`;
    try {
      if (files.exists(part)) files.delete(part);
    } catch {
      // overwritten below
    }
    const out = zipOutput(files, part);
    try {
      const result = await writeZip(files, job, o, out.write);
      out.done();
      files.rename(part, job.outPath);
      return result;
    } catch (e) {
      out.abort();
      throw e;
    }
  },
};

async function writeZip(
  files: FilePort,
  job: CoquinaExportJob,
  o: { progress?: (done: number, total: number, bytes: number) => void; cancelled?: () => boolean } & CoquinaPhotoSource,
  sink: (b: Uint8Array) => void,
): Promise<CoquinaWriteResult> {
    const zip = new StoredZip(new Date(job.exportedAt), sink);
    const exported = new Set(job.recipes.map((r) => r.id));
    const cooksOf = new Map<string, CookLog[]>();
    for (const c of job.cooks) {
      if (!exported.has(c.recipeId)) continue;
      if (!cooksOf.has(c.recipeId)) cooksOf.set(c.recipeId, []);
      cooksOf.get(c.recipeId)!.push(c);
    }
    const recipes: unknown[] = [];
    const cooks: unknown[] = [];
    let photos = 0;
    let photosMissing = 0;
    let cookPhotoNo = 0;
    const total = job.recipes.length;
    o.progress?.(0, total, 0);
    for (let i = 0; i < total; i++) {
      if (o.cancelled?.()) throw new CoquinaExportCancelled();
      const r = job.recipes[i]!;
      const rp = await photoEntry(files, zip, r.photo, r.photoRef, `photos/recipes/${i + 1}`, o.cloudPhoto);
      if (rp.added) photos++;
      if (rp.missing) photosMissing++;
      recipes.push(recipeToJson({ ...r, photo: rp.photo }));
      for (const c of cooksOf.get(r.id) ?? []) {
        const cp = c.photo === null ? { photo: null, added: false, missing: false } : await photoEntry(files, zip, c.photo, null, `photos/cooks/${++cookPhotoNo}`, undefined);
        if (cp.added) photos++;
        if (cp.missing) photosMissing++;
        cooks.push(cookLogToJson({ ...c, photo: cp.photo }));
      }
      o.progress?.(i + 1, total, zip.size);
      await breathe();
    }
    if (o.cancelled?.()) throw new CoquinaExportCancelled();
    const json = (name: string, value: unknown): void => zip.add(name, utf8.encode(kotlinJsonEncode(value)));
    json(CoquinaBox.recipesName, recipes);
    json(CoquinaBox.cooksName, cooks);
    const contents = ['recipes', 'cooks'];
    const counts: Record<string, number> = { recipes: recipes.length, cooks: cooks.length, photos };
    if (job.plan !== null) {
      json(CoquinaBox.planName, job.plan.map((e) => planEntryToJson(e)));
      contents.push('plan');
      counts['plan'] = job.plan.length;
    }
    if (job.pantry !== null) {
      json(CoquinaBox.pantryName, job.pantry.map((e) => pantryItemToJson(e)));
      contents.push('pantry');
      counts['pantry'] = job.pantry.length;
    }
    if (job.grocery !== null) {
      json(CoquinaBox.groceryName, job.grocery.map((e) => groceryItemToJson(e)));
      contents.push('grocery');
      counts['grocery'] = job.grocery.length;
    }
    if (job.stores !== null) {
      json(CoquinaBox.storesName, job.stores);
      contents.push('stores');
    }
    json(CoquinaBox.manifestName, {
      format: CoquinaBox.format,
      version: CoquinaBox.version,
      exportedAt: new Date(job.exportedAt).toISOString(),
      exportedAtMs: job.exportedAt,
      app: job.app,
      counts,
      contents,
    });
    const bytes = zip.finish();
    return { recipes: recipes.length, cooks: cooks.length, photos, photosMissing, bytes };
}

interface PhotoOut {
  /** What the recipe's `photo` says in the file. */
  readonly photo: string | null;
  readonly added: boolean;
  /** It had a photo that could not be put in. */
  readonly missing: boolean;
}

/** The photo as it goes into the file: a web link stays (any app can fetch it), a file on this phone goes in as
 * base.ext, and a photo only in the account's backup (ref) goes in from this phone's cache or a download. Anything else
 * that only meant something here is left out (the recipe keeps photoRef). */
async function photoEntry(
  files: FilePort,
  zip: StoredZip,
  photo: string | null,
  ref: string | null,
  base: string,
  cloudPhoto: ((ref: string) => Promise<string | null>) | undefined,
): Promise<PhotoOut> {
  const hasPhoto = photo !== null && !kotlinIsBlank(photo);
  if (hasPhoto && CoquinaBox.isWebPhoto(photo)) return { photo, added: false, missing: false };
  if (hasPhoto && !photoIsLocal(photo)) return { photo, added: false, missing: false }; // a bundled sample
  const local = hasPhoto ? photoFilePath(photo) : null;
  if (local !== null && addFile(files, zip, local, base)) return { photo: entryName(local, base), added: true, missing: false };
  if (ref !== null && !kotlinIsBlank(ref) && cloudPhoto !== undefined) {
    let cached: string | null = null;
    try {
      cached = await cloudPhoto(ref);
    } catch {
      cached = null;
    }
    if (cached !== null && addFile(files, zip, cached, base)) return { photo: entryName(cached, base), added: true, missing: false };
  }
  return { photo: null, added: false, missing: hasPhoto || (ref !== null && !kotlinIsBlank(ref)) };
}

function entryName(path: string, base: string): string {
  const slash = path.lastIndexOf('/');
  const dotAt = path.lastIndexOf('.');
  const dot = dotAt > slash ? path.substring(dotAt + 1).toLowerCase() : '';
  return `${base}.${PHOTO_EXTENSIONS.has(dot) ? dot : 'jpg'}`;
}

/** Puts the file at path into the zip as entryName(path, base): false when it is not there, empty or too big to import. */
function addFile(files: FilePort, zip: StoredZip, path: string, base: string): boolean {
  let bytes: Uint8Array | null;
  try {
    bytes = files.read(path);
  } catch {
    return false;
  }
  if (bytes === null || bytes.length < 1 || bytes.length > DEFAULT_IMPORT_LIMITS.maxPhotoBytes) return false;
  zip.add(entryName(path, base), bytes); // a write failure (a full disk) fails the export
  return true;
}
