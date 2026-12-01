// Tidy up on a shared box (2026-12-01): the box's recipes are copied into a memory-only container, the usual tools
// change them there, and each changed recipe is saved back through the box's own path; undo saves the old one back.
import { expect, test } from 'vitest';
import { recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { SettingsStore } from '../../src/settings/settingsStore';
import { cleanedText } from '../../src/tidy/cleanUp';
import { organizeSuggestion } from '../../src/tidy/organize';
import { BoxTidy, type BoxSaveOutcome, type BoxTidySource } from '../../src/tidy/boxTidy';
import { nodeSql } from '../data/nodeSql';

function setup(rs: Recipe[], outcome: (r: Recipe) => BoxSaveOutcome | 'fail' = () => 'updated') {
  const saved: Recipe[] = [];
  const source: BoxTidySource = {
    name: 'the family box',
    note: '',
    load: async () => rs,
    save: async (r) => {
      const o = outcome(r);
      if (o === 'fail') throw new Error('offline');
      saved.push(r);
      return o;
    },
  };
  let now = 1000;
  const data = BoxTidy.container(nodeSql(), nodeSql(), SettingsStore.inMemory(), () => now++);
  const box = new BoxTidy(data, source, { quietMs: 1 });
  return { box, data, saved };
}

const soup = recipe('aaaaaaaaaaaaaaaaaaaaaaaa', 'soup', { ingredients: [IngredientParser.parse('1 onoin')], steps: [step('cook it')], createdAt: 5 });
const pie = recipe('bbbbbbbbbbbbbbbbbbbbbbbb', 'Pie', { steps: [step('Bake.')], createdAt: 6 });

test('loads the box (ids kept, no account), saves back only what a tool changed, and undo saves the old one back', async () => {
  const s = setup([soup, pie]);
  await s.box.start();
  expect(s.box.state.value).toMatchObject({ stage: 'READY', count: 2 });
  expect(s.data.recipes.all().map((r) => r.id).sort()).toEqual([soup.id, pie.id]);
  expect(s.data.auth.signedInUser.value).toBeNull();
  // Nothing changed yet: nothing goes back.
  await s.box.flush();
  expect(s.saved).toEqual([]);
  const r = s.data.tidy.applyCleanUp([[s.data.recipes.get(soup.id)!, cleanedText('Soup', ['1 onion'], ['Cook it.'], [])]]);
  expect(r.changed).toBe(1);
  await s.box.flush();
  expect(s.saved.map((x) => [x.id, x.title])).toEqual([[soup.id, 'Soup']]);
  expect(s.box.state.value.updated).toBe(1);
  s.data.tidy.undo(r.batchId!);
  await s.box.flush();
  expect(s.saved.map((x) => x.title)).toEqual(['Soup', 'soup']);
  await s.box.close();
});

test("a member's change counts as waiting; a failed save is counted and not retried until it changes again", async () => {
  let fail = true;
  const s = setup([soup, pie], (r) => (r.id === pie.id && fail ? 'fail' : 'pending'));
  await s.box.start();
  s.data.tidy.applyOrganize([[s.data.recipes.get(soup.id)!, organizeSuggestion(soup.id, ['DINNER'], ['Easy'], 'French')], [s.data.recipes.get(pie.id)!, organizeSuggestion(pie.id, ['SNACKS'], ['Sweet'], 'American')]], false);
  await s.box.flush();
  expect(s.box.state.value).toMatchObject({ pending: 1, failed: 1 });
  await s.box.flush();
  expect(s.box.state.value).toMatchObject({ pending: 1, failed: 1 });
  fail = false;
  s.data.tidy.applyOrganize([[s.data.recipes.get(pie.id)!, organizeSuggestion(pie.id, ['SNACKS'], ['Sweet', 'Fruit'], 'American')]], true);
  await s.box.flush();
  expect(s.box.state.value).toMatchObject({ pending: 2, failed: 1 });
});

test('changes made just before leaving are saved on close; a box that fails to load says why', async () => {
  const s = setup([soup]);
  await s.box.start();
  s.data.tidy.applyCleanUp([[s.data.recipes.get(soup.id)!, cleanedText('Soup', ['1 onion'], ['Cook it.'], [])]]);
  await s.box.close();
  expect(s.saved.map((x) => x.title)).toEqual(['Soup']);

  const data = BoxTidy.container(nodeSql(), nodeSql(), SettingsStore.inMemory());
  const bad = new BoxTidy(data, { name: 'x', note: '', load: async () => Promise.reject(new Error("You're not in a family.")), save: async () => 'updated' });
  await bad.start();
  expect(bad.state.value).toMatchObject({ stage: 'FAILED', error: "You're not in a family." });
});
