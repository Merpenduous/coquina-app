package digital.bluegrass.coquina.notify

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import digital.bluegrass.coquina.ui.cooking.TimerAlarms
import digital.bluegrass.coquina.ui.cooking.TimerRinger
import digital.bluegrass.coquina.ui.mealtrain.MealTrainReminders
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Collections

/**
 * Cook-timer alarms, the timer notification, the in-app ring, the POST_NOTIFICATIONS prompt, the two settings links
 * and meal-train reminders: the Flutter app's NotificationsChannel.kt as an Expo module. The app side is
 * modules/coquina-notify/index.ts (a NotificationsPort for packages/core notify/notifications.ts).
 * Here -> app: onTimerAlarm {id, label} while the app listens; the app answers alarmHandled(id).
 */
class CoquinaNotifyModule : Module() {
  private var observing = false

  override fun definition() = ModuleDefinition {
    Name("CoquinaNotify")
    Events("onTimerAlarm")

    OnCreate { live = this@CoquinaNotifyModule }
    OnDestroy { if (live === this@CoquinaNotifyModule) live = null }
    OnStartObserving { observing = true }
    OnStopObserving { observing = false }

    Function("state") {
      val context = appContext.reactContext ?: return@Function null
      mapOf(
        "canNotify" to TimerAlarms.canNotify(context),
        "canScheduleExact" to TimerAlarms.canScheduleExact(context),
        "needsPermission" to TimerAlarms.needsNotificationPermission(context),
      )
    }

    AsyncFunction("requestPermission") { promise: Promise ->
      val context = appContext.reactContext
      val permissions = appContext.permissions
      if (context == null || permissions == null || !TimerAlarms.needsNotificationPermission(context)) {
        promise.resolve(context != null && TimerAlarms.canNotify(context))
        return@AsyncFunction
      }
      permissions.askForPermissions(
        PermissionsResponseListener { promise.resolve(TimerAlarms.canNotify(context)) },
        Manifest.permission.POST_NOTIFICATIONS,
      )
    }

    Function("scheduleTimer") { id: String, label: String, endsAt: Double ->
      appContext.reactContext?.let { TimerAlarms.schedule(it, id, label, endsAt.toLong()) }
    }
    Function("cancelTimer") { id: String -> appContext.reactContext?.let { TimerAlarms.cancelAlarmAndNotification(it, id) } }
    Function("clearTimerNotification") { id: String -> appContext.reactContext?.let { TimerAlarms.clearNotification(it, id) } }
    Function("notifyTimer") { id: String, label: String -> appContext.reactContext?.let { TimerAlarms.notify(it, id, label) } }
    Function("ring") { appContext.reactContext?.let { TimerRinger.ring(it) } }
    Function("alarmHandled") { id: String -> handled.add(id) }

    Function("openNotificationSettings") { appContext.currentActivity?.let { openNotificationSettings(it) } }
    Function("openExactAlarmSettings") { appContext.currentActivity?.let { openExactAlarmSettings(it) } }

    Function("scheduleReminder") { id: String, atMillis: Double, title: String, text: String ->
      val context = appContext.reactContext ?: return@Function false
      MealTrainReminders.schedule(context, id, atMillis.toLong(), title, text)
    }
    Function("cancelReminder") { id: String -> appContext.reactContext?.let { MealTrainReminders.cancel(it, id) } }
  }

  companion object {
    @Volatile private var live: CoquinaNotifyModule? = null
    private val handled: MutableSet<String> = Collections.synchronizedSet(HashSet())
    private const val ANSWER_MS = 3_000L

    /**
     * TimerAlarmReceiver: hands a ringing alarm to the app while it listens. False = nobody listens (ring natively
     * now). [fallback] runs when the app does not answer alarmHandled in time.
     */
    fun forwardTimerAlarm(id: String, label: String?, fallback: () -> Unit): Boolean {
      val module = live ?: return false
      if (!module.observing) return false
      handled.remove(id)
      module.sendEvent("onTimerAlarm", mapOf("id" to id, "label" to label))
      Handler(Looper.getMainLooper()).postDelayed({ if (!handled.remove(id)) fallback() }, ANSWER_MS)
      return true
    }

    private fun openNotificationSettings(activity: Activity) {
      val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
      try {
        activity.startActivity(intent)
      } catch (_: ActivityNotFoundException) {
        details(activity)
      }
    }

    private fun openExactAlarmSettings(activity: Activity) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
      try {
        activity.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${activity.packageName}")))
      } catch (_: ActivityNotFoundException) {
        details(activity)
      }
    }

    private fun details(activity: Activity) {
      try {
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
      } catch (_: ActivityNotFoundException) {
      }
    }
  }
}
