// Todd 2026-12-01 (item 6): which strength made a recipe's saved simplified steps, so the recipe page can say
// "Ruthless · 4 steps, down from 11". Kept per phone in one setting ({recipe id: {strength, sig}}), not on the recipe,
// so sync needs no change. `sig` fingerprints the steps it was saved for: once the steps change (Tidy everything,
// another phone, an edit), the entry no longer matches and the page just leaves the strength out.
import type { Step } from '../model/units';
import { strengthOf, type SimplifyStrength } from '../tidy/tidyEverything';

const MAX_ENTRIES = 300;

interface Entry {
  readonly strength: SimplifyStrength;
  readonly sig: string;
}

/** A short fingerprint of some steps: their count and the start of the first and last. */
export const simplifiedSig = (steps: readonly Step[]): string =>
  steps.length === 0 ? '0' : `${steps.length}|${steps[0]!.text.slice(0, 40)}|${steps[steps.length - 1]!.text.slice(-40)}`;

function parse(json: string | null): Map<string, Entry> {
  const out = new Map<string, Entry>();
  if (json === null || json === '') return out;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return out;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    const strength = strengthOf(e['strength']);
    if (strength !== null && typeof e['sig'] === 'string') out.set(id, { strength, sig: e['sig'] });
  }
  return out;
}

export const SimplifiedBy = {
  /** The strength that made these steps, or null when unknown or the steps have changed since. */
  strengthFor(json: string | null, recipeId: string, steps: readonly Step[] | null): SimplifyStrength | null {
    if (steps === null) return null;
    const e = parse(json).get(recipeId);
    return e !== undefined && e.sig === simplifiedSig(steps) ? e.strength : null;
  },

  /** The setting with this recipe's entry set (null strength or steps = removed), newest last, at most 300. */
  withEntry(json: string | null, recipeId: string, strength: SimplifyStrength | null, steps: readonly Step[] | null): string {
    const m = parse(json);
    m.delete(recipeId);
    if (strength !== null && steps !== null) m.set(recipeId, { strength, sig: simplifiedSig(steps) });
    const kept = [...m.entries()].slice(-MAX_ENTRIES);
    return JSON.stringify(Object.fromEntries(kept));
  },
};

/** "Simplify", "Aggressive" or "Ruthless": the strength's name for a one-line label. */
export const strengthShort = (s: SimplifyStrength): string => (s === 'aggressive' ? 'Aggressive' : s === 'ruthless' ? 'Ruthless' : 'Simplify');
