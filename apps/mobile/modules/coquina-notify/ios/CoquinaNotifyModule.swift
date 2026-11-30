import AudioToolbox
import ExpoModulesCore
import UIKit
import UserNotifications

/// The iPhone half of CoquinaNotify (Android: android/.../CoquinaNotifyModule.kt; the app side index.ts): cook timers
/// and meal-train reminders as scheduled local notifications. A port of the Flutter app's ios/Runner/CoquinaNative.swift
/// notifications channel, method for method:
///
/// - scheduleTimer fires "<label> timer is done" at endsAt whether or not the app runs. While the app is in front,
///   willPresent hands a scheduled timer to JS first (onTimerAlarm); JS answers alarmHandled(id) when it took it (a
///   stale "+5 min" is ignored there, then it notifies or rings), and the banner is shown only if no answer comes within
///   3 s, exactly as Android's TimerAlarmReceiver waits.
/// - Reminders and timers share iOS's 64 pending notifications; reminders are capped at 56 and the latest goes first.
///
/// Deviation: Flutter replied over a method channel; an Expo event cannot reply, so the answer is alarmHandled within
/// the wait. This module becomes the notification centre's delegate (as Flutter's did), after React Native Firebase.
///
/// Written on Windows without an iOS build: the first EAS iOS build is its first compile.
public class CoquinaNotifyModule: Module {
  static let pendingLimit = 64
  static let reminderCap = 56
  static let timerPrefix = "timer."
  static let reminderPrefix = "reminder."
  static let handOffWait: TimeInterval = 3

  private lazy var presenter = Presenter(owner: self)
  fileprivate var waiting: [String: (UNNotificationPresentationOptions) -> Void] = [:]

  public func definition() -> ModuleDefinition {
    Name("CoquinaNotify")
    Events("onTimerAlarm")

    OnCreate {
      UNUserNotificationCenter.current().delegate = self.presenter
    }

    AsyncFunction("state") { (promise: Promise) in
      CoquinaNotifyModule.state { promise.resolve($0) }
    }

    AsyncFunction("requestPermission") { (promise: Promise) in
      let center = UNUserNotificationCenter.current()
      center.getNotificationSettings { settings in
        if settings.authorizationStatus != .notDetermined {
          CoquinaNotifyModule.state { promise.resolve($0["canNotify"] ?? false) }
          return
        }
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
          CoquinaNotifyModule.state { promise.resolve($0["canNotify"] ?? false) }
        }
      }
    }

    Function("scheduleTimer") { (id: String, label: String, endsAt: Double) in
      let seconds = max(1.0, endsAt / 1000.0 - Date().timeIntervalSince1970)
      let request = UNNotificationRequest(
        identifier: CoquinaNotifyModule.timerPrefix + id,
        content: CoquinaNotifyModule.timerContent(id: id, label: label, immediate: false),
        trigger: UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false))
      CoquinaNotifyModule.makeRoom(for: request, isReminder: false) { ok in
        if ok { UNUserNotificationCenter.current().add(request) { _ in } }
      }
    }

    Function("cancelTimer") { (id: String) in CoquinaNotifyModule.remove(CoquinaNotifyModule.timerPrefix + id, pending: true) }
    Function("clearTimerNotification") { (id: String) in CoquinaNotifyModule.remove(CoquinaNotifyModule.timerPrefix + id, pending: false) }

    Function("notifyTimer") { (id: String, label: String) in
      let request = UNNotificationRequest(
        identifier: CoquinaNotifyModule.timerPrefix + id,
        content: CoquinaNotifyModule.timerContent(id: id, label: label, immediate: true), trigger: nil)
      UNUserNotificationCenter.current().add(request) { _ in }
    }

    /// Kotlin TimerRinger (alarm tone + three buzzes), for when notifications are not allowed.
    Function("ring") {
      for i in 0..<3 {
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(1500 * i)) {
          AudioServicesPlayAlertSound(SystemSoundID(1005))
          AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
        }
      }
    }

    Function("alarmHandled") { (id: String) in
      DispatchQueue.main.async {
        if let done = self.waiting.removeValue(forKey: id) { done([]) }
      }
    }

    Function("openNotificationSettings") {
      DispatchQueue.main.async {
        var target = UIApplication.openSettingsURLString
        if #available(iOS 16.0, *) { target = UIApplication.openNotificationSettingsURLString }
        if let url = URL(string: target) { UIApplication.shared.open(url) }
      }
    }

    // Android 12+ only ("Alarms & reminders"); canScheduleExact is always true here, so the link never shows.
    Function("openExactAlarmSettings") {}

    AsyncFunction("scheduleReminder") { (id: String, atMillis: Double, title: String, text: String, promise: Promise) in
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = text
      content.sound = .default
      content.userInfo = ["kind": "reminder", "id": id]
      let seconds = max(1.0, atMillis / 1000.0 - Date().timeIntervalSince1970)
      let request = UNNotificationRequest(
        identifier: CoquinaNotifyModule.reminderPrefix + id, content: content,
        trigger: UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false))
      CoquinaNotifyModule.makeRoom(for: request, isReminder: true) { ok in
        guard ok else {
          promise.resolve(false)
          return
        }
        UNUserNotificationCenter.current().add(request) { error in promise.resolve(error == nil) }
      }
    }

    Function("cancelReminder") { (id: String) in CoquinaNotifyModule.remove(CoquinaNotifyModule.reminderPrefix + id, pending: true) }
  }

  /// A scheduled timer due while the app is in front: to JS first, shown if JS does not take it within the wait.
  fileprivate func handOff(id: String, label: Any?, show: UNNotificationPresentationOptions, _ done: @escaping (UNNotificationPresentationOptions) -> Void) {
    DispatchQueue.main.async {
      self.waiting[id]?(show)
      self.waiting[id] = done
      var payload: [String: Any] = ["id": id]
      if let label = label as? String { payload["label"] = label }
      self.sendEvent("onTimerAlarm", payload)
      DispatchQueue.main.asyncAfter(deadline: .now() + CoquinaNotifyModule.handOffWait) {
        if let pending = self.waiting.removeValue(forKey: id) { pending(show) }
      }
    }
  }

  /// {canNotify, canScheduleExact, needsPermission}, as the Android module answers.
  static func state(_ done: @escaping ([String: Bool]) -> Void) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      let status = settings.authorizationStatus
      var allowed = status == .authorized || status == .provisional
      if #available(iOS 14.0, *) { allowed = allowed || status == .ephemeral }
      done([
        "canNotify": allowed && settings.alertSetting != .disabled,
        "canScheduleExact": true,
        "needsPermission": status == .notDetermined,
      ])
    }
  }

  /// Kotlin TimerAlarms.notify's texts.
  static func timerContent(id: String, label: String, immediate: Bool) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = "\(label) timer is done"
    content.body = "Tap to go back to your recipe."
    content.sound = .default
    content.userInfo = ["kind": "timer", "id": id, "label": label, "immediate": immediate]
    return content
  }

  static func fireDate(_ request: UNNotificationRequest) -> Date {
    if let t = request.trigger as? UNTimeIntervalNotificationTrigger, let d = t.nextTriggerDate() { return d }
    if let t = request.trigger as? UNCalendarNotificationTrigger, let d = t.nextTriggerDate() { return d }
    return .distantFuture
  }

  /// Keeps the pending list inside iOS's 64. Replacing an id never needs room.
  static func makeRoom(for request: UNNotificationRequest, isReminder: Bool, _ done: @escaping (Bool) -> Void) {
    let center = UNUserNotificationCenter.current()
    center.getPendingNotificationRequests { pending in
      let others = pending.filter { $0.identifier != request.identifier }
      let reminders = others.filter { $0.identifier.hasPrefix(reminderPrefix) }
      let full = others.count >= pendingLimit || (isReminder && reminders.count >= reminderCap)
      if !full {
        done(true)
        return
      }
      guard let latest = reminders.max(by: { fireDate($0) < fireDate($1) }) else {
        done(!isReminder)  // only timers pending: a reminder waits, a timer still goes in
        return
      }
      if !isReminder || fireDate(latest) > fireDate(request) {
        center.removePendingNotificationRequests(withIdentifiers: [latest.identifier])
        done(true)
      } else {
        done(false)
      }
    }
  }

  static func remove(_ identifier: String, pending: Bool) {
    let center = UNUserNotificationCenter.current()
    if pending { center.removePendingNotificationRequests(withIdentifiers: [identifier]) }
    center.removeDeliveredNotifications(withIdentifiers: [identifier])
  }
}

/// UNUserNotificationCenterDelegate (the module itself cannot be an NSObject subclass).
final class Presenter: NSObject, UNUserNotificationCenterDelegate {
  weak var owner: CoquinaNotifyModule?

  init(owner: CoquinaNotifyModule) {
    self.owner = owner
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let show: UNNotificationPresentationOptions = [.banner, .list, .sound]
    let info = notification.request.content.userInfo
    guard info["kind"] as? String == "timer", info["immediate"] as? Bool != true,
      let id = info["id"] as? String, let owner = owner
    else {
      completionHandler(show)
      return
    }
    owner.handOff(id: id, label: info["label"], show: show, completionHandler)
  }

  /// Tapping a notification just opens the app.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    completionHandler()
  }
}
