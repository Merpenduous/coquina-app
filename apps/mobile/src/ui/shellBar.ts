// What a screen inside a screen over the tabs tells the shell's tab bar (App.tsx; the rule is core misc/shellTabBar.ts):
// an immersive mode is on (Cook mode, the in-app browser, Snap), so the bar steps aside; or leaving now would lose what
// was typed, so a tab press asks first, with the same "Discard?" prompt as the screen's own Back.
import { MutableStateFlow, type ImmersiveMode } from '@coquina/core';
import { useEffect, useLayoutEffect, useRef } from 'react';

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
