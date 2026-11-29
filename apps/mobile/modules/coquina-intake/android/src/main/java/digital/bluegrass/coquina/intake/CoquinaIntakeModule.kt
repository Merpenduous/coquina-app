package digital.bluegrass.coquina.intake

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.work.WorkManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID

/**
 * What arrives from outside the app (Flutter features/common/intake.dart, IntakeChannel.kt):
 * - Share -> Coquina with text (a link from Chrome): the text, taken once, from the launch intent or a later one.
 * - Share -> Coquina with a file, or Open with Coquina (a file manager, a download): the file's uri, taken once, and
 *   copyFile, which copies it into the app's cache before the Import screen reads it (a shared uri's read grant belongs
 *   to this activity instance, so it is copied at once). Never a document of the app's own provider, and only content:
 *   and file: uris.
 * - The takeover's clean-up of the old app's WorkManager jobs, whose worker classes this APK does not have
 *   (Flutter LegacyWorkCanceller; Kotlin MealTrainReminders tags its jobs "meal-train-reminder").
 */
class CoquinaIntakeModule : Module() {
  private val safeExtension = Regex("[a-z0-9]{1,16}")

  override fun definition() = ModuleDefinition {
    Name("CoquinaIntake")
    Events("onSharedText", "onSharedFile")

    /** The text shared when the app was launched, or null. Taken once: a second call returns null. */
    Function("takeSharedText") {
      takeText(appContext.currentActivity?.intent)
    }

    /** The file shared or opened when the app was launched ({uri, name}), or null. Taken once. */
    Function("takeSharedFile") {
      val context = appContext.reactContext ?: return@Function null
      takeFile(context, appContext.currentActivity?.intent)
    }

    OnNewIntent { intent ->
      val text = takeText(intent)
      if (text != null) {
        sendEvent("onSharedText", mapOf("text" to text))
      } else {
        val context = appContext.reactContext
        val file = if (context == null) null else takeFile(context, intent)
        if (file != null) sendEvent("onSharedFile", file)
      }
    }

    /** Copies uri into dir as <uuid>.<ext>: {path, name}, or {error: "tooBig" | "failed"}. Runs off the main thread. */
    AsyncFunction("copyFile") { uri: String, dir: String, maxBytes: Double ->
      val context = appContext.reactContext ?: return@AsyncFunction mapOf("error" to "failed")
      runCatching { copy(context, Uri.parse(uri), File(dir), maxBytes.toLong()) }.getOrElse { mapOf("error" to "failed") }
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

  private fun takeText(intent: Intent?): String? {
    if (intent == null || intent.action != Intent.ACTION_SEND) return null
    if (intent.type?.startsWith("text/plain") != true) return null
    val text = runCatching { intent.getStringExtra(Intent.EXTRA_TEXT) ?: intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() }.getOrNull()
      ?: return null
    // Consumed: a rotation or a return to the app must not import it again.
    intent.removeExtra(Intent.EXTRA_TEXT)
    intent.action = Intent.ACTION_MAIN
    return text
  }

  @Suppress("DEPRECATION")
  private fun streamOf(intent: Intent): Uri? = runCatching {
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    else intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
  }.getOrNull()

  private fun takeFile(context: Context, intent: Intent?): Map<String, String>? {
    intent ?: return null
    val uri = when (intent.action) {
      Intent.ACTION_SEND -> streamOf(intent)
      Intent.ACTION_VIEW -> intent.data
      else -> null
    } ?: return null
    if (uri.scheme != ContentResolver.SCHEME_CONTENT && uri.scheme != ContentResolver.SCHEME_FILE) return null
    if (ownDocument(context, uri)) return null
    intent.action = Intent.ACTION_MAIN
    intent.removeExtra(Intent.EXTRA_STREAM)
    return mapOf("uri" to uri.toString(), "name" to nameOf(context, uri))
  }

  private fun ownDocument(context: Context, uri: Uri): Boolean {
    if (uri.scheme == ContentResolver.SCHEME_CONTENT) {
      return uri.authority?.substringAfterLast('@')?.startsWith(context.packageName) == true
    }
    // A file: uri inside the app's own storage is not an import.
    val path = runCatching { File(uri.path ?: return false).canonicalPath }.getOrNull() ?: return true
    val own = listOfNotNull(runCatching { context.dataDir }.getOrNull(), context.filesDir.parentFile)
      .mapNotNull { runCatching { it.canonicalPath }.getOrNull() }
    return own.any { path == it || path.startsWith("$it/") }
  }

  private fun nameOf(context: Context, uri: Uri): String {
    val shown = if (uri.scheme == ContentResolver.SCHEME_CONTENT) {
      runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
          ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
      }.getOrNull()
    } else null
    return (shown ?: uri.lastPathSegment).orEmpty().substringAfterLast('/').take(200)
  }

  /** Kotlin FileIntake.copy (ImportCopy's 250 MB cap). Blocking. */
  private fun copy(context: Context, uri: Uri, dir: File, maxBytes: Long): Map<String, Any?> {
    if (uri.scheme != ContentResolver.SCHEME_CONTENT && uri.scheme != ContentResolver.SCHEME_FILE) return mapOf("error" to "failed")
    if (ownDocument(context, uri)) return mapOf("error" to "failed")
    val name = nameOf(context, uri)
    val ext = name.substringAfterLast('.', "").lowercase().takeIf(safeExtension::matches) ?: "bin"
    dir.mkdirs()
    val out = File(dir, "${UUID.randomUUID()}.$ext")
    val input = context.contentResolver.openInputStream(uri) ?: return mapOf("error" to "failed")
    var tooBig = false
    try {
      input.use { ins ->
        out.outputStream().use { os ->
          val buf = ByteArray(64 * 1024)
          var total = 0L
          while (true) {
            val n = ins.read(buf)
            if (n < 0) break
            total += n
            if (total > maxBytes) {
              tooBig = true
              break
            }
            os.write(buf, 0, n)
          }
        }
      }
    } catch (e: Exception) {
      out.delete()
      return mapOf("error" to "failed")
    }
    if (tooBig) {
      out.delete()
      return mapOf("error" to "tooBig")
    }
    return mapOf("path" to out.absolutePath, "name" to name)
  }
}
