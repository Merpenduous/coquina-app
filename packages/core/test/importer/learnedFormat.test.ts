// Twins of coquina_flutter test/importer/learned/learned_format_test.dart and test/features/importfile/
// learned_bounded_test.dart, plus the LearnedFormatBook.
import { expect, test } from 'vitest';
import { InMemoryLearnedFormatsRemote, isRiskyPattern, LearnedFormat, LearnedFormatBook, readLearnedBounded } from '../../src/importer/learned/learnedFormat';
import type { FilePort } from '../../src/data/filePort';

const ckb =
  '{"cookbookPro": 3, "recipeList": [' +
  '{"name": "Tomato Soup", "items": ["4 tomatoes", "1 onion", "2 cups stock"], "method": "Chop.\\nSimmer 20 minutes.", "serves": "4 people", "time": "PT1H5M"},' +
  '{"name": "Pancakes", "items": ["1 cup flour", "1 egg"], "method": "Mix.\\nFry.", "serves": "2"}' +
  ']}';

const json = (): LearnedFormat =>
  LearnedFormat.fromJson({
    formatName: 'Cookbook Pro',
    container: 'json',
    extensions: ['ckb'],
    mustContain: ['"cookbookPro"', '"recipeList"'],
    recordsPath: 'recipeList',
    fields: { title: 'name', ingredients: 'items', steps: 'method', servings: 'serves', totalMinutes: 'time' },
    stepSplit: '\\n',
  })!;

test('a JSON mapping reads every recipe, splits steps, reads servings and ISO times', () => {
  const r = json().read(ckb);
  expect(r.map((x) => x.title)).toEqual(['Tomato Soup', 'Pancakes']);
  expect(r[0]!.ingredients).toHaveLength(3);
  expect(r[0]!.steps).toEqual(['Chop.', 'Simmer 20 minutes.']);
  expect(r[0]!.servings).toBe(4);
  expect(r[0]!.totalMinutes).toBe(65);
});

test('it matches by extension and markers near the start only', () => {
  expect(json().matches('mine.ckb', ckb)).toBe(true);
  expect(json().matches('mine.json', ckb)).toBe(false);
  expect(json().matches('mine.ckb', '{"recipeList": []}')).toBe(false);
});

test('CSV: quoted cells, newlines inside quotes, other delimiters', () => {
  const csv = LearnedFormat.fromJson({
    formatName: 'Sheet',
    container: 'csv',
    mustContain: ['Recipe;Ingredients'],
    delimiter: ';',
    fields: { title: 'Recipe', ingredients: 'Ingredients', steps: 'Steps' },
    ingredientSplit: '|',
  })!;
  const r = csv.read('Recipe;Ingredients;Steps\n"Soup; hot";1 onion|2 cups water;"Boil.\nServe."\n');
  expect(r).toHaveLength(1);
  expect(r[0]!.title).toBe('Soup; hot');
  expect(r[0]!.ingredients).toEqual(['1 onion', '2 cups water']);
  expect(r[0]!.steps).toEqual(['Boil.', 'Serve.']);
});

test('plain text with headings', () => {
  const t = LearnedFormat.fromJson({
    formatName: 'Card file',
    container: 'text',
    mustContain: ['== RECIPE'],
    recordStart: '^== RECIPE',
    ingredientsHeading: '^You need',
    stepsHeading: '^Do this',
    fields: { title: '^== RECIPE: (.+)$', servings: 'Serves (\\d+)' },
  })!;
  const r = t.read('== RECIPE: Toast\nServes 1\nYou need\n1 slice bread\nDo this\nToast it.\n== RECIPE: Tea\nYou need\n1 tea bag\n');
  expect(r.map((x) => x.title)).toEqual(['Toast', 'Tea']);
  expect(r[0]!.servings).toBe(1);
  expect(r[0]!.steps).toEqual(['Toast it.']);
  expect(r[1]!.ingredients).toEqual(['1 tea bag']);
});

test('bad mappings are refused: unknown container, no markers, broken regex', () => {
  expect(LearnedFormat.fromJson({ formatName: 'X', container: 'exe', mustContain: ['ab'], fields: { title: 't' } })).toBeNull();
  expect(LearnedFormat.fromJson({ formatName: 'X', container: 'json', mustContain: [], fields: { title: 't' } })).toBeNull();
  expect(LearnedFormat.fromJson({ formatName: 'X', container: 'text', mustContain: ['ab'], recordStart: '(', ingredientsHeading: 'x' })).toBeNull();
  expect(json().read('not json at all')).toEqual([]);
});

test('the check: it must read the recipes advanced features found', () => {
  const read = json().read(ckb);
  const same = LearnedFormat.answerRecipes({
    recipes: [
      { title: 'Tomato soup', ingredients: ['a', 'b', 'c'], steps: [] },
      { title: 'Pancakes', ingredients: ['a', 'b'], steps: [] },
    ],
  });
  expect(LearnedFormat.agrees(read, same)).toBe(true);
  const other = LearnedFormat.answerRecipes({ recipes: [{ title: 'Lasagne', ingredients: ['a'], steps: [] }] });
  expect(LearnedFormat.agrees(read, other)).toBe(false);
  expect(LearnedFormat.agrees([], same)).toBe(false);
});

test('round trip and schema.org output', () => {
  const f = json();
  expect(LearnedFormat.fromJson(f.toJson())!.toJson()).toEqual(f.toJson());
  const doc = JSON.parse(LearnedFormat.schemaOrgFile(f.read(ckb))) as { '@graph': Record<string, unknown>[] };
  expect(doc['@graph'][0]!['@type']).toBe('Recipe');
  expect(doc['@graph'][0]!.totalTime).toBe('PT65M');
});

// ---------------------------------------------------------------------------------------------- bounded (security)

const text = (recordStart: string): LearnedFormat =>
  LearnedFormat.fromJson({
    formatName: 'Cards',
    container: 'text',
    extensions: ['txt'],
    mustContain: ['Recipe:'],
    recordStart,
    ingredientsHeading: '^Ingredients',
    stepsHeading: '^Method',
    fields: { title: '^Recipe:\\s*(.+)' },
  })!;
const file = 'Recipe: Toast\nIngredients\n1 slice bread\nMethod\nToast it.\n';

test('an ordinary format reads the file as before', () => {
  expect(readLearnedBounded(text('^Recipe:'), file).map((r) => r.title)).toEqual(['Toast']);
});

test('a pattern that backtracks forever reads nothing, at once', () => {
  const t0 = Date.now();
  expect(readLearnedBounded(text('^(a+)+$'), `${'a'.repeat(40)}!\n${file}`)).toEqual([]);
  expect(Date.now() - t0).toBeLessThan(1000);
});

test('risky patterns: nested quantifiers only', () => {
  for (const p of ['^(a+)+$', '(\\w*\\s?)*', '((ab)+)*', '(x{2,})+', '(?:a|b+)+']) expect(isRiskyPattern(p), p).toBe(true);
  for (const p of ['^Recipe:\\s*(.+)', '^== RECIPE: (.+)$', 'Serves (\\d+)', '[(+]+', '\\(a+\\)+', '(ab)+', '(a+)b']) expect(isRiskyPattern(p), p).toBe(false);
});

// ---------------------------------------------------------------------------------------------- the book

const memFiles = (): FilePort & { readonly data: Map<string, Uint8Array> } => {
  const data = new Map<string, Uint8Array>();
  return {
    data,
    read: (p) => data.get(p) ?? null,
    write: (p, b) => void data.set(p, b),
    exists: (p) => data.has(p),
    isDirectory: () => false,
    rename: () => {},
    copy: () => {},
    delete: (p) => void data.delete(p),
    mkdirs: () => {},
    list: () => [],
  };
};

test('the book keeps a format on the phone, shares it, and a new run finds it', async () => {
  const files = memFiles();
  const remote = new InMemoryLearnedFormatsRemote();
  const book = new LearnedFormatBook(files, LearnedFormatBook.pathIn('/f'), remote);
  expect(await book.match('mine.ckb', ckb)).toBeNull();
  expect(await book.keep(json())).toBe(true);
  expect(remote.saved).toHaveLength(1);
  const again = new LearnedFormatBook(files, '/f/learned-formats.json', { fetch: async () => [], save: async () => {} });
  expect((await again.match('mine.ckb', ckb))?.formatName).toBe('Cookbook Pro');
  // Same markers replace, not duplicate.
  await again.keep(json());
  expect(JSON.parse(new TextDecoder().decode(files.read('/f/learned-formats.json')!))).toHaveLength(1);
});

test('offline: this phone only, and a share that fails still keeps it here', async () => {
  const book = new LearnedFormatBook(memFiles(), '/f/x.json', { fetch: async () => Promise.reject(new Error('offline')), save: async () => Promise.reject(new Error('offline')) });
  expect(await book.keep(json())).toBe(false);
  expect(await book.all()).toHaveLength(1);
});
