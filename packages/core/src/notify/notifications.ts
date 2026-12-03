// Port of coquina_flutter lib/features/common/notifications.dart and lib/features/mealtrain/meal_train_reminders.dart:
// the phone side of the cook timers and meal-train reminders, behind the interfaces the screens use (TimerAlarms,
// TimerRinger, MealTrainReminders) plus the POST_NOTIFICATIONS prompt (NotificationPermission).
//
// The native half is the app's CoquinaNotify module (apps/mobile/modules/coquina-notify), a port of Flutter's
// NotificationsChannel.kt / TimerAlarmReceiver.kt / MealTrainReminders.kt: same channel ids, texts, alarm intents,
// WorkManager names and worker class, so alarms and reminders the Kotlin or Flutter app queued still ring.
//
// canNotify / canScheduleExact are synchronous (the cooking screen reads them while drawing), so the bridge keeps the
// last answer and asks again at start, when the app comes back to the front, after the prompt and at every schedule.
// Until the first answer it says true, so no warning flashes up on a phone that is fine.
import type { TimerAlarms, TimerRinger } from '../cooking/timers';
import { MealTrainLogic, reminderEpochMillis, type MealReminderKind, type MealTrain, type MealTrainSlot } from '../mealtrain/mealTrain';
import { ZoneId } from '../kotlin/time';

/** The last state the phone reported. */
export interface NotificationState {
  readonly canNotify: boolean;
  readonly canScheduleExact: boolean;
  readonly needsPermission: boolean;
}

export const NotificationStates = {
  /** Before the first answer, and where the phone cannot say (no native half): nothing to warn about. */
  unknown: { canNotify: true, canScheduleExact: true, needsPermission: false } as NotificationState,
  fromMap(m: Record<string, unknown> | null | undefined): NotificationState {
    if (m == null) return NotificationStates.unknown;
    return { canNotify: m.canNotify !== false, canScheduleExact: m.canScheduleExact !== false, needsPermission: m.needsPermission === true };
  },
};

/** What the native module answers (every call may throw or be missing; the bridge swallows that). */
export interface NotificationsPort {
  state(): Promise<Record<string, unknown> | null>;
  requestPermission(): Promise<unknown>;
  scheduleTimer(id: string, label: string, endsAt: number): Promise<unknown> | void;
  cancelTimer(id: string): Promise<unknown> | void;
  clearTimerNotification(id: string): Promise<unknown> | void;
  notifyTimer(id: string, label: string): Promise<unknown> | void;
  ring(): Promise<unknown> | void;
  openNotificationSettings(): Promise<unknown> | void;
  openExactAlarmSettings(): Promise<unknown> | void;
  scheduleReminder(id: string, atMillis: number, title: string, text: string): Promise<unknown> | void;
  cancelReminder(id: string): Promise<unknown> | void;
}

/** One bridge for timers, reminders and the prompt (they share the native state). */
export class NotificationsBridge {
  private _state: NotificationState = NotificationStates.unknown;
  /** True once the phone has answered state() at least once (before that, _state is the optimistic `unknown`). */
  private answered = false;
  private receiver: ((id: string, label: string | null) => void) | null = null;
  private readonly exactAllowed = new Set<() => void>();

  constructor(private readonly port: NotificationsPort | null) {}

  get state(): NotificationState {
    return this._state;
  }

  /** Asks the phone again; keeps the last answer when it cannot say. When the phone said "no exact alarms" before and
   * now says yes (the person turned on Alarms & reminders), the onExactAllowed listeners run. */
  async refresh(): Promise<NotificationState> {
    if (this.port === null) return this._state;
    const wasInexact = this.answered && !this._state.canScheduleExact;
    try {
      this._state = NotificationStates.fromMap(await this.port.state());
      this.answered = true;
    } catch {
      // keep what we had
    }
    if (wasInexact && this._state.canScheduleExact) {
      for (const l of [...this.exactAllowed]) {
        try {
          l();
        } catch {
          // one listener's failure never stops the others
        }
      }
    }
    return this._state;
  }

  /** Runs [listener] each time exact alarms go from not allowed to allowed (seen at a refresh: app start, back to the
   * front, after a schedule). Returns the unsubscribe. */
  onExactAllowed(listener: () => void): () => void {
    this.exactAllowed.add(listener);
    return () => {
      this.exactAllowed.delete(listener);
    };
  }

  /** Shows the POST_NOTIFICATIONS prompt (Android 13+, only while not granted). True = allowed afterwards. */
  async requestPermission(): Promise<boolean> {
    try {
      await this.port?.requestPermission();
    } catch {
      // nothing to ask
    }
    return (await this.refresh()).canNotify;
  }

  /** Fire and forget (Kotlin's AlarmManager / NotificationManager calls return nothing either). */
  call<K extends Exclude<keyof NotificationsPort, 'state' | 'requestPermission'>>(method: K, ...args: Parameters<NotificationsPort[K]>): void {
    if (this.port === null) return;
    try {
      const r = (this.port[method] as (...a: unknown[]) => unknown)(...args);
      if (r instanceof Promise) r.catch(() => {});
    } catch {
      // the phone could not; nothing else to do
    }
  }

  setAlarmReceiver(receiver: ((id: string, label: string | null) => void) | null): void {
    this.receiver = receiver;
  }

  /** A timer alarm reached the app. True = handled here (the native side does not ring too). */
  onTimerAlarm(id: unknown, label: unknown): boolean {
    const r = this.receiver;
    if (typeof id !== 'string' || r === null) return false;
    r(id, typeof label === 'string' ? label : null);
    return true;
  }
}

/** Kotlin TimerManager's AlarmManager + notification half, on the phone. */
export class ChannelTimerAlarms implements TimerAlarms {
  constructor(readonly bridge: NotificationsBridge) {}

  setAlarmReceiver(receiver: ((id: string, label: string | null) => void) | null): void {
    this.bridge.setAlarmReceiver(receiver);
  }
  canNotify(): boolean {
    return this.bridge.state.canNotify;
  }
  canScheduleExact(): boolean {
    return this.bridge.state.canScheduleExact;
  }
  schedule(id: string, label: string, endsAtMillis: number): void {
    this.bridge.call('scheduleTimer', id, label, endsAtMillis);
    void this.bridge.refresh();
  }
  cancel(id: string): void {
    this.bridge.call('cancelTimer', id);
  }
  clearNotification(id: string): void {
    this.bridge.call('clearTimerNotification', id);
  }
  notify(id: string, label: string): void {
    this.bridge.call('notifyTimer', id, label);
  }
  async openNotificationSettings(): Promise<void> {
    this.bridge.call('openNotificationSettings');
  }
  async openExactAlarmSettings(): Promise<void> {
    this.bridge.call('openExactAlarmSettings');
  }
}

/** Kotlin TimerRinger (the alarm tone for 8 s + three buzzes), on the phone. */
export class ChannelTimerRinger implements TimerRinger {
  constructor(readonly bridge: NotificationsBridge) {}
  ring(): void {
    this.bridge.call('ring');
  }
}

// ------------------------------------------------------------------------------------------------ meal-train reminders

/** One reminder as it would be posted. */
export interface MealTrainReminderNote {
  /** Kotlin's unique work name: `mealtrain-<slotId>-<KIND>`. */
  readonly id: string;
  readonly atMillis: number;
  readonly title: string;
  readonly text: string;
}

const KINDS: readonly MealReminderKind[] = ['DAY_BEFORE', 'MORNING_OF'];

/** The day-before (6 pm) and morning-of (8 am) reminders for the volunteer's own claims. Never the address. */
export interface MealTrainReminders {
  /** Returns how many reminders were scheduled (past ones are skipped). */
  schedule(train: MealTrain, slot: MealTrainSlot, f?: { zone?: ZoneId; nowMillis?: number }): number;
  cancel(slotId: string): void;
}

export const MealTrainReminderNotes = {
  workName: (slotId: string, kind: MealReminderKind): string => `mealtrain-${slotId}-${kind}`,

  notesFor(train: MealTrain, slot: MealTrainSlot, zone: ZoneId, nowMillis: number): MealTrainReminderNote[] {
    const claim = slot.claim;
    if (claim === null) return [];
    const window = train.dropoffWindow;
    const text = claim.dishTitle + (window !== null && window.trim() !== '' ? ` · drop-off ${window}` : '');
    return MealTrainLogic.upcomingReminders(slot, zone, nowMillis).map((r) => ({
      id: MealTrainReminderNotes.workName(slot.id, r.kind),
      atMillis: reminderEpochMillis(r),
      title: r.kind === 'DAY_BEFORE' ? `Tomorrow: meal for ${train.recipientName}` : `Today: meal for ${train.recipientName}`,
      text,
    }));
  },
};

/** Keeps the reminders in memory (tests, and any phone without the native half). */
export class InProcessMealTrainReminders implements MealTrainReminders {
  readonly scheduled = new Map<string, MealTrainReminderNote>();

  schedule(train: MealTrain, slot: MealTrainSlot, f: { zone?: ZoneId; nowMillis?: number } = {}): number {
    const notes = MealTrainReminderNotes.notesFor(train, slot, f.zone ?? ZoneId.systemDefault(), f.nowMillis ?? Date.now());
    for (const n of notes) this.scheduled.set(n.id, n);
    return notes.length;
  }

  cancel(slotId: string): void {
    for (const k of KINDS) this.scheduled.delete(MealTrainReminderNotes.workName(slotId, k));
  }
}

/** Kotlin MealTrainReminders (WorkManager, REPLACE per work name), on the phone. */
export class ChannelMealTrainReminders implements MealTrainReminders {
  constructor(readonly bridge: NotificationsBridge) {}

  schedule(train: MealTrain, slot: MealTrainSlot, f: { zone?: ZoneId; nowMillis?: number } = {}): number {
    const notes = MealTrainReminderNotes.notesFor(train, slot, f.zone ?? ZoneId.systemDefault(), f.nowMillis ?? Date.now());
    for (const n of notes) this.bridge.call('scheduleReminder', n.id, n.atMillis, n.title, n.text);
    return notes.length;
  }

  cancel(slotId: string): void {
    for (const k of KINDS) this.bridge.call('cancelReminder', MealTrainReminderNotes.workName(slotId, k));
  }
}

/** The RequestPermission(POST_NOTIFICATIONS) launchers (cook mode's first timer, a meal-train claim). */
export interface NotificationPermission {
  /** True when notifications are allowed afterwards. */
  request(): Promise<boolean>;
}

export const NoNotificationPermission: NotificationPermission = { request: async () => true };

export class ChannelNotificationPermission implements NotificationPermission {
  constructor(readonly bridge: NotificationsBridge) {}
  request(): Promise<boolean> {
    return this.bridge.requestPermission();
  }
}
