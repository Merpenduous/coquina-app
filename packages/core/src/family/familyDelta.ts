// Delta reads of the family's recipe snapshots and meal wishes (db review CP-4), the app twin of the website's
// web/src/delta.js. Before, families/{fid}/recipes and mealWishes were listened to whole: every app open after 30
// minutes away re-read (and was billed for) every document. Now the first read (and one every 30 days) is whole and
// notes the newest `_m` it saw and how many documents it held; later opens draw from Firestore's own cache on the
// phone and ask the server only for documents whose `_m` is at or after that mark. Every writer stamps `_m` (this app
// and the website since this change; the server stamps writes from older app builds, functions/familyStamps.js). If the
// cache holds fewer documents than were noted (cleared or evicted), that open reads whole again.
import type { SettingsStore } from '../settings/settingsStore';

/** A server time as Firestore gives it. */
export interface DeltaMark {
  readonly s: number;
  readonly ns: number;
}

/** The newest `_m` seen (s, ns), the documents then (n), and when the last whole read finished (full, epoch ms). */
export interface DeltaCursor extends DeltaMark {
  readonly n: number;
  readonly full: number;
}

export type DeltaPlan = { readonly mode: 'full' } | { readonly mode: 'delta'; readonly cursor: DeltaCursor };

const ok = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export const FamilyDelta = {
  FULL_EVERY_MS: 30 * 24 * 60 * 60 * 1000,

  /** The collections read this way. */
  isDeltaPath: (path: string): boolean => /^families\/[^/]+\/(recipes|mealWishes)$/.test(path),

  planFor(c: DeltaCursor | null, nowMs: number): DeltaPlan {
    if (c === null || c.full > nowMs || nowMs - c.full >= FamilyDelta.FULL_EVERY_MS) return { mode: 'full' };
    return { mode: 'delta', cursor: c };
  },

  laterOf(a: DeltaMark | null, b: DeltaMark | null): DeltaMark | null {
    if (a === null) return b;
    if (b === null) return a;
    return a.s > b.s || (a.s === b.s && a.ns >= b.ns) ? a : b;
  },

  /** The newest `_m` among documents' data (Timestamps with seconds / nanoseconds), or null. */
  newestStamp(datas: readonly (Readonly<Record<string, unknown>> | null | undefined)[]): DeltaMark | null {
    let best: DeltaMark | null = null;
    for (const d of datas) {
      const m = d?.['_m'] as { seconds?: unknown; nanoseconds?: unknown } | null | undefined;
      if (m === null || typeof m !== 'object' || typeof m.seconds !== 'number' || typeof m.nanoseconds !== 'number') continue;
      best = FamilyDelta.laterOf(best, { s: m.seconds, ns: m.nanoseconds });
    }
    return best;
  },

  decode(o: unknown): DeltaCursor | null {
    if (o === null || typeof o !== 'object') return null;
    const j = o as Record<string, unknown>;
    if (!ok(j['s']) || !ok(j['ns']) || (j['ns'] as number) >= 1e9 || !ok(j['n']) || !ok(j['full'])) return null;
    return { s: j['s'] as number, ns: j['ns'] as number, n: j['n'] as number, full: j['full'] as number };
  },
};

/** The cursors, kept in settings (one JSON map path -> cursor). Never throws: a cursor only saves reads. */
export class FamilyDeltaCursors {
  constructor(private readonly settings: Pick<SettingsStore, 'familyDeltaCursors' | 'setFamilyDeltaCursors'>) {}

  private all(): Record<string, unknown> {
    try {
      const j = JSON.parse(this.settings.familyDeltaCursors() ?? '{}') as unknown;
      return j !== null && typeof j === 'object' ? (j as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  get(path: string): DeltaCursor | null {
    return FamilyDelta.decode(this.all()[path]);
  }

  set(path: string, c: DeltaCursor | null): void {
    try {
      const all = this.all();
      if (c === null) delete all[path];
      else all[path] = { s: c.s, ns: c.ns, n: c.n, full: c.full };
      this.settings.setFamilyDeltaCursors(Object.keys(all).length === 0 ? null : JSON.stringify(all));
    } catch {
      // the cursor only saves reads
    }
  }
}
