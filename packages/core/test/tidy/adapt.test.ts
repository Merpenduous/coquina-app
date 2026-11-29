// Twin of coquina_flutter test/domain/tidy/adapt_test.dart. Todd's change (1.0.21): "Adapt to my preferences": the
// payload, the app's own check (swaps allowed, diet / allergy claims refused), the review lines and the saved copy.
import { expect, test } from 'vitest';
import { recipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { IngredientParser } from '../../src/parse/parsing';
import { AdaptLogic, paysOnSave, type AdaptAnswer } from '../../src/tidy/adapt';
import type { CleanedText } from '../../src/tidy/cleanUp';
import type { AiAnswer } from '../../src/tidy/organize';

const chili = (f: { title?: string; tags?: string[]; notes?: string } = {}): Recipe =>
  recipe('r1', f.title ?? 'Beef Chili', {
    photo: '/files/chili.jpg',
    servings: 4,
    sourceUrl: 'https://example.org/chili',
    ingredients: ['1 lb ground beef', '1 cup shredded cheddar', '2 tsp chili powder'].map((it) => IngredientParser.parse(it)),
    steps: [step('Brown the beef.'), step('Simmer 20 minutes.'), step('Top with the cheese.')],
    tags: f.tags ?? ['Dinner', 'Gluten free'],
    courses: ['DINNER'],
    favorite: true,
    rating: 5,
    cookedCount: 3,
    simplifiedSteps: [step('Cook it all.')],
    notes: f.notes ?? '',
    createdAt: 10,
    updatedAt: 20,
  });

const answerObj = (f: { title?: string; ingredients?: string[]; steps?: string[]; changes?: string[] } = {}): Record<string, unknown> => ({
  kind: 'adapt',
  title: f.title ?? 'Chicken Chili',
  ingredients: f.ingredients ?? ['1.5 lb ground chicken', '1 tsp chili powder', '1 avocado'],
  steps: f.steps ?? ['Brown the chicken until it reaches 165°F.', 'Simmer 25 minutes.'],
  changes: f.changes ?? ['Swapped the beef for chicken.', 'Left out the cheese and added avocado.'],
});
const answer = (f: Parameters<typeof answerObj>[0] = {}): string => JSON.stringify(answerObj(f));

function full(a: AiAnswer<AdaptAnswer>): AdaptAnswer {
  if (a.kind !== 'ok') throw new Error(`expected Ok, got ${JSON.stringify(a)}`);
  return a.value;
}
const ok = (a: AiAnswer<AdaptAnswer>): CleanedText => full(a).text;
const refused = (reason: string): AiAnswer<never> => ({ kind: 'refused', reason });

test('preferences: trimmed, blanks and repeats (any case) left out, at most 8, each cut to 120', () => {
  expect(AdaptLogic.preferences([' No dairy ', '', 'no DAIRY', 'Less   spicy', '  '])).toEqual(['No dairy', 'Less spicy']);
  expect(AdaptLogic.preferences(Array.from({ length: 12 }, (_, i) => `p${i}`))).toHaveLength(8);
  expect(AdaptLogic.preferences(['x'.repeat(300)])[0]).toHaveLength(120);
});

test('suggestion chips and the note use plain words, never a promise', () => {
  expect(AdaptLogic.suggestions).toEqual([
    'No dairy', 'No gluten', 'No eggs', 'Vegetarian swap', 'Vegan swap', 'Less spicy', 'No mushrooms', 'Use chicken instead of beef',
  ]);
  expect(AdaptLogic.disclaimerText).toBe(
    'Adapted recipes are created automatically as a convenience. They may miss ingredients, substitutions or ' +
      'cross-contact. Do not rely on them for food allergies, intolerances or medical diets. Always check every ' +
      'label and ingredient yourself.',
  );
  expect(AdaptLogic.disclaimerVersion).toBe(1);
  expect(AdaptLogic.bannerText).toBe('Auto-adapted. Not for allergies or medical diets. Check every ingredient.');
});

test("Todd's change (1.0.22): the verdict; a 1.0.21 answer (no verdict) reads as adaptable", () => {
  expect(full(AdaptLogic.parse(chili(), answer())).verdict).toBe('adaptable');
  const no = full(
    AdaptLogic.parse(
      chili(),
      '{"kind":"adapt","verdict":"not","reason":" It is all about the beef. ","unmetPreferences":[],' +
        '"title":"","ingredients":[],"steps":[],"changes":[]}',
    ),
  );
  expect([no.verdict, no.reason, no.text.title, paysOnSave(no)]).toEqual(['not', 'It is all about the beef.', '', false]);
  const partly = { ...answerObj(), verdict: 'partly', reason: 'The cheese is the point.', unmetPreferences: ['No dairy', ' '], saveToken: 'tok-123' };
  const p = full(AdaptLogic.parse(chili(), JSON.stringify(partly)));
  expect([p.verdict, p.saveToken, paysOnSave(p)]).toEqual(['partly', 'tok-123', true]);
  expect(p.unmet).toEqual(['No dairy']);
  expect(AdaptLogic.parse(chili(), JSON.stringify({ ...partly, title: 'Vegan Chili' }))).toEqual(refused('diet or allergy word'));
  expect(AdaptLogic.savePayload('tok-123')).toBe('{"token":"tok-123"}');
});

test("Todd's change (1.0.22): the banner is the first line of the notes; the page shows it apart", () => {
  const notes = `${AdaptLogic.bannerText}\n\nMade from "Beef Chili".`;
  expect(AdaptLogic.hasBanner(notes)).toBe(true);
  expect(AdaptLogic.hasBanner(`  \n${AdaptLogic.bannerText}\nx`)).toBe(true);
  expect(AdaptLogic.notesWithoutBanner(notes)).toBe('Made from "Beef Chili".');
  expect(AdaptLogic.hasBanner(`Grandma says: ${AdaptLogic.bannerText}`)).toBe(false);
  expect(AdaptLogic.notesWithoutBanner('Grandma likes it hot.')).toBe('Grandma likes it hot.');
  expect(AdaptLogic.notesWithoutBanner(AdaptLogic.bannerText)).toBe('');
});

test('payload: the recipe text plus the preferences, as the server reads it', () => {
  expect(JSON.parse(AdaptLogic.payload(chili(), ['No dairy', 'Use chicken instead of beef']))).toEqual({
    title: 'Beef Chili',
    ingredients: ['1 lb ground beef', '1 cup shredded cheddar', '2 tsp chili powder'],
    steps: ['Brown the beef.', 'Simmer 20 minutes.', 'Top with the cheese.'],
    preferences: ['No dairy', 'Use chicken instead of beef'],
  });
  expect(AdaptLogic.tooLong(chili(), ['No dairy'])).toBe(false);
});

test('swaps are allowed: new ingredients, new amounts, another number of lines', () => {
  const a = ok(AdaptLogic.parse(chili(), answer()));
  expect(a.title).toBe('Chicken Chili');
  expect(a.ingredients).toEqual(['1.5 lb ground chicken', '1 tsp chili powder', '1 avocado']);
  expect(a.steps).toHaveLength(2);
  const b = ok(AdaptLogic.parse(chili({ title: 'Vegan Chili' }), answer({ title: 'Vegan Chili', ingredients: ['2 cans black beans', '  '], changes: [] })));
  expect(b.ingredients).toEqual(['2 cans black beans']);
});

test('any new diet or allergy claim is refused, wherever it is (the preferences never count as the baseline)', () => {
  for (const bad of [
    answer({ title: 'Dairy-Free Chicken Chili' }),
    answer({ title: 'Vegetarian Chili' }),
    answer({ ingredients: ['1 cup dairy free cheese'] }),
    answer({ ingredients: ['1 cup gluten-free flour'] }),
    answer({ steps: ['Brown the chicken. Now it is keto friendly.'] }),
    answer({ changes: ['Made it vegan.'] }),
    answer({ changes: ['Safe for a nut allergy now.'] }),
    answer({ changes: ['Now low carb.'] }),
    answer({ changes: ['Free of dairy.'] }),
  ]) {
    expect(AdaptLogic.parse(chili(), bad), bad).toEqual(refused('diet or allergy word'));
  }
  expect(AdaptLogic.parse(chili(), answer({ changes: ['Took out the dairy', 'Free time saved.'] })).kind).toBe('ok');
});

test('an empty, unreadable or stand-in answer is not a rewrite', () => {
  expect(AdaptLogic.parse(chili(), answer({ title: ' ' }))).toEqual(refused('title'));
  expect(AdaptLogic.parse(chili(), answer({ ingredients: [''] }))).toEqual(refused('ingredients'));
  expect(AdaptLogic.parse(chili(), answer({ steps: [] }))).toEqual(refused('steps'));
  expect(AdaptLogic.parse(chili(), 'not json')).toEqual(refused('unreadable'));
  expect(AdaptLogic.parse(chili(), '{"title":"x","ingredients":[],"steps":[]}')).toEqual(refused('unreadable'));
  expect(AdaptLogic.parse(chili(), '{"stub":true,"kind":"adapt","title":"","ingredients":[],"steps":[],"changes":[]}')).toEqual({ kind: 'stub' });
});

test('review: before / after per line, a line on one side only against nothing, unchanged lines left out', () => {
  const a = ok(AdaptLogic.parse(chili(), answer()));
  expect(AdaptLogic.diff(chili(), a)).toEqual([
    { before: 'Beef Chili', after: 'Chicken Chili' },
    { before: '1 lb ground beef', after: '1.5 lb ground chicken' },
    { before: '1 cup shredded cheddar', after: '1 tsp chili powder' },
    { before: '2 tsp chili powder', after: '1 avocado' },
    { before: 'Brown the beef.', after: 'Brown the chicken until it reaches 165°F.' },
    { before: 'Simmer 20 minutes.', after: 'Simmer 25 minutes.' },
    { before: 'Top with the cheese.', after: '' },
  ]);
});

test('saved as a NEW copy "<title> (adapted)" with the note; the original is untouched', () => {
  const original = chili({ notes: 'Grandma likes it hot.' });
  const a = ok(AdaptLogic.parse(original, answer()));
  const copy = AdaptLogic.copy(original, ['No dairy', 'Use chicken instead of beef'], a);
  expect(copy.id).toBe('');
  expect(copy.title).toBe('Chicken Chili (adapted)');
  expect(copy.ingredients.map((i) => i.raw)).toEqual(a.ingredients);
  expect(copy.steps.map((s) => s.text)).toEqual(a.steps);
  expect(copy.notes).toBe(
    'Auto-adapted. Not for allergies or medical diets. Check every ingredient.\n\n' +
      'Made from "Beef Chili". You asked for: No dairy, Use chicken instead of beef.\n\n' +
      'What changed:\n- Swapped the beef for chicken.\n- Left out the cheese and added avocado.\n\n' +
      'Grandma likes it hot.',
  );
  expect(AdaptLogic.hasBanner(copy.notes)).toBe(true);
  const again = AdaptLogic.copy(copy, ['Less spicy'], a, ['No dairy']);
  expect(again.notes.split(AdaptLogic.bannerText)).toHaveLength(2);
  expect(again.notes).toContain('You asked for: Less spicy.\nNot changed: No dairy.');
  expect(copy.tags).toEqual(['Dinner']);
  expect(copy.courses).toEqual(['DINNER']);
  expect([copy.photo, copy.servings, copy.sourceUrl]).toEqual(['/files/chili.jpg', 4, 'https://example.org/chili']);
  expect([copy.favorite, copy.rating, copy.cookedCount, copy.simplifiedSteps, copy.createdAt, copy.updatedAt]).toEqual([false, null, 0, null, 0, 0]);
  expect(AdaptLogic.copyTitle('Chili (adapted)')).toBe('Chili (adapted)');
  expect(original.title).toBe('Beef Chili');
});
