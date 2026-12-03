// Cook timers ring about two minutes late on new Android 14+ installs (launch audit S1): the app declares
// SCHEDULE_EXACT_ALARM, which Android 14 denies by default for new installs, so the phone's alarm falls back to an
// inexact one. USE_EXACT_ALARM is not an option (Play allows it only for alarm, timer and calendar apps). So, on the
// first timer started while exact alarms are off, a one-time explainer asks the person to allow "Alarms & reminders";
// once they do, running timers are set again as exact (TimerManager.rearmRunning, NotificationsBridge.onExactAllowed).
//
// Everything here uses what the CoquinaNotify module already had in store build 1013 (state().canScheduleExact and
// openExactAlarmSettings, the ACTION_REQUEST_SCHEDULE_EXACT_ALARM screen), so it reaches 1013 over the air.

/** What starting a timer shows about exact alarms. */
export type ExactAlarmAsk =
  /** Exact alarms are allowed (or the phone cannot say, or it isn't Android): nothing. */
  | 'none'
  /** The one-time explainer: "For timers to ring on time, allow Alarms & reminders for Coquina". */
  | 'explain'
  /** The cooking screen's short note, as before: "Timers may ring a little late. Allow Alarms & reminders". */
  | 'note';

export const ExactAlarmExplainer = {
  TITLE: 'Let timers ring on time',
  BODY: 'For timers to ring on time, allow Alarms & reminders for Coquina.',
  DETAIL: 'Android keeps this off for newly installed apps. Without it, a timer can ring a minute or two late.',
  OPEN: 'Open settings',
  NOT_NOW: 'Not now',

  /**
   * At a timer start. [platform] is Platform.OS; [canScheduleExact] the phone's last answer (true until it answers);
   * [explained] whether this phone already answered the explainer; [canOpenSettings] whether this build has the native
   * link to the Alarms & reminders screen (false on a build without the CoquinaNotify module: then, as before, only
   * the note, which itself only shows where the phone reports exact alarms off).
   */
  decide(f: { platform: string; canScheduleExact: boolean; explained: boolean; canOpenSettings: boolean }): ExactAlarmAsk {
    if (f.platform !== 'android' || f.canScheduleExact) return 'none';
    return !f.explained && f.canOpenSettings ? 'explain' : 'note';
  },
};
