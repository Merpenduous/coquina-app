// Get today's meals ready (Todd, 2026-12-03: "since we've added the recipe to the day is there any way to load it from
// cache when it's ready to cook one?"). The rules are the core's (plan/mealPrefetch.ts, MealPrefetcher in
// services/cloud.ts); this is when the phone runs it: a while after the app starts or comes back to the front (after
// Open to the meal I'm about to cook has opened its recipe, which keeps that one, and once the boxes have loaded), and
// a moment after today's or tomorrow's plan or a box's recipes change. Going to the background stops a run under way.
// Nothing shows while it works; the Plan tab marks today's box recipes that are on the phone ("Ready offline").
import { Mealtime, type Closeable, type DataContainer } from '@coquina/core';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import type { Cloud } from '../services/cloud';

/** After a start or a return to the front: past mealtime's longest wait (ui/mealtime.ts MAX_WAIT_MS, 6 s). */
const START_DELAY_MS = 8000;
/** After a change to the plan or a box: changes close together make one run. */
const CHANGE_DELAY_MS = 3000;

export function useMealPrefetch({ data, cloud, ready }: { data: DataContainer | null; cloud: Cloud | null; ready: boolean }): void {
  useEffect(() => {
    if (!ready || data === null || cloud === null) return;
    const p = cloud.mealPrefetch;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // A change never brings a run before START_DELAY_MS after the start or the return to the front.
    let notBefore = 0;
    const soon = (ms: number): void => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!stopped && AppState.currentState === 'active') void p.run();
      }, Math.max(ms, notBefore - Date.now()));
    };
    const started = (): void => {
      notBefore = Date.now() + START_DELAY_MS;
      soon(START_DELAY_MS);
    };
    const changed = (): void => soon(CHANGE_DELAY_MS);

    // Today's and tomorrow's plan (from the day it is when the app comes to the front).
    let planSub: Closeable | null = null;
    const watchPlan = (): void => {
      planSub?.close();
      const today = Mealtime.localNow(new Date()).epochDay;
      let first = true;
      planSub = data.plan.observeRange(today, today + 1, () => {
        if (first) first = false;
        else changed();
      });
    };
    // The boxes' recipes (a box loading after the start, a recipe added): the family's and each Friend Group's.
    const skipFirst = (sub: (cb: () => void) => Closeable): Closeable => {
      let first = true;
      return sub(() => {
        if (first) first = false;
        else changed();
      });
    };
    let groupSubs: Closeable[] = [];
    const famSub = skipFirst((cb) => cloud.familyBox.items.subscribe(cb));
    const groupsSub = cloud.friendGroups.groups.subscribe((gs) => {
      for (const s of groupSubs) s.close();
      groupSubs = gs.map((g) => skipFirst((cb) => g.box.items.subscribe(cb)));
      changed();
    });

    watchPlan();
    started();
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        watchPlan();
        started();
      } else if (s === 'background') {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        p.cancel();
      }
    });
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      p.cancel();
      app.remove();
      planSub?.close();
      famSub.close();
      groupsSub.close();
      for (const s of groupSubs) s.close();
    };
  }, [ready, data, cloud]);
}
