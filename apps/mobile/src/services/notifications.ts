// The app's one set of cook timers, its meal-train reminders and the notification prompt (Flutter main.dart's
// NotificationsBridge + TimerManager.instance + the Channel* overrides). With the CoquinaNotify module (Android) the
// timers ring from the phone's alarms while the app is closed; without it they ring in the app only.
import {
  ChannelMealTrainReminders,
  ChannelNotificationPermission,
  ChannelTimerAlarms,
  ChannelTimerRinger,
  InProcessMealTrainReminders,
  NoNotificationPermission,
  NotificationsBridge,
  TimerManager,
  type MealTrainReminders,
  type NotificationPermission,
  type TimerRinger,
} from '@coquina/core';
import { AppState, Vibration } from 'react-native';
import { listenForTimerAlarms, notifyPort } from '../../modules/coquina-notify';

/** Without the native half: three buzzes (Flutter SystemTimerRinger). */
const buzz: TimerRinger = { ring: () => Vibration.vibrate([0, 600, 300, 600, 300, 600]) };

export const notifications = new NotificationsBridge(notifyPort);

export const timers: TimerManager =
  notifyPort === null ? new TimerManager({ ringer: buzz }) : new TimerManager({ alarms: new ChannelTimerAlarms(notifications), ringer: new ChannelTimerRinger(notifications) });

export const mealTrainReminders: MealTrainReminders = notifyPort === null ? new InProcessMealTrainReminders() : new ChannelMealTrainReminders(notifications);

export const notificationPermission: NotificationPermission = notifyPort === null ? NoNotificationPermission : new ChannelNotificationPermission(notifications);

let started = false;

/** App start: ask the phone now, again whenever the app comes back to the front, and take its timer alarms. */
export function startNotifications(): void {
  if (started) return;
  started = true;
  void notifications.refresh();
  AppState.addEventListener('change', (s) => {
    if (s === 'active') void notifications.refresh();
  });
  listenForTimerAlarms(notifications);
}
