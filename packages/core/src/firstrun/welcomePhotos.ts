// Port of coquina_flutter lib/features/firstrun/welcome_photos.dart (Kotlin ui/firstrun/WelcomePhotos.kt): the Welcome
// hero's photo cards. Own local photos at random (one recipe per card), the bundled samples as the fill. The shuffle is
// Kotlin's `shuffled(Random(seed: Long))`, so a seed picks exactly the cards the Kotlin and Flutter apps picked.
import { SamplePhotos, SampleRecipes } from '../data/sampleRecipes';
import { KotlinRandom, kotlinShuffled } from '../kotlin/random';
import type { Recipe } from '../model/models';

export interface WelcomeCard {
  readonly title: string;
  /** Whatever the recipe image takes (a file path, a sample uri). */
  readonly photo: string;
}

/** How many photo cards the Welcome hero shows. */
export const WELCOME_CARD_COUNT = 3;

/** The bundled sample photos, used when the person has fewer than WELCOME_CARD_COUNT recipes with a local photo. */
export const bundledWelcomeCards = (): WelcomeCard[] =>
  SampleRecipes.starters()
    .filter((r) => r.photo !== null)
    .map((r) => ({ title: r.title, photo: r.photo! }));

/** True for a photo stored on this phone (an absolute path, file:// or content://). Web photos and the bundled samples
 * are not "the person's own local photo". A Windows drive path counts too (the desktop test host). */
export function isLocalPhoto(photo: string | null | undefined): boolean {
  if (photo === null || photo === undefined || photo.trim() === '') return false;
  if (SamplePhotos.isSample(photo)) return false;
  const p = photo.trim();
  const lower = p.toLowerCase();
  return p.startsWith('/') || lower.startsWith('file://') || lower.startsWith('content://') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Up to count of the person's own recipes with a local photo, at random (a different recipe and photo per card), then
 * filled from fallback. photoExists drops files that have gone missing. */
export function pickWelcomeCards(
  recipes: readonly Recipe[],
  random: KotlinRandom,
  o: { count?: number; fallback?: readonly WelcomeCard[]; photoExists?: (photo: string) => boolean } = {},
): WelcomeCard[] {
  const count = o.count ?? WELCOME_CARD_COUNT;
  if (count <= 0) return [];
  const exists = o.photoExists ?? (() => true);
  const ids = new Set<string>();
  const photos = new Set<string>();
  const eligible: Recipe[] = [];
  for (const r of recipes) {
    if (!isLocalPhoto(r.photo) || !exists(r.photo!.trim())) continue;
    if (ids.has(r.id)) continue;
    ids.add(r.id);
    if (photos.has(r.photo!.trim())) continue;
    photos.add(r.photo!.trim());
    eligible.push(r);
  }
  const own = kotlinShuffled(eligible, random)
    .slice(0, count)
    .map((r) => ({ title: r.title, photo: r.photo!.trim() }));
  if (own.length >= count) return own;
  const used = new Set(own.map((c) => c.photo));
  const fill: WelcomeCard[] = [];
  for (const c of o.fallback ?? bundledWelcomeCards()) {
    if (used.has(c.photo)) continue;
    used.add(c.photo);
    fill.push(c);
  }
  return [...own, ...fill.slice(0, count - own.length)];
}

/** The four first-run steps, in order. */
export type FirstRunStep = 'WELCOME' | 'SIGN_IN' | 'STARTER' | 'SAMPLES';

export const FIRST_RUN_WORDS = {
  promise: 'Latin for kitchen',
  intro: 'Save recipes from any site in one tap, cook with big friendly steps, and plan the week. It all works on this phone, no account needed.',
  signInHeadline: 'Cook with family and friends',
  signInIntro: 'Signing in is optional. Coquina works fully on this phone without it.',
  noSamplesIntro: "You already have recipes on this phone, so we didn't add any samples.",
};

/** "Here are 3 recipes" only when 3 were really added; the count follows what was stored. */
export function samplesHeadlineFor(count: number): string {
  if (count === 0) return 'Your recipe box is ready';
  if (count === 3) return 'Here are 3 recipes to get you started';
  if (count === 1) return "Here's a recipe to get you started";
  return `Here are ${count} recipes to get you started`;
}
