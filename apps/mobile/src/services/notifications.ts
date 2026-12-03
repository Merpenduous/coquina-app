// The app's one set of cook timers, its meal-train reminders and the notification prompt (Flutter main.dart's
// NotificationsBridge + TimerManager.instance + the Channel* overrides). With the CoquinaNotify module (Android, iOS) the
// timers ring from the phone's alarms while the app is closed; without it they ring in the app only.
import {
  ChannelMealTrainReminders,
  ChannelNotificationPermission,
  ChannelTimerAlarms,
  ChannelTimerRinger,
  InProcessMealTrainReminders,
  NoNotificationPermission,
  NotificationsBridge,
  RateLater,
  TimerManager,
  type MealTrainReminders,
  type NotificationPermission,
  type TimerRinger,
} from '@coquina/core';
import { AppState, Vibration } from 'react-native';
import { listenForTimerAlarms, notifyPort } from '../../modules/coquina-notify';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';

/** Without the native half: three buzzes (Flutter SystemTimerRinger). */
const buzz: TimerRinger = { ring: () => Vibration.vibrate([0, 600, 300, 600, 300, 600]) };

export const notifications = new NotificationsBridge(notifyPort);

export const timers: TimerManager =
  notifyPort === null ? new TimerManager({ ringer: buzz }) : new TimerManager({ alarms: new ChannelTimerAlarms(notifications), ringer: new ChannelTimerRinger(notifications) });

export const mealTrainReminders: MealTrainReminders = notifyPort === null ? new InProcessMealTrainReminders() : new ChannelMealTrainReminders(notifications);

/** This build can open Android's "Alarms & reminders" screen for Coquina (CoquinaNotify openExactAlarmSettings, in
 * every store build with the module, 1013 included). */
export const canOpenExactAlarmSettings: boolean = notifyPort !== null;

export const notificationPermission: NotificationPermission = notifyPort === null ? NoNotificationPermission : new ChannelNotificationPermission(notifications);

/** "How was it?" half an hour after a cook: the list in files/rate-later.json, the notification through the same
 * native reminder the meal trains use (Flutter ChannelRateLaterNotifier). */
export const rateLater = new RateLater(expoFiles, RateLater.pathIn(phonePaths().filesDir), {
  schedule: (id, atMillis, title, text) => notifications.call('scheduleReminder', id, atMillis, title, text),
  cancel: (id) => notifications.call('cancelReminder', id),
});

let started = false;

/** App start: ask the phone now, again whenever the app comes back to the front, and take its timer alarms. When a
 * refresh finds exact alarms newly allowed (Alarms & reminders turned on, launch audit S1), the running timers are set
 * again, so they ring on time instead of up to a couple of minutes late. */
export function startNotifications(): void {
  if (started) return;
  started = true;
  notifications.onExactAllowed(() => void timers.rearmRunning());
  void notifications.refresh();
  AppState.addEventListener('change', (s) => {
    if (s === 'active') void notifications.refresh();
  });
  listenForTimerAlarms(notifications);
}
