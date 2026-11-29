// Port of coquina_flutter lib/importer/file/import_model.dart (Kotlin ImportModel.kt): what an import found, and the
// limits it is read within. Files are plain paths on a FilePort (Dart's dart:io File).
import type { FilePort } from '../../data/filePort';
import type { CookLog } from '../../data/repositories';
import type { GroceryItem, PantryItem, Recipe } from '../../model/models';
import type { PlanEntry } from '../../model/plan';
import type { RecipeKeeperRecipe } from '../recipekeeper/recipeKeeper';
import type { ImageSniffApi, StagingApi } from './photos';
import type { SafeZipApi } from './safeZip';

export type ImportFormat =
  | 'RECIPE_KEEPER' | 'PAPRIKA' | 'RECIPE_SAGE' | 'SCHEMA_ORG' | 'TANDOOR' | 'MEALIE' | 'MEAL_MASTER' | 'PLAN_TO_EAT'
  | 'COPY_ME_THAT' | 'MASTERCOOK_MXP' | 'MASTERCOOK_MX2' | 'LIVING_COOKBOOK' | 'COQUINA' | 'WEB_PAGE' | 'PLAIN_TEXT';

/** [wire, label, tested] in declaration order. tested false = built from published descriptions, no real export seen. */
const FORMATS: readonly (readonly [ImportFormat, string, boolean])[] = [
  ['RECIPE_KEEPER', 'Recipe Keeper', true],
  ['PAPRIKA', 'Paprika', true],
  ['RECIPE_SAGE', 'RecipeSage', true],
  ['SCHEMA_ORG', 'a recipe page or recipe data file', true],
  ['TANDOOR', 'Tandoor', true],
  ['MEALIE', 'Mealie', false],
  ['MEAL_MASTER', 'Meal-Master', true],
  ['PLAN_TO_EAT', 'Plan to Eat', true],
  ['COPY_ME_THAT', 'Copy Me That', false],
  ['MASTERCOOK_MXP', 'MasterCook', false],
  ['MASTERCOOK_MX2', 'MasterCook (MX2)', false],
  ['LIVING_COOKBOOK', 'Living Cookbook', false],
  // Todd's change (1.0.15): Coquina's own export (Settings > Export my recipes), read natively, everything kept.
  ['COQUINA', 'a Coquina export', true],
  // A web page with no recipe data in it: the recipe is a guess.
  ['WEB_PAGE', 'a saved web page', true],
  ['PLAIN_TEXT', 'plain text', true],
];

export const ImportFormats = {
  values: FORMATS.map((f) => f[0]) as readonly ImportFormat[],
  label: (f: ImportFormat): string => FORMATS.find((x) => x[0] === f)![1],
  tested: (f: ImportFormat): boolean => FORMATS.find((x) => x[0] === f)![2],
  untested: 'Not tested with a real export yet',
  /** Shown beside the app name, or null. */
  testedNote: (f: ImportFormat): string | null => (ImportFormats.tested(f) ? null : ImportFormats.untested),
  fromWire: (wire: string): ImportFormat | null => FORMATS.find((x) => x[0] === wire)?.[0] ?? null,
};

/** Kotlin ImportLimits. Every number is a judgement call: far above a real box, well below what hurts a phone. */
export interface ImportLimits {
  readonly maxFileBytes: number;
  /** Inflated bytes over every level (zip, zip in zip, gzip in zip) of one import. */
  readonly maxInflatedBytes: number;
  /** Entries over every level. */
  readonly maxEntries: number;
  readonly maxCentralDirectoryBytes: number;
  /** One text / JSON / XML / HTML entry inside a zip. Read as a stream, so this is not memory. */
  readonly maxEntryBytes: number;
  /** One Paprika recipe: its photos are text inside it. */
  readonly maxPaprikaEntryBytes: number;
  /** An HTML page with no recipe blocks is held in memory. */
  readonly maxHtmlPageBytes: number;
  readonly maxHtmlTags: number;
  /** Inflated : compressed, only looked at once ratioFloorBytes came out. */
  readonly maxRatio: number;
  readonly ratioFloorBytes: number;
  readonly maxPhotoBytes: number;
  readonly maxPhotoPixels: number;
  /** Pictures written to the private work folder by one import. */
  readonly maxStagedBytes: number;
  readonly maxPhotosPerRecipe: number;
  readonly maxRecipes: number;
  readonly maxTotalChars: number;
  readonly maxRecipeChars: number;
  readonly maxIngredients: number;
  readonly maxSteps: number;
  readonly maxIngredientChars: number;
  readonly maxStepChars: number;
  readonly maxFieldChars: number;
  readonly maxTitleChars: number;
  readonly maxLineChars: number;
  readonly maxTags: number;
  readonly maxJsonDepth: number;
  readonly maxJsonNodes: number;
  /** A longer JSON / XML string is a picture (kept on disk) or is cut. */
  readonly maxStringChars: number;
  readonly maxTableRows: number;
  readonly maxPlainTextBytes: number;
  readonly maxWarnings: number;
  /** The last resort: what was read by then is kept. */
  readonly maxSeconds: number;
  readonly maxPlainTextLines: number;
}

export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxFileBytes: 250 * 2 ** 20,
  maxInflatedBytes: 2 ** 30,
  maxEntries: 10000,
  maxCentralDirectoryBytes: 8 * 2 ** 20,
  maxEntryBytes: 100 * 2 ** 20,
  maxPaprikaEntryBytes: 40 * 2 ** 20,
  maxHtmlPageBytes: 10 * 2 ** 20,
  maxHtmlTags: 400000,
  maxRatio: 200,
  ratioFloorBytes: 8 * 2 ** 20,
  maxPhotoBytes: 15 * 2 ** 20,
  maxPhotoPixels: 50000000,
  maxStagedBytes: 600 * 2 ** 20,
  maxPhotosPerRecipe: 20,
  maxRecipes: 5000,
  maxTotalChars: 30000000,
  maxRecipeChars: 200000,
  maxIngredients: 500,
  maxSteps: 500,
  maxIngredientChars: 1000,
  maxStepChars: 20000,
  maxFieldChars: 100000,
  maxTitleChars: 300,
  maxLineChars: 10000,
  maxTags: 50,
  maxJsonDepth: 64,
  maxJsonNodes: 200000,
  maxStringChars: 200000,
  maxTableRows: 500000,
  maxPlainTextBytes: 5 * 2 ** 20,
  maxWarnings: 500,
  maxSeconds: 600,
  maxPlainTextLines: 100000,
};

/** The limits with the given ones changed (Dart copyWith; null keeps a value). */
export const importLimits = (o: Partial<{ [K in keyof ImportLimits]: number | null }> = {}): ImportLimits => {
  const out: Record<string, number> = { ...DEFAULT_IMPORT_LIMITS };
  for (const [k, v] of Object.entries(o)) if (typeof v === 'number') out[k] = v;
  return out as unknown as ImportLimits;
};

/** One line (ingredient or step) with the heading it stands under. */
export interface ImportedLine {
  readonly text: string;
  readonly section: string | null;
}
export const importedLine = (text: string, section: string | null = null): ImportedLine => ({ text, section });
export const importedLineEquals = (a: ImportedLine, b: ImportedLine): boolean => a.text === b.text && a.section === b.section;

/** A photo found in the file: a staged file (path on the FilePort) or a zip entry. Nothing is decoded before
 * ImportSession.photoBytes. */
export class ImportedPhoto {
  constructor(
    readonly file: string | null,
    readonly entry: string | null,
  ) {}
}

/** One recipe of a Coquina export (Todd's change 1.0.15). recipe is exactly as exported except photo, which is a zip
 * entry (photos/...), a web link, or null; the same for each cook's photo. */
export interface CoquinaRecipe {
  readonly recipe: Recipe;
  readonly cooks: readonly CookLog[];
}

/** What else a Coquina export holds. Null = not in the file. */
export interface CoquinaExtras {
  readonly version: number;
  /** The app version that wrote it ("1.0.15 (115)"), when the manifest says. */
  readonly app: string | null;
  readonly plan: readonly PlanEntry[] | null;
  readonly pantry: readonly PantryItem[] | null;
  readonly grocery: readonly GroceryItem[] | null;
  /** StoreBookFile's own JSON ({"book": ..., "history": [...]}). */
  readonly stores: Readonly<Record<string, unknown>> | null;
}
export const coquinaExtrasAny = (c: CoquinaExtras): boolean => c.plan !== null || c.pantry !== null || c.grocery !== null || c.stores !== null;

/** One recipe as the file has it, plain text only. Amounts are exactly the file's words. */
export interface ImportedRecipe {
  /** Unique in this session. */
  readonly key: string;
  readonly format: ImportFormat;
  /** The other app's own id, so a second import recognises it. */
  readonly externalId: string | null;
  readonly title: string;
  readonly description: string;
  readonly ingredients: readonly ImportedLine[];
  readonly steps: readonly ImportedLine[];
  readonly servings: number | null;
  readonly yieldText: string | null;
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly totalMinutes: number | null;
  /** 1..5, null = not rated. */
  readonly rating: number | null;
  readonly favorite: boolean;
  /** Categories, courses and tags together, as written. */
  readonly tags: readonly string[];
  readonly notes: string;
  readonly sourceName: string | null;
  /** http(s) only. */
  readonly sourceUrl: string | null;
  /** Main photo first. */
  readonly photos: readonly ImportedPhoto[];
  /** A picture that is only on the web: http(s) link, never fetched. */
  readonly photoLink: string | null;
  readonly warnings: readonly string[];
  /** Guesswork was needed: show it before saving. */
  readonly needsReview: boolean;
  /** Set for RECIPE_KEEPER: what RecipeKeeperMapper and RecipeKeeperPhotoMatcher work with. */
  readonly recipeKeeper: RecipeKeeperRecipe | null;
  /** Set for COQUINA: the whole recipe and its cooks, as exported. */
  readonly coquina: CoquinaRecipe | null;
}

export const importedRecipe = (
  key: string,
  format: ImportFormat,
  title: string,
  f: Partial<Omit<ImportedRecipe, 'key' | 'format' | 'title'>> = {},
): ImportedRecipe => ({
  key,
  format,
  title,
  externalId: f.externalId ?? null,
  description: f.description ?? '',
  ingredients: f.ingredients ?? [],
  steps: f.steps ?? [],
  servings: f.servings ?? null,
  yieldText: f.yieldText ?? null,
  prepMinutes: f.prepMinutes ?? null,
  cookMinutes: f.cookMinutes ?? null,
  totalMinutes: f.totalMinutes ?? null,
  rating: f.rating ?? null,
  favorite: f.favorite ?? false,
  tags: f.tags ?? [],
  notes: f.notes ?? '',
  sourceName: f.sourceName ?? null,
  sourceUrl: f.sourceUrl ?? null,
  photos: f.photos ?? [],
  photoLink: f.photoLink ?? null,
  warnings: f.warnings ?? [],
  needsReview: f.needsReview ?? false,
  recipeKeeper: f.recipeKeeper ?? null,
  coquina: f.coquina ?? null,
});

/** A recipe left out, and why. */
export interface SkippedRecipe {
  readonly name: string;
  readonly reason: string;
}

export type Certainty = 'SURE' | 'UNSURE';

/** Why a whole file was refused. */
export type RefusalReason =
  | 'EMPTY' | 'TOO_BIG' | 'LIMIT' | 'UNSAFE' | 'UNSAFE_XML' | 'DAMAGED' | 'ENCRYPTED' | 'NOT_RECIPES' | 'DATABASE' | 'MZ2'
  | 'LIVING_COOKBOOK_BACKUP' | 'BIG_OVEN' | 'MASTERCOOK_MAC' | 'NO_RECIPES' | 'NEWER_COQUINA' | 'UNKNOWN';

export const REFUSAL_MESSAGES: Readonly<Record<RefusalReason, string>> = {
  EMPTY: 'That file is empty.',
  TOO_BIG: 'That file is too big to import. The most is 250 MB.',
  LIMIT: 'That file goes past what we can safely open, so we stopped.',
  UNSAFE: "That zip has files in places it shouldn't, so we didn't open it.",
  UNSAFE_XML: "That file defines its own XML entities, which a recipe export never needs, so we didn't open it.",
  DAMAGED: "That file is damaged or cut short, so we couldn't open it.",
  ENCRYPTED: 'That zip has a password. Export it again without one.',
  NOT_RECIPES: "That's a picture, document or app, not a recipe export.",
  DATABASE: "That's an app's own database. Use that app's export instead.",
  MZ2: "MasterCook MZ2 files can't be read yet. In MasterCook, export as MX2 or MXP instead.",
  LIVING_COOKBOOK_BACKUP: "That's a Living Cookbook backup. In Living Cookbook, export as FDX instead.",
  BIG_OVEN: "BigOven has no export file we can read. Share each recipe's link to Coquina instead.",
  MASTERCOOK_MAC: "That's an older MasterCook text layout we can't read. Export as MX2 or MXP instead.",
  NO_RECIPES: "We didn't find any recipes in that file.",
  NEWER_COQUINA: 'This file is from a newer Coquina. Update the app and try again.',
  UNKNOWN: "We don't know this kind of file.",
};

/** What was found. Nothing has been written to the box. Holds the file open and may hold photos in a private work
 * folder: close it (also after cancel) to drop both. */
export class ImportSession {
  private closed = false;
  readonly chosen: boolean;
  readonly coquina: CoquinaExtras | null;

  constructor(
    readonly format: ImportFormat,
    readonly certainty: Certainty,
    readonly recipes: readonly ImportedRecipe[],
    /** About the file as a whole: a limit that was reached, an unusual encoding. */
    readonly warnings: readonly string[],
    readonly skipped: readonly SkippedRecipe[],
    /** Other formats the same file also looks like; offer open(..., treatAs). */
    readonly alternatives: readonly ImportFormat[],
    private readonly zip: SafeZipApi | null,
    private readonly staging: StagingApi,
    private readonly limits: ImportLimits,
    private readonly files: FilePort,
    private readonly sniff: ImageSniffApi,
    o: { chosen?: boolean; coquina?: CoquinaExtras | null } = {},
  ) {
    this.chosen = o.chosen ?? false;
    this.coquina = o.coquina ?? null;
  }

  get photoCount(): number {
    return this.recipes.reduce((sum, it) => sum + it.photos.length, 0);
  }

  get needsReview(): boolean {
    return this.certainty === 'UNSURE' || this.recipes.some((it) => it.needsReview);
  }

  /** "Looks like Paprika, 12 recipes" / "Not sure what this is. Read as plain text, 1 recipe". */
  get headline(): string {
    const n = this.recipes.length === 1 ? '1 recipe' : `${this.recipes.length} recipes`;
    if (this.chosen) return `Read as ${ImportFormats.label(this.format)}, ${n}`;
    return this.certainty === 'SURE' ? `Looks like ${ImportFormats.label(this.format)}, ${n}` : `Not sure what this is. Read as ${ImportFormats.label(this.format)}, ${n}`;
  }

  /** The picture's bytes, or null when it is missing, too big, or not a JPEG / PNG / WebP / GIF / HEIC. */
  photoBytes(photo: ImportedPhoto): Uint8Array | null {
    if (this.closed) return null;
    try {
      let bytes: Uint8Array | null = null;
      if (photo.file !== null) {
        const length = this.files.size?.(photo.file) ?? this.files.read(photo.file)?.length ?? 0;
        bytes = length >= 1 && length <= this.limits.maxPhotoBytes ? this.files.read(photo.file) : null;
      } else if (photo.entry !== null) {
        bytes = this.zip?.photo(photo.entry, this.limits.maxPhotoBytes) ?? null;
      }
      return bytes !== null && this.sniff.acceptable(bytes, this.limits.maxPhotoPixels) ? bytes : null;
    } catch {
      return null;
    }
  }

  /** For RecipeKeeperPhotoMatcher results, whose photos are named by their place in the zip. */
  photoBytesOf(recipe: RecipeKeeperRecipe): Uint8Array | null {
    const first = recipe.photoEntries[0];
    return first === undefined ? null : this.photoBytes(new ImportedPhoto(null, first));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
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
}

export type ImportOutcome =
  | { readonly kind: 'Ready'; readonly session: ImportSession }
  /** detail never holds file contents. canTreatAsText: it is readable text, so offer treatAs PLAIN_TEXT. */
  | { readonly kind: 'Refused'; readonly reason: RefusalReason; readonly detail: string | null; readonly canTreatAsText: boolean }
  | { readonly kind: 'Cancelled' };

export const ImportOutcomes = {
  ready: (session: ImportSession): ImportOutcome => ({ kind: 'Ready', session }),
  refused: (reason: RefusalReason, detail: string | null = null, canTreatAsText = false): ImportOutcome => ({ kind: 'Refused', reason, detail, canTreatAsText }),
  cancelled: { kind: 'Cancelled' } as ImportOutcome,
};
