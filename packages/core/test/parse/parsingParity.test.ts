// Twin of coquina_flutter test/domain/parse/parsing_parity_test.dart: parsing_parity.json was recorded from the
// compiled Kotlin Parsing.kt on java.util.regex (JDK 21), with case-fold, NBSP, U+0085/U+2028 and NFD variants.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { kotlinDoubleEquals } from '../../src/kotlin/numbers';
import { IngredientParser, PasteSplitter, step, StepLinker, TimerDetector } from '../../src/parse/parsing';

const path = process.env.PARSING_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'parse', 'parsing_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, unknown>[]>;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const isError = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v) && 'error' in v;
const guard = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    return { error: String(e) };
  }
};
const deepEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function check(key: string, mismatch: (row: Record<string, unknown>) => string | null): void {
  const rows = data[key]!;
  expect(rows.length).toBeGreaterThan(0);
  const bad: string[] = [];
  for (const row of rows) {
    const m = mismatch(row);
    if (m !== null) bad.push(m);
  }
  expect(bad.slice(0, 25), `${key}: ${bad.length} of ${rows.length} differ from Kotlin`).toEqual([]);
}

function checkStrings(field: string, actual: (s: string) => unknown, same: (a: unknown, b: unknown) => boolean = deepEq): void {
  check('strings', (row) => {
    const s = row['s'] as string;
    const expected = row[field];
    const got = guard(() => actual(s));
    if (isError(expected) ? isError(got) : !isError(got) && same(expected, got)) return null;
    return `${field}(${JSON.stringify(s)}): Kotlin ${JSON.stringify(expected)}, TS ${JSON.stringify(got)}`;
  });
}

describe('parsing parity with Kotlin', () => {
  test('IngredientParser.parse', () => {
    checkStrings(
      'parse',
      (s) => {
        const i = IngredientParser.changedFromKotlin(s) ? IngredientParser.parseAsKotlin(s) : IngredientParser.parse(s);
        return {
          raw: i.raw,
          amount: i.amount === null ? null : [i.amount.min, i.amount.max],
          unit: i.unit,
          unitText: i.unitText,
          name: i.name,
          note: i.note,
          section: i.section,
        };
      },
      (expected, got) => {
        const e = expected as Record<string, unknown>;
        const g = got as Record<string, unknown>;
        const ea = e['amount'] as unknown[] | null;
        const ga = g['amount'] as unknown[] | null;
        const amountSame =
          ea === null ? ga === null : ga !== null && kotlinDoubleEquals(num(ea[0]), num(ga[0])) && kotlinDoubleEquals(num(ea[1]), num(ga[1]));
        return amountSame && ['raw', 'unit', 'unitText', 'name', 'note', 'section'].every((k) => e[k] === g[k]);
      },
    );
  });

  test('IngredientParser.takeInnerParens', () => {
    checkStrings('parens', (s) => {
      const notes: string[] = [];
      const out = IngredientParser.takeInnerParens(s, notes);
      return [out, notes];
    });
  });

  test('TimerDetector.find', () => {
    checkStrings('timers', (s) => TimerDetector.find(s).map((t) => [t.label, t.seconds, t.start, t.endExclusive]));
  });

  test('TimerDetector.parseDurationSeconds', () => {
    checkStrings('duration', (s) => TimerDetector.parseDurationSeconds(s));
  });

  test('StepLinker.tokens', () => {
    checkStrings('tokens', (s) => StepLinker.tokens(s));
  });

  test('PasteSplitter.splitLines', () => {
    checkStrings('splitLines', (s) => PasteSplitter.splitLines(s));
  });

  test('PasteSplitter.split', () => {
    check('pastes', (row) => {
      const text = row['text'] as string;
      const expected = row['draft'];
      const got = guard(() => {
        const d = PasteSplitter.splitAsKotlin(text); // split differs on purpose (parsing.ts)
        return {
          title: d.title,
          description: d.description,
          servings: d.servings,
          yieldText: d.yieldText,
          prepMinutes: d.prepMinutes,
          cookMinutes: d.cookMinutes,
          totalMinutes: d.totalMinutes,
          ingredients: d.ingredients,
          steps: d.steps,
        };
      });
      if (isError(expected) ? isError(got) : deepEq(expected, got)) return null;
      return `split(${JSON.stringify(text)}): Kotlin ${JSON.stringify(expected)}, TS ${JSON.stringify(got)}`;
    });
  });

  test('StepLinker.link', () => {
    check('links', (row) => {
      const ings = (row['ingredients'] as string[]).map((s) => IngredientParser.parse(s));
      const steps = (row['steps'] as string[]).map((s) => step(s));
      const expected = row['refs'];
      const got = guard(() => StepLinker.link(ings, steps).map((it) => it.ingredientRefs));
      if (isError(expected) ? isError(got) : deepEq(expected, got)) return null;
      return `link(${JSON.stringify(row['ingredients'])}): Kotlin ${JSON.stringify(expected)}, TS ${JSON.stringify(got)}`;
    });
  });

  test('the sweep covers the cases it claims', () => {
    const strings = data['strings']!;
    expect(strings.length).toBeGreaterThan(3000);
    expect(strings.filter((r) => deepEq(r['timers'], [])).length).toBeLessThan(strings.length - 500);
    expect(data['pastes']!.length).toBeGreaterThan(150);
    expect(data['links']!.length).toBeGreaterThan(50);
  });
});
