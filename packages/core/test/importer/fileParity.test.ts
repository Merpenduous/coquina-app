// Twin of coquina_flutter test/importer/file/importer_file_parity_test.dart: parity with the real Kotlin file importer.
// fixtures/importer-file/importer_file_parity.json holds inputs and what Kotlin (JDK 21) made of them. This first part
// checks the building blocks (Txt, ImageSniff, gzip, charsets); the RecipeFileImporter outcomes come with the importer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ImageSniff } from '../../src/importer/file/photos';
import { Txt } from '../../src/importer/file/safeText';
import { ByteArrayInputStream, GZIPInputStream, JavaCharset, readAllBytes } from '../../src/importer/file/javaIo';
import { memoryFiles } from '../../src/data/filePort';
import { amountToString } from '../../src/model/models';
import { sha1 } from '../../src/kotlin/sha1';
import { ImportedRecipeMapper, ImportDuplicates } from '../../src/importer/file/importedRecipeMapper';
import { ImportFormats, importLimits, type ImportedRecipe, type ImportLimits, type ImportOutcome, type ImportSession } from '../../src/importer/file/importModel';
import { RecipeFileImporter } from '../../src/importer/file/recipeFileImporter';

const parity = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'importer-file', 'importer_file_parity.json'), 'utf8')) as Record<string, unknown>;
const b64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

test('Txt helpers', () => {
  let n = 0;
  for (const c of parity['txt'] as Record<string, unknown>[]) {
    const t = c['input'] as string;
    // The harness wrote its JSON as UTF-8, which turned the lone surrogates of two inputs into '?'.
    if (t.includes('?')) continue;
    expect(Txt.line(t, 100), `line ${t}`).toBe(c['line']);
    expect(Txt.line(t, 5), `line5 ${t}`).toBe(c['line5']);
    expect(Txt.lines(t, 1000), `lines ${t}`).toEqual(c['lines']);
    expect(Txt.strip(t), `strip ${t}`).toBe(c['strip']);
    expect(Txt.cut(t, 4), `cut4 ${t}`).toBe(c['cut4']);
    n++;
  }
  expect(n).toBeGreaterThan(15);
  for (const c of parity['links'] as Record<string, unknown>[]) expect(Txt.link(c['input'] as string), String(c['input'])).toBe(c['link']);
  for (const c of parity['numbers'] as Record<string, unknown>[]) expect(Txt.number(c['input'] as string), String(c['input'])).toBe(c['number']);
});

test('ImageSniff', () => {
  for (const c of parity['images'] as Record<string, unknown>[]) {
    const b = b64(c['input'] as string);
    expect(ImageSniff.isImage(b), String(c['input'])).toBe(c['isImage']);
    expect(ImageSniff.acceptable(b, 50000000), String(c['input'])).toBe(c['acceptable']);
  }
});

test('gzip as GZIPInputStream reads it', () => {
  const got = readAllBytes(new GZIPInputStream(new ByteArrayInputStream(b64(parity['gzipHello'] as string))));
  expect(new TextDecoder().decode(got)).toBe('hello');
});

test('single-byte charsets decode as Java does', () => {
  const tables = parity['charsetTables'] as Record<string, unknown>;
  let n = 0;
  for (const [name, v] of Object.entries(tables)) {
    if (typeof v !== 'object' || v === null) {
      if (v === 'none') expect(JavaCharset.singleByte(name.replace(/^forName:/, '')), name).toBeNull();
      continue;
    }
    const t = v as { canonical: string; chars: number[] };
    const cs = JavaCharset.singleByte(name.replace(/^forName:/, ''))!;
    const all = new Uint8Array(256).map((_, i) => i);
    expect([...cs.decode(all)].map((c) => c.charCodeAt(0)), name).toEqual(t.chars);
    n++;
  }
  expect(n).toBe(22);
});

// ---- RecipeFileImporter outcomes ---------------------------------------------------------------------------------

const limitsOf = (j: Record<string, number | null | undefined>): ImportLimits =>
  importLimits({
    maxInflatedBytes: j['maxInflatedBytes'] ?? null,
    maxEntries: j['maxEntries'] ?? null,
    maxFileBytes: j['maxFileBytes'] ?? null,
    maxRecipes: j['maxRecipes'] ?? null,
    maxPaprikaEntryBytes: j['maxPaprikaEntryBytes'] ?? null,
    maxEntryBytes: j['maxEntryBytes'] ?? null,
    maxPhotoBytes: j['maxPhotoBytes'] ?? null,
    maxStagedBytes: j['maxStagedBytes'] ?? null,
    maxSeconds: j['maxSeconds'] ?? null,
  });

function recipeJson(r: ImportedRecipe, s: ImportSession): Record<string, unknown> {
  const m = ImportedRecipeMapper.toRecipe(r);
  return {
    key: r.key,
    format: r.format,
    externalId: r.externalId,
    title: r.title,
    description: r.description,
    ingredients: r.ingredients.map((it) => [it.text, it.section]),
    steps: r.steps.map((it) => [it.text, it.section]),
    servings: r.servings,
    yieldText: r.yieldText,
    prepMinutes: r.prepMinutes,
    cookMinutes: r.cookMinutes,
    totalMinutes: r.totalMinutes,
    rating: r.rating,
    favorite: r.favorite,
    tags: r.tags,
    notes: r.notes,
    sourceName: r.sourceName,
    sourceUrl: r.sourceUrl,
    photoLink: r.photoLink,
    photos: r.photos.map((p) => {
      const b = s.photoBytes(p);
      return b === null ? 'none' : Buffer.from(sha1(b)).toString('hex');
    }),
    photoEntries: r.photos.map((p) => p.entry),
    warnings: r.warnings,
    needsReview: r.needsReview,
    recipeKeeperId: r.recipeKeeper?.recipeId ?? null,
    mapped: {
      sourceUrl: m.sourceUrl,
      sourceName: m.sourceName,
      tags: m.tags,
      courses: m.courses,
      notes: m.notes,
      ingredients: m.ingredients.map((it) => [it.raw, it.name, it.amount === null ? null : amountToString(it.amount), it.unit, it.note, it.section]),
    },
  };
}

function outcomeJson(o: ImportOutcome): Record<string, unknown> {
  if (o.kind === 'Cancelled') return { kind: 'Cancelled' };
  if (o.kind === 'Refused') return { kind: 'Refused', reason: o.reason, detail: o.detail, canTreatAsText: o.canTreatAsText };
  const s = o.session;
  try {
    const d = ImportDuplicates.find(s.recipes, []);
    return {
      kind: 'Ready',
      format: s.format,
      certainty: s.certainty,
      headline: s.headline,
      chosen: s.chosen,
      needsReview: s.needsReview,
      photoCount: s.photoCount,
      warnings: s.warnings,
      skipped: s.skipped.map((it) => [it.name, it.reason]),
      alternatives: s.alternatives,
      recipes: s.recipes.map((it) => recipeJson(it, s)),
      duplicates: Object.fromEntries([...d].map(([k, v]) => [k, `${v.kind === 'IN_BOX' ? 'InBox' : 'InFile'}:${v.reason}`])),
    };
  } finally {
    s.close();
  }
}

/** The first place where a and b differ, or null. */
function diff(a: unknown, b: unknown, path = '$'): string | null {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} (TS) vs ${b.length} (Kotlin): ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
    for (let i = 0; i < a.length; i++) {
      const d = diff(a[i], b[i], `${path}[${i}]`);
      if (d !== null) return d;
    }
    return null;
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
      const d = diff(ao[k] ?? null, bo[k] ?? null, `${path}.${k}`);
      if (d !== null) return d;
    }
    return null;
  }
  return a === b ? null : `${path}: ${JSON.stringify(a)} (TS) vs ${JSON.stringify(b)} (Kotlin)`;
}

/** Cases where TS and Kotlin are allowed to answer differently, with the reason. */
const knownDifferences: Record<string, string> = {};

test('RecipeFileImporter outcomes match Kotlin', () => {
  const mismatches: string[] = [];
  let checked = 0;
  for (const c of parity['cases'] as Record<string, unknown>[]) {
    const name = c['name'] as string;
    const files = memoryFiles();
    files.write('/tmp/in.bin', b64(c['input'] as string));
    const treatAs = (c['treatAs'] as string | null | undefined) ?? null;
    let got: Record<string, unknown>;
    try {
      got = outcomeJson(
        new RecipeFileImporter(files, limitsOf(c['limits'] as Record<string, number>)).open('/tmp/in.bin', c['display'] as string, '/tmp/w', {
          treatAs: treatAs === null ? null : ImportFormats.fromWire(treatAs),
        }),
      );
    } catch (e) {
      got = { kind: `threw ${String(e)}` };
    }
    checked++;
    const d = diff(got, c['outcome']);
    if (d !== null && !(name in knownDifferences)) mismatches.push(`${name}: ${d}`);
  }
  expect(checked).toBeGreaterThan(300);
  expect(mismatches.length, mismatches.slice(0, 40).join('\n')).toBe(0);
});
