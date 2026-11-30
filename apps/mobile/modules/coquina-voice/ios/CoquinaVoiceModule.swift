import AVFoundation
import ExpoModulesCore
import Speech

/// Hands-free Cook mode's voice on the iPhone: the Flutter app's CoquinaVoice (ios/Runner/CoquinaNative.swift, Todd's
/// change 1.0.6) as an Expo module, plus playing a natural voice's MP3 (Flutter used just_audio). Apple's speech
/// recognizer, on the device where it can, and its own text-to-speech. There is no offline voice pack on iPhone.
/// The app side is modules/coquina-voice/index.ts.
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
  private lazy var delegate = SpeechDelegate(owner: self)
  private lazy var playerDelegate = PlayerDelegate(owner: self)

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
  }

  private func listen(_ promise: Promise) {
    finish([])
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
