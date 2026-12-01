import ExpoModulesCore
import UIKit
import Vision

/// The iPhone half of CoquinaIntake (the Android half is android/.../CoquinaIntakeModule.kt; the app side index.ts).
/// Ports of the Flutter app's ios/Runner/CoquinaNative.swift intake `paths` and CoquinaOcr, plus what Flutter did in
/// Dart (FileIntake.copy, snap_photos.dart prepareJpeg):
///
/// - shareInbox: `<App Group container>/ShareInbox`, where the Share Extension (targets/share/ShareViewController.swift)
///   leaves one folder per share; the app drains it at start and on every resume (src/services/iosShareInbox.ts).
/// - copyFile: a file: URL copied into the app's cache as <uuid>.<ext> before the Import screen reads it (250 MB cap).
/// - prepareJpeg, readText: Snap a recipe on the phone (Vision's text recognizer, as Flutter's CoquinaOcr).
///
/// iOS has no share intents: takeSharedText / takeSharedFile answer null and the events never fire. Links and documents
/// the app is opened with arrive through React Native's Linking.
///
/// Written on Windows without an iOS build: the first EAS iOS build is its first compile.
public class CoquinaIntakeModule: Module {
  static let appGroup = "group.digital.bluegrass.coquina"
  static let shareInboxName = "ShareInbox"

  public func definition() -> ModuleDefinition {
    Name("CoquinaIntake")
    Events("onSharedText", "onSharedFile")

    Function("takeSharedText") { () -> String? in nil }
    Function("takeSharedFile") { () -> [String: String]? in nil }
    Function("cancelLegacyWork") { (_: [String], _: [String]) -> Bool in true }

    /// The share inbox as a file: URL (created when missing), or null when the App Group is not in this build.
    Function("shareInbox") { () -> String? in
      let fm = FileManager.default
      guard let group = fm.containerURL(forSecurityApplicationGroupIdentifier: CoquinaIntakeModule.appGroup) else { return nil }
      let inbox = group.appendingPathComponent(CoquinaIntakeModule.shareInboxName, isDirectory: true)
      try? fm.createDirectory(at: inbox, withIntermediateDirectories: true)
      return inbox.absoluteString
    }

    AsyncFunction("copyFile") { (uri: String, dir: String, maxBytes: Double) -> [String: String] in
      CoquinaIntakeModule.copy(uri: uri, dir: dir, maxBytes: Int64(maxBytes))
    }

    AsyncFunction("prepareJpeg") {
      (inPath: String, outPath: String, quarterTurns: Int, crop: [Double], maxSide: Int, quality: Int) -> Bool in
      CoquinaIntakeModule.prepare(inPath: inPath, outPath: outPath, quarterTurns: quarterTurns, crop: crop, maxSide: maxSide, quality: quality)
    }

    AsyncFunction("readText") { (path: String, promise: Promise) in
      guard let image = UIImage(contentsOfFile: CoquinaIntakeModule.plainPath(path)), let cg = image.cgImage else {
        promise.reject("ocr", "no readable image")
        return
      }
      let request = VNRecognizeTextRequest { req, error in
        if let error = error {
          promise.reject("ocr", "\(error)")
          return
        }
        let lines = (req.results as? [VNRecognizedTextObservation] ?? []).compactMap { $0.topCandidates(1).first?.string }
        promise.resolve(lines.joined(separator: "\n"))
      }
      request.recognitionLevel = .accurate
      request.usesLanguageCorrection = true
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          // The app hands over an upright JPEG it made itself (prepareJpeg), so the orientation is .up.
          try VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:]).perform([request])
        } catch {
          promise.reject("ocr", "\(error)")
        }
      }
    }

    /// Snap, from 2.0.0 (1011): the text line by line with where each line sits (as the Android half). Vision answers
    /// in lines, so each line is its own block. Boxes are 0..1 of the photo with a TOP-left origin (Vision's is bottom-left).
    AsyncFunction("readTextLines") { (path: String, promise: Promise) in
      guard let image = UIImage(contentsOfFile: CoquinaIntakeModule.plainPath(path)), let cg = image.cgImage else {
        promise.reject("ocr", "no readable image")
        return
      }
      let request = VNRecognizeTextRequest { req, error in
        if let error = error {
          promise.reject("ocr", "\(error)")
          return
        }
        var lines: [[String: Any]] = []
        for (i, o) in (req.results as? [VNRecognizedTextObservation] ?? []).enumerated() {
          guard let text = o.topCandidates(1).first?.string else { continue }
          let b = o.boundingBox
          lines.append([
            "text": text,
            "block": i,
            "left": Double(max(0, min(1, b.minX))),
            "top": Double(max(0, min(1, 1 - b.maxY))),
            "right": Double(max(0, min(1, b.maxX))),
            "bottom": Double(max(0, min(1, 1 - b.minY))),
          ])
        }
        promise.resolve(lines)
      }
      request.recognitionLevel = .accurate
      request.usesLanguageCorrection = true
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          try VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:]).perform([request])
        } catch {
          promise.reject("ocr", "\(error)")
        }
      }
    }
  }

  /// A path or a file: URL, as a plain path.
  static func plainPath(_ s: String) -> String {
    if s.hasPrefix("file:"), let u = URL(string: s) { return u.path }
    return s
  }

  /// FileIntake.copy: only file: URLs and paths, never the app's own Library; {path, name} or {error}.
  static func copy(uri: String, dir: String, maxBytes: Int64) -> [String: String] {
    let fm = FileManager.default
    let source = URL(fileURLWithPath: plainPath(uri))
    if let library = fm.urls(for: .libraryDirectory, in: .userDomainMask).first {
      let own = library.resolvingSymlinksInPath().path
      let path = source.resolvingSymlinksInPath().path
      if path == own || path.hasPrefix(own + "/") { return ["error": "failed"] }
    }
    let size = Int64((try? source.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? -1)
    if size < 0 { return ["error": "failed"] }
    if size > maxBytes { return ["error": "tooBig"] }
    let name = String(source.lastPathComponent.suffix(200))
    var ext = (name as NSString).pathExtension.lowercased()
    if ext.range(of: "^[a-z0-9]{1,16}$", options: .regularExpression) == nil { ext = "bin" }
    let folder = URL(fileURLWithPath: plainPath(dir), isDirectory: true)
    let out = folder.appendingPathComponent("\(UUID().uuidString.lowercased()).\(ext)")
    do {
      try fm.createDirectory(at: folder, withIntermediateDirectories: true)
      try fm.copyItem(at: source, to: out)
    } catch {
      return ["error": "failed"]
    }
    return ["path": out.path, "name": name]
  }

  /// Snap (snap_photos.dart prepareJpeg): upright (UIImage applies EXIF), turned quarterTurns more, cropped to left,
  /// top, right, bottom (0..1 of the turned photo), longest side at most maxSide, written as a JPEG.
  static func prepare(inPath: String, outPath: String, quarterTurns: Int, crop: [Double], maxSide: Int, quality: Int) -> Bool {
    guard let source = UIImage(contentsOfFile: plainPath(inPath)) else { return false }
    let turns = ((quarterTurns % 4) + 4) % 4
    // Drawn upright first (this applies the EXIF orientation), then turned clockwise.
    let upright = source.size
    let turned = turns % 2 == 0 ? upright : CGSize(width: upright.height, height: upright.width)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    var image = UIGraphicsImageRenderer(size: turned, format: format).image { ctx in
      let g = ctx.cgContext
      g.translateBy(x: turned.width / 2, y: turned.height / 2)
      g.rotate(by: CGFloat(Double(turns) * Double.pi / 2))
      source.draw(in: CGRect(x: -upright.width / 2, y: -upright.height / 2, width: upright.width, height: upright.height))
    }
    func c(_ i: Int) -> Double { min(1, max(0, i < crop.count ? crop[i] : (i < 2 ? 0 : 1))) }
    let w = image.size.width, h = image.size.height
    let rect = CGRect(x: (c(0) * w).rounded(), y: (c(1) * h).rounded(), width: ((c(2) - c(0)) * w).rounded(), height: ((c(3) - c(1)) * h).rounded())
    if rect.width > 8, rect.height > 8, rect.width < w || rect.height < h, let cg = image.cgImage?.cropping(to: rect.intersection(CGRect(x: 0, y: 0, width: w, height: h))) {
      image = UIImage(cgImage: cg)
    }
    let longest = max(image.size.width, image.size.height)
    if longest > CGFloat(maxSide) {
      let scale = CGFloat(maxSide) / longest
      let size = CGSize(width: max(1, (image.size.width * scale).rounded()), height: max(1, (image.size.height * scale).rounded()))
      let current = image
      image = UIGraphicsImageRenderer(size: size, format: format).image { _ in current.draw(in: CGRect(origin: .zero, size: size)) }
    }
    guard let data = image.jpegData(compressionQuality: CGFloat(min(100, max(1, quality))) / 100) else { return false }
    let out = URL(fileURLWithPath: plainPath(outPath))
    try? FileManager.default.createDirectory(at: out.deletingLastPathComponent(), withIntermediateDirectories: true)
    return (try? data.write(to: out, options: .atomic)) != nil
  }
}
