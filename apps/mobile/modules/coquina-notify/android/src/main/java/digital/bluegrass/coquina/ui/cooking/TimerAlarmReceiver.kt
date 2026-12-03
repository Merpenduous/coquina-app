package digital.bluegrass.coquina.ui.cooking

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import digital.bluegrass.coquina.notify.CoquinaNotifyModule
import digital.bluegrass.coquina.notify.R

/**
 * The native half of the cook timers, ported from the Flutter app's TimerAlarmReceiver.kt (itself the frozen Kotlin
 * app's `ui/cooking/Timers.kt`). The timer rules stay in TypeScript (packages/core cooking/timers.ts); the app calls
 * these through CoquinaNotifyModule.
 *
 * Same channel id ("timers"), name, importance, texts, alarm action, `recipe-timer://<id>` data and request codes as
 * Kotlin and Flutter, so an alarm an older app set before the update is found, replaced or cancelled by the same id.
 */
object TimerAlarms {
  internal const val EXTRA_ID = "timer_id"
  internal const val EXTRA_LABEL = "timer_label"
  internal const val CHANNEL_ID = "timers"
  private const val CHANNEL_NAME = "Cooking timers"
  private const val CHANNEL_DESCRIPTION = "Rings when a cooking timer finishes"

  fun canNotify(context: Context): Boolean {
    val app = context.applicationContext
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return false
    return NotificationManagerCompat.from(app).areNotificationsEnabled()
  }

  fun needsNotificationPermission(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(context.applicationContext, Manifest.permission.POST_NOTIFICATIONS) !=
      PackageManager.PERMISSION_GRANTED

  fun canScheduleExact(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
    val am = context.getSystemService(AlarmManager::class.java) ?: return false
    return am.canScheduleExactAlarms()
  }

  fun cancelAlarmAndNotification(context: Context, id: String) {
    val app = context.applicationContext
    app.getSystemService(AlarmManager::class.java)?.cancel(alarmIntent(app, id, label = null))
    NotificationManagerCompat.from(app).cancel(id.hashCode())
    forget(app, id)
  }

  fun clearNotification(context: Context, id: String) {
    NotificationManagerCompat.from(context.applicationContext).cancel(id.hashCode())
  }

  fun schedule(context: Context, id: String, label: String, endsAt: Long) {
    val app = context.applicationContext
    val am = app.getSystemService(AlarmManager::class.java) ?: return
    val pending = alarmIntent(app, id, label)
    remember(app, id, label, endsAt)
    if (canScheduleExact(app)) {
      try {
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endsAt, pending)
        return
      } catch (_: SecurityException) {
        // Permission revoked between the check and the call: fall through to inexact.
      }
    }
    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endsAt, pending)
  }

  // ---- Running timers, kept on the phone so their alarms can be set again as exact (launch audit S1) -------------
  // Android 14+ denies SCHEDULE_EXACT_ALARM by default for new installs, so schedule() falls back to an inexact alarm
  // that can ring a couple of minutes late. When the person then allows "Alarms & reminders", Android sends
  // ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED (ExactAlarmPermissionReceiver below), even with the app closed,
  // and every timer still running is set again here, now exact. (With the app open, the JS side also sets them again
  // when it comes back to the front: core TimerManager.rearmRunning.) One entry per timer id: "<endsAt>\n<label>".
  private const val PREFS = "coquina_timer_alarms"

  private fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun remember(context: Context, id: String, label: String, endsAt: Long) {
    prefs(context).edit().putString(id, "$endsAt\n$label").apply()
  }

  /** The timer's alarm went off or was cancelled: nothing to set again. */
  internal fun forget(context: Context, id: String) {
    prefs(context).edit().remove(id).apply()
  }

  /** Sets every remembered timer that has not ended yet again (exact now, if allowed); drops the ended ones. */
  fun rearmRunning(context: Context): Int {
    val app = context.applicationContext
    val now = System.currentTimeMillis()
    var n = 0
    for ((id, value) in prefs(app).all) {
      val text = value as? String
      val cut = text?.indexOf('\n') ?: -1
      val endsAt = if (text != null && cut > 0) text.substring(0, cut).toLongOrNull() else null
      if (text == null || endsAt == null || endsAt <= now) {
        forget(app, id)
        continue
      }
      schedule(app, id, text.substring(cut + 1), endsAt)
      n++
    }
    return n
  }

  internal fun alarmIntent(context: Context, id: String, label: String?): PendingIntent {
    val intent = Intent(context, TimerAlarmReceiver::class.java).apply {
      action = "digital.bluegrass.coquina.TIMER_DONE"
      data = android.net.Uri.parse("recipe-timer://$id")
      putExtra(EXTRA_ID, id)
      if (label != null) putExtra(EXTRA_LABEL, label)
    }
    return PendingIntent.getBroadcast(context, id.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  /** The app's launcher activity, brought to the front (Kotlin/Flutter: MainActivity, SINGLE_TOP). */
  internal fun openApp(context: Context, requestCode: Int): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, requestCode, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  /** "<label> timer is done / Tap to go back to your recipe." */
  fun notify(context: Context, id: String, label: String) {
    val app = context.applicationContext
    val nm = app.getSystemService(NotificationManager::class.java) ?: return
    if (nm.getNotificationChannel(CHANNEL_ID) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH).apply { description = CHANNEL_DESCRIPTION },
      )
    }
    val builder = NotificationCompat.Builder(app, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_timer)
      .setContentTitle("$label timer is done")
      .setContentText("Tap to go back to your recipe.")
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setAutoCancel(true)
    openApp(app, 0)?.let { builder.setContentIntent(it) }
    try {
      NotificationManagerCompat.from(app).notify(id.hashCode(), builder.build())
    } catch (_: SecurityException) {
      // Notifications were turned off after the check.
    }
  }
}

/**
 * Fires when a timer's alarm goes off. Same class name and package as the Kotlin and Flutter apps' receiver (declared
 * in this module's AndroidManifest.xml), so an alarm an older app set before the update still lands here.
 *
 * While the app's JavaScript listens, it decides (TimerManager.onAlarm: a stale alarm for a timer that got "+5 min" is
 * ignored, then a notification or the in-app ring) and answers alarmHandled; with no answer within 3 s, or no app
 * running, this rings by itself as Kotlin did for an unknown id: notify, or ring without notifications.
 */
class TimerAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getStringExtra(TimerAlarms.EXTRA_ID) ?: return
    val label = intent.getStringExtra(TimerAlarms.EXTRA_LABEL)
    val app = context.applicationContext
    TimerAlarms.forget(app, id)
    if (CoquinaNotifyModule.forwardTimerAlarm(id, label) { ringNatively(app, id, label ?: "Kitchen") }) return
    ringNatively(app, id, label ?: "Kitchen")
  }

  private fun ringNatively(context: Context, id: String, label: String) {
    if (!TimerAlarms.canNotify(context)) TimerRinger.ring(context) else TimerAlarms.notify(context, id, label)
  }
}

/**
 * Android 12+ sends AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED to this app when the person turns
 * on "Alarms & reminders" for it (only on a grant: a revoke stops the app instead). Running timers' alarms were set
 * inexact until then; they are set again here, exact, even when the app is not running (launch audit S1). Declared in
 * this module's AndroidManifest.xml. The action is a protected broadcast only the system can send.
 */
class ExactAlarmPermissionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    if (intent.action != AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED) return
    if (!TimerAlarms.canScheduleExact(context)) return
    TimerAlarms.rearmRunning(context)
  }
}

/** The alarm tone for a few seconds plus a vibration, for when notifications are not allowed. Kotlin's TimerRinger. */
object TimerRinger {
  private const val RING_MS = 8_000L
  private val pattern = longArrayOf(0, 600, 300, 600, 300, 600)

  fun ring(context: Context) {
    val app = context.applicationContext
    runCatching {
      val uri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM)
        ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
      val tone = android.media.RingtoneManager.getRingtone(app, uri)
      tone?.play()
      if (tone != null) {
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ runCatching { tone.stop() } }, RING_MS)
      }
    }
    runCatching {
      val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        app.getSystemService(android.os.VibratorManager::class.java)?.defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        app.getSystemService(android.os.Vibrator::class.java)
      }
      vibrator?.vibrate(android.os.VibrationEffect.createWaveform(pattern, -1))
    }
  }
}
