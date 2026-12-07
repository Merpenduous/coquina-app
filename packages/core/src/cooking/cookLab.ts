// Cooking lab (Todd, 2026-12-01: "Keep detailed records of every time a recipe is prepared ... Each recipe becomes a
// living document"; build plan https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). Each cook ("I made this") can carry
// what worked, what failed, the changes and substitutions, how much longer or shorter it took, and who or what it was
// cooked for. Free. Kept in a table of its own beside Room's (cook_lab), so older builds that open the file are not
// locked out, and carried in the backup zip's cooks.json as `lab`.

export interface CookLab {
  readonly worked: string;
  readonly failed: string;
  /** Changes and substitutions ("used yogurt for sour cream"). */
  readonly changes: string;
  /** Minutes more (+) or less (-) than the recipe says; null = not noted. */
  readonly minutes: number | null;
  /** Who or what it was cooked for ("Christmas 2026", "Our wedding"). */
  readonly occasion: string;
  /** How long this cook took, in seconds, as it counts in the recipe's average (Todd, 2026-12-06: fix a cook's time).
   * 0 = logged with no time. Absent = not known (logged before 2026-12-06, or on another phone): only the average can
   * be changed for it, not this cook on its own. */
  readonly madeSeconds?: number | null;
}

export const EMPTY_COOK_LAB: CookLab = { worked: '', failed: '', changes: '', minutes: null, occasion: '' };

const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 2000) : '');

export const CookLabs = {
  isEmpty: (l: CookLab | null | undefined): boolean =>
    l === null || l === undefined || (!CookLabs.hasNotes(l) && (l.madeSeconds ?? null) === null),

  /** Any of the notes (not just the cook's time). */
  hasNotes: (l: CookLab | null | undefined): boolean =>
    l !== null && l !== undefined && (l.worked !== '' || l.failed !== '' || l.changes !== '' || l.minutes !== null || l.occasion !== ''),

  /** Tidied: trimmed text, whole minutes between -600 and 600. */
  of(f: Partial<CookLab>): CookLab {
    const m = typeof f.minutes === 'number' && Number.isFinite(f.minutes) ? Math.max(-600, Math.min(600, Math.round(f.minutes))) : null;
    const secs = typeof f.madeSeconds === 'number' && Number.isFinite(f.madeSeconds) && f.madeSeconds >= 0 ? Math.min(12 * 60 * 60, Math.trunc(f.madeSeconds)) : null;
    return { worked: text(f.worked), failed: text(f.failed), changes: text(f.changes), minutes: m === 0 ? null : m, occasion: text(f.occasion).slice(0, 80), ...(secs !== null ? { madeSeconds: secs } : {}) };
  },

  /** Only what is set (the backup zip and the side table). */
  toJson(l: CookLab): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (l.worked !== '') out['worked'] = l.worked;
    if (l.failed !== '') out['failed'] = l.failed;
    if (l.changes !== '') out['changes'] = l.changes;
    if (l.minutes !== null) out['minutes'] = l.minutes;
    if (l.occasion !== '') out['occasion'] = l.occasion;
    if (l.madeSeconds !== undefined && l.madeSeconds !== null) out['madeSeconds'] = l.madeSeconds;
    return out;
  },

  /** Anything unreadable reads as empty. */
  fromJson(v: unknown): CookLab {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return EMPTY_COOK_LAB;
    const o = v as Record<string, unknown>;
    return CookLabs.of({ worked: o['worked'] as string, failed: o['failed'] as string, changes: o['changes'] as string, minutes: o['minutes'] as number, occasion: o['occasion'] as string, madeSeconds: o['madeSeconds'] as number });
  },

  /** "12 min longer", "5 min shorter", or null. */
  minutesText: (m: number | null): string | null => (m === null ? null : m > 0 ? `${m} min longer` : `${-m} min shorter`),

  /** The line "Apply to my notes" adds to the recipe's notes: the changes and the time, dated. */
  noteLine(l: CookLab, cookedAt: number): string | null {
    const parts = [l.changes, CookLabs.minutesText(l.minutes)].filter((x): x is string => x !== null && x !== '');
    if (parts.length === 0) return null;
    const d = new Date(cookedAt);
    return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}: ${parts.join('; ')}`;
  },
};
