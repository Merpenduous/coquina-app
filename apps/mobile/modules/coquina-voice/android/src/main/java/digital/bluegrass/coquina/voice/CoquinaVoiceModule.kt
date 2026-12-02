package digital.bluegrass.coquina.voice

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import org.vosk.android.SpeechService
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors
import java.util.zip.ZipInputStream

/**
 * Hands-free Cook mode's voice: the Flutter app's VoiceChannel.kt (Todd's changes 1.0.6 and 1.0.22) as an Expo module,
 * plus the two things Dart did itself that are cheaper here: the voice pack's download and unzip (streamed to disk, so
 * 40 MB never passes through JavaScript) and playing a natural voice's MP3 (Flutter used just_audio).
 * The app side is modules/coquina-voice/index.ts (a VoiceIO, a VoicePackPort and an AudioOut for packages/core).
 *
 *   available -> {listen, speak, offline}
 *   requestMic -> bool (RECORD_AUDIO, asked once by the system)
 *   listen(engine, model, grammar) -> [String] (one utterance, guesses best first; [] = nothing understood).
 *     Rejects with code mic, unavailable, nostart, busy, speech, offline (VoiceProblem in the core).
 *   stopListening, speak(text) (resolves when said), stopSpeaking
 *   packDownload(url, to) with onPackProgress {received, total}; packUnzip(zip, dir); deleteTree(path)
 *   play(path) (resolves at the end or on stopPlaying), stopPlaying
 *   record(path, maxMs) -> ms recorded (AAC in .m4a; resolves at maxMs or on stopRecording; asks for the mic itself,
 *     rejects "mic" when it is refused), stopRecording. The scanner's own-beep easter egg (Todd 2026-12-01).
 *
 * The recognizer: the phone's own, on the device where the phone really offers that (Android 12+), otherwise the
 * default one asked to prefer offline. isOnDeviceRecognitionAvailable only reads the system's config string, so it says
 * yes on a Pixel build even when the service it names is not installed: the on-device service is used only when it is
 * installed, one that fails before it is ready is dropped for the default recognizer, and a start that never gets ready
 * is reported as "nostart". Nothing is sent anywhere by the app.
 */
class CoquinaVoiceModule : Module() {
  private var recognizer: SpeechRecognizer? = null
  private var recognizerOnDevice = false
  private var onDeviceBroken = false
  private var listening: Promise? = null
  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private val speaking = HashMap<String, Promise>()
  private var pendingText: String? = null
  private val main = Handler(Looper.getMainLooper())
  private var nextUtterance = 0

  // The offline engine. The model loads once (a second or two) on a worker thread.
  private val worker = Executors.newSingleThreadExecutor()
  private val io = Executors.newSingleThreadExecutor()
  private var voskModel: Model? = null
  private var voskModelPath: String? = null
  private var voskService: SpeechService? = null
  private var voskRecognizer: Recognizer? = null
  private var voskRun = 0

  private var player: MediaPlayer? = null
  private var playing: Promise? = null

  private var recorder: MediaRecorder? = null
  private var recording: Promise? = null
  private var recordStarted = 0L // elapsedRealtime at start; 0 = not started
  private var recordMax = 0L
  private var recordFile: File? = null

  private val context: Context get() = appContext.reactContext ?: throw IllegalStateException("no context")

  override fun definition() = ModuleDefinition {
    Name("CoquinaVoice")
    Events("onPackProgress")

    OnDestroy {
      main.post {
        stopListeningNow()
        recognizer?.destroy()
        recognizer = null
        stopSpeakingNow()
        tts?.shutdown()
        tts = null
        ttsReady = false
        stopPlayingNow()
        stopRecordingNow()
      }
      val model = voskModel
      voskModel = null
      voskModelPath = null
      if (model != null) worker.execute { runCatching { model.close() } }
    }

    Function("available") {
      val c = appContext.reactContext
      mapOf("listen" to (c != null && canListen(c)), "speak" to true, "offline" to offlineSupported())
    }

    AsyncFunction("requestMic") { promise: Promise ->
      val c = appContext.reactContext
      val permissions = appContext.permissions
      if (c == null || permissions == null) { promise.resolve(false); return@AsyncFunction }
      if (hasMic(c)) { promise.resolve(true); return@AsyncFunction }
      permissions.askForPermissions(
        PermissionsResponseListener { promise.resolve(hasMic(c)) },
        Manifest.permission.RECORD_AUDIO,
      )
    }

    AsyncFunction("listen") { engine: String?, model: String?, grammar: String?, promise: Promise ->
      if (engine == "offline") listenOffline(model.orEmpty(), grammar, promise) else listen(promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopListening") { stopListeningNow() }.runOnQueue(Queues.MAIN)

    AsyncFunction("speak") { text: String, promise: Promise -> speak(text, promise) }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopSpeaking") { stopSpeakingNow() }.runOnQueue(Queues.MAIN)

    AsyncFunction("packDownload") { url: String, to: String, promise: Promise ->
      io.execute {
        try {
          download(url, File(to))
          promise.resolve(null)
        } catch (e: Exception) {
          promise.reject("network", e.message ?: "download failed", e)
        }
      }
    }

    AsyncFunction("packUnzip") { zip: String, dir: String, promise: Promise ->
      io.execute {
        try {
          unzip(File(zip), File(dir))
          promise.resolve(null)
        } catch (e: Exception) {
          promise.reject("unzip", e.message ?: "not a zip", e)
        }
      }
    }

    Function("deleteTree") { path: String -> runCatching { File(path).deleteRecursively() }; Unit }

    AsyncFunction("play") { path: String, promise: Promise -> play(path, promise) }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopPlaying") { stopPlayingNow() }.runOnQueue(Queues.MAIN)

    AsyncFunction("record") { path: String, maxMs: Int, promise: Promise ->
      val c = appContext.reactContext
      val permissions = appContext.permissions
      when {
        c == null -> promise.reject("unavailable", "no context", null)
        hasMic(c) -> record(c, path, maxMs, promise)
        permissions == null -> promise.reject("mic", "no microphone permission", null)
        else -> permissions.askForPermissions(
          PermissionsResponseListener {
            main.post { if (hasMic(c)) record(c, path, maxMs, promise) else promise.reject("mic", "no microphone permission", null) }
          },
          Manifest.permission.RECORD_AUDIO,
        )
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopRecording") { stopRecordingNow() }.runOnQueue(Queues.MAIN)
  }

  // ---------------------------------------------------------------------------------------------- listening

  private fun onDeviceUsable(c: Context): Boolean {
    if (Build.VERSION.SDK_INT < 31 || onDeviceBroken) return false
    if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(c)) return false
    val id = c.resources.getIdentifier("config_defaultOnDeviceSpeechRecognitionService", "string", "android")
    if (id == 0) return true
    val name = runCatching { c.getString(id) }.getOrNull() ?: return true
    val component = ComponentName.unflattenFromString(name) ?: return false
    return try {
      c.packageManager.getServiceInfo(component, 0)
      true
    } catch (e: PackageManager.NameNotFoundException) {
      false
    }
  }

  private fun canListen(c: Context): Boolean = onDeviceUsable(c) || SpeechRecognizer.isRecognitionAvailable(c)

  /** The Vosk library is in this build and has native code for this phone. */
  private fun offlineSupported(): Boolean = runCatching {
    Class.forName("org.vosk.Model")
    true
  }.getOrDefault(false)

  private fun hasMic(c: Context) = c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  private fun makeRecognizer(c: Context): SpeechRecognizer =
    if (onDeviceUsable(c)) {
      recognizerOnDevice = true
      SpeechRecognizer.createOnDeviceSpeechRecognizer(c)
    } else {
      recognizerOnDevice = false
      SpeechRecognizer.createSpeechRecognizer(c)
    }

  private fun dropRecognizer() {
    recognizer?.destroy()
    recognizer = null
  }

  private fun listen(promise: Promise) {
    val c = context
    if (!hasMic(c)) { promise.reject("mic", "no microphone permission", null); return }
    if (!canListen(c)) { promise.reject("unavailable", "no speech recognizer", null); return }
    stopOffline()
    listening?.resolve(emptyList<String>())
    listening = promise
    val r = recognizer ?: makeRecognizer(c).also { recognizer = it }
    var ready = false
    r.setRecognitionListener(object : RecognitionListener {
      override fun onResults(results: Bundle?) =
        finish(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.toList() ?: emptyList())
      override fun onError(error: Int) {
        when (error) {
          // Nothing (understood) was said: the loop listens again.
          SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> finish(emptyList())
          SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> { dropRecognizer(); fail("mic", error) }
          // Still busy with the last one (or cancelled under it): try again in a moment.
          SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> { dropRecognizer(); fail("busy", error) }
          else -> {
            val onDevice = recognizerOnDevice
            dropRecognizer()
            when {
              // The on-device service can't run here (missing, no language pack): use the default one.
              !ready && onDevice -> {
                onDeviceBroken = true
                fail(if (SpeechRecognizer.isRecognitionAvailable(c)) "busy" else "nostart", error)
              }
              !ready -> fail("nostart", error)
              else -> fail("speech", error)
            }
          }
        }
      }
      override fun onReadyForSpeech(params: Bundle?) { ready = true }
      override fun onBeginningOfSpeech() {}
      override fun onRmsChanged(rmsdB: Float) {}
      override fun onBufferReceived(buffer: ByteArray?) {}
      override fun onEndOfSpeech() {}
      override fun onPartialResults(partialResults: Bundle?) {}
      override fun onEvent(eventType: Int, params: Bundle?) {}
    })
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
    }
    r.startListening(intent)
  }

  private fun fail(code: String, error: Int) {
    val p = listening
    listening = null
    p?.reject(code, "error $error", null)
  }

  private fun finish(guesses: List<String>) {
    val p = listening
    listening = null
    p?.resolve(guesses)
  }

  /** One utterance with Vosk, limited to grammar (the command phrases plus "[unk]"). [] after 10 s of nothing. */
  private fun listenOffline(path: String, grammar: String?, promise: Promise) {
    val c = context
    if (!hasMic(c)) { promise.reject("mic", "no microphone permission", null); return }
    if (path.isEmpty()) { promise.reject("offline", "no voice pack", null); return }
    recognizer?.cancel()
    stopOffline()
    listening?.resolve(emptyList<String>())
    listening = promise
    val run = ++voskRun
    worker.execute {
      try {
        val model = voskModel?.takeIf { voskModelPath == path } ?: Model(path).also {
          voskModel?.close()
          voskModel = it
          voskModelPath = path
        }
        val rec = if (grammar.isNullOrEmpty()) Recognizer(model, 16000f) else Recognizer(model, 16000f, grammar)
        main.post {
          if (run != voskRun || listening !== promise) { rec.close(); return@post }
          startVosk(rec, run)
        }
      } catch (e: Exception) {
        main.post { if (run == voskRun) fail("offline", -1) }
      }
    }
  }

  private fun startVosk(rec: Recognizer, run: Int) {
    val service = try {
      SpeechService(rec, 16000f)
    } catch (e: Exception) {
      rec.close()
      fail("nostart", -1)
      return
    }
    voskRecognizer = rec
    voskService = service
    fun heard(hypothesis: String?) {
      if (run != voskRun) return
      val text = runCatching { JSONObject(hypothesis ?: "").optString("text") }.getOrDefault("").trim()
      if (text.isEmpty() || text == "[unk]") return
      stopOffline()
      finish(listOf(text.replace("[unk]", "").trim()))
    }
    val started = service.startListening(object : org.vosk.android.RecognitionListener {
      override fun onPartialResult(hypothesis: String?) {}
      override fun onResult(hypothesis: String?) = heard(hypothesis)
      override fun onFinalResult(hypothesis: String?) {
        heard(hypothesis)
        if (run == voskRun) { stopOffline(); finish(emptyList()) }
      }
      override fun onError(exception: Exception?) {
        if (run != voskRun) return
        stopOffline()
        fail("speech", -1)
      }
      override fun onTimeout() {
        if (run != voskRun) return
        stopOffline()
        finish(emptyList())
      }
    }, 10000)
    if (!started) {
      stopOffline()
      fail("busy", -1)
    }
  }

  private fun stopOffline() {
    voskRun++
    val service = voskService
    val rec = voskRecognizer
    voskService = null
    voskRecognizer = null
    if (service != null) {
      runCatching { service.cancel() }
      runCatching { service.shutdown() }
    }
    rec?.let { r -> worker.execute { runCatching { r.close() } } }
  }

  private fun stopListeningNow() {
    recognizer?.cancel()
    stopOffline()
    finish(emptyList())
  }

  // ---------------------------------------------------------------------------------------------- speaking

  private fun speak(text: String, promise: Promise) {
    if (text.isBlank()) { promise.resolve(null); return }
    val id = "u${nextUtterance++}"
    speaking[id] = promise
    val engine = tts
    if (engine != null && ttsReady) {
      engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id)
      return
    }
    pendingText = text
    if (engine == null) {
      tts = TextToSpeech(context.applicationContext) { status ->
        main.post {
          ttsReady = status == TextToSpeech.SUCCESS
          val t = tts
          if (!ttsReady || t == null) {
            speaking.values.forEach { it.reject("tts", "text-to-speech unavailable", null) }
            speaking.clear()
            return@post
          }
          t.language = Locale.getDefault()
          t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) = done(utteranceId)
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) = done(utteranceId)
            override fun onStop(utteranceId: String?, interrupted: Boolean) = done(utteranceId)
          })
          // Everything asked for while it started: only the last is said.
          val keys = speaking.keys.sortedBy { it.substring(1).toIntOrNull() ?: 0 }
          keys.dropLast(1).forEach { done(it) }
          val last = keys.lastOrNull()
          val said = pendingText
          pendingText = null
          if (last != null && said != null) t.speak(said, TextToSpeech.QUEUE_FLUSH, null, last)
        }
      }
    }
  }

  private fun done(id: String?) {
    if (id == null) return
    main.post { speaking.remove(id)?.resolve(null) }
  }

  private fun stopSpeakingNow() {
    tts?.stop()
    speaking.keys.toList().forEach { done(it) }
  }

  // ---------------------------------------------------------------------------------------------- the voice pack

  private fun download(url: String, to: File) {
    to.parentFile?.mkdirs()
    val conn = URL(url).openConnection() as HttpURLConnection
    conn.connectTimeout = 15000
    conn.readTimeout = 30000
    conn.instanceFollowRedirects = true
    try {
      if (conn.responseCode != 200) throw IllegalStateException("HTTP ${conn.responseCode}")
      val total = conn.contentLengthLong.takeIf { it > 0 }
      var got = 0L
      var lastSent = 0L
      conn.inputStream.use { input ->
        FileOutputStream(to).use { out ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            got += n
            // Every 256 KB, so JavaScript is not flooded with events.
            if (got - lastSent >= 256 * 1024 || (total != null && got == total)) {
              lastSent = got
              sendEvent("onPackProgress", mapOf("received" to got.toDouble(), "total" to total?.toDouble()))
            }
          }
        }
      }
      if (total != null && got != total) throw IllegalStateException("short download")
    } finally {
      conn.disconnect()
    }
  }

  /** Unpacks zip into dir; refuses entries that would land outside it. */
  private fun unzip(zip: File, dir: File) {
    dir.mkdirs()
    val root = dir.canonicalFile
    ZipInputStream(zip.inputStream().buffered()).use { z ->
      while (true) {
        val e = z.nextEntry ?: break
        val out = File(root, e.name).canonicalFile
        if (!out.path.startsWith(root.path + File.separator) && out != root) throw SecurityException("bad entry ${e.name}")
        if (e.isDirectory) {
          out.mkdirs()
        } else {
          out.parentFile?.mkdirs()
          FileOutputStream(out).use { z.copyTo(it) }
        }
        z.closeEntry()
      }
    }
  }

  // ---------------------------------------------------------------------------------------------- natural voice

  private fun play(path: String, promise: Promise) {
    stopPlayingNow()
    val p = MediaPlayer()
    player = p
    playing = promise
    try {
      p.setAudioAttributes(
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(),
      )
      p.setDataSource(path)
      p.setOnCompletionListener { endPlay(it, null) }
      p.setOnErrorListener { mp, what, _ -> endPlay(mp, "error $what"); true }
      p.prepare()
      p.start()
    } catch (e: Exception) {
      endPlay(p, e.message ?: "can't play")
    }
  }

  private fun endPlay(p: MediaPlayer, error: String?) {
    if (player !== p) return
    player = null
    runCatching { p.release() }
    val res = playing
    playing = null
    if (error == null) res?.resolve(null) else res?.reject("play", error, null)
  }

  private fun stopPlayingNow() {
    val p = player ?: return
    runCatching { p.stop() }
    endPlay(p, null)
  }

  // ---------------------------------------------------------------------------------------------- recording

  /** Records the mic to path (AAC in MPEG-4, 44.1 kHz mono) for at most maxMs; the promise gets the ms recorded. */
  private fun record(c: Context, path: String, maxMs: Int, promise: Promise) {
    stopRecordingNow()
    stopListeningNow() // one user of the mic at a time
    stopPlayingNow()
    val file = File(path)
    file.parentFile?.mkdirs()
    file.delete()
    val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(c) else @Suppress("DEPRECATION") MediaRecorder()
    recorder = r
    recording = promise
    recordFile = file
    recordStarted = 0L
    recordMax = maxMs.coerceIn(100, 60000).toLong()
    try {
      r.setAudioSource(MediaRecorder.AudioSource.MIC)
      r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      r.setAudioSamplingRate(44100)
      r.setAudioChannels(1)
      r.setAudioEncodingBitRate(96000)
      r.setMaxDuration(recordMax.toInt())
      r.setOutputFile(file.absolutePath)
      r.setOnInfoListener { mr, what, _ ->
        if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) main.post { endRecording(mr, null) }
      }
      r.setOnErrorListener { mr, what, _ -> main.post { endRecording(mr, "error $what") } }
      r.prepare()
      r.start()
      recordStarted = SystemClock.elapsedRealtime()
    } catch (e: Exception) {
      endRecording(r, e.message ?: "can't record")
    }
  }

  /** Stops and releases r (nothing is left holding the mic) and answers the waiting record call. */
  private fun endRecording(r: MediaRecorder, error: String?) {
    if (recorder !== r) return
    recorder = null
    var problem = error
    val ms = if (recordStarted == 0L) 0L else (SystemClock.elapsedRealtime() - recordStarted).coerceAtMost(recordMax)
    if (recordStarted != 0L) {
      // stop() throws when nothing usable was recorded (a stop straight after start); after the max duration the
      // recorder may already have stopped itself, which is fine.
      runCatching { r.stop() }.onFailure { if (problem == null && ms < recordMax) problem = "too short" }
    }
    recordStarted = 0L
    runCatching { r.reset() }
    runCatching { r.release() }
    val p = recording
    recording = null
    if (problem == null) {
      p?.resolve(ms.toInt())
    } else {
      runCatching { recordFile?.delete() }
      p?.reject("record", problem, null)
    }
  }

  private fun stopRecordingNow() {
    val r = recorder ?: return
    endRecording(r, null)
  }
}
