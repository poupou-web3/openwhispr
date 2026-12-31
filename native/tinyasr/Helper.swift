import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation

// Snapshot of the focused editable target captured when recording starts.
// Never uses the clipboard, synthetic keystrokes, app activation, or blind retries.
private struct Destination {
  let pid: pid_t
  let ownPid: pid_t?
  let window: AXUIElement?
  let windowTitle: String?
  let field: AXUIElement?
  let range: CFRange?
  let length: Int?
  let isSecure: Bool
  let axWritable: Bool
  let isWeb: Bool
  let axTrusted: Bool

  private static func read(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
  }

  private static func readSelectedRange(for element: AXUIElement) -> CFRange? {
    guard let value = read(element, kAXSelectedTextRangeAttribute),
      CFGetTypeID(value) == AXValueGetTypeID()
    else { return nil }
    var parsed = CFRange()
    return AXValueGetValue(value as! AXValue, .cfRange, &parsed) ? parsed : nil
  }

  private static func readWindow(for element: AXUIElement) -> AXUIElement? {
    guard let win = read(element, kAXWindowAttribute),
      CFGetTypeID(win) == AXUIElementGetTypeID()
    else { return nil }
    return (win as! AXUIElement)
  }

  private static func readFocusedWindow(pid: pid_t) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    guard let win = read(app, kAXFocusedWindowAttribute),
      CFGetTypeID(win) == AXUIElementGetTypeID()
    else { return nil }
    return (win as! AXUIElement)
  }

  private static func readTitle(for window: AXUIElement?) -> String? {
    guard let window else { return nil }
    return read(window, kAXTitleAttribute) as? String
  }

  private static func isWebElement(_ element: AXUIElement) -> Bool {
    if read(element, "AXDOMIdentifier") != nil || read(element, "AXDOMClassList") != nil {
      return true
    }
    var current: AXUIElement? = element
    for _ in 0..<8 {
      guard let el = current else { break }
      if (read(el, kAXRoleAttribute) as? String) == "AXWebArea" {
        return true
      }
      if let parent = read(el, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() {
        current = (parent as! AXUIElement)
      } else {
        break
      }
    }
    return false
  }

  private static func isEditableElement(_ element: AXUIElement, axWritable: Bool) -> Bool {
    if axWritable { return true }
    guard let role = read(element, kAXRoleAttribute) as? String else { return false }
    return role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox" || role == "AXSearchField"
  }

  static func current(excludingPid: pid_t? = nil, fallbackPid: pid_t? = nil) -> Destination? {
    if IsSecureEventInputEnabled() { return nil }
    let axTrusted = AXIsProcessTrusted()
    if axTrusted,
      let target = read(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute),
      CFGetTypeID(target) == AXUIElementGetTypeID()
    {
      let field = target as! AXUIElement
      var pid: pid_t = 0
      if AXUIElementGetPid(field, &pid) == .success, pid > 0 {
        let subrole = read(field, kAXSubroleAttribute) as? String
        let isSecure = subrole == kAXSecureTextFieldSubrole
        let length = read(field, kAXNumberOfCharactersAttribute) as? Int
        let range = readSelectedRange(for: field)
        var settable = DarwinBoolean(false)
        let axWritable = !isSecure &&
          AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute as CFString, &settable) == .success &&
          settable.boolValue
        let isWeb = isWebElement(field)
        let skipOwnOverlay = pid == excludingPid &&
          !isEditableElement(field, axWritable: axWritable) &&
          (fallbackPid.map { $0 > 0 && $0 != excludingPid } ?? false)
        if !skipOwnOverlay {
          let window = readWindow(for: field)
          return Destination(
            pid: pid,
            ownPid: excludingPid,
            window: window,
            windowTitle: readTitle(for: window),
            field: field,
            range: range,
            length: length,
            isSecure: isSecure,
            axWritable: axWritable,
            isWeb: isWeb,
            axTrusted: true
          )
        }
      }
    }
    if axTrusted && Self.isFocusedFieldSecure() { return nil }
    let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let pid: pid_t
    if let frontPid, frontPid > 0, frontPid != excludingPid {
      pid = frontPid
    } else if let fb = fallbackPid, fb > 0, fb != excludingPid {
      pid = fb
    } else if let frontPid, frontPid > 0 {
      pid = frontPid
    } else {
      return nil
    }
    let window = axTrusted ? readFocusedWindow(pid: pid) : nil
    return Destination(
      pid: pid,
      ownPid: excludingPid,
      window: window,
      windowTitle: readTitle(for: window),
      field: nil,
      range: nil,
      length: nil,
      isSecure: false,
      axWritable: false,
      isWeb: false,
      axTrusted: axTrusted
    )
  }

  static func isFocusedFieldSecure() -> Bool {
    if IsSecureEventInputEnabled() { return true }
    guard AXIsProcessTrusted(),
      let target = read(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute),
      CFGetTypeID(target) == AXUIElementGetTypeID()
    else { return false }
    let field = target as! AXUIElement
    return (read(field, kAXSubroleAttribute) as? String) == kAXSecureTextFieldSubrole
  }

  func validateNow(allowOverlayFocus: Bool = false) -> (ok: Bool, reason: String?) {
    if isSecure || IsSecureEventInputEnabled() || Self.isFocusedFieldSecure() {
      return (false, "secure_field")
    }
    let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    if frontPid != pid {
      if allowOverlayFocus, let ownPid, frontPid == ownPid {
        return (false, "overlay_focused")
      }
      return (false, "target_changed")
    }
    if AXIsProcessTrusted() {
      let nowWindow = Self.readFocusedWindow(pid: pid)
      let nowTitle = Self.readTitle(for: nowWindow)
      if let expectedWin = window, let nowWin = nowWindow {
        if !CFEqual(expectedWin, nowWin) {
          return (false, "target_changed")
        }
      } else if let expectedTitle = windowTitle, let nowTitle, expectedTitle != nowTitle {
        return (false, "target_changed")
      }
      if let field, !isWeb,
        let target = Self.read(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute),
        CFGetTypeID(target) == AXUIElementGetTypeID()
      {
        let nowField = target as! AXUIElement
        if !CFEqual(field, nowField) {
          return (false, "target_changed")
        }
        if let expectedLength = length,
          let nowLen = Self.read(nowField, kAXNumberOfCharactersAttribute) as? Int,
          nowLen != expectedLength
        {
          return (false, "target_changed")
        }
        if let expectedRange = range,
          let nowRange = Self.readSelectedRange(for: nowField),
          (nowRange.location != expectedRange.location || nowRange.length != expectedRange.length)
        {
          return (false, "target_changed")
        }
      }
    }
    return (true, nil)
  }

  func deliver(_ text: String) -> (inserted: Bool, method: String?, fallbackAllowed: Bool, reason: String?) {
    guard !text.isEmpty else { return (false, nil, false, "empty") }
    let check = validateNow(allowOverlayFocus: true)
    if !check.ok {
      if check.reason == "overlay_focused" {
        return (false, nil, true, "overlay_focused")
      }
      return (false, nil, false, check.reason)
    }
    if let field, !isWeb, axWritable, range != nil, length != nil {
      let beforeLen = Self.read(field, kAXNumberOfCharactersAttribute) as? Int
      let beforeRange = Self.readSelectedRange(for: field)
      if AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString) == .success {
        let afterLen = Self.read(field, kAXNumberOfCharactersAttribute) as? Int
        let expectedDelta = text.utf16.count - (beforeRange?.length ?? 0)
        if let beforeLen, let afterLen, expectedDelta != 0, afterLen == beforeLen {
          return (false, nil, true, "ax_noop")
        }
        return (true, "ax", false, nil)
      }
    }
    return (false, nil, true, axTrusted ? "ax_unsupported" : "ax_untrusted")
  }
}

private func loadPCM16(from url: URL) throws -> Data {
  let raw = try Data(contentsOf: url)
  if raw.count >= 44 && raw.prefix(4) == Data("RIFF".utf8) && raw[8..<12] == Data("WAVE".utf8) {
    // Parse WAV chunks to locate "data".
    var offset = 12
    while offset + 8 <= raw.count {
      let chunkID = String(decoding: raw[offset..<(offset + 4)], as: UTF8.self)
      let size = raw.withUnsafeBytes {
        Int($0.loadUnaligned(fromByteOffset: offset + 4, as: UInt32.self))
      }
      offset += 8
      if chunkID == "data" {
        let end = min(offset + size, raw.count)
        return raw.subdata(in: offset..<end)
      }
      offset += size + (size & 1)
    }
    throw TinySpeechError.invalidPCM
  }
  guard raw.count.isMultiple(of: 2) else { throw TinySpeechError.invalidPCM }
  return raw
}

@main
struct Helper {
  private static let writeLock = NSLock()

  static func reply(_ value: [String: Any]) throws {
    var data = try JSONSerialization.data(withJSONObject: value)
    data.append(10)
    writeLock.lock()
    defer { writeLock.unlock() }
    try FileHandle.standardOutput.write(contentsOf: data)
  }

  fileprivate static func resultPayload(
    _ result: TinyASRResult,
    destination: Destination?,
    shouldDeliver: Bool,
    canRetry: Bool,
    candidates: [String]
  ) -> [String: Any] {
    var payload: [String: Any] = [
      "text": result.text,
      "detectedLanguage": result.language,
      "uncertain": result.uncertain,
      "decodeMs": result.decodeMs,
      "warm": result.warm,
      "canRetry": canRetry,
      "candidates": candidates,
    ]
    if let confidence = result.confidence { payload["confidence"] = confidence }
    if let firstPartialMs = result.firstPartialMs { payload["firstPartialMs"] = firstPartialMs }
    if shouldDeliver {
      if result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        payload["inserted"] = false
        payload["fallbackAllowed"] = false
        payload["reason"] = "empty"
      } else if let destination {
        let outcome = destination.deliver(result.text)
        payload["inserted"] = outcome.inserted
        payload["fallbackAllowed"] = outcome.fallbackAllowed
        payload["targetPid"] = destination.pid
        if let method = outcome.method { payload["method"] = method }
        if let reason = outcome.reason { payload["reason"] = reason }
      } else {
        payload["inserted"] = false
        payload["fallbackAllowed"] = false
        payload["reason"] = Destination.isFocusedFieldSecure()
          ? "secure_field"
          : (!AXIsProcessTrusted() ? "accessibility_denied" : "no_target")
      }
    } else {
      payload["inserted"] = false
      payload["fallbackAllowed"] = false
    }
    return payload
  }

  static func main() async {
    do { try await run() }
    catch {
      try? reply(["error": (error as? TinySpeechError)?.rawValue ?? "unavailable"])
      exit(1)
    }
  }

  static func run() async throws {
    let args = CommandLine.arguments
    guard args.count >= 3 else { throw TinySpeechError.unavailable }
    let command = args[1]
    let store = TinyASRModels(root: URL(fileURLWithPath: args[2], isDirectory: true))

    if command == "serve" {
      try await serve(store: store)
      return
    }

    guard args.count >= 4 else { throw TinySpeechError.unavailable }
    let language = args[3]
    let cache = TinyASRModelCache()

    switch command {
    case "install":
      try await store.install(language, from: args.count == 5 ? URL(fileURLWithPath: args[4]) : nil)
      try reply(store.detailedStatus().asDictionary())
    case "remove":
      try store.remove(language)
      try reply(store.detailedStatus().asDictionary())
    case "status":
      try reply(store.detailedStatus().asDictionary())
    case "transcribe", "dictate":
      let live = command == "dictate"
      let destination = live ? Destination.current() : nil
      let controller = try TinyASRSessionController(
        store: store,
        language: language,
        cache: cache,
        vocabulary: [],
        retainForRetry: false
      )
      let input = FileHandle.standardInput
      var pending = Data()
      while let chunk = try input.read(upToCount: 3200), !chunk.isEmpty {
        pending.append(chunk)
        let count = pending.count & ~1
        try controller.push(pending.prefix(count))
        pending.removeFirst(count)
      }
      // A broken pipe ends on a sample boundary. Only an explicit stop may insert.
      guard live ? pending == Data([0xff]) : pending.isEmpty else { throw TinySpeechError.invalidPCM }
      let result = try controller.finish()
      try reply(resultPayload(
        result,
        destination: destination,
        shouldDeliver: live,
        canRetry: false,
        candidates: controller.canRetryLanguages
      ))
    case "bench":
      guard args.count >= 5 else { throw TinySpeechError.unavailable }
      let pcm = try loadPCM16(from: URL(fileURLWithPath: args[4]))
      let vocab = args.count >= 6
        ? args[5].split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        : []
      let retryLang = args.count >= 7 ? args[6] : nil

      // Cold run
      let coldStart = DispatchTime.now().uptimeNanoseconds
      let coldCtrl = try TinyASRSessionController(
        store: store, language: language, cache: cache, vocabulary: vocab, retainForRetry: retryLang != nil
      )
      let coldLoadMs = Int((DispatchTime.now().uptimeNanoseconds - coldStart) / 1_000_000)
      var offset = 0
      while offset < pcm.count {
        let end = min(offset + 3200, pcm.count)
        try coldCtrl.push(pcm.subdata(in: offset..<end))
        offset = end
      }
      let coldRes = try coldCtrl.finish()

      // Optional retry on retained in-memory buffer
      var retryInfo: [String: Any]?
      if let retryLang {
        let retryRes = try coldCtrl.retry(language: retryLang, vocabulary: vocab)
        retryInfo = [
          "language": retryRes.language,
          "text": retryRes.text,
          "decodeMs": retryRes.decodeMs,
        ]
      }
      coldCtrl.discardBuffer()

      // Warm run
      let warmStart = DispatchTime.now().uptimeNanoseconds
      let warmCtrl = try TinyASRSessionController(
        store: store, language: language, cache: cache, vocabulary: vocab, retainForRetry: false
      )
      let warmStartMs = Int((DispatchTime.now().uptimeNanoseconds - warmStart) / 1_000_000)
      offset = 0
      while offset < pcm.count {
        let end = min(offset + 3200, pcm.count)
        try warmCtrl.push(pcm.subdata(in: offset..<end))
        offset = end
      }
      let warmRes = try warmCtrl.finish()
      warmCtrl.discardBuffer()

      var out: [String: Any] = [
        "requestedLanguage": language,
        "detectedLanguage": coldRes.language,
        "text": coldRes.text,
        "uncertain": coldRes.uncertain,
        "coldLoadMs": coldLoadMs,
        "coldDecodeMs": coldRes.decodeMs,
        "warmStartMs": warmStartMs,
        "warmDecodeMs": warmRes.decodeMs,
        "warm": warmRes.warm,
        "audioDurationMs": pcm.count / 32,
      ]
      if let confidence = coldRes.confidence { out["confidence"] = confidence }
      if let firstPartial = coldRes.firstPartialMs { out["firstPartialMs"] = firstPartial }
      if let retryInfo { out["retry"] = retryInfo }
      try reply(out)
    default:
      throw TinySpeechError.unavailable
    }
  }

  private static func serve(store: TinyASRModels) async throws {
    let cache = TinyASRModelCache()
    var activeSessionId: String?
    var activeController: TinyASRSessionController?
    var activeDestination: Destination?
    var retainedSessionId: String?
    var retainedController: TinyASRSessionController?
    var retainedDestination: Destination?

    func clearActive() {
      activeController?.cancel()
      activeController = nil
      activeSessionId = nil
      activeDestination = nil
    }

    func clearRetained() {
      retainedController?.discardBuffer()
      retainedController = nil
      retainedSessionId = nil
      retainedDestination = nil
    }

    // Read stdin line-by-line until EOF; EOF cleanly exits without inserting.
    while let line = readLine(strippingNewline: true) {
      guard !line.isEmpty else { continue }
      guard let data = line.data(using: .utf8),
        let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let cmd = request["cmd"] as? String
      else {
        try reply(["ok": false, "error": "invalid_request"])
        continue
      }
      let reqId = request["reqId"] as? String ?? ""
      var response: [String: Any] = ["reqId": reqId]

      do {
        switch cmd {
        case "status":
          response["ok"] = true
          for (k, v) in store.detailedStatus().asDictionary() { response[k] = v }

        case "install":
          guard let lang = request["language"] as? String else { throw TinySpeechError.unsupportedLanguage }
          let offline = (request["offlineDir"] as? String).map { URL(fileURLWithPath: $0, isDirectory: true) }
          try await store.install(lang, from: offline)
          response["ok"] = true
          for (k, v) in store.detailedStatus().asDictionary() { response[k] = v }

        case "remove":
          guard let lang = request["language"] as? String else { throw TinySpeechError.unsupportedLanguage }
          clearActive()
          clearRetained()
          cache.releaseAll()
          try store.remove(lang)
          response["ok"] = true
          for (k, v) in store.detailedStatus().asDictionary() { response[k] = v }

        case "prewarm":
          let lang = request["language"] as? String ?? "fr"
          let t0 = DispatchTime.now().uptimeNanoseconds
          let warm = try cache.prewarm(store: store, language: lang)
          let loadMs = Int((DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000)
          response["ok"] = true
          response["warm"] = warm
          response["loadMs"] = loadMs

        case "unload":
          cache.releaseAll()
          response["ok"] = true

        case "start":
          guard let sessionId = request["sessionId"] as? String, !sessionId.isEmpty,
            let lang = request["language"] as? String
          else { throw TinySpeechError.unavailable }
          clearActive()
          clearRetained()
          let vocab = request["vocabulary"] as? [String] ?? []
          let retainForRetry = request["retainForRetry"] as? Bool ?? true
          let ownPid = (request["ownPid"] as? NSNumber)?.int32Value
          let fallbackPid = (request["fallbackTargetPid"] as? NSNumber)?.int32Value
          let destination = Destination.current(excludingPid: ownPid, fallbackPid: fallbackPid)
          let t0 = DispatchTime.now().uptimeNanoseconds
          let controller = try TinyASRSessionController(
            store: store,
            language: lang,
            cache: cache,
            vocabulary: vocab,
            retainForRetry: retainForRetry
          )
          let loadMs = Int((DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000)
          activeSessionId = sessionId
          activeController = controller
          activeDestination = destination
          response["ok"] = true
          response["warm"] = controller.warm
          response["loadMs"] = loadMs
          response["hasTarget"] = destination != nil

        case "chunk":
          guard let sessionId = request["sessionId"] as? String,
            sessionId == activeSessionId,
            let controller = activeController,
            let b64 = request["pcmBase64"] as? String,
            let pcm = Data(base64Encoded: b64),
            pcm.count <= 32_000,
            pcm.count.isMultiple(of: 2)
          else {
            throw TinySpeechError.invalidPCM
          }
          try controller.push(pcm)
          // Fire-and-forget when reqId is empty to avoid stdout backpressure on every audio chunk.
          if reqId.isEmpty { continue }
          response["ok"] = true

        case "finish":
          guard let sessionId = request["sessionId"] as? String,
            sessionId == activeSessionId,
            let controller = activeController
          else { throw TinySpeechError.unavailable }
          let commit = request["commit"] as? Bool ?? false
          let destination = activeDestination
          activeSessionId = nil
          activeController = nil
          activeDestination = nil
          guard commit else {
            controller.cancel()
            response["ok"] = true
            response["cancelled"] = true
            break
          }
          let result = try controller.finish()
          let canRetry = controller.hasRetryBuffer && !controller.canRetryLanguages.isEmpty
          let payload = resultPayload(
            result,
            destination: destination,
            shouldDeliver: true,
            canRetry: canRetry,
            candidates: controller.canRetryLanguages
          )
          if canRetry || payload["fallbackAllowed"] as? Bool == true {
            retainedSessionId = sessionId
            retainedController = controller
            retainedDestination = destination
          } else {
            controller.discardBuffer()
          }
          response["ok"] = true
          for (k, v) in payload { response[k] = v }

        case "retry":
          guard let sessionId = request["sessionId"] as? String,
            sessionId == retainedSessionId,
            let controller = retainedController,
            let overrideLang = request["language"] as? String
          else { throw TinySpeechError.unavailable }
          let vocab = request["vocabulary"] as? [String]
          let result = try controller.retry(language: overrideLang, vocabulary: vocab)
          let payload = resultPayload(
            result,
            destination: retainedDestination,
            shouldDeliver: true,
            canRetry: controller.hasRetryBuffer,
            candidates: controller.canRetryLanguages
          )
          response["ok"] = true
          for (k, v) in payload { response[k] = v }

        case "validate":
          guard let sessionId = request["sessionId"] as? String else {
            throw TinySpeechError.unavailable
          }
          let dest = (sessionId == retainedSessionId) ? retainedDestination : activeDestination
          guard let dest else {
            response["ok"] = false
            response["reason"] = "no_target"
            break
          }
          let check = dest.validateNow(allowOverlayFocus: false)
          response["ok"] = check.ok
          if let reason = check.reason { response["reason"] = reason }

        case "cancel":
          if let sessionId = request["sessionId"] as? String {
            if sessionId == activeSessionId { clearActive() }
            if sessionId == retainedSessionId { clearRetained() }
          } else {
            clearActive()
            clearRetained()
          }
          response["ok"] = true

        case "discard":
          if let sessionId = request["sessionId"] as? String, sessionId == retainedSessionId {
            clearRetained()
          } else if request["sessionId"] == nil {
            clearRetained()
          }
          response["ok"] = true

        default:
          throw TinySpeechError.unavailable
        }
      } catch {
        response["ok"] = false
        response["error"] = (error as? TinySpeechError)?.rawValue ?? "unavailable"
      }

      try reply(response)
    }

    clearActive()
    clearRetained()
    cache.releaseAll()
  }
}
