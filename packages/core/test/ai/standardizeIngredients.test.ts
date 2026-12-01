// Todd 2026-12-01 (item 8): Standardize ingredients: payload, reading the answer, saving and undoing.
import { expect, test } from 'vitest';
import { AiBackedRecipeAi } from '../../src/ai/aiBackedRecipeAi';
import { FunctionsAiGateway } from '../../src/ai/functionsAiGateway';
import { StandardizeIngredients } from '../../src/ai/standardizeIngredients';
import { AdvancedFeatures } from '../../src/cloud/advancedFeature';
import { AiResults, type AiGateway, type AiKind } from '../../src/cloud/cloudContracts';
import { recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser, StepLinker } from '../../src/parse/parsing';

const ings = [IngredientParser.parse('½ C. flour'), IngredientParser.parse('two eggs'), IngredientParser.parse('Butter', 'For frying')];
const base = recipe('r', 'Pancakes', { ingredients: ings, steps: StepLinker.link(ings, [step('Beat the eggs.'), step('Stir in the flour.'), step('Fry in butter.')]) });

test('the kind is STANDARDIZE on the wire as standardize, under the Simplify switch', () => {
  expect(FunctionsAiGateway.serverKind('STANDARDIZE')).toBe('standardize');
  expect(AdvancedFeatures.of('STANDARDIZE')).toBe('simplify');
});

test('payload: lines, steps, and sections only when a line has one', () => {
  const p = JSON.parse(StandardizeIngredients.payload(base));
  expect(p.ingredients).toEqual(['½ C. flour', 'two eggs', 'Butter']);
  expect(p.steps.length).toBe(3);
  expect(p.sections).toEqual(['', '', 'For frying']);
  const plain = recipe('p', 'x', { ingredients: [IngredientParser.parse('1 egg')] });
  expect(JSON.parse(StandardizeIngredients.payload(plain)).sections).toBeUndefined();
});

test('reading the answer: ok, unchanged, stub, and anything that does not line up', () => {
  const ans = (o: object): string => JSON.stringify(o);
  const ok = StandardizeIngredients.parse(base, ans({ ingredients: [{ from: 1, line: '2 eggs' }, { from: 0, line: '1/2 cup flour' }, { from: 2, line: 'butter' }], changes: ['Units one way.'] }));
  expect(ok.kind === 'ok' && ok.lines.map((l) => l.after)).toEqual(['2 eggs', '1/2 cup flour', 'butter']);
  expect(ok.kind === 'ok' && ok.changes).toEqual(['Units one way.']);
  expect(StandardizeIngredients.parse(base, ans({ unchanged: true, ingredients: [], changes: [] })).kind).toBe('unchanged');
  const stub = StandardizeIngredients.parse(base, ans({ stub: true }));
  expect(stub.kind === 'failed' && stub.message).toBe(FunctionsAiGateway.notOnYetMessage);
  // Short, repeated, or a line moved into another section.
  expect(StandardizeIngredients.parse(base, ans({ ingredients: [{ from: 0, line: 'a' }], changes: [] })).kind).toBe('failed');
  expect(StandardizeIngredients.parse(base, ans({ ingredients: [{ from: 0, line: 'a' }, { from: 0, line: 'b' }, { from: 2, line: 'c' }], changes: [] })).kind).toBe('failed');
  expect(StandardizeIngredients.parse(base, ans({ ingredients: [{ from: 2, line: 'butter' }, { from: 0, line: 'f' }, { from: 1, line: 'e' }], changes: [] })).kind).toBe('failed');
  expect(StandardizeIngredients.parse(base, 'nope').kind).toBe('failed');
  const lim = StandardizeIngredients.answer(base, AiResults.limitReached('No uses left.', null));
  expect(lim.kind === 'failed' && lim.message).toBe('No uses left.');
});

test('save re-reads the lines, keeps sections and relinks the steps; undo puts the old list back', () => {
  const ok = StandardizeIngredients.parse(base, JSON.stringify({ ingredients: [{ from: 1, line: '2 eggs' }, { from: 0, line: '1/2 cup flour' }, { from: 2, line: 'Butter' }], changes: [] }));
  if (ok.kind !== 'ok') throw new Error('expected ok');
  const saved = StandardizeIngredients.apply(base, ok.lines);
  expect(saved.ingredients.map((i) => i.raw)).toEqual(['2 eggs', '1/2 cup flour', 'Butter']);
  expect(saved.ingredients[2]).toBe(base.ingredients[2]); // unchanged line kept as it was
  expect(saved.ingredients[2]!.section).toBe('For frying');
  expect(saved.steps.map((s) => s.ingredientRefs)).toEqual([[0], [1], [2]]);
  expect(saved.steps.map((s) => s.text)).toEqual(base.steps.map((s) => s.text));
  const back = StandardizeIngredients.restore(saved, base.ingredients);
  expect(back.ingredients.map((i) => i.raw)).toEqual(['½ C. flour', 'two eggs', 'Butter']);
  expect(back.steps.map((s) => s.ingredientRefs)).toEqual([[1], [0], [2]]);
});

test('AiBackedRecipeAi asks once with the STANDARDIZE kind', async () => {
  const asked: AiKind[] = [];
  const gw: AiGateway = {
    ask: async (kind) => { asked.push(kind); return AiResults.ok('{"unchanged":true,"ingredients":[],"changes":[]}', 5, { counted: false }); },
    remaining: async () => null,
  };
  expect((await new AiBackedRecipeAi(gw).standardizeIngredients(base)).kind).toBe('unchanged');
  expect(asked).toEqual(['STANDARDIZE']);
});
