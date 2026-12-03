// Port of coquina_flutter lib/features/cooking/timers.dart (itself Kotlin ui/cooking/Timers.kt): KitchenTimer,
// TimerBook (the rules, no platform in them), TimerManager (process-wide timers + their alarms) and the alarm
// receiver's decision. The phone's alarms, timer notifications and ringer sit behind [TimerAlarms] and [TimerRinger];
// the default backend rings in-process ([InProcessTimerAlarms]). On a phone the app installs the native backend
// (notify/notifications.ts ChannelTimerAlarms over the CoquinaNotify module: exact alarms + notifications while the
// app is closed).
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { kotlinEqualsIgnoreCase } from '../kotlin/strings';
import { newId } from '../grocery/merger';

/** A running or finished kitchen timer. The countdown is derived from [endsAtMillis]. */
export interface KitchenTimer {
  readonly id: string;
  readonly label: string;
  readonly totalSeconds: number;
  readonly endsAtMillis: number;
  readonly done: boolean;
  /** The detected time phrase it was started from (step + position), so two "cook" steps are two timers. */
  readonly sourceKey: string | null;
}

export const kitchenTimer = (
  id: string,
  label: string,
  totalSeconds: number,
  endsAtMillis: number,
  f: { done?: boolean; sourceKey?: string | null } = {},
): KitchenTimer => ({ id, label, totalSeconds, endsAtMillis, done: f.done ?? false, sourceKey: f.sourceKey ?? null });

export const KitchenTimers = {
  /** Kotlin Long division toward zero of (endsAt - now + 999) / 1000, never below 0. */
  remainingSeconds(t: KitchenTimer, now: number): number {
    const v = Math.trunc((t.endsAtMillis - now + 999) / 1000);
    return v < 0 ? 0 : v;
  },
  isFinished: (t: KitchenTimer, now: number): boolean => t.done || now >= t.endsAtMillis,
  equals: (a: KitchenTimer, b: KitchenTimer): boolean =>
    a.id === b.id && a.label === b.label && a.totalSeconds === b.totalSeconds && a.endsAtMillis === b.endsAtMillis && a.done === b.done && a.sourceKey === b.sourceKey,
};

/** What a tap on a time phrase did: started [timer], or found it already running ([alreadyRunning]). */
export interface TimerStart {
  readonly timer: KitchenTimer;
  readonly alreadyRunning: boolean;
  readonly replacedFinishedIds: readonly string[];
}

/** What +1 / +5 min did to a started timer: extended it, or (when it had already rung) [restarted] it. */
export interface TimerAdd {
  readonly timer: KitchenTimer;
  readonly restarted: boolean;
}

/** What -1 min did to a running timer (Todd's change, not in Kotlin): a minute off, or [stopped] at 0:00. */
export interface TimerTake {
  readonly timer: KitchenTimer;
  readonly stopped: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const listEquals = (a: readonly KitchenTimer[], b: readonly KitchenTimer[]): boolean =>
  a.length === b.length && a.every((t, i) => KitchenTimers.equals(t, b[i]!));

const mapEquals = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/**
 * The timer rules, with no platform in them (testable with a fake clock):
 * - a tap on a time phrase starts it at once; a running timer with the same label is returned instead of a duplicate,
 *   and a finished one with that label is replaced;
 * - +N min before start is held per detected timer (pendingKey) and added when it starts;
 * - +N min while running pushes endsAtMillis out; after it rang it restarts from now with just the added time;
 * - -1 min (Todd's change): see [takeTime] and [takePending].
 */
export class TimerBook {
  static readonly maxSeconds = 24 * 60 * 60;
  /** Inexact alarms may fire a little early or late; within this it still counts as the real one. */
  static readonly earlyToleranceMs = 2000;

  private readonly now: () => number;
  private readonly _timers = new MutableStateFlow<readonly KitchenTimer[]>([], listEquals);
  private readonly _pending = new MutableStateFlow<ReadonlyMap<string, number>>(new Map(), mapEquals);

  constructor(f: { now?: () => number } = {}) {
    this.now = f.now ?? (() => Date.now());
  }

  get timers(): StateFlow<readonly KitchenTimer[]> {
    return this._timers;
  }

  /** Extra seconds added (or taken) to a detected timer that has not started yet, by its key. */
  get pending(): StateFlow<ReadonlyMap<string, number>> {
    return this._pending;
  }

  runningWithLabel(label: string): KitchenTimer | null {
    const n = this.now();
    return this._timers.value.find((it) => !KitchenTimers.isFinished(it, n) && kotlinEqualsIgnoreCase(it.label, label)) ?? null;
  }

  runningWithKey(key: string): KitchenTimer | null {
    const n = this.now();
    return this._timers.value.find((it) => !KitchenTimers.isFinished(it, n) && it.sourceKey === key) ?? null;
  }

  /** Starts a timer. With a pendingKey a timer is identified by that key (a clash of labels gets "(step N)"). */
  start(label: string, seconds: number, f: { pendingKey?: string | null; stepNumber?: number | null } = {}): TimerStart {
    const pendingKey = f.pendingKey ?? null;
    const stepNumber = f.stepNumber ?? null;
    const same = pendingKey !== null ? (t: KitchenTimer) => t.sourceKey === pendingKey : (t: KitchenTimer) => kotlinEqualsIgnoreCase(t.label, label);
    const n = this.now();
    const running = this._timers.value.find((it) => !KitchenTimers.isFinished(it, n) && same(it));
    if (running !== undefined) return { timer: running, alreadyRunning: true, replacedFinishedIds: [] };
    const clash = pendingKey !== null && stepNumber !== null && this._timers.value.some((it) => !same(it) && kotlinEqualsIgnoreCase(it.label, label));
    const shownLabel = clash ? `${label} (step ${stepNumber})` : label;
    const extra = pendingKey === null ? 0 : (this._pending.value.get(pendingKey) ?? 0);
    const total = clamp(seconds + extra, 1, TimerBook.maxSeconds);
    const timer = kitchenTimer(newId(), shownLabel, total, n + total * 1000, { sourceKey: pendingKey });
    const replaced = this._timers.value.filter((it) => KitchenTimers.isFinished(it, n) && same(it)).map((it) => it.id);
    this._timers.value = [...this._timers.value.filter((it) => !replaced.includes(it.id)), timer];
    if (pendingKey !== null && this._pending.value.has(pendingKey)) {
      const m = new Map(this._pending.value);
      m.delete(pendingKey);
      this._pending.value = m;
    }
    return { timer, alreadyRunning: false, replacedFinishedIds: replaced };
  }

  /** Before start: returns the new extra for key (never below zero, unless -1 min already took it below). */
  addPending(key: string, seconds: number): number {
    const current = this._pending.value.get(key) ?? 0;
    const result = clamp(current + seconds, current < 0 ? current : 0, TimerBook.maxSeconds);
    this.setPending(key, result);
    return result;
  }

  /** Todd's change: -N min before start; the timer never starts under a minute (or under baseSeconds when <= 1 min). */
  takePending(key: string, seconds: number, baseSeconds: number): number {
    const floor = baseSeconds <= 60 ? 0 : -(baseSeconds - 60);
    const result = clamp((this._pending.value.get(key) ?? 0) - Math.abs(seconds), floor, TimerBook.maxSeconds);
    this.setPending(key, result);
    return result;
  }

  private setPending(key: string, value: number): void {
    const m = new Map(this._pending.value);
    if (value === 0) m.delete(key);
    else m.set(key, value);
    this._pending.value = m;
  }

  pendingSeconds(key: string): number {
    return this._pending.value.get(key) ?? 0;
  }

  addTime(id: string, seconds: number): TimerAdd | null {
    const t = this._timers.value.find((it) => it.id === id);
    if (t === undefined) return null;
    const n = this.now();
    const add = seconds < 1 ? 1 : seconds;
    const restarted = KitchenTimers.isFinished(t, n);
    const updated: KitchenTimer = restarted
      ? { ...t, totalSeconds: add, endsAtMillis: n + add * 1000, done: false }
      : { ...t, totalSeconds: t.totalSeconds + add > TimerBook.maxSeconds ? TimerBook.maxSeconds : t.totalSeconds + add, endsAtMillis: t.endsAtMillis + add * 1000 };
    this.replace(updated);
    return { timer: updated, restarted };
  }

  /** Todd's change: -1 min on a running timer; with that or less left it STOPS at 0:00 as done (nothing rings). */
  takeTime(id: string, seconds: number): TimerTake | null {
    const t = this._timers.value.find((it) => it.id === id);
    if (t === undefined) return null;
    const n = this.now();
    if (KitchenTimers.isFinished(t, n)) return null;
    const take = Math.abs(seconds) < 1 ? 1 : Math.abs(seconds);
    if (t.endsAtMillis - n <= take * 1000) {
      const stopped: KitchenTimer = { ...t, endsAtMillis: n, done: true };
      this.replace(stopped);
      return { timer: stopped, stopped: true };
    }
    const updated: KitchenTimer = { ...t, totalSeconds: t.totalSeconds - take < 1 ? 1 : t.totalSeconds - take, endsAtMillis: t.endsAtMillis - take * 1000 };
    this.replace(updated);
    return { timer: updated, stopped: false };
  }

  private replace(updated: KitchenTimer): void {
    this._timers.value = this._timers.value.map((it) => (it.id === updated.id ? updated : it));
  }

  /** The alarm rang. Ignored when the timer was extended after the alarm was set. True when it is now done. */
  markDone(id: string): boolean {
    const n = this.now();
    let marked = false;
    this._timers.value = this._timers.value.map((it) => {
      if (it.id === id && n >= it.endsAtMillis - TimerBook.earlyToleranceMs) {
        marked = true;
        return { ...it, done: true };
      }
      return it;
    });
    return marked;
  }

  remove(id: string): void {
    this._timers.value = this._timers.value.filter((it) => it.id !== id);
  }

  clear(): void {
    this._timers.value = [];
    this._pending.value = new Map();
  }
}

/** The phone's alarm + timer notification for one timer, and the two permission checks. */
export interface TimerAlarms {
  /** False when notifications were refused (or turned off): timers then ring in-app only, via TimerRinger. */
  canNotify(): boolean;
  /** False when the phone will not schedule exact alarms ("Alarms & reminders" off): alarms may ring late. */
  canScheduleExact(): boolean;
  /** Sets (or replaces: same id) the alarm for timer id at endsAtMillis. */
  schedule(id: string, label: string, endsAtMillis: number): void;
  /** Cancels timer id's alarm and clears its notification. */
  cancel(id: string): void;
  /** Clears timer id's "done" notification (the alarm is left alone). */
  clearNotification(id: string): void;
  /** "<label> timer is done / Tap to go back to your recipe." */
  notify(id: string, label: string): void;
  openNotificationSettings(): Promise<void>;
  openExactAlarmSettings(): Promise<void>;
  /** A backend whose alarms ring back into the app: TimerManager sets its own onAlarm here. */
  setAlarmReceiver?(receiver: ((id: string, label: string | null) => void) | null): void;
}

/** Kotlin TimerRinger: the alarm sound and a vibration, for when notifications are not allowed. */
export interface TimerRinger {
  ring(): void;
}

/** Alarms as JS timers in this process: each fires the receiver at its end time while the app runs. */
export class InProcessTimerAlarms implements TimerAlarms {
  private readonly now: () => number;
  private readonly alarms = new Map<string, ReturnType<typeof setTimeout>>();
  private receiver: ((id: string, label: string | null) => void) | null = null;

  constructor(
    f: { now?: () => number; ringer?: TimerRinger } = {},
    private readonly ringer: TimerRinger | null = f.ringer ?? null,
  ) {
    this.now = f.now ?? (() => Date.now());
  }

  setAlarmReceiver(receiver: ((id: string, label: string | null) => void) | null): void {
    this.receiver = receiver;
  }

  canNotify(): boolean {
    return true;
  }
  canScheduleExact(): boolean {
    return true;
  }

  schedule(id: string, label: string, endsAtMillis: number): void {
    this.cancel(id);
    const wait = endsAtMillis - this.now();
    this.alarms.set(
      id,
      setTimeout(() => {
        this.alarms.delete(id);
        this.receiver?.(id, label);
      }, wait < 0 ? 0 : wait),
    );
  }

  cancel(id: string): void {
    const t = this.alarms.get(id);
    if (t !== undefined) clearTimeout(t);
    this.alarms.delete(id);
  }

  clearNotification(): void {}

  /** No system notification: the in-app ring stands in for it. */
  notify(): void {
    this.ringer?.ring();
  }

  async openNotificationSettings(): Promise<void> {}
  async openExactAlarmSettings(): Promise<void> {}
}

/** Process-wide timers, so they keep running when the cooking screen is left. The rules live in TimerBook. */
export class TimerManager {
  readonly book: TimerBook;
  readonly alarms: TimerAlarms;
  readonly ringer: TimerRinger;

  constructor(f: { book?: TimerBook; alarms?: TimerAlarms; ringer?: TimerRinger; now?: () => number } = {}) {
    this.book = f.book ?? new TimerBook({ now: f.now });
    this.ringer = f.ringer ?? { ring: () => {} };
    this.alarms = f.alarms ?? new InProcessTimerAlarms({ now: f.now, ringer: this.ringer });
    this.alarms.setAlarmReceiver?.((id, label) => this.onAlarm(id, label));
  }

  get timers(): StateFlow<readonly KitchenTimer[]> {
    return this.book.timers;
  }
  get pending(): StateFlow<ReadonlyMap<string, number>> {
    return this.book.pending;
  }

  start(label: string, seconds: number, f: { pendingKey?: string | null; stepNumber?: number | null } = {}): TimerStart {
    const result = this.book.start(label, seconds, f);
    if (!result.alreadyRunning) {
      result.replacedFinishedIds.forEach((id) => this.alarms.cancel(id));
      this.alarms.schedule(result.timer.id, result.timer.label, result.timer.endsAtMillis);
    }
    return result;
  }

  addPending(key: string, seconds: number): number {
    return this.book.addPending(key, seconds);
  }

  takePending(key: string, seconds: number, baseSeconds: number): number {
    return this.book.takePending(key, seconds, baseSeconds);
  }

  addTime(id: string, seconds: number): TimerAdd | null {
    const result = this.book.addTime(id, seconds);
    if (result === null) return null;
    if (result.restarted) this.alarms.clearNotification(id);
    this.alarms.schedule(id, result.timer.label, result.timer.endsAtMillis);
    return result;
  }

  takeTime(id: string, seconds: number): TimerTake | null {
    const result = this.book.takeTime(id, seconds);
    if (result === null) return null;
    if (result.stopped) this.alarms.cancel(id);
    else this.alarms.schedule(id, result.timer.label, result.timer.endsAtMillis);
    return result;
  }

  cancel(id: string): void {
    this.alarms.cancel(id);
    this.book.remove(id);
  }

  dismiss(id: string): void {
    this.alarms.clearNotification(id);
    this.book.remove(id);
  }

  /** Sets every running timer's alarm again (same id: it replaces the old one). Used when the phone starts allowing
   * exact alarms (Alarms & reminders turned on): alarms set before then were inexact and could ring a couple of minutes
   * late; set again, they are exact. Finished timers are left alone. Returns how many were set. */
  rearmRunning(now: number = Date.now()): number {
    let n = 0;
    for (const t of this.book.timers.value) {
      if (KitchenTimers.isFinished(t, now)) continue;
      this.alarms.schedule(t.id, t.label, t.endsAtMillis);
      n++;
    }
    return n;
  }

  /** Every timer and alarm (account deletion / phone wipe). */
  cancelAll(): void {
    for (const t of this.book.timers.value) this.alarms.cancel(t.id);
    this.book.clear();
  }

  markDone(id: string): boolean {
    return this.book.markDone(id);
  }

  canNotify(): boolean {
    return this.alarms.canNotify();
  }

  canScheduleExact(): boolean {
    return this.alarms.canScheduleExact();
  }

  /** Kotlin TimerAlarmReceiver.onReceive: a timer's alarm went off. label null = read it from the timer. */
  onAlarm(id: string, label: string | null): void {
    const timers = this.book.timers.value;
    const shown = label ?? timers.find((it) => it.id === id)?.label ?? 'Kitchen';
    const known = timers.some((it) => it.id === id);
    // A stale alarm for a timer that got "+5 min" is ignored; an unknown id means the process was restarted: ring.
    if (this.markDone(id) || !known) {
      if (!this.canNotify()) this.ringer.ring();
      else this.alarms.notify(id, shown);
    }
  }
}

/** 1908 -> "31:48", 4210 -> "1:10:10". */
export function timerClock(seconds: number): string {
  const h = Math.trunc(seconds / 3600);
  const m = Math.trunc((seconds % 3600) / 60);
  const s = seconds % 60;
  const two = (v: number): string => String(v).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** 2100 -> "35 min", 4500 -> "1 hr 15 min", 90 -> "1:30". */
export function timerDuration(seconds: number): string {
  if (seconds % 60 !== 0) return timerClock(seconds);
  const h = Math.trunc(seconds / 3600);
  const m = Math.trunc((seconds % 3600) / 60);
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}
