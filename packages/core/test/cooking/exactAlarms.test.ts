// Cook timers on time (launch audit S1): when the one-time Alarms & reminders explainer shows, and running timers set
// again as exact once the person allows it.
import { describe, expect, test } from 'vitest';
import { ExactAlarmExplainer } from '../../src/cooking/exactAlarms';
import { TimerManager } from '../../src/cooking/timers';
import { ChannelTimerAlarms, ChannelTimerRinger, NotificationsBridge, type NotificationsPort } from '../../src/notify/notifications';
import { PreferencesFile, SettingsStore } from '../../src/settings/settingsStore';

const android = { platform: 'android', canScheduleExact: false, explained: false, canOpenSettings: true };

describe('ExactAlarmExplainer.decide', () => {
  test('first timer with exact alarms off, on Android: the explainer', () => {
    expect(ExactAlarmExplainer.decide(android)).toBe('explain');
  });

  test('exact alarms allowed (or not known yet): nothing', () => {
    expect(ExactAlarmExplainer.decide({ ...android, canScheduleExact: true })).toBe('none');
    expect(ExactAlarmExplainer.decide({ ...android, canScheduleExact: true, explained: true })).toBe('none');
  });

  test('iPhone (and web): never, whatever the state says', () => {
    expect(ExactAlarmExplainer.decide({ ...android, platform: 'ios' })).toBe('none');
    expect(ExactAlarmExplainer.decide({ ...android, platform: 'web' })).toBe('none');
  });

  test('already answered (Open settings or Not now): the short note, as before', () => {
    expect(ExactAlarmExplainer.decide({ ...android, explained: true })).toBe('note');
  });

  test('a build that cannot open the Alarms & reminders screen: the note only, as before', () => {
    expect(ExactAlarmExplainer.decide({ ...android, canOpenSettings: false })).toBe('note');
  });

  test('the words', () => {
    expect(ExactAlarmExplainer.BODY).toBe('For timers to ring on time, allow Alarms & reminders for Coquina.');
    expect([ExactAlarmExplainer.OPEN, ExactAlarmExplainer.NOT_NOW]).toEqual(['Open settings', 'Not now']);
  });
});

describe('the explainer is answered once per phone', () => {
  test('remembered in the settings file; a phone wipe brings it back', () => {
    const s = new SettingsStore(new PreferencesFile(null, null));
    expect(s.exactAlarmExplained()).toBe(false);
    s.setExactAlarmExplained();
    expect(s.exactAlarmExplained()).toBe(true);
    expect(ExactAlarmExplainer.decide({ ...android, explained: s.exactAlarmExplained() })).toBe('note');
    s.clearAll();
    expect(s.exactAlarmExplained()).toBe(false);
  });
});

/** The CoquinaNotify module as build 1013 has it: state() and scheduleTimer, nothing new. */
class Phone implements NotificationsPort {
  exact = true;
  failState = false;
  readonly scheduled: [string, string, number][] = [];
  async state(): Promise<Record<string, unknown>> {
    if (this.failState) throw new Error('no answer');
    return { canNotify: true, canScheduleExact: this.exact, needsPermission: false };
  }
  async requestPermission(): Promise<void> {}
  scheduleTimer(id: string, label: string, endsAt: number): void {
    this.scheduled.push([id, label, endsAt]);
  }
  cancelTimer(): void {}
  clearTimerNotification(): void {}
  notifyTimer(): void {}
  ring(): void {}
  openNotificationSettings(): void {}
  openExactAlarmSettings(): void {}
  scheduleReminder(): void {}
  cancelReminder(): void {}
}

describe('NotificationsBridge.onExactAllowed', () => {
  test('runs only when the phone goes from "no exact alarms" to "allowed"', async () => {
    const phone = new Phone();
    const bridge = new NotificationsBridge(phone);
    let fired = 0;
    bridge.onExactAllowed(() => fired++);
    await bridge.refresh(); // unknown -> allowed: nothing changed for the person
    expect(fired).toBe(0);
    phone.exact = false;
    await bridge.refresh();
    expect(fired).toBe(0);
    await bridge.refresh(); // still off
    expect(fired).toBe(0);
    phone.exact = true; // turned on in Alarms & reminders, back in the app
    await bridge.refresh();
    expect(fired).toBe(1);
    await bridge.refresh(); // still on: not again
    expect(fired).toBe(1);
  });

  test('a phone that cannot answer keeps the last state and fires nothing; unsubscribe stops it', async () => {
    const phone = new Phone();
    phone.exact = false;
    const bridge = new NotificationsBridge(phone);
    let fired = 0;
    const stop = bridge.onExactAllowed(() => fired++);
    await bridge.refresh();
    phone.failState = true;
    phone.exact = true;
    await bridge.refresh();
    expect(bridge.state.canScheduleExact).toBe(false);
    expect(fired).toBe(0);
    stop();
    phone.failState = false;
    await bridge.refresh();
    expect(fired).toBe(0);
  });

  test('first answer already "off": no listener runs until it turns on', async () => {
    const phone = new Phone();
    phone.exact = false;
    const bridge = new NotificationsBridge(phone);
    let fired = 0;
    bridge.onExactAllowed(() => {
      throw new Error('a failing listener');
    });
    bridge.onExactAllowed(() => fired++);
    await bridge.refresh();
    expect(fired).toBe(0);
    phone.exact = true;
    await bridge.refresh();
    expect(fired).toBe(1); // the failing one did not stop it
  });

  test('no native half: nothing to listen to', async () => {
    const bridge = new NotificationsBridge(null);
    let fired = 0;
    bridge.onExactAllowed(() => fired++);
    await bridge.refresh();
    expect(fired).toBe(0);
    expect(bridge.state.canScheduleExact).toBe(true);
  });
});

describe('TimerManager.rearmRunning', () => {
  test('sets every running timer again, not the finished ones', async () => {
    let now = 1_000_000;
    const phone = new Phone();
    const bridge = new NotificationsBridge(phone);
    const timers = new TimerManager({ alarms: new ChannelTimerAlarms(bridge), ringer: new ChannelTimerRinger(bridge), now: () => now });
    const roast = timers.start('Roast', 35 * 60).timer;
    const simmer = timers.start('Simmer', 60).timer;
    const rest = timers.start('Rest', 30).timer;
    now += 31_000;
    expect(timers.markDone(rest.id)).toBe(true); // Rest rang
    now += 30_000; // and Simmer has run out
    phone.scheduled.length = 0;
    expect(timers.rearmRunning(now)).toBe(1);
    expect(phone.scheduled).toEqual([[roast.id, 'Roast', roast.endsAtMillis]]);
    expect(phone.scheduled.some(([id]) => id === simmer.id || id === rest.id)).toBe(false);
  });

  test('wired as the app does: allowing exact alarms re-arms the running timers', async () => {
    const now = 2_000_000;
    const phone = new Phone();
    phone.exact = false;
    const bridge = new NotificationsBridge(phone);
    const timers = new TimerManager({ alarms: new ChannelTimerAlarms(bridge), ringer: new ChannelTimerRinger(bridge), now: () => now });
    bridge.onExactAllowed(() => timers.rearmRunning(now));
    await bridge.refresh();
    const roast = timers.start('Roast', 35 * 60).timer;
    await bridge.refresh();
    expect(phone.scheduled).toEqual([[roast.id, 'Roast', roast.endsAtMillis]]); // the start, inexact on the phone
    phone.exact = true;
    await bridge.refresh(); // back from Alarms & reminders
    expect(phone.scheduled).toEqual([
      [roast.id, 'Roast', roast.endsAtMillis],
      [roast.id, 'Roast', roast.endsAtMillis], // same id: replaces the inexact alarm with an exact one
    ]);
  });
});
