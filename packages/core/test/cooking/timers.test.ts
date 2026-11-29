// Twins of coquina_flutter test/features/cooking/timer_book_test.dart (Kotlin TimerBookTest) and
// timer_manager_alarm_test.dart (Kotlin TimerManagerAlarmTest).
import { beforeEach, describe, expect, test } from 'vitest';
import { KitchenTimers, TimerBook, TimerManager, timerClock, timerDuration, type TimerAlarms } from '../../src/cooking/timers';

class RecordingTimerAlarms implements TimerAlarms {
  notificationsAllowed = true;
  exact = true;
  readonly scheduled = new Map<string, number>();
  readonly notifications = new Map<string, string>();
  canNotify(): boolean {
    return this.notificationsAllowed;
  }
  canScheduleExact(): boolean {
    return this.exact;
  }
  schedule(id: string, _label: string, endsAt: number): void {
    this.scheduled.set(id, endsAt);
  }
  cancel(id: string): void {
    this.scheduled.delete(id);
    this.notifications.delete(id);
  }
  clearNotification(id: string): void {
    this.notifications.delete(id);
  }
  notify(id: string, label: string): void {
    this.notifications.set(id, `${label} timer is done`);
  }
  async openNotificationSettings(): Promise<void> {}
  async openExactAlarmSettings(): Promise<void> {}
}

describe('TimerBook', () => {
  let nowMs = 0;
  let book: TimerBook;
  beforeEach(() => {
    nowMs = 1000000;
    book = new TimerBook({ now: () => nowMs });
  });

  test('tapStartsImmediately', () => {
    const r = book.start('Roast', 35 * 60);
    expect(r.alreadyRunning).toBe(false);
    expect(book.timers.value.length).toBe(1);
    expect(r.timer.endsAtMillis).toBe(nowMs + 35 * 60000);
    expect(KitchenTimers.remainingSeconds(r.timer, nowMs)).toBe(35 * 60);
  });

  test('secondTapOnSameLabelShowsTheRunningOneInsteadOfDuplicating', () => {
    const first = book.start('Roast', 35 * 60);
    nowMs += 10000;
    const again = book.start('roast', 35 * 60);
    expect(again.alreadyRunning).toBe(true);
    expect(again.timer.id).toBe(first.timer.id);
    expect(book.timers.value.length).toBe(1);
    book.start('Simmer', 5 * 60);
    expect(book.timers.value.length).toBe(2);
  });

  test('aFinishedTimerWithTheSameLabelIsReplacedNotKept', () => {
    const first = book.start('Simmer', 60);
    nowMs += 61000;
    const second = book.start('Simmer', 60);
    expect(second.alreadyRunning).toBe(false);
    expect(second.replacedFinishedIds).toEqual([first.timer.id]);
    expect(book.timers.value.map((it) => it.id)).toEqual([second.timer.id]);
  });

  test('addBeforeStartIsAddedWhenItStarts', () => {
    expect(book.addPending('o:1:9', 60)).toBe(60);
    expect(book.addPending('o:1:9', 300)).toBe(360);
    const r = book.start('Roast', 35 * 60, { pendingKey: 'o:1:9' });
    expect(r.timer.totalSeconds).toBe(35 * 60 + 360);
    expect(r.timer.endsAtMillis).toBe(nowMs + (35 * 60 + 360) * 1000);
    expect(book.pendingSeconds('o:1:9')).toBe(0);
    expect(book.pending.value.size).toBe(0);
  });

  test('addWhileRunningExtendsEndsAt', () => {
    const r = book.start('Roast', 10 * 60);
    nowMs += 4 * 60000;
    const add = book.addTime(r.timer.id, 5 * 60)!;
    expect(add.restarted).toBe(false);
    expect(add.timer.endsAtMillis).toBe(r.timer.endsAtMillis + 5 * 60000);
    expect(add.timer.totalSeconds).toBe(15 * 60);
    expect(KitchenTimers.remainingSeconds(add.timer, nowMs)).toBe(11 * 60);
  });

  test('addAfterItEndedRestartsWithJustTheAddedTime', () => {
    const r = book.start('Bake', 12 * 60);
    nowMs += 13 * 60000;
    expect(book.markDone(r.timer.id)).toBe(true);
    expect(KitchenTimers.isFinished(book.timers.value[0]!, nowMs)).toBe(true);
    const add = book.addTime(r.timer.id, 60)!;
    expect(add.restarted).toBe(true);
    expect(add.timer.id).toBe(r.timer.id);
    expect(add.timer.done).toBe(false);
    expect(KitchenTimers.isFinished(add.timer, nowMs)).toBe(false);
    expect(KitchenTimers.remainingSeconds(add.timer, nowMs)).toBe(60);
  });

  test('aStaleAlarmCannotCutAnExtendedTimerShort', () => {
    const r = book.start('Rest', 60);
    nowMs += 50000;
    book.addTime(r.timer.id, 300);
    nowMs += 10000;
    expect(book.markDone(r.timer.id)).toBe(false);
    expect(KitchenTimers.isFinished(book.timers.value[0]!, nowMs)).toBe(false);
  });

  test('addToUnknownTimerIsNullAndClearEmptiesEverything', () => {
    expect(book.addTime('nope', 60)).toBeNull();
    book.start('A', 60);
    book.addPending('k', 60);
    book.clear();
    expect(book.timers.value).toEqual([]);
    expect(book.pending.value.size).toBe(0);
  });

  test('durationsRead', () => {
    expect(timerDuration(35 * 60)).toBe('35 min');
    expect(timerDuration(75 * 60)).toBe('1 hr 15 min');
    expect(timerDuration(120 * 60)).toBe('2 hr');
    expect(timerDuration(90)).toBe('1:30');
    expect(timerClock(4210)).toBe('1:10:10');
    expect(timerClock(1908)).toBe('31:48');
  });

  test('twoStepsWithTheSameVerbAreTwoTimers', () => {
    const first = book.start('Cook', 10 * 60, { pendingKey: 'o:1:4', stepNumber: 2 });
    expect(first.timer.label).toBe('Cook');
    const second = book.start('Cook', 5 * 60, { pendingKey: 'o:3:0', stepNumber: 4 });
    expect(second.alreadyRunning).toBe(false);
    expect(second.timer.label).toBe('Cook (step 4)');
    expect(book.timers.value.length).toBe(2);
    expect(book.runningWithKey('o:1:4')?.id).toBe(first.timer.id);
    expect(book.runningWithKey('o:3:0')?.id).toBe(second.timer.id);
    const again = book.start('Cook', 5 * 60, { pendingKey: 'o:3:0', stepNumber: 4 });
    expect(again.alreadyRunning).toBe(true);
    expect(again.timer.id).toBe(second.timer.id);
  });

  test('aFinishedKeyedTimerIsReplacedByItsOwnStepOnly', () => {
    const a = book.start('Bake', 60, { pendingKey: 'o:0:0', stepNumber: 1 });
    const b = book.start('Bake', 600, { pendingKey: 'o:2:0', stepNumber: 3 });
    nowMs += 61000;
    const again = book.start('Bake', 60, { pendingKey: 'o:0:0', stepNumber: 1 });
    expect(again.replacedFinishedIds).toEqual([a.timer.id]);
    expect(book.timers.value.some((it) => it.id === b.timer.id)).toBe(true);
  });

  test('minusOneWhileRunningTakesAMinuteOff', () => {
    const r = book.start('Roast', 10 * 60);
    nowMs += 60000;
    const take = book.takeTime(r.timer.id, 60)!;
    expect(take.stopped).toBe(false);
    expect(take.timer.endsAtMillis).toBe(r.timer.endsAtMillis - 60000);
    expect(take.timer.totalSeconds).toBe(9 * 60);
    expect(KitchenTimers.remainingSeconds(take.timer, nowMs)).toBe(8 * 60);
  });

  test('minusOneNeverGoesBelowZero_itStopsAtZeroAsDone_notCancelled', () => {
    const r = book.start('Rest', 5 * 60);
    nowMs += 4 * 60000 + 30000;
    const take = book.takeTime(r.timer.id, 60)!;
    expect(take.stopped).toBe(true);
    expect(KitchenTimers.remainingSeconds(take.timer, nowMs)).toBe(0);
    expect(take.timer.done).toBe(true);
    expect(book.timers.value[0]!.id).toBe(r.timer.id);
    expect(KitchenTimers.isFinished(book.timers.value[0]!, nowMs)).toBe(true);
    expect(book.takeTime(r.timer.id, 60)).toBeNull();
    expect(book.addTime(r.timer.id, 60)!.restarted).toBe(true);
  });

  test('minusOneBeforeStartNeverMakesATimerUnderAMinute', () => {
    expect(book.takePending('o:1:9', 60, 3 * 60)).toBe(-60);
    expect(book.takePending('o:1:9', 60, 3 * 60)).toBe(-120);
    expect(book.takePending('o:1:9', 60, 3 * 60)).toBe(-120);
    const r = book.start('Simmer', 3 * 60, { pendingKey: 'o:1:9' });
    expect(r.timer.totalSeconds).toBe(60);
    expect(book.takePending('o:2:0', 60, 45)).toBe(0);
    book.takePending('o:3:0', 60, 600);
    book.takePending('o:3:0', 60, 600);
    expect(book.addPending('o:3:0', 60)).toBe(-60);
    expect(book.addPending('o:3:0', 300)).toBe(240);
  });

  test('minusOneOnUnknownTimerIsNull', () => expect(book.takeTime('nope', 60)).toBeNull());
});

describe('TimerManager alarms', () => {
  let nowMs = 0;
  let alarms: RecordingTimerAlarms;
  let rings = 0;
  let manager: TimerManager;
  beforeEach(() => {
    nowMs = 1700000000000;
    rings = 0;
    alarms = new RecordingTimerAlarms();
    manager = new TimerManager({ alarms, ringer: { ring: () => void rings++ }, now: () => nowMs });
  });

  test('addWhileRunningMovesTheAlarm', () => {
    const t = manager.start('Roast', 600).timer;
    expect([...alarms.scheduled.values()]).toEqual([t.endsAtMillis]);
    const added = manager.addTime(t.id, 300)!;
    expect(added.restarted).toBe(false);
    expect([...alarms.scheduled.values()]).toEqual([t.endsAtMillis + 300000]);
  });

  test('sameLabelTapDoesNotScheduleASecondAlarm', () => {
    manager.start('Simmer', 300);
    expect(manager.start('Simmer', 300).alreadyRunning).toBe(true);
    expect(alarms.scheduled.size).toBe(1);
    expect(manager.timers.value.length).toBe(1);
  });

  test('addAfterItRangRestartsAndClearsTheNotification', () => {
    const t = manager.start('Bake', 1).timer;
    nowMs += 2000;
    manager.onAlarm(t.id, 'Bake');
    expect(manager.timers.value[0]!.done).toBe(true);
    expect(alarms.notifications.size).toBe(1);
    const added = manager.addTime(t.id, 60)!;
    expect(added.restarted).toBe(true);
    expect(manager.timers.value[0]!.done).toBe(false);
    expect(alarms.notifications.size).toBe(0);
    expect(alarms.scheduled.size).toBe(1);
  });

  test('cancelAllClearsAlarms', () => {
    manager.start('A', 60);
    manager.start('B', 60);
    manager.cancelAll();
    expect(manager.timers.value).toEqual([]);
    expect(alarms.scheduled.size).toBe(0);
  });

  test('minusOneMovesTheAlarm_andStoppingAtZeroCancelsItWithoutARing', () => {
    const t = manager.start('Roast', 600).timer;
    manager.takeTime(t.id, 60);
    expect([...alarms.scheduled.values()]).toEqual([t.endsAtMillis - 60000]);
    nowMs += 9 * 60000 - 30000;
    expect(manager.takeTime(t.id, 60)!.stopped).toBe(true);
    expect(alarms.scheduled.size).toBe(0);
    expect(alarms.notifications.size).toBe(0);
    expect(rings).toBe(0);
  });

  test('withoutNotifications_theAlarmRingsInTheApp_andAnUnknownIdStillNotifies', () => {
    alarms.notificationsAllowed = false;
    const t = manager.start('Rest', 60).timer;
    nowMs += 60000;
    manager.onAlarm(t.id, null);
    expect(rings).toBe(1);
    expect(alarms.notifications.size).toBe(0);
    alarms.notificationsAllowed = true;
    manager.onAlarm('gone', null);
    expect(alarms.notifications.get('gone')).toBe('Kitchen timer is done');
  });
});
