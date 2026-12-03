// The line at the bottom of Pantry, Plan and List that says what just happened, with one action (Undo, Add to grocery
// list) for a few seconds (apps/mobile ui/snackLine.tsx).
//
// Bug hunt 2026-12-03 (verify p2): the Undo window was 5 s, short for a real person reaching for it (the phase 1 "Undo
// doesn't work" was the line closing first). Now 8 s with an action, and the countdown waits while a finger is on the
// line. A line with no action still goes after 3 s.
//
// The Plan tab (bug hunt #15): its "Added 1. Undo" sat at the top of the tab for good, after the meal was removed, after
// the week changed, and alongside the "Removed Friday dinner · Undo" line at the bottom (two Undos at once). Now every
// Undo on the Plan is that one line at the bottom (the newest replaces the one before), and it goes when the tab is left,
// when the week or the place shown changes, or when a meal it would take back is no longer there (PlanUndo.keep).

/** How long the line stays: 3 s with nothing to tap, 8 s with an action. */
export const UNDO_LINE_MS = { plain: 3000, action: 8000 } as const;

export const undoLineMs = (hasAction: boolean): number => (hasAction ? UNDO_LINE_MS.action : UNDO_LINE_MS.plain);

/** The line's countdown: runs from start, stands still while held (a finger down on it), and carries on from there. */
export class UndoLineClock {
  private left: number;
  private since: number | null;

  constructor(ms: number, now: number) {
    this.left = ms;
    this.since = now;
  }

  /** How long until the line closes (0: now). Held, it stays where it was when the finger went down. */
  remaining(now: number): number {
    return Math.max(0, this.since === null ? this.left : this.left - (now - this.since));
  }

  get held(): boolean {
    return this.since === null;
  }

  /** A finger went down on the line. */
  hold(now: number): void {
    if (this.since === null) return;
    this.left = this.remaining(now);
    this.since = null;
  }

  /** The finger came up: the countdown carries on (at least a second, so the line doesn't vanish under the finger). */
  release(now: number): void {
    if (this.since !== null) return;
    this.left = Math.max(this.left, 1000);
    this.since = now;
  }
}

/** What an Undo line on the Plan was made for: the week and place on show, and the meals its Undo would take back. */
export interface PlanUndoScope {
  readonly weekStart: number;
  /** The plan on show (FamilyService.routed: a family id, or null for your own). */
  readonly place: string | null;
  /** Meals Undo takes off again ("Added 3"): Undo means nothing once one of them is gone. Empty for Remove / Move. */
  readonly entryIds: readonly string[];
}

export const PlanUndo = {
  /** Does the Plan's Undo line stay? Not once the tab is out of sight, the week or the place changed, or a meal it
   * would take back is gone. */
  keep(scope: PlanUndoScope, now: { readonly visible: boolean; readonly weekStart: number; readonly place: string | null; readonly entryIds: ReadonlySet<string> }): boolean {
    return now.visible && now.weekStart === scope.weekStart && now.place === scope.place && scope.entryIds.every((id) => now.entryIds.has(id));
  },

  /** "Added 3 meals." for meals Plan my meals or the quick add put on the plan (the website says the same). */
  addedText: (n: number): string => `Added ${n} ${n === 1 ? 'meal' : 'meals'}.`,
} as const;
