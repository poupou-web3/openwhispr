import Foundation

final class FakeTinySession: DirectTinySession {
  var bytes = 0
  var cancelled = false
  var discarded = false
  var retriedLanguage: String?
  var complete: ((Result<DirectTinyResult, Error>) -> Void)?
  var retryComplete: ((Result<DirectTinyResult, Error>) -> Void)?

  func push(_ pcm: Data) { bytes += pcm.count }
  func finish(_ completion: @escaping (Result<DirectTinyResult, Error>) -> Void) { complete = completion }
  func retry(language: String, completion: @escaping (Result<DirectTinyResult, Error>) -> Void) {
    retriedLanguage = language
    retryComplete = completion
  }
  func discardRetryBuffer() { discarded = true }
  func cancel() { cancelled = true }
}

extension DirectDictationTests {
  static func testTinyASR() {
    for mode in ["success", "cancel", "move", "change", "failure", "interrupt", "uncertain_retry", "secure"] {
      let h = Harness()
      defer { h.cleanup() }
      let session = FakeTinySession()
      h.tiny = session
      h.cookie = nil
      h.configJSON = nil
      h.contextBefore = "Hello"

      if mode == "secure" {
        h.isSecureField = true
        h.dictation.start()
        expect(h.state, .idle, "TinyASR refuses to start in secure field")
        expect(h.texts, [], "TinyASR never inserts in secure field")
        expect(h.files(), [], "TinyASR secure field leaves no files")
        continue
      }

      h.record()
      expect(session.bytes, 32000, "TinyASR receives every frame")
      expect(h.files(), [], "TinyASR never spools audio")
      if mode == "interrupt" { h.dictation.keyboardWillDisappear() }
      else { h.dictation.confirm() }
      expect(h.state, .transcribing, "TinyASR waits for final")
      switch mode {
      case "cancel": h.dictation.cancel()
      case "move": h.contextBefore = "Hel"; h.dictation.fieldChanged()
      case "change": h.documentID = UUID()
      case "failure": session.complete?(.failure(CocoaError(.fileReadCorruptFile)))
      default: break
      }

      if mode == "uncertain_retry" {
        var sawUncertain = false
        h.dictation.onTinyUncertain = { _ in sawUncertain = true }
        session.complete?(.success(DirectTinyResult(
          text: "Je serai la",
          detectedLanguage: "en",
          confidence: 0.42,
          uncertain: true,
          canRetry: true,
          candidates: ["fr", "en", "es"]
        )))
        expect(sawUncertain, true, "TinyASR reports uncertain TinyLID detection")
        expect(h.texts, [], "TinyASR holds uncertain output for explicit insert or retry")
        expect(session.discarded, false, "TinyASR keeps in-memory buffer for retry")
        var retriedText = ""
        h.dictation.retryRetainedTiny(language: "fr") { result in
          if case let .success(val) = result { retriedText = val.text }
        }
        session.retryComplete?(.success(DirectTinyResult(
          text: "Je serai là vers dix heures.",
          detectedLanguage: "fr",
          confidence: nil,
          uncertain: false,
          canRetry: false,
          candidates: ["fr", "en", "es"]
        )))
        expect(session.retriedLanguage, "fr", "TinyASR retries with override language")
        expect(retriedText, "Je serai là vers dix heures.", "TinyASR returns retried transcript")
        h.dictation.insertHeld()
        h.dictation.insertHeld()
        expect(h.texts, ["Je serai là vers dix heures."], "TinyASR inserts retried result once")
        continue
      }

      session.complete?(.success(DirectTinyResult(text: "Bonjour.")))
      session.complete?(.success(DirectTinyResult(text: "Late reply")))
      expect(h.texts, mode == "success" ? ["Bonjour."] : [], "TinyASR delivery " + mode)
      if ["move", "change", "interrupt"].contains(mode) {
        h.dictation.keyboardDidAppear()
        h.dictation.fieldChanged()
        expect(h.texts, [], "TinyASR never auto-inserts held text")
        h.dictation.insertHeld()
        h.dictation.insertHeld()
        expect(h.texts, ["Bonjour."], "TinyASR inserts manually once")
      }
      if mode == "cancel" { expect(session.cancelled, true, "TinyASR cancels engine") }
      if mode == "success" { expect(session.discarded, true, "TinyASR discards retry buffer after confident insert") }
      expect(h.files(), [], "TinyASR no history or retry")
      expect(h.networkCalls, 0, "TinyASR no network")
      expect(h.encodeGains, [], "TinyASR no encoder")
      expect(h.appleCleaner.calls.count, 0, "TinyASR no cleanup")
    }
  }
}
