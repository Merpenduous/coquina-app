package digital.bluegrass.coquina.intake

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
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

    /**
     * Snap a recipe (Flutter snap_photos.dart prepareJpeg): the photo upright (EXIF), turned quarterTurns more,
     * cropped to left, top, right, bottom (0..1 of the turned photo), its longest side at most maxSide, written as a
     * JPEG to outPath. False when it can't be read.
     */
    AsyncFunction("prepareJpeg") { inPath: String, outPath: String, quarterTurns: Int, crop: List<Double>, maxSide: Int, quality: Int ->
      runCatching { prepare(inPath, outPath, quarterTurns, crop, maxSide, quality) }.getOrDefault(false)
    }

    /** The text in a photo, read on the phone with ML Kit's bundled Latin recognizer (blocks joined by newlines). */
    AsyncFunction("readText") { path: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("ocr", "no context", null)
        return@AsyncFunction
      }
      try {
        val image = InputImage.fromFilePath(context, Uri.fromFile(File(path)))
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        recognizer.process(image)
          .addOnSuccessListener { text ->
            promise.resolve(text.textBlocks.joinToString("\n") { it.text })
            recognizer.close()
          }
          .addOnFailureListener { e ->
            promise.reject("ocr", e.javaClass.simpleName, null)
            recognizer.close()
          }
      } catch (e: Exception) {
        promise.reject("ocr", e.javaClass.simpleName, null)
      }
    }

    /**
     * Snap, from 2.0.0 (1011): the text in a photo line by line WITH where each line sits, so the app can keep the
     * cookbook page's own column (a facing page, a shop background) and pair labels with values side by side.
     * Each line: {text, block (ML Kit's block index), left, top, right, bottom (0..1 of the photo, top-left origin)}.
     */
    AsyncFunction("readTextLines") { path: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("ocr", "no context", null)
        return@AsyncFunction
      }
      try {
        val image = InputImage.fromFilePath(context, Uri.fromFile(File(path)))
        val w = image.width.toDouble().coerceAtLeast(1.0)
        val h = image.height.toDouble().coerceAtLeast(1.0)
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        recognizer.process(image)
          .addOnSuccessListener { text ->
            val lines = mutableListOf<Map<String, Any>>()
            text.textBlocks.forEachIndexed { b, block ->
              for (line in block.lines) {
                val box = line.boundingBox ?: continue
                lines.add(
                  mapOf(
                    "text" to line.text,
                    "block" to b,
                    "left" to (box.left / w).coerceIn(0.0, 1.0),
                    "top" to (box.top / h).coerceIn(0.0, 1.0),
                    "right" to (box.right / w).coerceIn(0.0, 1.0),
                    "bottom" to (box.bottom / h).coerceIn(0.0, 1.0),
                  ),
                )
              }
            }
            promise.resolve(lines)
            recognizer.close()
          }
          .addOnFailureListener { e ->
            promise.reject("ocr", e.javaClass.simpleName, null)
            recognizer.close()
          }
      } catch (e: Exception) {
        promise.reject("ocr", e.javaClass.simpleName, null)
      }
    }

    /** Cancels unique work by name and work by tag. False when there is no context yet. */
    Function("cancelLegacyWork") { names: List<String>, tags: List<String> ->
      val context = appContext.reactContext ?: return@Function false
      val wm = WorkManager.getInstance(context.applicationContext)
      names.forEach { wm.cancelUniqueWork(it) }
      tags.forEach { wm.cancelAllWorkByTag(it) }
      true
    }

    // Writes in the app's own data folder OUTSIDE files/ and cache/: databases/ (the takeover's flutter-backup copy)
    // and no_backup/ (the voice pack). expo-file-system grants WRITE only under filesDir and cacheDir; anywhere else it
    // asks java.io.File.canWrite() of the target itself, which is false for anything that does not exist yet, so
    // "create databases/flutter-backup.tmp" was refused and the first launch over the Flutter data stopped there.
    // Every path must resolve inside applicationInfo.dataDir; anything else throws.
    Function("privateMkdirs") { path: String ->
      val dir = privateFile(path)
      if (!dir.isDirectory && !dir.mkdirs()) throw java.io.IOException("Could not create $path")
    }

    Function("privateCopy") { from: String, to: String ->
      val src = privateFile(from)
      val dst = privateFile(to)
      dst.parentFile?.mkdirs()
      java.nio.file.Files.copy(src.toPath(), dst.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
    }

    /** A file or a whole folder, in one rename(2) (both ends are on the same data partition); over an existing file. */
    Function("privateRename") { from: String, to: String ->
      val src = privateFile(from)
      val dst = privateFile(to)
      dst.parentFile?.mkdirs()
      if (!src.renameTo(dst)) throw java.io.IOException("Could not rename $from")
    }

    Function("privateWrite") { path: String, bytes: ByteArray ->
      val f = privateFile(path)
      f.parentFile?.mkdirs()
      f.writeBytes(bytes)
    }
  }

  private fun privateFile(path: String): File {
    val context = appContext.reactContext ?: throw IllegalStateException("No context")
    val root = File(context.applicationInfo.dataDir).canonicalPath
    val f = File(path)
    val canonical = f.canonicalPath
    if (!canonical.startsWith("$root/")) throw SecurityException("Not in the app's data folder: $path")
    return f
  }

  private fun prepare(inPath: String, outPath: String, quarterTurns: Int, crop: List<Double>, maxSide: Int, quality: Int): Boolean {
    // Decoded at most about twice the size asked for, so a 50 MP photo never sits in memory whole.
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(inPath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide * 2) sample *= 2
    val decoded = BitmapFactory.decodeFile(inPath, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return false
    val exif = runCatching { ExifInterface(inPath).rotationDegrees }.getOrDefault(0)
    val m = Matrix()
    val degrees = (exif + 90 * (((quarterTurns % 4) + 4) % 4)) % 360
    if (degrees != 0) m.postRotate(degrees.toFloat())
    var im: Bitmap = if (degrees != 0) Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true) else decoded
    fun c(i: Int): Double = (crop.getOrNull(i) ?: if (i < 2) 0.0 else 1.0).coerceIn(0.0, 1.0)
    val x = Math.round(c(0) * im.width).toInt()
    val y = Math.round(c(1) * im.height).toInt()
    val w = Math.round((c(2) - c(0)) * im.width).toInt()
    val h = Math.round((c(3) - c(1)) * im.height).toInt()
    if (w > 8 && h > 8 && (w < im.width || h < im.height)) {
      im = Bitmap.createBitmap(im, x.coerceIn(0, im.width - 1), y.coerceIn(0, im.height - 1), w.coerceAtMost(im.width - x), h.coerceAtMost(im.height - y))
    }
    val longest = maxOf(im.width, im.height)
    if (longest > maxSide) {
      val scale = maxSide.toDouble() / longest
      im = Bitmap.createScaledBitmap(im, maxOf(1, Math.round(im.width * scale).toInt()), maxOf(1, Math.round(im.height * scale).toInt()), true)
    }
    val out = File(outPath)
    out.parentFile?.mkdirs()
    out.outputStream().use { im.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(1, 100), it) }
    return true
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
