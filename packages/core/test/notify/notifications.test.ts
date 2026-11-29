// Twin of coquina_flutter test/features/common/notifications_test.dart, over a fake NotificationsPort in place of the
// mocked method channel.
import { beforeEach, describe, expect, test } from 'vitest';
import { TimerManager } from '../../src/cooking/timers';
import { claim, mealTrain, mealTrainSlot } from '../../src/mealtrain/mealTrain';
import { LocalDate, ZoneId } from '../../src/kotlin/time';
import {
  ChannelMealTrainReminders,
  ChannelNotificationPermission,
  ChannelTimerAlarms,
  ChannelTimerRinger,
  InProcessMealTrainReminders,
  NoNotificationPermission,
  NotificationsBridge,
  type NotificationsPort,
} from '../../src/notify/notifications';

class FakePhone implements NotificationsPort {
  state_: Record<string, unknown> = { canNotify: true, canScheduleExact: true, needsPermission: false };
  afterPrompt: Record<string, unknown> | null = null;
  readonly calls: { method: string; args: unknown[] }[] = [];
  get methods(): string[] {
    return this.calls.map((c) => c.method);
  }
  args(method: string): unknown[][] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }
  private rec(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
  }
  async state(): Promise<Record<string, unknown>> {
    return this.state_;
  }
  async requestPermission(): Promise<void> {
    this.rec('requestPermission', []);
    if (this.afterPrompt !== null) this.state_ = this.afterPrompt;
  }
  scheduleTimer(...a: unknown[]): void {
    this.rec('scheduleTimer', a);
  }
  cancelTimer(...a: unknown[]): void {
    this.rec('cancelTimer', a);
  }
  clearTimerNotification(...a: unknown[]): void {
    this.rec('clearTimerNotification', a);
  }
  notifyTimer(...a: unknown[]): void {
    this.rec('notifyTimer', a);
  }
  ring(): void {
    this.rec('ring', []);
  }
  openNotificationSettings(): void {
    this.rec('openNotificationSettings', []);
  }
  openExactAlarmSettings(): void {
    this.rec('openExactAlarmSettings', []);
  }
  scheduleReminder(...a: unknown[]): void {
    this.rec('scheduleReminder', a);
  }
  cancelReminder(...a: unknown[]): void {
    this.rec('cancelReminder', a);
  }
}

let phone: FakePhone;
let bridge: NotificationsBridge;
let now = 0;
const manager = (): TimerManager => new TimerManager({ alarms: new ChannelTimerAlarms(bridge), ringer: new ChannelTimerRinger(bridge), now: () => now });

beforeEach(() => {
  phone = new FakePhone();
  bridge = new NotificationsBridge(phone);
  now = 1700000000000;
});

describe('cook timers', () => {
  test('startExtendCancel_sendKotlinsAlarmCalls', () => {
    const t = manager();
    const s = t.start('Bake', 600);
    expect(phone.args('scheduleTimer')).toEqual([[s.timer.id, 'Bake', now + 600 * 1000]]);
    t.addTime(s.timer.id, 60);
    expect(phone.args('scheduleTimer').at(-1)![2]).toBe(now + 660 * 1000);
    t.cancel(s.timer.id);
    expect(phone.args('cancelTimer')).toEqual([[s.timer.id]]);
  });

  test('anAlarmFromThePhone_marksTheTimerDone_andPostsTheNotification', () => {
    const t = manager();
    const s = t.start('Bake', 600);
    now += 600 * 1000;
    expect(bridge.onTimerAlarm(s.timer.id, 'Bake')).toBe(true);
    expect(t.timers.value[0]!.done).toBe(true);
    expect(phone.args('notifyTimer')).toEqual([[s.timer.id, 'Bake']]);
    expect(phone.methods).not.toContain('ring');
  });

  test('aStaleAlarmAfterPlusFive_isIgnored', () => {
    const t = manager();
    const s = t.start('Bake', 600);
    t.addTime(s.timer.id, 300);
    now += 600 * 1000;
    bridge.onTimerAlarm(s.timer.id, 'Bake');
    expect(t.timers.value[0]!.done).toBe(false);
    expect(phone.methods).not.toContain('notifyTimer');
  });

  test('withoutNotifications_theAlarmRingsInTheApp', async () => {
    phone.state_ = { canNotify: false, canScheduleExact: true, needsPermission: true };
    await bridge.refresh();
    const t = manager();
    expect(t.canNotify()).toBe(false);
    const s = t.start('Rest', 60);
    now += 60 * 1000;
    bridge.onTimerAlarm(s.timer.id, null);
    expect(phone.methods).toContain('ring');
    expect(phone.methods).not.toContain('notifyTimer');
  });

  test('anUnknownIdStillRings_asKotlinsReceiverDid', () => {
    manager();
    bridge.onTimerAlarm('gone', null);
    expect(phone.args('notifyTimer')).toEqual([['gone', 'Kitchen']]);
  });

  test('noReceiverInTheApp_answersFalse_soTheNativeSideRings', () => {
    expect(bridge.onTimerAlarm('x', 'Bake')).toBe(false);
  });

  test('canNotifyAndExact_areThePhonesLastAnswer_andTrueUntilItAnswers', async () => {
    const alarms = new ChannelTimerAlarms(bridge);
    expect(alarms.canNotify()).toBe(true);
    expect(alarms.canScheduleExact()).toBe(true);
    phone.state_ = { canNotify: false, canScheduleExact: false, needsPermission: false };
    await bridge.refresh();
    expect(alarms.canNotify()).toBe(false);
    expect(alarms.canScheduleExact()).toBe(false);
    phone.state_ = { canNotify: false, canScheduleExact: true, needsPermission: false };
    alarms.schedule('a', 'Bake', now + 1000);
    await new Promise((r) => setTimeout(r, 0));
    expect(alarms.canScheduleExact()).toBe(true);
  });

  test('theSettingsLinks_andClearingANotification', async () => {
    const alarms = new ChannelTimerAlarms(bridge);
    await alarms.openNotificationSettings();
    await alarms.openExactAlarmSettings();
    alarms.clearNotification('a');
    expect(phone.methods).toEqual(['openNotificationSettings', 'openExactAlarmSettings', 'clearTimerNotification']);
  });

  test('noNativeHalf_nothingThrows_andNothingIsWarnedAbout', async () => {
    bridge = new NotificationsBridge(null);
    const t = manager();
    t.start('Bake', 60);
    await bridge.refresh();
    expect(t.canNotify()).toBe(true);
    expect(t.canScheduleExact()).toBe(true);
    expect(await new ChannelNotificationPermission(bridge).request()).toBe(true);
  });

  test('aThrowingPhone_isSwallowed', async () => {
    const broken = new Proxy(phone, { get: () => () => { throw new Error('gone'); } });
    bridge = new NotificationsBridge(broken);
    const t = manager();
    expect(() => t.start('Bake', 60)).not.toThrow();
    expect((await bridge.refresh()).canNotify).toBe(true);
  });
});

describe('notification permission', () => {
  test('theRequest_asksThePhone_andAnswersWhatItSaysAfterwards', async () => {
    phone.state_ = { canNotify: false, canScheduleExact: true, needsPermission: true };
    phone.afterPrompt = { canNotify: true, canScheduleExact: true, needsPermission: false };
    const alarms = new ChannelTimerAlarms(bridge);
    await bridge.refresh();
    expect(alarms.canNotify()).toBe(false);
    expect(await new ChannelNotificationPermission(bridge).request()).toBe(true);
    expect(phone.methods).toEqual(['requestPermission']);
    expect(alarms.canNotify()).toBe(true);
  });

  test('refused_staysRefused', async () => {
    phone.state_ = { canNotify: false, canScheduleExact: true, needsPermission: true };
    expect(await new ChannelNotificationPermission(bridge).request()).toBe(false);
  });

  test('theDefault_asksNothing', async () => {
    expect(await NoNotificationPermission.request()).toBe(true);
  });
});

describe('meal-train reminders', () => {
  const wed = LocalDate.of(2026, 3, 4);
  const train = mealTrain('t1', 'g1', 'org', 'the Parkers', wed.plusDays(-2), wed.plusDays(2), { address: '12 Elm Street', dropoffWindow: '5-6 pm' });
  const slot = mealTrainSlot('s4', 't1', wed, { claim: claim('ann', 'Ann Lee', 'Beef lasagna') });
  const zone = ZoneId.utc;
  const millis = (d: number, h: number): number => Date.UTC(2026, 2, d, h, 0);

  test('schedule_enqueuesKotlinsTwoReminders_byWorkName_withoutTheAddress', () => {
    const n = new ChannelMealTrainReminders(bridge).schedule(train, slot, { zone, nowMillis: millis(1, 12) });
    expect(n).toBe(2);
    expect(phone.args('scheduleReminder')).toEqual([
      ['mealtrain-s4-DAY_BEFORE', millis(3, 18), 'Tomorrow: meal for the Parkers', 'Beef lasagna · drop-off 5-6 pm'],
      ['mealtrain-s4-MORNING_OF', millis(4, 8), 'Today: meal for the Parkers', 'Beef lasagna · drop-off 5-6 pm'],
    ]);
    for (const a of phone.args('scheduleReminder')) expect(a.join(' ')).not.toContain('Elm');
  });

  test('schedule_sendsWhatTheInProcessRecorderRecords', () => {
    const before = millis(3, 19);
    const recorder = new InProcessMealTrainReminders();
    expect(new ChannelMealTrainReminders(bridge).schedule(train, slot, { zone, nowMillis: before })).toBe(recorder.schedule(train, slot, { zone, nowMillis: before }));
    expect(phone.args('scheduleReminder').map((a) => a[0])).toEqual([...recorder.scheduled.keys()]);
    expect([...recorder.scheduled.keys()]).toEqual(['mealtrain-s4-MORNING_OF']);
  });

  test('cancel_cancelsBothKinds', () => {
    new ChannelMealTrainReminders(bridge).cancel('s4');
    expect(phone.args('cancelReminder')).toEqual([['mealtrain-s4-DAY_BEFORE'], ['mealtrain-s4-MORNING_OF']]);
  });

  test('anOpenSlot_hasNoReminders', () => {
    expect(new InProcessMealTrainReminders().schedule(train, mealTrainSlot('s5', 't1', wed), { zone, nowMillis: millis(1, 12) })).toBe(0);
  });
});
