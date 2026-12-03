// What a screen inside a screen over the tabs tells the shell's tab bar (App.tsx; the rule is core misc/shellTabBar.ts):
// an immersive mode is on (Cook mode, the in-app browser, Snap), so the bar steps aside; or leaving now would lose what
// was typed, so a tab press asks first, with the same "Discard?" prompt as the screen's own Back.
import { MutableStateFlow, type ImmersiveMode } from '@coquina/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const on = new Map<ImmersiveMode, number>();

/** The immersive modes on right now, anywhere in the app. */
export const immersiveModes = new MutableStateFlow<readonly ImmersiveMode[]>([]);

const publish = (): void => {
  immersiveModes.value = [...on.entries()].filter(([, n]) => n > 0).map(([m]) => m);
};

/** Counts [mode] as on while this screen shows it (a layout effect: the bar is gone before the frame is drawn). */
export function useImmersive(mode: ImmersiveMode, active = true): void {
  useLayoutEffect(() => {
    if (!active) return;
    on.set(mode, (on.get(mode) ?? 0) + 1);
    publish();
    return () => {
      on.set(mode, (on.get(mode) ?? 1) - 1);
      publish();
    };
  }, [mode, active]);
}

/** Asks before leaving: calls leave() now, or after the person says Discard; never when they keep editing. */
export type LeaveGuard = (leave: () => void) => void;

const guards: Array<{ current: LeaveGuard | null }> = [];

/** While [guard] is set, leaving through the tab bar asks it first. */
export function useLeaveGuard(guard: LeaveGuard | null): void {
  const latest = useRef<LeaveGuard | null>(guard);
  latest.current = guard;
  const armed = guard !== null;
  useEffect(() => {
    if (!armed) return;
    guards.push(latest);
    return () => {
      const i = guards.indexOf(latest);
      if (i >= 0) guards.splice(i, 1);
    };
  }, [armed]);
}

// Android's Back (core misc/shellBack.ts): the screen on show answers first. Each screen says what its own Back does
// (every BackBar does, with its on-screen arrow's action; Cook mode, the in-app browser and the first-run steps too),
// and the newest one on show takes the press. Newest: numbered at its first render, which runs parent before child and
// earlier screens before later ones, so the deepest, latest screen wins.
let nextSeq = 0;
/** Back on this screen: true (or nothing) = handled; false = not mine, ask the screen under it. */
export type BackStep = () => boolean | void;
const steps = new Set<{ seq: number; run: { current: BackStep | null } }>();

/** While [step] is set, Android's Back runs it before the shell closes anything. */
export function useBackStep(step: BackStep | null): void {
  const [seq] = useState(() => ++nextSeq);
  const latest = useRef<BackStep | null>(step);
  latest.current = step;
  const armed = step !== null;
  useEffect(() => {
    if (!armed) return;
    const entry = { seq, run: latest };
    steps.add(entry);
    return () => {
      steps.delete(entry);
    };
  }, [armed, seq]);
}

/** One press of Back offered to the screens on show, newest first. True when one of them took it. */
export function innerBack(): boolean {
  for (const s of [...steps].sort((a, b) => b.seq - a.seq)) {
    const run = s.run.current;
    if (run !== null && run() !== false) return true;
  }
  return false;
}

/** Runs leave() once every screen that would lose something has agreed (straight away when none would). */
export function askToLeave(leave: () => void): void {
  const pending = guards.map((g) => g.current).filter((g): g is LeaveGuard => g !== null);
  const next = (i: number): void => {
    const g = pending[i];
    if (g === undefined) leave();
    else g(() => next(i + 1));
  };
  next(0);
}
