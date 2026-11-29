// Port of CoquinaBoxWriter in coquina_flutter lib/importer/file/coquina_box.dart and services/export/coquina_export.dart
// (Todd's change 1.0.15): writes the .coquina export (layout in coquinaBox.ts) that CoquinaBoxReader reads back.
//
// TS differences: there is no deflater here, so every entry is STORED (pictures were stored in Dart too; the JSON is
// bigger than Dart's, and any zip reader opens it). The zip is built in memory and written through the FilePort in one
// go, and the writer yields to the event loop after each recipe so the screen can draw and Cancel can land.
import type { FilePort } from '../../data/filePort';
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
  readonly bytes: number;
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

/** A zip of STORED entries with UTF-8 names (general purpose bit 11), built in memory. */
class StoredZip {
  private readonly parts: Uint8Array[] = [];
  private readonly central: Uint8Array[] = [];
  private offset = 0;
  private count = 0;
  private readonly time: number;
  private readonly date: number;

  constructor(modified: Date) {
    this.time = (modified.getHours() << 11) | (modified.getMinutes() << 5) | Math.floor(modified.getSeconds() / 2);
    this.date = (Math.max(0, modified.getFullYear() - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();
  }

  add(name: string, data: Uint8Array): void {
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
    this.parts.push(local, data);
    this.central.push(c);
    this.offset += local.length + data.length;
    this.count++;
  }

  bytes(): Uint8Array {
    const cdSize = this.central.reduce((s, c) => s + c.length, 0);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, this.count, true);
    e.setUint16(10, this.count, true);
    e.setUint32(12, cdSize, true);
    e.setUint32(16, this.offset, true);
    const all = new Uint8Array(this.offset + cdSize + 22);
    let at = 0;
    for (const p of [...this.parts, ...this.central, end]) {
      all.set(p, at);
      at += p.length;
    }
    return all;
  }
}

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

  /** Writes job. progress gets (recipes done, recipes) after each recipe; cancelled is asked between recipes. Throws
   * CoquinaExportCancelled after a cancel; nothing is written then. */
  async write(files: FilePort, job: CoquinaExportJob, o: { progress?: (done: number, total: number) => void; cancelled?: () => boolean } = {}): Promise<CoquinaWriteResult> {
    const zip = new StoredZip(new Date(job.exportedAt));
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
    let cookPhotoNo = 0;
    const total = job.recipes.length;
    o.progress?.(0, total);
    for (let i = 0; i < total; i++) {
      if (o.cancelled?.()) throw new CoquinaExportCancelled();
      const r = job.recipes[i]!;
      const photo = photoEntry(files, zip, r.photo, `photos/recipes/${i + 1}`);
      if (CoquinaBox.isEntry(photo)) photos++;
      recipes.push(recipeToJson({ ...r, photo }));
      for (const c of cooksOf.get(r.id) ?? []) {
        const cp = c.photo === null ? null : photoEntry(files, zip, c.photo, `photos/cooks/${++cookPhotoNo}`);
        if (CoquinaBox.isEntry(cp)) photos++;
        cooks.push(cookLogToJson({ ...c, photo: cp }));
      }
      o.progress?.(i + 1, total);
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
    const bytes = zip.bytes();
    files.write(job.outPath, bytes);
    return { recipes: recipes.length, cooks: cooks.length, photos, bytes: bytes.length };
  },
};

/** The photo as it goes into the file: a web link stays, a file on this phone goes in as base.ext, anything else that only
 * meant something here is left out (the recipe keeps its backed-up copy, photoRef). */
function photoEntry(files: FilePort, zip: StoredZip, photo: string | null, base: string): string | null {
  if (photo === null || kotlinIsBlank(photo)) return null;
  if (CoquinaBox.isWebPhoto(photo)) return photo;
  if (!photoIsLocal(photo)) return photo; // a bundled sample
  const path = photoFilePath(photo);
  if (path === null) return null;
  try {
    const bytes = files.read(path);
    if (bytes === null || bytes.length < 1 || bytes.length > DEFAULT_IMPORT_LIMITS.maxPhotoBytes) return null;
    const slash = path.lastIndexOf('/');
    const dotAt = path.lastIndexOf('.');
    const dot = dotAt > slash ? path.substring(dotAt + 1).toLowerCase() : '';
    const name = `${base}.${PHOTO_EXTENSIONS.has(dot) ? dot : 'jpg'}`;
    zip.add(name, bytes);
    return name;
  } catch {
    return null;
  }
}
