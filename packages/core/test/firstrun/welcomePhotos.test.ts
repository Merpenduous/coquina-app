// Twin of coquina_flutter test/features/firstrun/welcome_photos_test.dart (Kotlin WelcomePhotosTest): the Welcome
// photo-card picker, with the draw recorded from Kotlin pinned at the end.
import { expect, test } from 'vitest';
import { SamplePhotos } from '../../src/data/sampleRecipes';
import { bundledWelcomeCards, isLocalPhoto, pickWelcomeCards, samplesHeadlineFor, WELCOME_CARD_COUNT, type WelcomeCard } from '../../src/firstrun/welcomePhotos';
import { KotlinRandom } from '../../src/kotlin/random';
import { recipe } from '../../src/model/models';

const fallback: WelcomeCard[] = [
  { title: 'Soup', photo: SamplePhotos.uri('sample_tomato_soup') },
  { title: 'Shakshuka', photo: SamplePhotos.uri('sample_shakshuka') },
  { title: 'Banana bread', photo: SamplePhotos.uri('sample_banana_bread') },
];
const r = (id: string, photo: string | null) => recipe(id, `Recipe ${id}`, { photo });
const own = Array.from({ length: 8 }, (_, i) => r(`r${i + 1}`, `/data/user/0/app/files/recipe-photos/${i + 1}.jpg`));
const key = (cs: WelcomeCard[]): string => cs.map((c) => `${c.title}=${c.photo}`).join('|');

test('only local photos count', () => {
  expect(isLocalPhoto('/data/files/recipe-photos/a.jpg')).toBe(true);
  expect(isLocalPhoto('file:///data/files/a.jpg')).toBe(true);
  expect(isLocalPhoto('content://media/external/images/1')).toBe(true);
  expect(isLocalPhoto('https://example.com/a.jpg')).toBe(false);
  expect(isLocalPhoto(null)).toBe(false);
  expect(isLocalPhoto('  ')).toBe(false);
  expect(isLocalPhoto(SamplePhotos.uri('sample_shakshuka'))).toBe(false);
});

test('picks distinct own recipes and is stable for a seed; different seeds re-pick', () => {
  const a = pickWelcomeCards(own, KotlinRandom.ofLong(42n), { fallback });
  expect(a.length).toBe(WELCOME_CARD_COUNT);
  expect(a).toEqual(pickWelcomeCards(own, KotlinRandom.ofLong(42n), { fallback }));
  expect(new Set(a.map((c) => c.title)).size).toBe(a.length);
  expect(a.every((c) => own.some((it) => it.photo === c.photo))).toBe(true);
  const picks = new Set(Array.from({ length: 20 }, (_, i) => key(pickWelcomeCards(own, KotlinRandom.ofLong(BigInt(i + 1)), { fallback }))));
  expect(picks.size).toBeGreaterThan(1);
});

test('web photos, no photos and missing files are skipped; no recipes means all samples', () => {
  const recipes = [r('web', 'https://example.com/pie.jpg'), r('none', null), r('gone', '/data/files/gone.jpg'), r('ok', '/data/files/ok.jpg')];
  const cards = pickWelcomeCards(recipes, KotlinRandom.ofLong(7n), { fallback, photoExists: (it) => it !== '/data/files/gone.jpg' });
  expect(cards.map((c) => c.title)).toEqual(['Recipe ok', 'Soup', 'Shakshuka']);
  expect(pickWelcomeCards([], KotlinRandom.ofLong(3n), { fallback })).toEqual(fallback);
});

test('the same recipe or photo is never shown twice; the default fill is the three bundled photos', () => {
  const dupes = [r('a', '/p/1.jpg'), r('a', '/p/1.jpg'), r('b', '/p/1.jpg'), r('c', '/p/2.jpg')];
  const cards = pickWelcomeCards(dupes, KotlinRandom.ofLong(5n), { fallback });
  expect(cards.length).toBe(3);
  expect(new Set(cards.map((c) => c.photo)).size).toBe(3);
  expect(cards.filter((c) => c.photo.startsWith('/p/')).length).toBe(2);
  const bundled = bundledWelcomeCards();
  expect(bundled.length).toBe(3);
  expect(bundled.every((c) => SamplePhotos.isSample(c.photo))).toBe(true);
});

test('a seed picks the cards Kotlin picked', () => {
  const ten = Array.from({ length: 10 }, (_, i) => r(`x${i}`, `/data/files/recipe-photos/x${i}.jpg`));
  const titles = (seed: bigint) => pickWelcomeCards(ten, KotlinRandom.ofLong(seed), { fallback }).map((c) => c.title);
  expect(titles(42n)).toEqual(['Recipe x5', 'Recipe x0', 'Recipe x4']);
  expect(titles(1n)).toEqual(['Recipe x1', 'Recipe x4', 'Recipe x0']);
});

test('the samples headline follows what was stored', () => {
  expect([0, 1, 2, 3].map(samplesHeadlineFor)).toEqual([
    'Your recipe box is ready',
    "Here's a recipe to get you started",
    'Here are 2 recipes to get you started',
    'Here are 3 recipes to get you started',
  ]);
});
