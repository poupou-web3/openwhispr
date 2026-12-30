#if canImport(CTinyASR)
import Foundation
import Darwin

// Shared warm cache for the keyboard extension (at most 1 ASR pack resident in RAM).
// Releases immediately under memory pressure with a cooldown to avoid reload thrashing.
final class KeyboardTinyASR: DirectTinySession {
  private static let queue = DispatchQueue(label: "keyboard.tinyasr", qos: .userInitiated)
  private static let cache = TinyASRModelCache(maxASRModels: 1)
  private static let memoryWarningCooldownSeconds: TimeInterval = 120
  private static var lastMemoryWarningAt: TimeInterval = 0
  private static let lock = NSLock()

  private var controller: Result<TinyASRSessionController, Error>?

  static func releaseCachedModelsWhenIdle() {
    lock.lock()
    lastMemoryWarningAt = ProcessInfo.processInfo.systemUptime
    lock.unlock()
    queue.async {
      cache.releaseAll()
    }
  }

  private static func personalVocabulary(defaults: UserDefaults?) -> [String] {
    guard defaults?.bool(forKey: "tinyASRUsePersonalVocab") == true else { return [] }
    return defaults?.stringArray(forKey: "tinyASRPersonalVocabulary") ?? []
  }

  init(container: URL, language: String, defaults: UserDefaults? = nil) throws {
    let store = TinyASRModels(root: container.appendingPathComponent("Library/Application Support/TinyASR"))
    if language == "auto" {
      guard store.detailedStatus().autoReady else { throw TinySpeechError.missingPack }
    } else {
      guard store.status()[language] == 0 else { throw TinySpeechError.missingPack }
    }

    let isWarm: Bool = {
      if language == "auto" { return Self.cache.isLIDWarm() }
      guard let pack = try? TinyASRModels.pack(language) else { return false }
      return Self.cache.isWarm(asset: pack)
    }()

    #if os(iOS) && !targetEnvironment(simulator)
    Self.lock.lock()
    let sinceWarning = ProcessInfo.processInfo.systemUptime - Self.lastMemoryWarningAt
    let recentlyWarned = Self.lastMemoryWarningAt > 0 && sinceWarning < Self.memoryWarningCooldownSeconds
    Self.lock.unlock()
    let requiredBytes: UInt64 = isWarm ? 32 * 1024 * 1024 : (recentlyWarned ? 120 * 1024 * 1024 : 64 * 1024 * 1024)
    // Refuse instead of risking jetsam or silently uploading audio to the cloud.
    guard os_proc_available_memory() >= requiredBytes else { throw TinySpeechError.unavailable }
    #endif

    let vocab = Self.personalVocabulary(defaults: defaults)
    Self.queue.async { [weak self] in
      self?.controller = Result {
        try TinyASRSessionController(
          store: store,
          language: language,
          cache: Self.cache,
          vocabulary: vocab,
          retainForRetry: true
        )
      }
    }
  }

  func push(_ pcm: Data) {
    Self.queue.async { [weak self] in
      guard let self, case let .success(ctrl) = self.controller else { return }
      do { try ctrl.push(pcm) } catch { self.controller = .failure(error) }
    }
  }

  func finish(_ completion: @escaping (Result<DirectTinyResult, Error>) -> Void) {
    Self.queue.async { [weak self] in
      guard let self, let current = self.controller else { return }
      let result: Result<DirectTinyResult, Error> = current.flatMap { ctrl in
        Result {
          let r = try ctrl.finish()
          let direct = DirectTinyResult(
            text: r.text,
            detectedLanguage: r.language,
            confidence: r.confidence,
            uncertain: r.uncertain,
            canRetry: ctrl.hasRetryBuffer && !ctrl.canRetryLanguages.isEmpty,
            candidates: ctrl.canRetryLanguages
          )
          if !direct.uncertain {
            ctrl.discardBuffer()
          }
          return direct
        }
      }
      if case let .success(value) = result, !value.uncertain {
        self.controller = nil
      }
      DispatchQueue.main.async { completion(result) }
    }
  }

  func retry(language: String, completion: @escaping (Result<DirectTinyResult, Error>) -> Void) {
    Self.queue.async { [weak self] in
      guard let self, case let .success(ctrl) = self.controller else {
        DispatchQueue.main.async { completion(.failure(TinySpeechError.unavailable)) }
        return
      }
      let result = Result {
        let r = try ctrl.retry(language: language)
        ctrl.discardBuffer()
        return DirectTinyResult(
          text: r.text,
          detectedLanguage: r.language,
          confidence: r.confidence,
          uncertain: false,
          canRetry: false,
          candidates: ctrl.canRetryLanguages
        )
      }
      self.controller = nil
      DispatchQueue.main.async { completion(result) }
    }
  }

  func discardRetryBuffer() {
    Self.queue.async { [weak self] in
      guard let self else { return }
      if case let .success(ctrl) = self.controller {
        ctrl.discardBuffer()
      }
      self.controller = nil
    }
  }

  func cancel() {
    Self.queue.async { [weak self] in
      guard let self else { return }
      if case let .success(ctrl) = self.controller {
        ctrl.cancel()
      }
      self.controller = nil
    }
  }
}
#endif
