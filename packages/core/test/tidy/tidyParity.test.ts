// Twin of coquina_flutter test/domain/tidy/tidy_parity_test.dart: the tidy port against what the real Kotlin tidy
// code (CleanUp.kt, Organize.kt, Duplicates.kt, PantryTidy.kt on JDK 21) answered for the same inputs. tidy_parity.json
// holds the inputs and Kotlin's answers as data-class toString() texts; "THROWS <class>" means Kotlin threw, and the
// port must throw too. TIDY_PARITY_FILE points the sweep at another file written by the same harness.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { copyRecipe, pantryItemFromJson, recipeFromJson, recipeToString, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { CleanUpLogic, cleanedText, cleanedTextToString, lineChangeToString } from '../../src/tidy/cleanUp';
import { DuplicateFinder, duplicateGroupKey, duplicateGroupToString, type DuplicateGroup } from '../../src/tidy/duplicates';
import {
  aiAnswerToString,
  allTagsOf,
  OrganizeLogic,
  organizeSuggestionToString,
  type AiAnswer,
  type OrganizeSuggestion,
} from '../../src/tidy/organize';
import { PantryTidy, pantryMergeKey, pantryMergeRemoved, pantryMergeToString, type PantryMerge } from '../../src/tidy/pantryTidy';

const path = process.env.TIDY_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'tidy', 'tidy_parity.json');
const kotlin = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
const section = (name: string): unknown[] => kotlin[name] as unknown[];

/** Kotlin's `runCatching { f() }` as the harness printed it. */
function run(f: () => string): string {
  try {
    return f();
  } catch {
    return 'THROWS';
  }
}

const list = (xs: readonly string[]): string => `[${xs.join(', ')}]`;
const strs = (v: unknown): string[] => v as string[];
const show = (v: unknown): string => JSON.stringify(v);
const same = (expected: unknown, actual: string): boolean =>
  (expected as string).startsWith('THROWS') ? actual === 'THROWS' : expected === actual;

function check(problems: string[]): void {
  expect(problems.slice(0, 15), `${problems.length} differences`).toEqual([]);
}

function recipeOf(spec: unknown): Recipe {
  const o = spec as Record<string, unknown>;
  let r = recipeFromJson(o['r']);
  if (o['lines'] != null) r = copyRecipe(r, { ingredients: strs(o['lines']).map((it) => IngredientParser.parse(it)) });
  if (o['steps'] != null) r = copyRecipe(r, { steps: strs(o['steps']).map((it) => step(it)) });
  const gen = o['gen'] as [number, string, number, string] | undefined;
  if (gen !== undefined) {
    const [lines, line, tags, tag] = gen;
    r = copyRecipe(r, {
      ingredients: Array.from({ length: lines }, (_, i) => IngredientParser.parse(`${i} ${line}`)),
      tags: Array.from({ length: tags }, (_, i) => `${tag}${i}`),
    });
  }
  return r;
}

const showCleaned = (a: AiAnswer<ReturnType<typeof cleanedText>>): string => aiAnswerToString(a, cleanedTextToString);
const showOrganized = (a: AiAnswer<OrganizeSuggestion[]>): string =>
  aiAnswerToString(a, (v) => list(v.map(organizeSuggestionToString)));

test('withoutNumbering and PantryTidy.keyOf of every text', () => {
  const problems: string[] = [];
  for (const row of section('texts')) {
    const r = row as unknown[];
    const t = r[0] as string;
    for (let i = 0; i < 3; i++) {
      const got = run(() => String(CleanUpLogic.withoutNumbering(t, i)));
      if (!same(r[1 + i], got)) problems.push(`withoutNumbering(${show(t)}, ${i}): Kotlin ${show(r[1 + i])}, TS ${show(got)}`);
    }
    const key = run(() => PantryTidy.keyOf(t));
    if (!same(r[4], key)) problems.push(`keyOf(${show(t)}): Kotlin ${show(r[4])}, TS ${show(key)}`);
  }
  expect(section('texts').length).toBeGreaterThan(0);
  check(problems);
});

test('sameFood of every pair', () => {
  const problems: string[] = [];
  for (const row of section('foodPairs')) {
    const r = row as [string, string, string];
    const got = run(() => String(CleanUpLogic.sameFood(r[0], r[1])));
    if (!same(r[2], got)) problems.push(`sameFood(${show(r[0])}, ${show(r[1])}): Kotlin ${r[2]}, TS ${got}`);
  }
  check(problems);
});

test('sameStep of every pair', () => {
  const problems: string[] = [];
  for (const row of section('stepPairs')) {
    const r = row as [string, string, string[], string];
    const got = run(() => String(CleanUpLogic.sameStep(r[0], r[1], new Set(r[2]))));
    if (!same(r[3], got)) problems.push(`sameStep(${show(r[0])}, ${show(r[1])}, ${show(r[2])}): Kotlin ${r[3]}, TS ${got}`);
  }
  check(problems);
});

test('CleanUpLogic check, diff, apply, sameText and payload', () => {
  const problems: string[] = [];
  for (const row of section('clean')) {
    const o = row as Record<string, unknown>;
    const r = recipeOf(o['recipe']);
    const c = o['cleaned'] as [string, string[], string[], string[]];
    const cleaned = cleanedText(c[0], c[1], c[2], c[3]);
    let applied: Recipe | null;
    try {
      applied = CleanUpLogic.apply(r, cleaned);
    } catch {
      applied = null;
    }
    const got: Record<string, string> = {
      check: run(() => showCleaned(CleanUpLogic.check(r, cleaned))),
      diff: run(() => list(CleanUpLogic.diff(r, cleaned).map(lineChangeToString))),
      apply: run(() => recipeToString(CleanUpLogic.apply(r, cleaned))),
      sameText: run(() => (applied === null ? 'null' : String(CleanUpLogic.sameText(r, applied)))),
      payload: run(() => CleanUpLogic.payload(r)),
      hasText: run(() => String(CleanUpLogic.hasText(r))),
      tooLong: run(() => String(CleanUpLogic.tooLong(r))),
    };
    for (const [k, v] of Object.entries(got)) {
      if (!same(o[k], v)) problems.push(`${k}(${show(o['recipe'])}, ${show(c)}):\n  Kotlin ${o[k]}\n  TS     ${v}`);
    }
  }
  check(problems);
});

test('CleanUpLogic.parse and OrganizeLogic.parse of answer texts, strict and not', () => {
  const problems: string[] = [];
  for (const row of section('answers')) {
    const o = row as Record<string, unknown>;
    const r = recipeOf(o['recipe']);
    const text = o['text'] as string;
    const parsed = run(() => showCleaned(CleanUpLogic.parse(r, text)));
    if (!same(o['parse'], parsed)) problems.push(`parse(${show(text)}):\n  Kotlin ${o['parse']}\n  TS     ${parsed}`);
    const organized = run(() => showOrganized(OrganizeLogic.parse([r], text)));
    if (!same(o['organize'], organized)) problems.push(`organize(${show(text)}):\n  Kotlin ${o['organize']}\n  TS     ${organized}`);
  }
  check(problems);
});

test('OrganizeLogic payload, parse, apply and allTags', () => {
  const problems: string[] = [];
  for (const row of section('organize')) {
    const o = row as Record<string, unknown>;
    const batch = (o['batch'] as unknown[]).map(recipeOf);
    const text = o['text'] as string;
    const payload = run(() => OrganizeLogic.payload(batch));
    if (!same(o['payload'], payload)) problems.push(`payload #${batch.length}:\n  Kotlin ${o['payload']}\n  TS     ${payload}`);
    const parsed = run(() => showOrganized(OrganizeLogic.parse(batch, text)));
    if (!same(o['parse'], parsed)) problems.push(`parse(${show(text)}):\n  Kotlin ${o['parse']}\n  TS     ${parsed}`);
    const needs = run(() => list(batch.map((it) => String(OrganizeLogic.needsOrganizing(it)))));
    if (!same(o['needs'], needs)) problems.push(`needsOrganizing: Kotlin ${o['needs']}, TS ${needs}`);
    const applied: string[] = [];
    const allTags: string[] = [];
    let answer: AiAnswer<OrganizeSuggestion[]> | null;
    try {
      answer = OrganizeLogic.parse(batch, text);
    } catch {
      answer = null;
    }
    if (answer !== null && answer.kind === 'ok' && o['skipApply'] !== true) {
      answer.value.forEach((s, i) => {
        allTags.push(list(allTagsOf(s)));
        applied.push(run(() => recipeToString(OrganizeLogic.apply(batch[i]!, s, false))));
        applied.push(run(() => recipeToString(OrganizeLogic.apply(batch[i]!, s, true))));
      });
    }
    const kApplied = strs(o['applied']);
    const kTags = strs(o['allTags']);
    if (kApplied.length !== applied.length || kTags.length !== allTags.length) {
      problems.push(`apply count for ${show(text)}: Kotlin ${kApplied.length}, TS ${applied.length}`);
      continue;
    }
    applied.forEach((a, i) => {
      if (!same(kApplied[i], a)) problems.push(`apply #${i}:\n  Kotlin ${kApplied[i]}\n  TS     ${a}`);
    });
    allTags.forEach((t, i) => {
      if (kTags[i] !== t) problems.push(`allTags #${i}: Kotlin ${kTags[i]}, TS ${t}`);
    });
  }
  check(problems);
});

test('OrganizeLogic.mergeTags and usesFor', () => {
  const problems: string[] = [];
  for (const row of section('mergeTags')) {
    const r = row as [string[], string[], string];
    const got = run(() => list(OrganizeLogic.mergeTags(r[0], r[1])));
    if (!same(r[2], got)) problems.push(`mergeTags(${show(r[0])}, ${show(r[1])}): Kotlin ${r[2]}, TS ${got}`);
  }
  for (const row of section('usesFor')) {
    const r = row as [number, string];
    const got = run(() => String(OrganizeLogic.usesFor(r[0])));
    if (!same(r[1], got)) problems.push(`usesFor(${r[0]}): Kotlin ${r[1]}, TS ${got}`);
  }
  check(problems);
});

test('DuplicateFinder groups, merge, sameContent and pairKey', () => {
  const problems: string[] = [];
  for (const row of section('boxes')) {
    const o = row as Record<string, unknown>;
    const box = (o['recipes'] as unknown[]).map(recipeOf);
    const notDup = new Set(strs(o['notDuplicates']));
    let groups: DuplicateGroup[];
    try {
      groups = DuplicateFinder.groups(box, notDup);
    } catch {
      groups = [];
    }
    const got: Record<string, string> = {
      groups: run(() => list(DuplicateFinder.groups(box, notDup).map(duplicateGroupToString))),
      keys: run(() => list(groups.map(duplicateGroupKey))),
      merge: run(() => recipeToString(DuplicateFinder.merge(box[0]!, box.slice(1)))),
      sameContent: run(() =>
        list([
          DuplicateFinder.sameContent(box[0]!, box[1]!),
          DuplicateFinder.sameContent(box[0]!, copyRecipe(box[0]!, { updatedAt: 5, photoRef: 'z' })),
          DuplicateFinder.sameContent(box[0]!, copyRecipe(box[0]!, { notes: `${box[0]!.notes}!` })),
        ].map(String)),
      ),
      pairKey: DuplicateFinder.pairKey(box[1]!.id, box[0]!.id),
    };
    for (const [k, v] of Object.entries(got)) {
      if (!same(o[k], v)) problems.push(`${k}(${show(o['recipes'])}):\n  Kotlin ${o[k]}\n  TS     ${v}`);
    }
    const kMerges = strs(o['groupMerges']);
    const merges = groups.map((g) => run(() => recipeToString(DuplicateFinder.merge(g.recipes[0]!, g.recipes.slice(1)))));
    if (kMerges.length !== merges.length) problems.push(`group count: Kotlin ${kMerges.length}, TS ${merges.length}`);
    else merges.forEach((m, i) => {
      if (!same(kMerges[i], m)) problems.push(`group merge #${i}:\n  Kotlin ${kMerges[i]}\n  TS     ${m}`);
    });
  }
  check(problems);
});

test('PantryTidy.merges', () => {
  const problems: string[] = [];
  for (const row of section('pantries')) {
    const o = row as Record<string, unknown>;
    const items = (o['items'] as unknown[]).map(pantryItemFromJson);
    let merges: PantryMerge[];
    try {
      merges = PantryTidy.merges(items);
    } catch {
      merges = [];
    }
    // Todd (2026-12-01): bars duplicates now become one item with a container per row (pantry/containers.ts), so the
    // merged level and fraction are no longer Kotlin's (the fullest row's); everything else is still checked.
    const noAmount = (v: unknown): unknown =>
      typeof v === 'string' ? v.replace(/merged=PantryItem\((.*?)level=\w+, (.*?), fraction=[^)]*\)/g, 'merged=PantryItem($1$2)') : Array.isArray(v) ? v.map(noAmount) : v;
    const got = run(() => list(PantryTidy.merges(items).map((m) => noAmount(pantryMergeToString(m)) as string)));
    if (!same(noAmount(o['merges']), got)) problems.push(`merges(${show(o['items'])}):\n  Kotlin ${o['merges']}\n  TS     ${got}`);
    const extra = run(() => list(merges.map((m) => list([pantryMergeKey(m), list(pantryMergeRemoved(m).map((it) => it.id))]))));
    if (!same(o['extra'], extra)) problems.push(`key/removed: Kotlin ${o['extra']}, TS ${extra}`);
  }
  check(problems);
});
