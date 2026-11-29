// The app side of the local CoquinaNotify module (android/.../CoquinaNotifyModule.kt, ios/CoquinaNotifyModule.swift): a
// NotificationsPort for packages/core notify/notifications.ts. Optional on purpose: on web or a build without it, the
// port is null and timers ring in the app only (InProcessTimerAlarms), as Flutter did with no native half.
import { requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { NotificationsBridge, NotificationsPort } from '@coquina/core';

interface NativeNotify {
  state(): Record<string, unknown> | null;
  requestPermission(): Promise<boolean>;
  scheduleTimer(id: string, label: string, endsAt: number): void;
  cancelTimer(id: string): void;
  clearTimerNotification(id: string): void;
  notifyTimer(id: string, label: string): void;
  ring(): void;
  alarmHandled(id: string): void;
  openNotificationSettings(): void;
  openExactAlarmSettings(): void;
  scheduleReminder(id: string, atMillis: number, title: string, text: string): boolean;
  cancelReminder(id: string): void;
  addListener(event: 'onTimerAlarm', listener: (e: { id: string; label: string | null }) => void): EventSubscription;
}

const native = requireOptionalNativeModule<NativeNotify>('CoquinaNotify');

/** The port, or null where there is no native half. */
export const notifyPort: NotificationsPort | null =
  native === null
    ? null
    : {
        state: async () => native.state(),
        requestPermission: () => native.requestPermission(),
        scheduleTimer: (id, label, endsAt) => native.scheduleTimer(id, label, endsAt),
        cancelTimer: (id) => native.cancelTimer(id),
        clearTimerNotification: (id) => native.clearTimerNotification(id),
        notifyTimer: (id, label) => native.notifyTimer(id, label),
        ring: () => native.ring(),
        openNotificationSettings: () => native.openNotificationSettings(),
        openExactAlarmSettings: () => native.openExactAlarmSettings(),
        scheduleReminder: (id, atMillis, title, text) => void native.scheduleReminder(id, atMillis, title, text),
        cancelReminder: (id) => native.cancelReminder(id),
      };

/** Timer alarms from the phone go to the bridge; a handled one is confirmed so the phone does not ring as well. */
export function listenForTimerAlarms(bridge: NotificationsBridge): () => void {
  if (native === null) return () => {};
  const sub = native.addListener('onTimerAlarm', (e) => {
    if (bridge.onTimerAlarm(e.id, e.label)) {
      try {
        native.alarmHandled(e.id);
      } catch {
        // the phone rings by itself after its wait
      }
    }
  });
  return () => sub.remove();
}
