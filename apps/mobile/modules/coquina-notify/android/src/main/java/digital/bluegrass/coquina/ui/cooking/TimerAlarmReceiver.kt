package digital.bluegrass.coquina.ui.cooking

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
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
  }

  fun clearNotification(context: Context, id: String) {
    NotificationManagerCompat.from(context.applicationContext).cancel(id.hashCode())
  }

  fun schedule(context: Context, id: String, label: String, endsAt: Long) {
    val app = context.applicationContext
    val am = app.getSystemService(AlarmManager::class.java) ?: return
    val pending = alarmIntent(app, id, label)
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
    if (CoquinaNotifyModule.forwardTimerAlarm(id, label) { ringNatively(app, id, label ?: "Kitchen") }) return
    ringNatively(app, id, label ?: "Kitchen")
  }

  private fun ringNatively(context: Context, id: String, label: String) {
    if (!TimerAlarms.canNotify(context)) TimerRinger.ring(context) else TimerAlarms.notify(context, id, label)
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
