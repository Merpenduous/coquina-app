// Twin of coquina_flutter test/features/plus/demo_content_test.dart (app 1.0.13). Todd: "Every amount, temperature, and
// time must be kept." The shipped asset is held to that.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DemoContents, demoCleanUpRows } from '../../src/billing/demoContent';
import { SampleRecipes } from '../../src/data/sampleRecipes';
import { COURSE_LABELS } from '../../src/model/models';

const NUMBER = /(\d+\s*\/\s*\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔⅛])/g;
const VULGAR: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const value = (n: string): number => {
  if (n in VULGAR) return VULGAR[n]!;
  if (n.includes('/')) {
    const [a, b] = n.split('/');
    return Number(a!.trim()) / Number(b!.trim());
  }
  return Number(n);
};
const numbers = (lines: readonly string[]): number[] => lines.flatMap((l) => [...l.matchAll(NUMBER)].map((m) => value(m[0]))).sort((a, b) => a - b);

const asset = readFileSync(join(__dirname, '../../../../apps/mobile/assets/demo/advanced_features_demo.json'), 'utf8');
const d = DemoContents.parse(asset);

test('the app ships the same asset as the fixture copy', () => {
  expect(readFileSync(join(__dirname, '../fixtures/demo/advanced_features_demo.json'), 'utf8')).toBe(asset);
});

test('Clean up keeps every amount in the ingredients and every temperature and time in the steps', () => {
  expect(numbers(d.cleaned.ingredients)).toEqual(numbers(d.before.ingredients));
  expect(numbers(d.cleaned.steps)).toEqual(numbers(d.before.steps));
  expect(d.cleaned.steps.length).toBe(d.before.steps.length);
});

test('Clean up drops only the junk line, and the clean recipe is the shipped sample', () => {
  expect(d.before.ingredients.length).toBe(d.cleaned.ingredients.length + 1);
  expect(d.before.ingredients.at(-1)).toBe('Advertisement');
  const soup = SampleRecipes.starters()[0]!;
  expect(d.cleaned.ingredients).toEqual(soup.ingredients.map((i) => i.raw));
  expect(d.cleaned.title).toBe(soup.title);
  expect(d.photo).toBe('sample_tomato_soup');
  expect(demoCleanUpRows(d).some(([, after]) => after === '(taken out)')).toBe(true);
});

test('Simplify keeps every temperature and time, in fewer steps', () => {
  expect(numbers(d.simplified)).toEqual(numbers(d.cleaned.steps));
  expect(d.simplified.length).toBeLessThan(d.cleaned.steps.length);
  expect(d.simplified).toEqual(SampleRecipes.starters()[0]!.steps.map((s) => s.text));
});

test("Organize uses the app's course names", () => {
  const courses = new Set(Object.values(COURSE_LABELS));
  expect(d.courses.length).toBeGreaterThan(0);
  expect(d.courses.every((c) => courses.has(c))).toBe(true);
  expect(d.tags.length).toBeGreaterThan(0);
  expect(d.cuisine).not.toBe('');
});
