package digital.bluegrass.coquina.intake

import android.content.Intent
import androidx.work.WorkManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * What arrives from outside the app (Flutter features/common/intake.dart, IntakeChannel):
 * - Share -> Coquina with text (a link from Chrome): the text, taken once, from the launch intent or a later one.
 * - The takeover's clean-up of the old app's WorkManager jobs, whose worker classes this APK does not have
 *   (Flutter LegacyWorkCanceller; Kotlin MealTrainReminders tags its jobs "meal-train-reminder").
 */
class CoquinaIntakeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CoquinaIntake")
    Events("onSharedText")

    /** The text shared when the app was launched, or null. Taken once: a second call returns null. */
    Function("takeSharedText") {
      take(appContext.currentActivity?.intent)
    }

    OnNewIntent { intent ->
      val text = take(intent)
      if (text != null) sendEvent("onSharedText", mapOf("text" to text))
    }

    /** Cancels unique work by name and work by tag. False when there is no context yet. */
    Function("cancelLegacyWork") { names: List<String>, tags: List<String> ->
      val context = appContext.reactContext ?: return@Function false
      val wm = WorkManager.getInstance(context.applicationContext)
      names.forEach { wm.cancelUniqueWork(it) }
      tags.forEach { wm.cancelAllWorkByTag(it) }
      true
    }
  }

  private fun take(intent: Intent?): String? {
    if (intent == null || intent.action != Intent.ACTION_SEND) return null
    if (intent.type?.startsWith("text/") != true) return null
    val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: return null
    // Consumed: a rotation or a return to the app must not import it again.
    intent.removeExtra(Intent.EXTRA_TEXT)
    intent.action = Intent.ACTION_MAIN
    return text
  }
}
