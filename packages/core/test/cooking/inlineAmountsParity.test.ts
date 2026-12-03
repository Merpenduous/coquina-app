// Twin of coquina_flutter test/domain/cooking/inline_amounts_parity_test.dart: inline_amounts_parity.json was recorded
// from the compiled Kotlin InlineAmounts.kt on JDK 21 (case-fold, NBSP, NFD variants, edge factors, 900 random steps).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { KotlinUnitParity } from '../../src/units/units';

// Recorded from the Kotlin app before 2026-12-02, when Metric started weighing dry goods and a counted thing scaled to
// one or less took the singular (bug hunt items 25 and 26; their own tests are test/units/kitchenUnits.test.ts). Every
// other rule is still checked against Kotlin, row by row.
beforeAll(() => {
  KotlinUnitParity.on = true;
});
afterAll(() => {
  KotlinUnitParity.on = false;
});
import { InlineAmounts, inlineStepToString, mapOffset, type InlineStep } from '../../src/cooking/inlineAmounts';
import type { UnitSystem } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';

const override = process.env.INLINE_AMOUNTS_PARITY_FILE;
const path = override ?? join(__dirname, '..', 'fixtures', 'cooking', 'inline_amounts_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const cases = data['cases'] as Record<string, unknown>[];
const lineSets = (data['lineSets'] as [string, string | null][][]).map((set) => set.map(([l, s]) => IngredientParser.parse(l, s)));

const describeCase = (c: Record<string, unknown>): string =>
  `step=${JSON.stringify(c['step'])} lines=#${c['lines']} factor=${c['factor']} system=${c['system']} section=${JSON.stringify(c['section'])}`;

const run = (c: Record<string, unknown>): InlineStep =>
  InlineAmounts.build(c['step'] as string, lineSets[c['lines'] as number]!, Number(c['factor']), c['system'] as UnitSystem, (c['section'] as string | null) ?? null);

function check(mismatch: (c: Record<string, unknown>, r: InlineStep) => string | null): void {
  const bad: string[] = [];
  for (const c of cases) {
    const m = mismatch(c, run(c));
    if (m !== null) bad.push(`${describeCase(c)}\n    ${m}`);
  }
  expect(bad.slice(0, 15), `${bad.length} of ${cases.length} differ`).toEqual([]);
}

describe('inline amounts parity with Kotlin', () => {
  test('the file covers changed and unchanged steps', () => {
    expect(String(data['jvm'])).toMatch(/^21\./);
    const changed = cases.filter((c) => 'offsets' in c).length;
    if (override === undefined) {
      expect(cases.length).toBe(3508);
      expect(changed).toBe(1539);
    }
  });

  test('text and original', () => {
    check((c, r) => {
      const original = (c['original'] ?? c['step']) as string;
      if (r.original !== original) return `original ${JSON.stringify(r.original)} != ${JSON.stringify(original)}`;
      if (r.text !== c['text']) return `text ${JSON.stringify(r.text)} != ${JSON.stringify(c['text'])}`;
      return null;
    });
  });

  test('amounts and edits', () => {
    check((c, r) => {
      const amounts = r.amounts.map((a) => `[${a.start},${a.end},${a.ingredientIndex}]`).join('');
      const want = (c['amounts'] as number[][]).map((a) => `[${a.join(',')}]`).join('');
      if (amounts !== want) return `amounts ${amounts} != ${want}`;
      const edits = r.edits.map((e) => JSON.stringify([e.start, e.end, e.replacement])).join('');
      const wantEdits = (c['edits'] as unknown[]).map((e) => JSON.stringify(e)).join('');
      return edits === wantEdits ? null : `edits ${edits} != ${wantEdits}`;
    });
  });

  test('mapOffset for every offset', () => {
    check((c, r) => {
      const length = (c['step'] as string).length;
      const want = 'offsets' in c ? (c['offsets'] as number[]) : null;
      for (let o = -2; o <= length + 2; o++) {
        const expected = want === null ? o : want[o + 2]!;
        if (mapOffset(r, o) !== expected) return `mapOffset(${o}) = ${mapOffset(r, o)}, JVM ${expected}`;
      }
      return null;
    });
  });

  test('toString', () => {
    check((c, r) => {
      const want = c['str'];
      if (want === undefined || want === null) return null;
      return inlineStepToString(r) === want ? null : `toString ${JSON.stringify(inlineStepToString(r))} != ${JSON.stringify(want)}`;
    });
  });
});
