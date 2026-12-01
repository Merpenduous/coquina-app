// Everyone's stars, faces and hearts on a family or group recipe (Todd, 2026-12-01): through the server only
// (Merpenduous/coquina firebase/functions/boxMarks.js checks membership; notes are never sent).
import { getApp } from '@react-native-firebase/app';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';
import type { PersonalMarks } from '@coquina/core';
import type { OthersMarks } from '../ui/screens/RecipeScreen';

export type MarksBox = 'family' | 'group';

const fn = (name: string) => httpsCallable(getFunctions(getApp(), 'us-central1'), name, { timeout: 30_000 });
const star = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? v : null);

/** Shares your stars, face and heart on it with the others (best effort: offline, it goes the next time you mark it). */
export function publishBoxMarks(box: MarksBox, boxId: string, recipeId: string, m: PersonalMarks): void {
  void fn('setBoxMarks')({ box, boxId, recipeId, rating: m.rating, easeRating: m.easeRating, favorite: m.favorite }).catch(() => {});
}

/** Everyone else's (an empty list when it can't be read). */
export async function othersBoxMarks(box: MarksBox, boxId: string, recipeId: string): Promise<OthersMarks[]> {
  try {
    const d = (await fn('boxMarks')({ box, boxId, recipeId })).data as { people?: unknown } | null;
    const people = Array.isArray(d?.people) ? (d.people as Record<string, unknown>[]) : [];
    return people
      .filter((p) => typeof p['uid'] === 'string')
      .map((p) => ({ uid: String(p['uid']), name: typeof p['name'] === 'string' ? p['name'] : 'Member', rating: star(p['rating']), easeRating: star(p['easeRating']), favorite: p['favorite'] === true }));
  } catch {
    return [];
  }
}
