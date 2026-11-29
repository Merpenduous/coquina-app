// Twin of coquina_flutter test/domain/ai/fake_recipe_ai_parity_test.dart: ai_parity.json was written by a Kotlin
// harness against the frozen FakeRecipeAi.kt and Simplifier on JDK 21 (1,619 step texts with case, 'ſ'/'ı'/'İ'/Kelvin,
// U+0085, NBSP, thin space and NFD variants; 426 joins; 505 simplify recipes; 251 cleanUp; 405 suggestTags; 241
// substitute names; targetCount). AI_PARITY_FILE points the sweep at another file from the same harness.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { FakeRecipeAi, fakeRecipeAi, Simplifier } from '../../src/ai/fakeRecipeAi';
import { copyRecipe, ingredientToString, recipe, recipeEquals } from '../../src/model/models';
import { ingredient, step, type Step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

const path = process.env.AI_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'ai', 'ai_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const rows = (key: string): unknown[][] => data[key] as unknown[][];

/** JSON with sorted keys, so key order never decides equality. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  );
const isError = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v) && 'error' in (v as object);
function guard(f: () => unknown): unknown {
  try {
    return f();
  } catch (e) {
    return { error: String(e) };
  }
}
async function guardAsync(f: () => Promise<unknown>): Promise<unknown> {
  try {
    return await f();
  } catch (e) {
    return { error: String(e) };
  }
}
const strs = (v: unknown): string[] => (v == null ? [] : (v as string[]));
const str = (v: unknown): string | null => (v as string | null | undefined) ?? null;
const stepJson = (s: Step): Record<string, unknown> => ({ t: s.text, s: s.section, r: s.ingredientRefs, d: s.detail, h: s.highlights });

function check(bad: string[], what: string, actual: unknown, expected: unknown): void {
  if (isError(expected) ? isError(actual) : canon(actual) === canon(expected)) return;
  if (bad.length < 25) bad.push(`${what}\n    ts:     ${JSON.stringify(actual)}\n    kotlin: ${JSON.stringify(expected)}`);
}

test('Simplifier.shorten / sentences and FakeRecipeAi.collapse / isJunk / tokens match Kotlin', () => {
  const bad: string[] = [];
  const texts = rows('texts');
  for (const row of texts) {
    const t = row[0] as string;
    const q = JSON.stringify(t);
    check(bad, `shorten(${q})`, guard(() => Simplifier.shorten(t)), row[1]);
    check(bad, `sentences(${q})`, guard(() => Simplifier.sentences(t)), row[2]);
    check(bad, `collapse(${q})`, guard(() => FakeRecipeAi.collapse(t)), row[3]);
    check(bad, `isJunk(${q})`, guard(() => FakeRecipeAi.isJunk(t)), row[4]);
    check(bad, `tokens(${q})`, guard(() => FakeRecipeAi.tokens(t)), row[5]);
  }
  expect(bad).toEqual([]);
  expect(texts.length).toBeGreaterThan(1000);
});

test('Simplifier.join matches Kotlin', () => {
  const bad: string[] = [];
  for (const row of rows('joins')) check(bad, `join(${JSON.stringify(row[0])}, ${JSON.stringify(row[1])})`, guard(() => Simplifier.join(row[0] as string, row[1] as string)), row[2]);
  expect(bad).toEqual([]);
});

test('Simplifier.simplify and FakeRecipeAi.simplify match Kotlin', async () => {
  const bad: string[] = [];
  let i = 0;
  for (const row of rows('simplify')) {
    const o = row[0] as Record<string, unknown>;
    const r = recipe('r', o['title'] as string, {
      ingredients: strs(o['ingredients']).map((it) => IngredientParser.parse(it)),
      steps: (o['steps'] as Record<string, unknown>[]).map((s) =>
        step(s['text'] as string, { section: str(s['section']), detail: str(s['detail']), highlights: strs(s['highlights']) }),
      ),
    });
    check(bad, `simplify #${i} ${JSON.stringify(o)}`, guard(() => Simplifier.simplify(r).map(stepJson)), row[1]);
    check(bad, `fakeRecipeAi.simplify #${i}`, await guardAsync(async () => (await fakeRecipeAi.simplify(r)).map(stepJson)), row[1]);
    i++;
  }
  expect(bad).toEqual([]);
});

test('FakeRecipeAi.cleanUp matches Kotlin', async () => {
  const bad: string[] = [];
  let i = 0;
  for (const row of rows('cleanUp')) {
    const o = row[0] as Record<string, unknown>;
    const r = recipe('c', o['title'] as string, {
      description: o['description'] as string,
      ingredients: (o['ingredients'] as Record<string, unknown>[]).map((io) =>
        typeof io['parse'] === 'string'
          ? IngredientParser.parse(io['parse'])
          : ingredient(io['raw'] as string, { name: io['name'] as string, note: str(io['note']), unitText: str(io['unitText']) }),
      ),
      steps: strs(o['steps']).map((it) => step(it)),
    });
    const actual = await guardAsync(async () => {
      const res = await fakeRecipeAi.cleanUp(r);
      return {
        title: res.recipe.title,
        description: res.recipe.description,
        ingredients: res.recipe.ingredients.map(ingredientToString),
        steps: res.recipe.steps.map(stepJson),
        removed: res.removedLines,
        summary: res.summary,
        same: recipeEquals(res.recipe, copyRecipe(r, { title: res.recipe.title, description: res.recipe.description, ingredients: res.recipe.ingredients, steps: res.recipe.steps })),
      };
    });
    check(bad, `cleanUp #${i} ${JSON.stringify(o)}`, actual, row[1]);
    i++;
  }
  expect(bad).toEqual([]);
});

test('FakeRecipeAi.suggestTags matches Kotlin', async () => {
  const bad: string[] = [];
  for (const row of rows('tags')) {
    const o = row[0] as Record<string, unknown>;
    const r = recipe('t', o['title'] as string, {
      prepMinutes: (o['prep'] as number | null) ?? null,
      cookMinutes: (o['cook'] as number | null) ?? null,
      totalMinutes: (o['total'] as number | null) ?? null,
      ingredients: strs(o['ingredients']).map((it) => IngredientParser.parse(it)),
      steps: strs(o['steps']).map((it) => step(it)),
      tags: strs(o['tags']),
    });
    check(bad, `suggestTags ${JSON.stringify(o)}`, await guardAsync(() => fakeRecipeAi.suggestTags(r)), row[1]);
  }
  expect(bad).toEqual([]);
});

test('FakeRecipeAi.substitute matches Kotlin', async () => {
  const bad: string[] = [];
  let found = 0;
  for (const row of rows('subs')) {
    check(bad, `substitute(${JSON.stringify(row[0])})`, await guardAsync(() => fakeRecipeAi.substitute(row[0] as string)), row[1]);
    if (row[1] != null) found++;
  }
  expect(bad).toEqual([]);
  expect(found).toBeGreaterThan(50);
});

test('Simplifier.targetCount and the constants match Kotlin', () => {
  for (const row of rows('targets')) expect(Simplifier.targetCount(row[0] as number), `targetCount(${row[0]})`).toBe(row[1]);
  expect([Simplifier.maxChars, Simplifier.maxSentences]).toEqual(data['constants']);
});
