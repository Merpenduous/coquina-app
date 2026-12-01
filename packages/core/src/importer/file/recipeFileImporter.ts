// Port of coquina_flutter lib/importer/file/recipe_file_importer.dart (Kotlin RecipeFileImporter.kt): opens any file,
// works out what it is from its CONTENT (the name only chooses words in a refusal), and reads the recipes.
//
// Deviation: the FilePort reads whole files, so the picked file is read once into memory and every stream is made
// over those bytes (Dart opens a FileInputStream each time). OutOfMemoryError has no JS form, so it is not caught.
import type { FilePort } from '../../data/filePort';
import { KotlinChar, kotlinLines, kotlinLowercase, kotlinTrimStart } from '../../kotlin/strings';
import { CoquinaBox, CoquinaBoxReader } from './coquinaBox';
import { HtmlFormats, type HtmlFormatsMarks } from './htmlFormats';
import { DEFAULT_IMPORT_LIMITS, ImportOutcomes, ImportSession, type ImportedRecipe, type ImportFormat, type ImportLimits, type ImportOutcome, type RefusalReason, type SkippedRecipe } from './importModel';
import { Budget, BudgetStream, ImportCancelled, ImportControl, ImportRefused, ItemRejected, StopReading } from './importSafety';
import { ByteArrayInputStream, GZIPInputStream, isIOException, useStream, type InputStream } from './javaIo';
import { JsonFormats } from './jsonFormats';
import { JsonDamaged, JsonPull } from './jsonPull';
import { MealieBackup } from './mealieBackup';
import { ImageSniff, Staging } from './photos';
import { PlanToEat } from './planToEat';
import { Ctx, Sink } from './recipeBuilder';
import { SafeZip, type ZipSource } from './safeZip';

/** A zip read piece by piece may be as big as a plain zip can describe (4 GiB); its entries keep their own limits. */
const MAX_ZIP_FILE_BYTES = 0xffffffff;
import { TextSource, Txt } from './safeText';
import { TextFormats } from './textFormats';
import { XmlFormats } from './xmlFormats';

interface Candidate {
  readonly format: ImportFormat;
  readonly unsure: boolean;
  readonly read: (sink: Sink) => ImportFormat | null;
}
const cand = (format: ImportFormat, read: (sink: Sink) => ImportFormat | null, unsure = false): Candidate => ({ format, read, unsure });

const TEXTUAL = new Set<RefusalReason>(['NO_RECIPES', 'UNKNOWN', 'DAMAGED', 'MASTERCOOK_MAC']);
const DAMAGED_FILE = 'The file is damaged.';
const afterLast = (s: string, c: string): string => {
  const i = s.lastIndexOf(c);
  return i < 0 ? s : s.substring(i + 1);
};
const startsWithIgnoreCase = (s: string, prefix: string): boolean => s.length >= prefix.length && s.substring(0, prefix.length).toLowerCase() === prefix.toLowerCase();

export interface RecipeFileImporterOptions {
  /** Read it as this instead of detecting (from ImportSession.alternatives, or PLAIN_TEXT). */
  readonly treatAs?: ImportFormat | null;
  readonly cancelled?: () => boolean;
  /** Recipes read so far. */
  readonly onProgress?: (n: number) => void;
}

/** Kotlin RecipeFileImporter. Never throws, never touches the network, writes only inside a private folder it makes under
 * workDir and deletes with the session. Candidates are tried in a fixed order; one that yields no recipes hands over to
 * the next, so an empty match never hides the right one. */
export class RecipeFileImporter {
  constructor(
    private readonly files: FilePort,
    readonly limits: ImportLimits = DEFAULT_IMPORT_LIMITS,
  ) {}

  /** path: a private copy (importCopy); it must stay in place until the session is closed. displayName: the picked
   * file's name, only for wording. */
  open(path: string, displayName: string, workDir: string, o: RecipeFileImporterOptions = {}): ImportOutcome {
    const staging = new Staging(this.files, workDir, this.limits);
    const run = new Run(this.files, this.limits, path, displayName, staging, o.treatAs ?? null, o.cancelled ?? (() => false), o.onProgress ?? (() => {}));
    let keep = false;
    try {
      const out = run.go();
      keep = out.kind === 'Ready';
      return out;
    } catch (e) {
      if (e instanceof ImportCancelled) return ImportOutcomes.cancelled;
      if (e instanceof ImportRefused) return ImportOutcomes.refused(e.reason, e.detail, run.readableText && TEXTUAL.has(e.reason));
      if (e instanceof StopReading) return ImportOutcomes.refused('LIMIT', e.why);
      if (e instanceof ItemRejected) return ImportOutcomes.refused('LIMIT', e.message);
      if (e instanceof RangeError) return ImportOutcomes.refused('LIMIT');
      return ImportOutcomes.refused('DAMAGED');
    } finally {
      if (!keep) run.discard();
    }
  }
}

class Run {
  private readonly budget: Budget;
  private readonly ctx: Ctx;
  private readonly ext: string;
  private bytes: Uint8Array = new Uint8Array(0);
  private zip: SafeZip | null = null;
  readableText = false;
  private readonly fileWarnings: string[] = [];
  /** Files of a zip that could not even be looked at: they stand in for nothing, so they are named. */
  private readonly unread = new Map<string, string>();
  private unsafe: ImportRefused | null = null;

  constructor(
    private readonly files: FilePort,
    private readonly limits: ImportLimits,
    private readonly path: string,
    private readonly name: string,
    private readonly staging: Staging,
    private readonly treatAs: ImportFormat | null,
    cancelled: () => boolean,
    onProgress: (n: number) => void,
  ) {
    this.budget = new Budget(limits, cancelled);
    this.ctx = new Ctx(limits, this.budget, staging, onProgress);
    const dot = name.lastIndexOf('.');
    this.ext = dot < 0 ? '' : kotlinLowercase(name.substring(dot + 1));
  }

  discard(): void {
    try {
      this.zip?.close();
    } catch {
      // runCatching
    }
    try {
      this.staging.close();
    } catch {
      // runCatching
    }
  }

  go(): ImportOutcome {
    this.budget.check();
    if (!this.files.exists(this.path) || this.files.isDirectory(this.path)) throw new ImportRefused('DAMAGED');
    // A zip is read piece by piece where the phone can (a Coquina export with every photo can be bigger than a whole
    // read should ever load); everything else, and every zip where it can't, is read whole as before.
    const reader = this.files.openRead?.(this.path) ?? null;
    if (reader !== null) {
      const zipped = this.zipFromReader(reader);
      if (zipped !== null) return zipped;
    }
    const size = this.files.size?.(this.path);
    if (size !== undefined && size > this.limits.maxFileBytes) throw new ImportRefused('TOO_BIG');
    const all = this.files.read(this.path);
    if (all === null) throw new ImportRefused('DAMAGED');
    if (all.length === 0) throw new ImportRefused('EMPTY');
    if (all.length > this.limits.maxFileBytes) throw new ImportRefused('TOO_BIG');
    this.bytes = all;
    const head = all.subarray(0, 64);
    this.refuseKnown(head);
    let found: Candidate[];
    if (Run.isZip(head)) {
      return this.fromZip(SafeZip.openBytes(all, this.budget, this.limits));
    } else if (this.ext === CoquinaBox.extension) {
      // Named .coquina but not a zip at all: cut short or damaged.
      throw new ImportRefused('DAMAGED');
    } else if (Run.isGzip(head)) {
      found = this.gzipCandidates();
    } else {
      found = this.textCandidates(new TextSource(() => this.raw()), null);
    }
    return this.choose(found);
  }

  /** The outcome for a zip read through reader, or null (reader closed) when the file is not a zip. */
  private zipFromReader(reader: ZipSource): ImportOutcome | null {
    let head: Uint8Array;
    try {
      if (reader.length === 0) throw new ImportRefused('EMPTY');
      head = new Uint8Array(Math.min(64, reader.length));
      reader.readAt(head, 0, head.length, 0);
      if (!Run.isZip(head)) {
        reader.close?.();
        return null;
      }
      if (reader.length > MAX_ZIP_FILE_BYTES) throw new ImportRefused('TOO_BIG');
      this.refuseKnown(head);
    } catch (e) {
      reader.close?.();
      throw e;
    }
    this.bytes = head;
    return this.fromZip(SafeZip.openSource(reader, this.budget, this.limits));
  }

  private fromZip(zip: SafeZip): ImportOutcome {
    this.zip = zip;
    // Todd's change (1.0.15): Coquina's own export is read natively, by its manifest (whatever the file is called).
    if (this.treatAs === null || this.treatAs === 'COQUINA') {
      const manifest = CoquinaBoxReader.manifestOf(zip);
      if (manifest !== null) return ImportOutcomes.ready(CoquinaBoxReader.read(zip, manifest, this.staging, this.limits, this.files));
      if (this.ext === CoquinaBox.extension) throw new ImportRefused('DAMAGED');
    }
    return this.choose(this.zipCandidates(zip));
  }

  private raw(): InputStream {
    return new BudgetStream(new ByteArrayInputStream(this.bytes), this.budget, this.limits, this.limits.maxFileBytes);
  }

  private choose(all: Candidate[]): ImportOutcome {
    const treatAs = this.treatAs;
    const picked = treatAs === null ? all : all.filter((it) => it.format === treatAs || Run.sameFamily(it.format, treatAs));
    let why: ImportRefused | null = null;
    let damaged = false;
    let skipped: readonly SkippedRecipe[] = [];
    for (let i = 0; i < picked.length; i++) {
      const c = picked[i]!;
      const sink = new Sink(this.ctx);
      let format: ImportFormat | null = null;
      let stopped = false;
      try {
        format = c.read(sink);
      } catch (e) {
        if (e instanceof StopReading) {
          if (sink.recipes.length === 0) throw new ImportRefused('LIMIT', e.why);
          sink.warn(e.why);
          stopped = true;
        } else if (e instanceof ImportRefused) {
          // A limit or an unsafe file is an answer for the whole file. Damage may only mean "not this format".
          if (e.reason !== 'DAMAGED') throw e;
          if (sink.recipes.length > 0) {
            sink.warn(`The file is damaged after recipe ${sink.recipes.length}, so anything later is missing.`);
            stopped = true;
          } else if (c.unsure) {
            throw e;
          } else {
            why ??= e;
          }
        } else if (e instanceof ImportControl) {
          throw e;
        } else if (e instanceof ItemRejected) {
          throw new ImportRefused('LIMIT', e.message);
        } else if (isIOException(e)) {
          if (sink.recipes.length > 0) sink.warn(`The file is damaged after recipe ${sink.recipes.length}, so anything later is missing.`);
          damaged = damaged || !(e instanceof JsonDamaged);
          stopped = sink.recipes.length > 0;
        } else {
          throw e;
        }
      }
      if (sink.recipes.length === 0) {
        if (skipped.length === 0) skipped = sink.skipped;
        this.staging.dropBlobs();
        continue;
      }
      const f: ImportFormat = format ?? (stopped ? sink.recipes[0]!.format : c.format);
      const unsure = c.unsure || f === 'WEB_PAGE' || f === 'PLAIN_TEXT';
      const sinkSkippedNames = new Set(sink.skipped.map((it) => it.name));
      const alternatives: ImportFormat[] =
        treatAs !== null
          ? []
          : [...new Set(picked.slice(i + 1).filter((it) => !it.unsure || it.format === 'PLAIN_TEXT').map((it) => it.format))].filter((it) => it !== f && !Run.sameFamily(it, f));
      const recipes: ImportedRecipe[] = [...sink.recipes];
      return ImportOutcomes.ready(
        new ImportSession(
          f,
          unsure && treatAs === null ? 'UNSURE' : 'SURE',
          recipes,
          [...this.fileWarnings, ...sink.warnings],
          [...sink.skipped, ...[...this.unread].filter(([k]) => !sinkSkippedNames.has(k)).map(([name, reason]) => ({ name, reason }))],
          alternatives,
          this.zip,
          this.staging,
          this.limits,
          this.files,
          ImageSniff,
          { chosen: treatAs !== null },
        ),
      );
    }
    if (this.unsafe !== null) throw this.unsafe;
    if (why !== null) throw why;
    // Recognised, but every recipe in it was unreadable: say the first reason.
    const first = skipped[0];
    if (first !== undefined) throw new ImportRefused('NO_RECIPES', `${skipped.length} left out. ${first.reason}`);
    if (damaged) throw new ImportRefused('DAMAGED');
    throw new ImportRefused(all.some((it) => !it.unsure) ? 'NO_RECIPES' : this.unknownReason());
  }

  private static sameFamily(a: ImportFormat, b: ImportFormat): boolean {
    const json = new Set<ImportFormat>(['SCHEMA_ORG', 'RECIPE_SAGE', 'WEB_PAGE']);
    return a === b || (json.has(a) && json.has(b));
  }

  // ---- what it cannot be --------------------------------------------------------------------------------

  private static isZip(h: Uint8Array): boolean {
    return h.length > 4 && h[0] === 0x50 && h[1] === 0x4b && (h[2] === 3 || h[2] === 5 || h[2] === 7);
  }

  private static isGzip(h: Uint8Array): boolean {
    return h.length > 2 && h[0] === 0x1f && h[1] === 0x8b;
  }

  private refuseKnown(h: Uint8Array): void {
    let s = ''; // ISO-8859-1
    for (const b of h) s += String.fromCharCode(b);
    const no = (r: RefusalReason): never => {
      throw new ImportRefused(r);
    };
    if (s.startsWith('SQLite format 3')) no('DATABASE');
    if (s.length > 19 && (s.startsWith('Standard Jet DB', 4) || s.startsWith('Standard ACE DB', 4))) no(this.ext === 'lcb' ? 'LIVING_COOKBOOK_BACKUP' : 'DATABASE');
    if (
      s.startsWith('%PDF') ||
      ImageSniff.isImage(h) ||
      s.startsWith('ÐÏ\u0011à') ||
      s.startsWith('7z¼¯') ||
      s.startsWith('Rar!') ||
      s.startsWith('MZ\u0090') ||
      s.startsWith('\u007FELF') ||
      s.startsWith('ID3')
    ) {
      switch (this.ext) {
        case 'mz2':
          no('MZ2');
          break;
        case 'lcb':
          no('LIVING_COOKBOOK_BACKUP');
          break;
        case 'crb':
          no('BIG_OVEN');
          break;
        default:
          no('NOT_RECIPES');
      }
    }
  }

  private unknownReason(): RefusalReason {
    switch (this.ext) {
      case 'mz2':
        return 'MZ2';
      case 'lcb':
        return 'LIVING_COOKBOOK_BACKUP';
      case 'crb':
        return 'BIG_OVEN';
      default:
        return 'UNKNOWN';
    }
  }

  // ---- zip ----------------------------------------------------------------------------------------------

  private static depth(n: string): number {
    let d = 0;
    for (const ch of n) if (ch === '/') d++;
    return d;
  }

  private static base(n: string): string {
    return kotlinLowercase(afterLast(n, '/'));
  }

  private static mediaName(n: string): boolean {
    const b = Run.base(n);
    return ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.html', '.htm', '.json', '.css', '.js'].some((it) => b.endsWith(it));
  }

  private zipCandidates(zip: SafeZip): Candidate[] {
    const names = zip.names;
    const out: Candidate[] = [];
    const heads = new Map<string, Uint8Array>();
    const base = Run.base;
    const depth = Run.depth;
    const isPaprikaName = (n: string): boolean => base(n).endsWith('.paprikarecipe');
    const head = (n: string): Uint8Array => {
      let h = heads.get(n);
      if (h === undefined) {
        const got = zip.head(n, 8);
        if (got !== null) h = got;
        else {
          if (!isPaprikaName(n)) this.unreadOf(n, DAMAGED_FILE);
          h = new Uint8Array(0);
        }
        heads.set(n, h);
      }
      return h;
    };
    const src = (n: string): TextSource => new TextSource(() => zip.open(n));
    const limits = this.limits;

    // 1. Mealie backup
    const db = names.find((it) => base(it) === 'database.json' && depth(it) <= 1);
    if (db !== undefined) out.push(cand('MEALIE', (it) => (MealieBackup.read(zip, db, it) ? 'MEALIE' : null)));
    // 2. Paprika
    const gz = names.filter((it) => !Run.mediaName(it) && (Run.isGzip(head(it)) || isPaprikaName(it)));
    if (gz.length > 0) {
      out.push(
        cand('PAPRIKA', (sink) => {
          for (const n of gz) JsonFormats.paprikaGzip(() => zip.open(n, limits.maxPaprikaEntryBytes), sink, n);
          return 'PAPRIKA';
        }),
      );
    }
    // 3. Tandoor
    const inner = names.filter((it) => {
      if (Run.mediaName(it) || !Run.isZip(head(it))) return false;
      const b = base(it);
      return !(b.endsWith('.docx') || b.endsWith('.xlsx') || b.endsWith('.jar'));
    });
    if (inner.length > 0 || names.some((it) => base(it) === 'recipe.json')) {
      out.push(
        cand('TANDOOR', (it) => {
          JsonFormats.tandoorZip(zip, inner, it);
          return 'TANDOOR';
        }),
      );
    }
    // 4. FDXZ
    const data = names.find((it) => base(it) === 'data.xml' && depth(it) <= 1);
    if (data !== undefined) out.push(cand('LIVING_COOKBOOK', (it) => (XmlFormats.fdx(src(data), zip, it) ? 'LIVING_COOKBOOK' : null)));
    // 5, 6. Recipe Keeper, Copy Me That: the same file name, so only the markup tells them apart.
    const html = names.filter((it) => base(it).endsWith('.html') || base(it).endsWith('.htm'));
    const near = html
      .filter((it) => depth(it) <= 1)
      .map((it, i) => [it, depth(it), base(it) === 'recipes.html' ? 0 : 1, i] as const)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[3] - b[3])
      .map((x) => x[0])
      .slice(0, 50);
    const noMarks: HtmlFormatsMarks = { recipeKeeper: false, copyMeThat: false, jsonLd: false, html: false };
    const marks = new Map<string, HtmlFormatsMarks>();
    for (const it of near) marks.set(it, this.probe(it, noMarks, () => HtmlFormats.marks(src(it), this.ctx)));
    const rk = near.filter((it) => marks.get(it)!.recipeKeeper);
    if (rk.length > 0) {
      out.push(
        cand('RECIPE_KEEPER', (sink) => {
          for (const n of rk) this.each(sink, n, () => HtmlFormats.recipeKeeper(src(n), zip, n, sink));
          return 'RECIPE_KEEPER';
        }),
      );
    }
    const cmt = near.filter((it) => marks.get(it)!.copyMeThat);
    if (cmt.length > 0) {
      out.push(
        cand('COPY_ME_THAT', (sink) => {
          for (const n of cmt) this.each(sink, n, () => HtmlFormats.copyMeThat(src(n), zip, n, sink));
          return 'COPY_ME_THAT';
        }),
      );
    }
    // 7. Mealie recipe export
    const mealie = JsonFormats.mealieEntries(zip);
    if (mealie.length > 0) {
      out.push(
        cand('MEALIE', (it) => {
          JsonFormats.mealieZip(zip, mealie, it);
          return 'MEALIE';
        }),
      );
    }
    // 8. MasterCook (an MZ2 that really is a zip of MX2)
    const xml = names.filter((n) => ['.mx2', '.mz2', '.xml'].some((it) => base(n).endsWith(it)) && !Run.isZip(head(n))).slice(0, 200);
    const mx2 = xml.filter((n) => this.probe(n, false, () => XmlFormats.root(src(n), this.ctx) === 'mx2'));
    if (mx2.length > 0) {
      out.push(
        cand('MASTERCOOK_MX2', (sink) => {
          for (const n of mx2) this.each(sink, n, () => XmlFormats.mx2(src(n), sink));
          return 'MASTERCOOK_MX2';
        }),
      );
    }
    // Loose FDX files in a zip
    const fdx = names.filter((it) => base(it).endsWith('.fdx'));
    if (fdx.length > 0) {
      out.push(
        cand('LIVING_COOKBOOK', (sink) => {
          for (const n of fdx) this.each(sink, n, () => XmlFormats.fdx(src(n), zip, sink));
          return 'LIVING_COOKBOOK';
        }),
      );
    }
    // 9. Plan to Eat
    const csv = names.filter((it) => base(it).endsWith('.csv') || base(it).endsWith('.txt'));
    const pte = csv.filter((n) => this.probe(n, false, () => PlanToEat.delimiter(src(n).head()) !== null));
    if (pte.length > 0) {
      out.push(
        cand('PLAN_TO_EAT', (sink) => {
          for (const n of pte) this.each(sink, n, () => PlanToEat.read(src(n), sink));
          return 'PLAN_TO_EAT';
        }),
      );
    }
    // 10. Recipe data
    const json = names.filter((it) => base(it).endsWith('.json') || base(it).endsWith('.jsonld'));
    if (json.length > 0) {
      out.push(
        cand('SCHEMA_ORG', (sink) => {
          let f: ImportFormat | null = null;
          for (const n of json) {
            this.each(sink, n, () => {
              const got = JsonFormats.file(src(n), sink);
              if (got !== null) f ??= got;
            });
          }
          return f;
        }),
      );
    }
    if (html.length > 0) {
      out.push(
        cand('SCHEMA_ORG', (sink) => {
          let f: ImportFormat | null = null;
          for (const n of html) {
            this.each(sink, n, () => {
              const got = HtmlFormats.page(src(n), sink, false);
              if (got !== null) f ??= got;
            });
          }
          return f;
        }),
      );
    }
    if (!out.some((it) => it.format !== 'SCHEMA_ORG' && it.format !== 'TANDOOR')) {
      // 11, 12. Known and not readable
      if (names.some((it) => base(it).endsWith('.mdb'))) throw new ImportRefused('LIVING_COOKBOOK_BACKUP');
      if (names.some((it) => it === '[Content_Types].xml' || it === 'AndroidManifest.xml' || it === 'mimetype' || it === 'META-INF/container.xml' || it === 'META-INF/MANIFEST.MF')) {
        throw new ImportRefused('NOT_RECIPES');
      }
    }
    // 13. Text files: archives of recipes, then plain text
    const text = names.filter((n) => ['.txt', '.mmf', '.mxp', '.mm', '.text', '.md'].some((it) => base(n).endsWith(it)));
    if (text.length > 0) {
      out.push(
        cand('MEAL_MASTER', (sink) => {
          let f: ImportFormat | null = null;
          for (const n of text) {
            this.each(sink, n, () => {
              const s = src(n);
              const scan = TextFormats.scan(s, this.ctx);
              if (scan.mealMaster || scan.mxp || scan.headerless) {
                const got = TextFormats.records(s, sink, scan.headerless).values().next();
                if (!got.done) f ??= got.value;
              }
            });
          }
          return f;
        }),
      );
      out.push(
        cand(
          'PLAIN_TEXT',
          (sink) => {
            for (const n of text) {
              this.each(sink, n, () => {
                const s = src(n);
                if (!s.looksBinary) TextFormats.plain(s, sink, afterLast(n, '/'));
              });
            }
            return 'PLAIN_TEXT';
          },
          true,
        ),
      );
    }
    return out;
  }

  private unreadOf(n: string, why: string): void {
    if (this.unread.size < this.limits.maxWarnings) {
      const k = Txt.line(afterLast(n, '/'), 120);
      if (!this.unread.has(k)) this.unread.set(k, why);
    }
  }

  /** Is n of this kind? A file that can't be looked at is not, and is named; only the whole zip's limits stop. */
  private probe<T>(n: string, no: T, block: () => T): T {
    try {
      return block();
    } catch (e) {
      if (e instanceof ImportRefused) {
        if (!e.oneFileOnly) throw e;
        if (e.reason === 'UNSAFE_XML') this.unsafe ??= e;
        this.unreadOf(n, Run.reasonOf(e));
        return no;
      }
      if (e instanceof ImportControl) throw e;
      if (e instanceof ItemRejected) {
        this.unreadOf(n, e.message || Sink.unreadable);
        return no;
      }
      if (isIOException(e)) {
        this.unreadOf(n, DAMAGED_FILE);
        return no;
      }
      throw e;
    }
  }

  private static reasonOf(e: ImportRefused): string {
    switch (e.reason) {
      case 'UNSAFE_XML':
        return 'It defines its own XML entities, so it was not opened.';
      case 'DAMAGED':
        return DAMAGED_FILE;
      default:
        return 'It is too big.';
    }
  }

  /** One bad file in the zip does not stop the others. */
  private each(sink: Sink, name: string, block: () => void): void {
    this.budget.check();
    const before = sink.recipes.length;
    const short = afterLast(name, '/');
    try {
      block();
    } catch (e) {
      if (e instanceof ImportRefused) {
        if (!e.oneFileOnly) throw e;
        if (e.reason === 'UNSAFE_XML') this.unsafe ??= e;
        sink.skip(short, Run.reasonOf(e));
      } else if (e instanceof JsonDamaged) {
        sink.skip(short, DAMAGED_FILE);
      } else if (e instanceof ItemRejected) {
        sink.skip(short, e.message || Sink.unreadable);
      } else if (isIOException(e)) {
        sink.skip(short, sink.recipes.length === before ? Sink.unreadable : 'The file is damaged, so its last part is missing.');
      } else {
        throw e;
      }
    }
  }

  // ---- gzip ---------------------------------------------------------------------------------------------

  private gzipCandidates(): Candidate[] {
    let head: Uint8Array;
    try {
      head = useStream(new GZIPInputStream(new ByteArrayInputStream(this.bytes)), (it) => SafeZip.readUpTo(it, 4));
    } catch (e) {
      if (isIOException(e)) throw new ImportRefused('DAMAGED');
      throw e;
    }
    // One layer only.
    if (Run.isGzip(head) || (head.length > 2 && head[0] === 0x50 && head[1] === 0x4b)) throw new ImportRefused('UNKNOWN', 'nested archive');
    return [
      cand('PAPRIKA', (sink) => {
        JsonFormats.paprikaGzip(() => this.raw(), sink, this.name);
        return 'PAPRIKA';
      }),
    ];
  }

  // ---- text ---------------------------------------------------------------------------------------------

  private isJson(src: TextSource): boolean {
    try {
      return useStream(src.reader(), (r) => {
        const p = new JsonPull(r, this.limits, null);
        p.skip();
        return p.peekChar() === null;
      });
    } catch (e) {
      if (e instanceof JsonDamaged) return false;
      throw e;
    }
  }

  private textCandidates(src: TextSource, entry: string | null): Candidate[] {
    if (src.looksBinary) throw new ImportRefused(this.unknownReason());
    this.readableText = true;
    if (src.guessed) this.fileWarnings.push("This file isn't in a standard encoding. Check accents and fractions.");
    const head = src.head();
    let firstAt = -1;
    for (let i = 0; i < head.length; i++) {
      if (!KotlinChar.isWhitespace(head.charCodeAt(i))) {
        firstAt = i;
        break;
      }
    }
    if (firstAt < 0) throw new ImportRefused('EMPTY');
    const first = head[firstAt]!;
    const out: Candidate[] = [];

    if (first === '{' || first === '[') {
      out.push(cand('SCHEMA_ORG', (it) => JsonFormats.file(src, it)));
      // Data that holds no recipe is not a recipe in words either.
      const firstLine = kotlinLines(kotlinTrimStart(head))[0] ?? '';
      if (startsWithIgnoreCase(firstLine, '{ Exported from MasterCook Mac')) throw new ImportRefused('MASTERCOOK_MAC');
    }
    // "<3 Grandma's cake" is words.
    const trimmed = kotlinTrimStart(head);
    const tag = first === '<' && trimmed.length > 1 && (KotlinChar.isLetter(trimmed.charCodeAt(1)) || '!?/_'.includes(trimmed[1]!));
    if (tag) {
      const root = XmlFormats.root(src, this.ctx);
      if (root === 'mx2') out.push(cand('MASTERCOOK_MX2', (it) => (XmlFormats.mx2(src, it) ? 'MASTERCOOK_MX2' : null)));
      else if (root === 'fdx' || root === 'fdxz' || root === 'hixz') out.push(cand('LIVING_COOKBOOK', (it) => (XmlFormats.fdx(src, null, it) ? 'LIVING_COOKBOOK' : null)));
      else if (root !== null && root.startsWith('bigoven')) throw new ImportRefused('BIG_OVEN');
    }
    const markup = tag && out.length === 0;
    if (markup) {
      const m = HtmlFormats.marks(src, this.ctx);
      if (m.recipeKeeper) {
        out.push(
          cand('RECIPE_KEEPER', (it) => {
            HtmlFormats.recipeKeeper(src, null, entry, it);
            return 'RECIPE_KEEPER';
          }),
        );
      }
      if (m.copyMeThat) {
        out.push(
          cand('COPY_ME_THAT', (it) => {
            HtmlFormats.copyMeThat(src, null, entry, it);
            return 'COPY_ME_THAT';
          }),
        );
      }
      if (m.jsonLd || m.html) out.push(cand('SCHEMA_ORG', (it) => HtmlFormats.page(src, it, true), !m.jsonLd));
    } else if (out.length === 0) {
      if (TextFormats.isMasterCookMac(kotlinLines(trimmed)[0]!)) throw new ImportRefused('MASTERCOOK_MAC');
      const scan = TextFormats.scan(src, this.ctx);
      if (scan.mealMaster || scan.mxp || scan.headerless) {
        out.push(
          cand(scan.mxp ? 'MASTERCOOK_MXP' : 'MEAL_MASTER', (it) => {
            const got = TextFormats.records(src, it, scan.headerless).values().next();
            return got.done ? null : got.value;
          }),
        );
      }
      if (PlanToEat.delimiter(head) !== null) out.push(cand('PLAN_TO_EAT', (it) => (PlanToEat.read(src, it) ? 'PLAN_TO_EAT' : null)));
    }
    // Words are only ever taken as a recipe when nothing else fits, or when the person says so.
    if (this.treatAs === 'PLAIN_TEXT' || (!tag && first !== '{' && out.length === 0) || (!tag && out.some((it) => it.format === 'MEAL_MASTER' || it.format === 'MASTERCOOK_MXP')) || first === '[') {
      out.push(
        cand(
          'PLAIN_TEXT',
          (it) => {
            if (this.treatAs === null && first === '[' && this.isJson(src)) return null;
            TextFormats.plain(src, it, this.name);
            return 'PLAIN_TEXT';
          },
          true,
        ),
      );
    }
    if (out.length === 0) throw new ImportRefused(this.unknownReason());
    return out;
  }
}
