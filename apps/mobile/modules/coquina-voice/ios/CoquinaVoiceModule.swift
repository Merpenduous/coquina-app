import AVFoundation
import ExpoModulesCore
import Speech

/// Hands-free Cook mode's voice on the iPhone: the Flutter app's CoquinaVoice (ios/Runner/CoquinaNative.swift, Todd's
/// change 1.0.6) as an Expo module, plus playing a natural voice's MP3 (Flutter used just_audio). Apple's speech
/// recognizer, on the device where it can, and its own text-to-speech. There is no offline voice pack on iPhone.
/// The app side is modules/coquina-voice/index.ts.
///
/// Also record(path, maxMs) / stopRecording for the scanner's own-beep easter egg (Todd 2026-12-01: "as an easter egg,
/// long press 'Beep on scan' lets you record your voice for a beep"): AAC in .m4a, asks for the mic itself.
/// The audio session is let go (others' music un-ducks) once a short sound like the scan beep has finished and nothing
/// else is playing, speaking, listening or recording; before, it stayed active and kept other apps' music ducked.
public class CoquinaVoiceModule: Module {
  private let synth = AVSpeechSynthesizer()
  private let engine = AVAudioEngine()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var listening: Promise?
  private var speaking: Promise?
  private var silence: Timer?
  private var guesses: [String] = []
  private var player: AVAudioPlayer?
  private var playing: Promise?
  private var recorder: AVAudioRecorder?
  private var recording: Promise?
  private var recordStart: Date?
  private var recordMax: TimeInterval = 0
  private var sessionRelease: DispatchWorkItem?
  private lazy var delegate = SpeechDelegate(owner: self)
  private lazy var playerDelegate = PlayerDelegate(owner: self)
  private lazy var recorderDelegate = RecorderDelegate(owner: self)

  public func definition() -> ModuleDefinition {
    Name("CoquinaVoice")
    Events("onPackProgress")

    OnCreate { self.synth.delegate = self.delegate }

    Function("available") { () -> [String: Bool] in
      let r = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer()
      return ["listen": r?.isAvailable ?? false, "speak": true, "offline": false]
    }

    AsyncFunction("requestMic") { (promise: Promise) in
      SFSpeechRecognizer.requestAuthorization { status in
        guard status == .authorized else {
          DispatchQueue.main.async { promise.resolve(false) }
          return
        }
        AVAudioSession.sharedInstance().requestRecordPermission { ok in
          DispatchQueue.main.async { promise.resolve(ok) }
        }
      }
    }

    AsyncFunction("listen") { (_: String?, _: String?, _: String?, promise: Promise) in
      self.listen(promise)
    }.runOnQueue(.main)

    AsyncFunction("stopListening") { self.finish(nil) }.runOnQueue(.main)

    AsyncFunction("speak") { (text: String, promise: Promise) in self.speak(text, promise) }.runOnQueue(.main)

    AsyncFunction("stopSpeaking") {
      self.synth.stopSpeaking(at: .immediate)
      self.speakDone()
    }.runOnQueue(.main)

    AsyncFunction("packDownload") { (_: String, _: String, promise: Promise) in
      promise.reject("unavailable", "no voice pack on iPhone")
    }
    AsyncFunction("packUnzip") { (_: String, _: String, promise: Promise) in
      promise.reject("unavailable", "no voice pack on iPhone")
    }
    Function("deleteTree") { (path: String) in try? FileManager.default.removeItem(atPath: path) }

    AsyncFunction("play") { (path: String, promise: Promise) in self.play(path, promise) }.runOnQueue(.main)
    AsyncFunction("stopPlaying") { self.stopPlaying() }.runOnQueue(.main)

    AsyncFunction("record") { (path: String, maxMs: Int, promise: Promise) in self.record(path, maxMs, promise) }.runOnQueue(.main)
    AsyncFunction("stopRecording") { self.stopRecording() }.runOnQueue(.main)
  }

  private func listen(_ promise: Promise) {
    finish([])
    sessionRelease?.cancel()
    guard SFSpeechRecognizer.authorizationStatus() == .authorized,
          AVAudioSession.sharedInstance().recordPermission == .granted else {
      return promise.reject("mic", "no microphone permission")
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
      return promise.reject("unavailable", "no speech recognizer")
    }
    listening = promise
    guesses = []
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker])
      try session.setActive(true, options: .notifyOthersOnDeactivation)
      let req = SFSpeechAudioBufferRecognitionRequest()
      req.shouldReportPartialResults = true
      if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
      request = req
      let input = engine.inputNode
      let format = input.outputFormat(forBus: 0)
      input.removeTap(onBus: 0)
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in req.append(buffer) }
      engine.prepare()
      try engine.start()
      task = recognizer.recognitionTask(with: req) { [weak self] res, error in
        DispatchQueue.main.async {
          guard let self = self else { return }
          if let res = res {
            self.guesses = res.transcriptions.map { $0.formattedString }
            if res.isFinal { return self.finish(self.guesses) }
            // A short pause after speech ends the utterance (the recognizer itself waits much longer).
            self.silence?.invalidate()
            self.silence = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in
              self?.finish(self?.guesses ?? [])
            }
          } else if error != nil {
            self.finish(self.guesses)
          }
        }
      }
      // Nothing said for 8 s: give back nothing and let the loop listen again.
      silence = Timer.scheduledTimer(withTimeInterval: 8, repeats: false) { [weak self] _ in self?.finish([]) }
    } catch {
      let p = listening
      listening = nil
      finish(nil)
      p?.reject("speech", "\(error)")
    }
  }

  /// Stops listening and answers the waiting call with answer (nil = []).
  fileprivate func finish(_ answer: [String]?) {
    silence?.invalidate()
    silence = nil
    if engine.isRunning {
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
    }
    request?.endAudio()
    task?.cancel()
    request = nil
    task = nil
    let p = listening
    listening = nil
    p?.resolve(answer ?? [])
  }

  private func speak(_ text: String, _ promise: Promise) {
    speakDone()
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return promise.resolve(nil) }
    sessionRelease?.cancel()
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
    try? AVAudioSession.sharedInstance().setActive(true)
    speaking = promise
    let u = AVSpeechUtterance(string: text)
    u.voice = AVSpeechSynthesisVoice(language: Locale.current.identifier)
    synth.speak(u)
  }

  fileprivate func speakDone() {
    let p = speaking
    speaking = nil
    p?.resolve(nil)
  }

  private func play(_ path: String, _ promise: Promise) {
    stopPlaying()
    sessionRelease?.cancel()
    do {
      try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
      try? AVAudioSession.sharedInstance().setActive(true)
      let p = try AVAudioPlayer(contentsOf: URL(fileURLWithPath: path))
      p.delegate = playerDelegate
      player = p
      playing = promise
      if !p.play() { endPlay(error: "can't play") }
    } catch {
      promise.reject("play", "\(error)")
    }
  }

  fileprivate func endPlay(error: String?) {
    // A short sound (the scan beep, a recorded beep) lets the session go once it is done, so other apps' music is no
    // longer ducked. Longer ones (cook mode's natural voice) keep the session as before.
    if let p = player, p.duration <= 3 { releaseSessionSoon() }
    player = nil
    let p = playing
    playing = nil
    if let error = error { p?.reject("play", error) } else { p?.resolve(nil) }
  }

  private func stopPlaying() {
    guard let p = player else { return }
    p.stop()
    endPlay(error: nil)
  }

  // ---------------------------------------------------------------------------------------------- recording

  private func record(_ path: String, _ maxMs: Int, _ promise: Promise) {
    let session = AVAudioSession.sharedInstance()
    switch session.recordPermission {
    case .granted:
      startRecording(path, maxMs, promise)
    case .denied:
      promise.reject("mic", "no microphone permission")
    default:
      session.requestRecordPermission { ok in
        DispatchQueue.main.async {
          if ok { self.startRecording(path, maxMs, promise) } else { promise.reject("mic", "no microphone permission") }
        }
      }
    }
  }

  private func startRecording(_ path: String, _ maxMs: Int, _ promise: Promise) {
    stopRecording()
    finish(nil) // one user of the mic at a time
    stopPlaying()
    sessionRelease?.cancel()
    let url = URL(fileURLWithPath: path)
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? FileManager.default.removeItem(at: url)
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
      try session.setActive(true)
      let settings: [String: Any] = [
        AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
        AVSampleRateKey: 44_100.0,
        AVNumberOfChannelsKey: 1,
        AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
      ]
      let r = try AVAudioRecorder(url: url, settings: settings)
      r.delegate = recorderDelegate
      recorder = r
      recording = promise
      recordMax = TimeInterval(min(max(maxMs, 100), 60_000)) / 1000
      recordStart = Date()
      if !r.record(forDuration: recordMax) { endRecording(r, error: "can't record") }
    } catch {
      restoreAfterRecording()
      promise.reject("record", "\(error)")
    }
  }

  /// Answers the waiting record call for r (once) and gives the session back to playback.
  fileprivate func endRecording(_ r: AVAudioRecorder, error: String?) {
    guard recorder === r else { return }
    let ms = Int(min(Date().timeIntervalSince(recordStart ?? Date()), recordMax) * 1000)
    recorder = nil
    recordStart = nil
    if r.isRecording { r.stop() }
    restoreAfterRecording()
    let p = recording
    recording = nil
    if let error = error {
      r.deleteRecording()
      p?.reject("record", error)
    } else {
      p?.resolve(ms)
    }
  }

  private func stopRecording() {
    guard let r = recorder else { return }
    endRecording(r, error: nil)
  }

  /// Back to what play() and speak() use (playback; they set it again themselves), and the session let go.
  private func restoreAfterRecording() {
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
    releaseSessionSoon()
  }

  /// Lets the audio session go (others' music un-ducks) shortly, if by then nothing is playing, speaking, listening or
  /// recording. The short wait keeps back-to-back sounds from ducking and un-ducking in between.
  private func releaseSessionSoon() {
    sessionRelease?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self = self else { return }
      self.sessionRelease = nil
      guard self.player == nil, self.recorder == nil, self.listening == nil, !self.engine.isRunning, !self.synth.isSpeaking else { return }
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    sessionRelease = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: work)
  }
}

private final class RecorderDelegate: NSObject, AVAudioRecorderDelegate {
  weak var owner: CoquinaVoiceModule?
  init(owner: CoquinaVoiceModule) { self.owner = owner }
  func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
    DispatchQueue.main.async { self.owner?.endRecording(recorder, error: flag ? nil : "can't record") }
  }
  func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
    DispatchQueue.main.async { self.owner?.endRecording(recorder, error: "can't record") }
  }
}

private final class SpeechDelegate: NSObject, AVSpeechSynthesizerDelegate {
  weak var owner: CoquinaVoiceModule?
  init(owner: CoquinaVoiceModule) { self.owner = owner }
  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { self.owner?.speakDone() }
  }
  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { self.owner?.speakDone() }
  }
}

private final class PlayerDelegate: NSObject, AVAudioPlayerDelegate {
  weak var owner: CoquinaVoiceModule?
  init(owner: CoquinaVoiceModule) { self.owner = owner }
  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    DispatchQueue.main.async { self.owner?.endPlay(error: flag ? nil : "can't play") }
  }
}
