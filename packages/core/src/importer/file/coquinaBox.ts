// Port of coquina_flutter lib/importer/file/coquina_box.dart (Todd's change 1.0.15): the .coquina export. The file is a
// zip:
//
//   manifest.json   {"format":"coquina","version":1,"exportedAt":"<ISO 8601, UTC>","app":"1.0.15 (115)",
//                    "counts":{...},"contents":["recipes","cooks",...]}
//   recipes.json    [Recipe.toJson(), ...]   every field; `photo` is a zip entry, a web link, or left out
//   cooks.json      [CookLog.toJson(), ...]  "I made this", with ratings, notes and photos (zip entries)
//   plan.json, pantry.json, grocery.json, stores.json   only when ticked before the export
//   photos/recipes/<n>.<ext>, photos/cooks/<n>.<ext>  stored as they are (pictures do not compress)
//
// This file holds the constants and the reader (CoquinaBoxReader runs inside RecipeFileImporter, so a .coquina goes
// through the usual preview, duplicates and import). The writer is CoquinaBoxWriter in coquinaBoxWriter.ts. A manifest
// with a higher version is refused politely; anything unreadable is "damaged", never a crash.
//
// Deviation: Dart's jsonDecode keeps 1 and 1.0 apart, so a manifest "version": 1.0 is damaged there; JSON.parse cannot
// tell them apart and reads it as 1. No Coquina ever wrote 1.0.
import type { FilePort } from '../../data/filePort';
import type { CookLog } from '../../data/repositories';
import { cookLog } from '../../data/repositories';
import { CookLabs } from '../../cooking/cookLab';
import { int, long, nul, obj, req, str } from '../../kotlin/kxDecode';
import { kotlinIsBlank, kotlinLowercase, kotlinTrim } from '../../kotlin/strings';
import { COURSE_LABELS, groceryItemFromJson, pantryItemFromJson, recipeFromJson, copyRecipe, type GroceryItem, type PantryItem, type Recipe } from '../../model/models';
import { planEntryFromJson, type PlanEntry } from '../../model/plan';
import {
  ImportedPhoto,
  importedLine,
  importedRecipe,
  ImportSession,
  type CoquinaExtras,
  type ImportedRecipe,
  type ImportLimits,
  type SkippedRecipe,
} from './importModel';
import { ImportControl, ImportRefused } from './importSafety';
import { useStream } from './javaIo';
import { ImageSniff, type Staging } from './photos';
import { SafeZip, strictUtf8 } from './safeZip';

export const CoquinaBox = {
  extension: 'coquina',
  format: 'coquina',
  /** The newest layout this app reads and the one it writes. */
  version: 1,
  manifestName: 'manifest.json',
  recipesName: 'recipes.json',
  cooksName: 'cooks.json',
  planName: 'plan.json',
  pantryName: 'pantry.json',
  groceryName: 'grocery.json',
  storesName: 'stores.json',
  photoDir: 'photos/',

  /** `Coquina-2026-12-01.zip` (the phone's own date). Todd calls it the Zip, and any computer opens a .zip and shows its
   * photos folder; Import from a file knows it by its manifest, whatever it is called (an older .coquina too). */
  fileName(day: Date): string {
    const two = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
    return `Coquina-${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}.zip`;
  },

  isWebPhoto(photo: string | null | undefined): boolean {
    const p = kotlinLowercase(kotlinTrim(photo ?? ''));
    return p.startsWith('https://') || p.startsWith('http://');
  },

  isEntry(photo: string | null | undefined): photo is string {
    return photo !== null && photo !== undefined && photo.startsWith(CoquinaBox.photoDir);
  },
};

/** Dart CookLog.fromJson (kotlinx rules: missing optional keys are null, a wrong type throws). */
export function cookLogFromJson(v: unknown): CookLog {
  const j = obj(v, 'cookLog');
  const c = cookLog(req(j, 'id', str), req(j, 'recipeId', str), req(j, 'cookedAt', long), {
    rating: nul(j, 'rating', int),
    note: nul(j, 'note', str),
    photo: nul(j, 'photo', str),
  });
  // Cooking lab (2026-12-01): newer backups carry each cook's notes as `lab`; older apps ignore the key.
  if (j['lab'] === undefined || j['lab'] === null) return c;
  const lab = CookLabs.fromJson(j['lab']);
  return CookLabs.isEmpty(lab) ? c : { ...c, lab };
}

/** Dart CookLog.toJson. */
export function cookLogToJson(c: CookLog, encodeDefaults = false): Record<string, unknown> {
  const out: Record<string, unknown> = { id: c.id, recipeId: c.recipeId, cookedAt: c.cookedAt };
  if (encodeDefaults || c.rating !== null) out['rating'] = c.rating;
  if (encodeDefaults || c.note !== null) out['note'] = c.note;
  if (encodeDefaults || c.photo !== null) out['photo'] = c.photo;
  if (!CookLabs.isEmpty(c.lab)) out['lab'] = CookLabs.toJson(c.lab!);
  return out;
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Thrown for text that is not UTF-8 or not JSON (Dart's FormatException). */
class FormatError extends Error {}

const MAX_MANIFEST_BYTES = 1 << 20;

function readJson(zip: SafeZip, key: string, max: number): unknown {
  const b = useStream(zip.open(key, max), (it) => SafeZip.readUpTo(it, max + 1));
  if (b.length > max) throw new ImportRefused('LIMIT');
  let text: string;
  try {
    text = strictUtf8(b);
  } catch {
    throw new FormatError('utf-8');
  }
  if (text.startsWith('﻿')) text = text.substring(1);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FormatError('json');
  }
}

/** Reads a .coquina inside RecipeFileImporter (the zip is already open through SafeZip, so its limits hold). */
export const CoquinaBoxReader = {
  /** The manifest when zip is a Coquina export, else null (not ours: the other readers try it). */
  manifestOf(zip: SafeZip): Record<string, unknown> | null {
    const key = zip.resolve(CoquinaBox.manifestName);
    if (key === null) return null;
    try {
      const j = readJson(zip, key, MAX_MANIFEST_BYTES);
      if (isMap(j) && j['format'] === CoquinaBox.format) return j;
    } catch (e) {
      if (e instanceof ImportControl) throw e;
      return null;
    }
    return null;
  },

  /** manifest from manifestOf. Throws ImportRefused (newer version, damaged, no recipes). */
  read(zip: SafeZip, manifest: Record<string, unknown>, staging: Staging, limits: ImportLimits, files: FilePort): ImportSession {
    const v = manifest['version'];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new ImportRefused('DAMAGED');
    if (v > CoquinaBox.version) throw new ImportRefused('NEWER_COQUINA');
    const entry = (name: string): unknown => {
      const key = zip.resolve(name);
      if (key === null) return null;
      try {
        return readJson(zip, key, limits.maxEntryBytes);
      } catch (e) {
        if (e instanceof FormatError) throw new ImportRefused('DAMAGED');
        throw e;
      }
    };
    const listOf = <T>(name: string, decode: (m: Record<string, unknown>) => T): T[] | null => {
      const j = entry(name);
      if (j === null) return null;
      if (!Array.isArray(j)) throw new ImportRefused('DAMAGED');
      const out: T[] = [];
      for (const it of j) {
        try {
          if (isMap(it)) out.push(decode(it));
        } catch (e) {
          if (e instanceof ImportControl) throw e;
          // one broken item is left out
        }
      }
      return out;
    };

    const rawRecipes = entry(CoquinaBox.recipesName);
    if (!Array.isArray(rawRecipes)) throw new ImportRefused('DAMAGED');
    const allCooks = listOf<CookLog>(CoquinaBox.cooksName, cookLogFromJson) ?? [];
    const cooksOf = new Map<string, CookLog[]>();
    for (const c of allCooks) {
      if (!cooksOf.has(c.recipeId)) cooksOf.set(c.recipeId, []);
      cooksOf.get(c.recipeId)!.push(c);
    }
    const recipes: ImportedRecipe[] = [];
    const skipped: SkippedRecipe[] = [];
    const warnings: string[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < rawRecipes.length; i++) {
      const it: unknown = rawRecipes[i];
      if (recipes.length >= limits.maxRecipes) {
        warnings.push(`Only the first ${limits.maxRecipes} recipes were read.`);
        break;
      }
      let recipe: Recipe;
      try {
        if (!isMap(it)) throw new FormatError('recipe');
        recipe = recipeFromJson(it);
      } catch {
        const t = isMap(it) ? it['title'] : null;
        skipped.push({ name: typeof t === 'string' && t.length > 0 ? t : `Recipe ${i + 1}`, reason: 'It could not be read.' });
        continue;
      }
      const exportedId = recipe.id;
      // The same id twice in one file: the second is a copy (it would overwrite the first), so it gets a new id.
      const twin = kotlinIsBlank(recipe.id) || seenIds.has(recipe.id);
      if (!twin) seenIds.add(recipe.id);
      if (twin) recipe = copyRecipe(recipe, { id: '' });
      const photo = recipe.photo;
      const photoEntry = CoquinaBox.isEntry(photo) ? zip.resolve(photo) : null;
      const cooks: CookLog[] = twin ? [] : (cooksOf.get(exportedId) ?? []).map((c) => ({ ...c, photo: CoquinaBox.isEntry(c.photo) ? zip.resolve(c.photo) : null }));
      const kept = copyRecipe(recipe, { photo: photoEntry ?? (CoquinaBox.isEntry(photo) ? null : photo) });
      recipes.push(
        importedRecipe(`coquina:${i}`, 'COQUINA', recipe.title, {
          description: recipe.description,
          ingredients: recipe.ingredients.map((g) => importedLine(g.raw, g.section)),
          steps: recipe.steps.map((s) => importedLine(s.text, s.section)),
          servings: recipe.servings,
          yieldText: recipe.yieldText,
          prepMinutes: recipe.prepMinutes,
          cookMinutes: recipe.cookMinutes,
          totalMinutes: recipe.totalMinutes,
          rating: recipe.rating,
          favorite: recipe.favorite,
          tags: [...recipe.courses.map((c) => COURSE_LABELS[c]), ...recipe.tags],
          notes: recipe.notes,
          sourceName: recipe.sourceName,
          sourceUrl: recipe.sourceUrl,
          photos: photoEntry === null ? [] : [new ImportedPhoto(null, photoEntry)],
          coquina: { recipe: kept, cooks },
        }),
      );
    }
    if (recipes.length === 0) {
      const first = skipped[0];
      throw new ImportRefused('NO_RECIPES', first === undefined ? null : `${skipped.length} left out. ${first.reason}`);
    }
    const s = entry(CoquinaBox.storesName);
    const stores = isMap(s) ? s : null;
    const app = manifest['app'];
    const extras: CoquinaExtras = {
      version: v,
      app: typeof app === 'string' ? app : null,
      plan: listOf<PlanEntry>(CoquinaBox.planName, planEntryFromJson),
      pantry: listOf<PantryItem>(CoquinaBox.pantryName, pantryItemFromJson),
      grocery: listOf<GroceryItem>(CoquinaBox.groceryName, groceryItemFromJson),
      stores,
    };
    const also: string[] = [];
    if (extras.plan !== null) also.push('meal plan');
    if (extras.pantry !== null) also.push('pantry');
    if (extras.grocery !== null) also.push('grocery list');
    if (extras.stores !== null) also.push('stores');
    if (also.length > 0) {
      const list = also.length === 1 ? also[0]! : `${also.slice(0, -1).join(', ')} and ${also[also.length - 1]!}`;
      warnings.push(`Also in this file: ${list}. What is not on this phone yet is added with the recipes.`);
    }
    return new ImportSession('COQUINA', 'SURE', recipes, warnings, skipped, [], zip, staging, limits, files, ImageSniff, { coquina: extras });
  },
};
