// Family box recipes kept on the phone (Todd, 2026-12-02: "it's taking a long time to load stuff", opening a recipe in
// the family box). A family recipe comes only from the server (familyBoxRecipe), so every open waited for that call,
// cold start and all, on a blank page with a spinner. Now the copy each open fetched is kept in the cache folder
// (cacheDir/family-recipes/<familyId>/<id>.json): the next open shows it at once, and the same one call made on every
// open (no new reads) brings the page up to date if someone changed the recipe meanwhile. A change of account empties
// the folder, as it does the family box photos.
import { FileText, type FilePort } from '../data/filePort';
import { TidyRecords, type TidyRecord } from '../tidy/tidyMarks';

/** One family recipe as the server handed it out: its Firestore fields and its Tidy up flags. */
export interface CachedBoxRecipe {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly tidy: TidyRecord | null;
}

const ID = /^[0-9a-f]{24}$/;
const FID = /^[A-Za-z0-9_-]{1,128}$/;
/** Kept in memory for this run (the files stay); the oldest go first. */
const MEMORY_MAX = 200;

export class FamilyRecipeCache {
  static readonly dirName = 'family-recipes';
  private readonly mem = new Map<string, CachedBoxRecipe | null>();

  /** dir = the cache folder (cacheDir/family-recipes); null keeps them in memory only. */
  constructor(
    private readonly files: FilePort | null,
    private readonly dir: string | null,
  ) {}

  private fileOf(fid: string, id: string): string | null {
    return this.files === null || this.dir === null ? null : `${this.dir}/${fid}/${id}.json`;
  }

  private remember(k: string, v: CachedBoxRecipe | null): void {
    this.mem.delete(k);
    this.mem.set(k, v);
    while (this.mem.size > MEMORY_MAX) this.mem.delete(this.mem.keys().next().value as string);
  }

  /** The copy kept from the last time this recipe was opened, or null. Never calls the server. */
  get(fid: string, id: string): CachedBoxRecipe | null {
    if (!FID.test(fid) || !ID.test(id)) return null;
    const k = `${fid}/${id}`;
    if (this.mem.has(k)) return this.mem.get(k) ?? null;
    let got: CachedBoxRecipe | null = null;
    const f = this.fileOf(fid, id);
    if (f !== null) {
      try {
        const t = FileText.read(this.files!, f);
        const j: unknown = t === null ? null : JSON.parse(t);
        const o = j !== null && typeof j === 'object' ? (j as Record<string, unknown>) : null;
        const fields = o?.['fields'];
        if (fields !== null && typeof fields === 'object' && !Array.isArray(fields)) got = { fields: fields as Record<string, unknown>, tidy: TidyRecords.parse(o?.['tidy']) };
      } catch {
        got = null; // unreadable: fetched again
      }
    }
    this.remember(k, got);
    return got;
  }

  /** Keeps what the server just handed out. */
  put(fid: string, id: string, v: CachedBoxRecipe): void {
    if (!FID.test(fid) || !ID.test(id)) return;
    this.remember(`${fid}/${id}`, v);
    const f = this.fileOf(fid, id);
    if (f === null) return;
    try {
      FileText.writeAtomic(this.files!, f, JSON.stringify({ fields: v.fields, tidy: v.tidy === null ? null : TidyRecords.toJson(v.tidy) }));
    } catch {
      // kept in memory for this run
    }
  }

  /** Gone from the box (or changed by this phone): the next open waits for the server. */
  drop(fid: string, id: string): void {
    if (!FID.test(fid) || !ID.test(id)) return;
    this.remember(`${fid}/${id}`, null);
    const f = this.fileOf(fid, id);
    try {
      if (f !== null && this.files!.exists(f)) this.files!.delete(f);
    } catch {
      // the next fetch writes over it
    }
  }

  /** Another account signed in (or signed out): nothing of the last one's families stays. */
  clear(): void {
    this.mem.clear();
    try {
      if (this.files !== null && this.dir !== null && this.files.exists(this.dir)) this.files.delete(this.dir);
    } catch {
      // the cache folder is the system's to clear too
    }
  }
}
