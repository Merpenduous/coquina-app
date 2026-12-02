// Open to the meal I'm about to cook (Todd, 2026-12-02: "if you have a meal planned close to breakfast lunch or dinner
// for the day - open the app to that recipe and wobble the cook mode ladle for start cooking"). The rules are the core's
// (plan/mealtime.ts); this is the phone's half: when to look (a cold start, or back to the front after
// MEALTIME_AWAY_MS away), what counts as "opened by a share, a link or a notification" and as "in the middle of
// something", reading today's plan of the place picked once the phone's tables hold it, and finding the recipe where
// the Plan tab would open it (your own box, the family's or a Friend Group's box, the family's copy).
import { getApp } from '@react-native-firebase/app';
import { getInitialNotification, getMessaging, onNotificationOpenedApp } from '@react-native-firebase/messaging';
import {
  Mealtime,
  MutableStateFlow,
  Places,
  planBoxItemFor,
  type DataContainer,
  type FamilyBox,
  type FamilyBoxItem,
  type MealSlot,
  type MealtimeLaunch,
} from '@coquina/core';
import { useEffect, useRef } from 'react';
import { AppState, Keyboard, Linking } from 'react-native';
import type { Cloud } from '../services/cloud';
import { rateLater, timers } from '../services/notifications';
import { currentBox } from './boxChoice';
import { anySheetOpen } from './openSheets';

/** Where it opens. A recipe of your own or in a box gets the Start cooking invite; the family's copy of another
 * member's recipe has no Cook mode, so it just opens; a meal planned by name opens the Plan on today. */
export type MealtimeTarget =
  | { readonly kind: 'own'; readonly id: string; readonly slot: MealSlot }
  | { readonly kind: 'box'; readonly item: FamilyBoxItem; readonly box: FamilyBox; readonly slot: MealSlot }
  | { readonly kind: 'snapshot'; readonly id: string; readonly slot: MealSlot }
  | { readonly kind: 'plan'; readonly epochDay: number; readonly slot: MealSlot };

/** A share, link or notification arriving this close to the app coming back to the front opened it. */
const ARRIVAL_GRACE_MS = 10_000;
/** Back to the front: look this long after, once a share or link that came with it has opened its screen. */
const RESUME_SETTLE_MS = 800;
/** How often, and how long at most, to wait for the phone's tables to hold the plan of the place picked (the family's
 * plan moves in after sign-in and the family load) and for the boxes to load. */
const POLL_MS = 250;
/** The family's plan is shared only once a pack turns family sharing on: with Family picked and no sharing known after
 * this long, the Plan tab shows your own plan, and so does this. */
const FAMILY_SETTLE_MS = 2500;
const MAX_WAIT_MS = 6000;

let launchedBy: MealtimeLaunch = 'normal';
let arrived: { kind: MealtimeLaunch; at: number } | null = null;

/** A share, link or notification arrived; [launch]: it is what started the app. */
export function noteArrival(kind: Exclude<MealtimeLaunch, 'normal'>, launch = false): void {
  if (launch) launchedBy = kind;
  arrived = { kind, at: Date.now() };
}

/** The Plan tab shows the week of today when this changes (a meal planned by name). */
export const planToday = new MutableStateFlow(0);

/** Something is under way: a sheet, the keyboard, a cook (its timers), a "How was it?" that is due. */
function busy(): boolean {
  if (anySheetOpen()) return true;
  try {
    if (Keyboard.isVisible()) return true;
  } catch {
    // older React Native: no way to tell
  }
  if (timers.timers.value.length > 0) return true;
  try {
    if (rateLater.due() !== null) return true;
  } catch {
    // its file couldn't be read: nothing due
  }
  return false;
}

export function useMealtimeOpen(o: {
  data: DataContainer | null;
  cloud: Cloud | null;
  /** The shell is up (the data opened, the Welcome flow is over) and the Plan is not hidden. */
  ready: boolean;
  /** The tabs are on show with nothing over them. */
  atRest: () => boolean;
  open: (t: MealtimeTarget, title: string) => void;
}): void {
  const latest = useRef(o);
  latest.current = o;
  const { data, cloud, ready } = o;

  useEffect(() => {
    if (!ready || data === null) return;
    let stopped = false;
    let run = 0;
    const timersOut = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, fn: () => void): void => {
      const id = setTimeout(() => {
        timersOut.delete(id);
        if (!stopped) fn();
      }, ms);
      timersOut.add(id);
    };

    /** Today's plan of the place picked, once the tables hold it: null = not yet; undefined = give up. */
    const planNow = (waited: number): ReturnType<typeof data.plan.range> | null | undefined => {
      if (cloud !== null) {
        const wantFamily = Places.planSide(currentBox.value) === 'family';
        const shares = data.pantryPlaces.familyId.value !== null;
        const routed = cloud.family.routed.value !== null;
        const settled = wantFamily ? (shares ? routed : !routed && waited >= FAMILY_SETTLE_MS) : !routed;
        if (!settled) return waited >= MAX_WAIT_MS ? undefined : null;
      }
      const { epochDay } = Mealtime.localNow(new Date());
      return data.plan.range(epochDay, epochDay);
    };

    /** Where a planned recipe opens, as the Plan tab opens it; null = not found (yet). */
    const find = (id: string, slot: MealSlot): MealtimeTarget | null => {
      if (data.recipes.get(id) !== null) return { kind: 'own', id, slot };
      if (cloud === null) return null;
      const inBox = planBoxItemFor(id, [
        { box: cloud.familyBox, items: cloud.familyBox.items.value },
        ...cloud.friendGroups.groups.value.map((g) => ({ box: g.box, items: g.box.items.value })),
      ]);
      if (inBox !== null) return { kind: 'box', item: inBox.item, box: inBox.box, slot };
      if (cloud.family.snapshots.value.has(id)) return { kind: 'snapshot', id, slot };
      return null;
    };

    const check = (awayMs: number | null, launchOf: () => MealtimeLaunch): void => {
      const mine = ++run;
      const started = Date.now();
      const step = (): void => {
        if (stopped || mine !== run) return;
        const waited = Date.now() - started;
        const midFlow = !latest.current.atRest() || busy();
        // Read each time: a share can still be arriving (the iPhone's share inbox is read after the start).
        const ask = { enabled: data.settings.mealtimeOpen.value, launch: launchOf(), midFlow, awayMs, ...Mealtime.localNow(new Date()) };
        // Anything that rules it out, before waiting on the plan (the person may also have started something meanwhile).
        if (Mealtime.skip(ask) !== null) return;
        const entries = planNow(waited);
        if (entries === undefined) return;
        if (entries === null) return later(POLL_MS, step);
        const d = Mealtime.decide({ ...ask, lastShown: data.settings.mealtimeShown(), entries });
        if (d.kind === 'none') return;
        let target: MealtimeTarget;
        let title = '';
        if (d.kind === 'plan') target = { kind: 'plan', epochDay: d.epochDay, slot: d.slot };
        else {
          const found = find(d.recipeId, d.slot);
          // The boxes may still be loading: wait a little, then open the Plan on today, where the meal is.
          if (found === null && waited < MAX_WAIT_MS) return later(POLL_MS, step);
          target = found ?? { kind: 'plan', epochDay: d.entry.epochDay, slot: d.slot };
          title = d.entry.title;
        }
        try {
          data.settings.setMealtimeShown(d.key);
        } catch {
          // couldn't remember it: it may open again this window
        }
        latest.current.open(target, title);
      };
      step();
    };

    // A cold start: did a link or a notification start the app? (A share is noted by the shell as it opens.)
    let coldDone = false;
    const cold = async (): Promise<void> => {
      let launch: MealtimeLaunch = launchedBy;
      try {
        if ((await Linking.getInitialURL()) != null) launch = 'link';
      } catch {
        // no way to tell
      }
      if (launch === 'normal' && cloud !== null) {
        try {
          if ((await getInitialNotification(getMessaging(getApp()))) !== null) launch = 'notification';
        } catch {
          // no push on this build
        }
      }
      if (stopped) return;
      coldDone = true;
      check(null, () => (launchedBy !== 'normal' ? launchedBy : launch));
    };
    void cold();

    let awayAt: number | null = null;
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'background') {
        awayAt = Date.now();
        run += 1; // a look still waiting stops
      } else if (s === 'active' && awayAt !== null) {
        const awayMs = Date.now() - awayAt;
        awayAt = null;
        later(RESUME_SETTLE_MS, () => {
          if (!coldDone) return;
          const back = Date.now() - RESUME_SETTLE_MS;
          // What arrived with the return (just before it, or since).
          check(awayMs, () => {
            const a = arrived;
            return a !== null && a.at >= back - ARRIVAL_GRACE_MS ? a.kind : 'normal';
          });
        });
      }
    });
    const link = Linking.addEventListener('url', () => noteArrival('link'));
    let offPush: (() => void) | null = null;
    if (cloud !== null) {
      try {
        offPush = onNotificationOpenedApp(getMessaging(getApp()), () => noteArrival('notification'));
      } catch {
        // no push on this build
      }
    }
    return () => {
      stopped = true;
      for (const id of timersOut) clearTimeout(id);
      app.remove();
      link.remove();
      offPush?.();
    };
    // Once per data and cloud: a re-render of the shell does not look again.
  }, [ready, data, cloud]);
}
