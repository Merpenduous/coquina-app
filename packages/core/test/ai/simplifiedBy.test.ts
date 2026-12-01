// Todd 2026-12-01 (item 6): the strength that made a recipe's simplified steps, per phone, matched to those steps.
import { expect, test } from 'vitest';
import { SimplifiedBy, simplifiedSig, strengthShort } from '../../src/ai/simplifiedBy';
import { step } from '../../src/model/units';

const four = [step('Mix.'), step('Rest.'), step('Shape.'), step('Bake 20 minutes.')];

test('the strength is found only for the exact steps it was saved with', () => {
  const json = SimplifiedBy.withEntry(null, 'r1', 'ruthless', four);
  expect(SimplifiedBy.strengthFor(json, 'r1', four)).toBe('ruthless');
  expect(SimplifiedBy.strengthFor(json, 'r1', [step('Mix and rest.'), ...four.slice(2)])).toBeNull();
  expect(SimplifiedBy.strengthFor(json, 'r2', four)).toBeNull();
  expect(SimplifiedBy.strengthFor(json, 'r1', null)).toBeNull();
  expect(strengthShort('ruthless')).toBe('Ruthless');
  expect(strengthShort('simplify')).toBe('Simplify');
});

test('entries replace, remove, survive junk and are capped at 300', () => {
  let json = SimplifiedBy.withEntry('not json', 'r1', 'simplify', four);
  json = SimplifiedBy.withEntry(json, 'r1', 'aggressive', four);
  expect(SimplifiedBy.strengthFor(json, 'r1', four)).toBe('aggressive');
  expect(SimplifiedBy.withEntry(json, 'r1', null, null)).toBe('{}');
  for (let i = 0; i < 305; i++) json = SimplifiedBy.withEntry(json, `x${i}`, 'simplify', four);
  expect(Object.keys(JSON.parse(json)).length).toBe(300);
  expect(SimplifiedBy.strengthFor(json, 'x304', four)).toBe('simplify');
  expect(SimplifiedBy.strengthFor(json, 'r1', four)).toBeNull();
  expect(simplifiedSig([])).toBe('0');
});
