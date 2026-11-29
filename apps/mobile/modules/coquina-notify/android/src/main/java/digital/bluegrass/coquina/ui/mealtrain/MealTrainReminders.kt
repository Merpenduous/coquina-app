package digital.bluegrass.coquina.ui.mealtrain

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import digital.bluegrass.coquina.notify.R
import digital.bluegrass.coquina.ui.cooking.TimerAlarms
import java.util.concurrent.TimeUnit

/**
 * Day-before (6 pm) and morning-of (8 am) meal-train reminders, ported from the Flutter app's MealTrainReminders.kt
 * (the frozen Kotlin app's `ui/mealtrain/MealTrainReminders.kt`): WorkManager, one unique work per slot + kind
 * (`mealtrain-<slotId>-<KIND>`, REPLACE), tag "meal-train-reminder", channel "meal_train_reminders".
 *
 * The app works out WHICH reminders and their text (packages/core notify/notifications.ts MealTrainReminderNotes);
 * this only enqueues and posts them. The worker keeps Kotlin's class name, package and input keys, so reminders an
 * older app queued before the update still post.
 */
object MealTrainReminders {
  const val CHANNEL_ID = "meal_train_reminders"
  const val CHANNEL_NAME = "Meal train reminders"
  const val TAG = "meal-train-reminder"
  internal const val KEY_ID = "id"
  internal const val KEY_TITLE = "title"
  internal const val KEY_TEXT = "text"

  fun schedule(context: Context, workName: String, atMillis: Long, title: String, text: String, nowMillis: Long = System.currentTimeMillis()): Boolean {
    val wm = runCatching { WorkManager.getInstance(context.applicationContext) }.getOrNull() ?: return false
    val request = OneTimeWorkRequestBuilder<MealTrainReminderWorker>()
      .setInitialDelay((atMillis - nowMillis).coerceAtLeast(0), TimeUnit.MILLISECONDS)
      .setInputData(workDataOf(KEY_ID to workName, KEY_TITLE to title, KEY_TEXT to text))
      .addTag(TAG)
      .build()
    wm.enqueueUniqueWork(workName, ExistingWorkPolicy.REPLACE, request)
    return true
  }

  fun cancel(context: Context, workName: String) {
    val wm = runCatching { WorkManager.getInstance(context.applicationContext) }.getOrNull() ?: return
    wm.cancelUniqueWork(workName)
  }

  internal fun ensureChannel(context: Context) {
    val nm = context.getSystemService(NotificationManager::class.java) ?: return
    if (nm.getNotificationChannel(CHANNEL_ID) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_DEFAULT).apply {
          description = "The evening before and the morning of a meal you signed up to bring."
        },
      )
    }
  }
}

/** Posts one reminder. Same class name and package as Kotlin's: WorkManager stores the class name with each job. */
class MealTrainReminderWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val id = inputData.getString(MealTrainReminders.KEY_ID) ?: return Result.success()
    val title = inputData.getString(MealTrainReminders.KEY_TITLE) ?: return Result.success()
    val text = inputData.getString(MealTrainReminders.KEY_TEXT).orEmpty()
    val ctx = applicationContext
    MealTrainReminders.ensureChannel(ctx)
    val builder = NotificationCompat.Builder(ctx, MealTrainReminders.CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_meal)
      .setContentTitle(title)
      .setContentText(text)
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
    TimerAlarms.openApp(ctx, id.hashCode())?.let { builder.setContentIntent(it) }
    try {
      NotificationManagerCompat.from(ctx).notify(id.hashCode(), builder.build())
    } catch (_: SecurityException) {
      // Notifications are off; nothing else to do.
    }
    return Result.success()
  }
}
