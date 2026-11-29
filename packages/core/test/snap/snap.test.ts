// Twin of the SnapText group in coquina_flutter test/features/add/snap_test.dart (the screen tests come with the app;
// prepareJpeg is image code and lives in the app too).
import { expect, test } from 'vitest';
import { SnapModes, SnapText } from '../../src/snap/snap';

const cleanPage =
  'Lemon Bars\nServes 12\nIngredients\n1 cup flour\n1/2 cup butter\n2 eggs\n1 cup sugar\n' +
  'Instructions\nHeat the oven to 350F.\nPress the crust into the pan and bake 20 minutes.';

const handAnswer =
  '{"kind":"scan","title":"Gran\'s Pie","servings":"8","ingredients":' +
  '[{"text":"2 cups flour","unsure":false},{"text":"1 cup lard","unsure":true}],' +
  '"steps":[{"text":"Bake 40 minutes.","unsure":false}],"notes":"Best warm.","unclear":["the oven temperature"]}';

test('clean printed text is laid out on the phone', () => {
  const r = SnapText.local(cleanPage);
  expect(r).not.toBeNull();
  expect(r!.local).toBe(true);
  expect(r!.draft.title).toBe('Lemon Bars');
  expect(r!.draft.ingredients).toHaveLength(4);
  expect(r!.draft.steps.length).toBeGreaterThan(0);
});

test('messy or thin text is left to advanced features', () => {
  expect(SnapText.local('L3m0n ~~ b@rs\n%%% ^^ !!\n1 c fl#ur\n$$ 2 eg')).toBeNull();
  expect(SnapText.local('Lemon Bars\n1 cup flour')).toBeNull();
  expect(SnapText.local('')).toBeNull();
});

test('an answer keeps every amount as written, marks unsure lines and names what to check', () => {
  const r = SnapText.fromAnswer(handAnswer);
  expect(r.draft.title).toBe("Gran's Pie");
  expect(r.draft.servings).toBe(8);
  expect(r.draft.ingredients).toEqual(['2 cups flour', '1 cup lard [?]']);
  expect(r.unsure).toBe(1);
  expect(r.notes).toContain('Best warm.');
  expect(r.notes).toContain('Check: the oven temperature; the line marked [?].');
  expect(() => SnapText.fromAnswer('[]')).toThrow(/not an object/);
});

test('the payload carries mode, text and photos', () => {
  const p = JSON.parse(SnapText.payload('handwritten', 'hi', ['QUJD'])) as Record<string, unknown>;
  expect(p['mode']).toBe('handwritten');
  expect(p['images']).toEqual([{ mediaType: 'image/jpeg', data: 'QUJD' }]);
});

// Extras (not in the Dart test): the rest of fromAnswer's rules.
test('servings text that is not a number is kept as the yield; two unsure lines are counted', () => {
  const r = SnapText.fromAnswer(
    '{"title":"  ","servings":"one loaf","ingredients":[{"text":"x [?]","unsure":true},{"text":" ","unsure":true}],' +
      '"steps":[{"text":"Bake","unsure":true}]}',
  );
  expect(r.draft.title).toBe('Scanned recipe');
  expect(r.draft.servings).toBeNull();
  expect(r.draft.yieldText).toBe('one loaf');
  expect(r.draft.ingredients).toEqual(['x [?]']);
  expect(r.draft.steps).toEqual(['Bake [?]']);
  expect(r.unsure).toBe(2);
  expect(r.notes).toBe('Check: the 2 lines marked [?].');
  expect(SnapText.fromAnswer('{"servings":"Serves: 6"}').draft.servings).toBe(6);
  expect(() => SnapText.fromAnswer('nope')).toThrow();
  expect(SnapText.payload('cookbook', 'x'.repeat(9000), []).length).toBe(JSON.stringify({ mode: 'cookbook', text: 'x'.repeat(8000), images: [] }).length);
  expect(SnapModes.fromWire('x')).toBe('cookbook');
  expect(SnapModes.label('handwritten')).toBe('Handwritten card');
});
