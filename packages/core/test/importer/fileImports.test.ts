// The save half of the file import (Flutter services/importfile/file_imports.dart + coquina_import.dart): a Coquina
// export goes in whole (own ids, cooks, plan, pantry), a second import finds every recipe already here, and Undo takes
// the import out again. Also the journal settling an import the app was closed in the middle of.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { memoryFiles } from '../../src/data/filePort';
import { cookLogToJson, CoquinaBox } from '../../src/importer/file/coquinaBox';
import { CoquinaImport, FileImports, importHistoryToJson } from '../../src/importer/file/fileImports';
import { ImportDuplicates } from '../../src/importer/file/importedRecipeMapper';
import type { ImportSession } from '../../src/importer/file/importModel';
import { RecipeFileImporter } from '../../src/importer/file/recipeFileImporter';
import { kotlinJsonEncode } from '../../src/kotlin/json';
import { pantryItem, pantryItemToJson, recipe, recipeToJson } from '../../src/model/models';
import { planEntry, planEntryToJson } from '../../src/model/plan';
import { ingredient, step } from '../../src/model/units';
import { nodeSql } from '../data/nodeSql';
import { plainZip } from './zipFixture';

let c: DataContainer;
let files: ReturnType<typeof memoryFiles>;
let imports: FileImports;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  c = DataContainer.inMemory(nodeSql(), nodeSql());
  files = memoryFiles();
  imports = new FileImports({ recipes: c.recipes, files, journal: '/files/file-imports.json', photosDir: '/files/recipe-photos', copiesDir: '/cache/file-import', clock: () => 1700000001000, uid: () => null });
});

const pie = recipe('r-pie', 'Apple pie', { ingredients: [ingredient('3 apples')], steps: [step('Bake.')], createdAt: 1600000000000, updatedAt: 1600000000000 });
const soup = recipe('r-soup', 'Leek soup', { ingredients: [ingredient('2 leeks')], steps: [step('Simmer.')], createdAt: 1600000000000, updatedAt: 1600000000000 });

function coquinaFile(): Uint8Array {
  return plainZip({
    [CoquinaBox.manifestName]: kotlinJsonEncode({ format: 'coquina', version: 1, app: '1.0.15 (115)', contents: ['recipes', 'cooks', 'plan', 'pantry'] }),
    [CoquinaBox.recipesName]: kotlinJsonEncode([recipeToJson(pie), recipeToJson(soup)]),
    [CoquinaBox.cooksName]: kotlinJsonEncode([cookLogToJson({ id: 'c1', recipeId: 'r-pie', cookedAt: 1650000000000, rating: 5, note: 'Lovely', photo: null })]),
    [CoquinaBox.planName]: kotlinJsonEncode([planEntryToJson(planEntry('p1', 20000, 'RECIPE', 'Leek soup', { recipeId: 'r-soup' }))]),
    [CoquinaBox.pantryName]: kotlinJsonEncode([pantryItemToJson(pantryItem('pa1', 'Flour'))]),
  });
}

function open(bytes: Uint8Array): ImportSession {
  files.write('/cache/file-import/x.coquina', bytes);
  const o = new RecipeFileImporter(files).open('/cache/file-import/x.coquina', 'Coquina-2026-11-26.coquina', '/cache/file-import/x-work');
  if (o.kind !== 'Ready') throw new Error(JSON.stringify(o));
  return o.session;
}

async function importAll(s: ImportSession): Promise<void> {
  const recipes = s.recipes;
  expect(
    imports.start({
      session: s,
      recipes,
      leftOut: 0,
      label: FileImports.label(s.format, recipes.length),
      afterSave: (ids) => CoquinaImport.apply({ recipes: c.recipes, plan: c.plan, pantry: c.pantry, grocery: c.grocery, files, cookPhotosDir: '/files/cook-photos' }, s, recipes, ids),
    }),
  ).toBe(true);
  for (let i = 0; i < 50 && imports.run?.result == null; i++) await settle();
}

test('a Coquina export comes back whole, once', async () => {
  const s = open(coquinaFile());
  expect(s.format).toBe('COQUINA');
  expect(s.headline).toBe('Looks like a Coquina export, 2 recipes');
  expect(s.warnings).toEqual(['Also in this file: meal plan and pantry. What is not on this phone yet is added with the recipes.']);
  await importAll(s);
  const r = imports.run!.result!;
  expect(r.imported).toBe(2);
  expect(r.error).toBeNull();
  expect(c.recipes.get('r-pie')!.title).toBe('Apple pie');
  expect(c.recipes.get('r-pie')!.createdAt).toBe(1600000000000); // kept
  expect(c.recipes.allCooks().map((it) => [it.recipeId, it.note])).toEqual([['r-pie', 'Lovely']]);
  expect(c.plan.range(19990, 20010).map((e) => e.recipeId)).toEqual(['r-soup']);
  expect(c.pantry.all().map((it) => it.name)).toContain('Flour');
  expect(imports.undoable().length).toBe(1);

  // The same file again: every recipe is already here.
  const again = open(coquinaFile());
  const d = ImportDuplicates.find(again.recipes, c.recipes.all());
  expect([...d.values()].map((it) => `${it.kind}:${it.reason}`)).toEqual(['IN_BOX:SAME_IMPORT', 'IN_BOX:SAME_IMPORT']);
  again.close();

  // Undo takes both out; nothing was changed since.
  expect(imports.undo(r.batchId!)).toEqual({ removed: 2, leftAlone: 0 });
  expect(c.recipes.get('r-pie')).toBeNull();
  expect(imports.undoable().length).toBe(0);
});

test('cancel before the recipes go in adds nothing', async () => {
  const s = open(coquinaFile());
  imports.start({ session: s, recipes: s.recipes, leftOut: 0, label: 'x' });
  imports.cancel();
  for (let i = 0; i < 50 && imports.run?.result == null; i++) await settle();
  expect(imports.run!.result!.cancelled).toBe(true);
  expect(c.recipes.get('r-pie')).toBeNull();
  expect(imports.history.batches.length).toBe(0);
});

test('an import the app was closed in the middle of is reported and dropped', () => {
  files.write('/files/recipe-photos/0b7c3a9e-0000-4000-8000-000000000000.jpg', new Uint8Array([1]));
  files.write(
    '/files/file-imports.json',
    new TextEncoder().encode(
      kotlinJsonEncode(importHistoryToJson({ batches: [{ id: 'b1', label: 'Paprika, 3 recipes', at: 1, uid: null, done: false, items: [{ id: 'gone', photo: '0b7c3a9e-0000-4000-8000-000000000000.jpg' }] }], interrupted: null })),
    ),
  );
  const h = imports.load();
  expect(h.interrupted).toBe('Paprika, 3 recipes');
  expect(h.batches.length).toBe(0);
  expect(files.exists('/files/recipe-photos/0b7c3a9e-0000-4000-8000-000000000000.jpg')).toBe(false);
});

test('an export written here reads back whole, photos and cooks too', async () => {
  const { CoquinaExport } = await import('../../src/importer/file/coquinaBoxWriter');
  const jpeg = new Uint8Array(Buffer.from((JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'importer-file', 'importer_file_parity.json'), 'utf8')) as { jpeg64: string }).jpeg64, 'base64'));
  files.write('/files/recipe-photos/pie.jpg', jpeg);
  c.recipes.save({ ...pie, photo: '/files/recipe-photos/pie.jpg' });
  c.recipes.save(soup);
  c.recipes.logCook({ id: 'c9', recipeId: 'r-pie', cookedAt: 1650000000000, rating: 4, note: 'Good', photo: null });
  const job = CoquinaExport.gather(c, { files, cacheDir: '/cache', now: new Date(2026, 10, 26, 9, 30), app: '2.0.0 (1000)', options: { plan: false, pantry: true, grocery: false } });
  expect(job.outPath).toBe('/cache/exports/Coquina-2026-11-26.coquina');
  const r = await CoquinaExport.write(files, job);
  expect([r.recipes, r.cooks, r.photos]).toEqual([2, 1, 1]);

  const o = new RecipeFileImporter(files).open(job.outPath, 'Coquina-2026-11-26.coquina', '/cache/w');
  if (o.kind !== 'Ready') throw new Error(JSON.stringify(o));
  const s = o.session;
  expect(s.format).toBe('COQUINA');
  expect(s.recipes.map((it) => it.title).sort()).toEqual(['Apple pie', 'Leek soup']);
  const p = s.recipes.find((it) => it.title === 'Apple pie')!;
  expect(p.photos.length).toBe(1);
  expect(s.photoBytes(p.photos[0]!)).toEqual(jpeg);
  expect(p.coquina!.cooks.map((it) => it.note)).toEqual(['Good']);
  expect(s.coquina!.pantry).toEqual([]);
  s.close();
});
