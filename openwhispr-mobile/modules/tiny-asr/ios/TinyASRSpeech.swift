import Foundation
#if canImport(CTinyASR)
import CTinyASR
#endif

struct TinyASRResult: Equatable {
  let text: String
  let language: String
  let confidence: Float?
  let uncertain: Bool
  let firstPartialMs: Int?
  let decodeMs: Int
  let warm: Bool
}

// Partials are unstable and tracked only for latency telemetry.
// A commit appends once; a replacement supersedes all prior commits.
struct TinyTranscript {
  private struct Word: Decodable { let text: String; let join: Bool? }
  private struct Event: Decodable {
    let type: String
    let words: [Word]?
    let open: [Word]?
    let tail: [Word]?
  }

  private(set) var text = ""
  private(set) var partialText = ""
  private(set) var lastEOUProbability: Float?

  mutating func consume(_ data: Data) throws {
    for event in try JSONDecoder().decode([Event].self, from: data) {
      switch event.type {
      case "replace":
        text = ""
        guard let words = event.words else { throw TinySpeechError.invalidResult }
        append(words, to: &text)
      case "commit":
        guard let words = event.words else { throw TinySpeechError.invalidResult }
        append(words, to: &text)
      case "partial":
        var preview = text
        if let open = event.open { append(open, to: &preview) }
        if let tail = event.tail { append(tail, to: &preview) }
        partialText = preview
      case "eou":
        continue
      default:
        throw TinySpeechError.invalidResult
      }
    }
  }

  private func append(_ words: [Word], to target: inout String) {
    for word in words where !word.text.isEmpty {
      if !target.isEmpty && word.join != true { target += " " }
      target += word.text
    }
  }
}

// Deterministic, offline post-processing: preserves URLs, emails, and numbers while
// restoring exact casing/diacritics for opt-in personal vocabulary entries.
enum TinyASRFormatter {
  private static let protectedRegex = try? NSRegularExpression(
    pattern: #"(https?://\S+|www\.\S+|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})"#,
    options: [.caseInsensitive]
  )
  private static let wordCharSet = CharacterSet.alphanumerics

  private static func fold(_ value: String) -> String {
    value.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
  }

  private static func isWordScalar(_ scalar: Unicode.Scalar) -> Bool {
    wordCharSet.contains(scalar)
  }

  private static func normalizeVocabulary(_ vocabulary: [String]) -> [String: String] {
    var map: [String: String] = [:]
    for raw in vocabulary {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard trimmed.count >= 2, trimmed.count <= 64 else { continue }
      let key = fold(trimmed)
      if map[key] == nil {
        map[key] = trimmed
      }
      // Also match collapsed single-token form for joined proper names (e.g. "bubble maps" -> "Bubblemaps").
      let collapsed = fold(trimmed.filter { !$0.isWhitespace })
      if !collapsed.isEmpty && map[collapsed] == nil {
        map[collapsed] = trimmed
      }
    }
    return map
  }

  static func apply(text: String, vocabulary: [String]) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !vocabulary.isEmpty else { return trimmed }
    let map = normalizeVocabulary(vocabulary)
    guard !map.isEmpty else { return trimmed }

    // Split text into protected spans (URLs, emails) and editable spans.
    let ns = trimmed as NSString
    let fullRange = NSRange(location: 0, length: ns.length)
    let matches = protectedRegex?.matches(in: trimmed, options: [], range: fullRange) ?? []
    var cursor = 0
    var output = ""
    for match in matches {
      if match.range.location > cursor {
        let segment = ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
        output += rewriteWords(segment, using: map)
      }
      output += ns.substring(with: match.range)
      cursor = match.range.location + match.range.length
    }
    if cursor < ns.length {
      output += rewriteWords(ns.substring(from: cursor), using: map)
    }
    return output
  }

  private struct TokenSpan {
    let start: String.Index
    let end: String.Index
    let folded: String
  }

  private static func rewriteWords(_ segment: String, using map: [String: String]) -> String {
    var tokens: [TokenSpan] = []
    var index = segment.startIndex
    while index < segment.endIndex {
      let scalars = segment[index].unicodeScalars
      if scalars.allSatisfy(isWordScalar) {
        let start = index
        while index < segment.endIndex && segment[index].unicodeScalars.allSatisfy(isWordScalar) {
          index = segment.index(after: index)
        }
        tokens.append(TokenSpan(start: start, end: index, folded: fold(String(segment[start..<index]))))
      } else {
        index = segment.index(after: index)
      }
    }
    guard !tokens.isEmpty else { return segment }

    var result = ""
    var emitCursor = segment.startIndex
    var i = 0
    while i < tokens.count {
      var replaced = false
      // Prefer 2-token collapsed match (e.g. "bubble maps" -> "Bubblemaps") when separated only by spaces.
      if i + 1 < tokens.count {
        let gap = segment[tokens[i].end..<tokens[i + 1].start]
        if !gap.isEmpty && gap.allSatisfy({ $0 == " " }) {
          let spaced = tokens[i].folded + " " + tokens[i + 1].folded
          let joined = tokens[i].folded + tokens[i + 1].folded
          if let canonical = map[spaced] ?? map[joined], canonical.contains(where: { !$0.isWhitespace }) {
            // Only collapse "a b" -> "Ab" when canonical itself has no space, or exact spaced phrase matches.
            if map[spaced] != nil || !canonical.contains(where: { $0.isWhitespace }) {
              result += segment[emitCursor..<tokens[i].start]
              result += canonical
              emitCursor = tokens[i + 1].end
              i += 2
              replaced = true
            }
          }
        }
      }
      if !replaced {
        if let canonical = map[tokens[i].folded] {
          result += segment[emitCursor..<tokens[i].start]
          result += canonical
          emitCursor = tokens[i].end
        }
        i += 1
      }
    }
    result += segment[emitCursor...]
    return result
  }
}

func tinyASROptimalThreads() -> UInt32 {
  var perfCores: Int32 = 0
  var size = MemoryLayout<Int32>.size
  let ok = sysctlbyname("hw.perflevel0.physicalcpu", &perfCores, &size, nil, 0) == 0
  let count = ok && perfCores > 0 ? Int(perfCores) : ProcessInfo.processInfo.activeProcessorCount
  #if os(iOS)
  return UInt32(max(1, min(2, count)))
  #else
  return UInt32(max(1, min(4, count)))
  #endif
}

func tinyASRPCM16ToFloat(_ pcm: Data) -> [Float] {
  pcm.withUnsafeBytes { bytes in
    stride(from: 0, to: bytes.count & ~1, by: 2).map {
      Float(bytes.loadUnaligned(fromByteOffset: $0, as: Int16.self)) / 32_768.0
    }
  }
}

#if canImport(CTinyASR)
// Reference-counted wrapper so releasing a cached model never frees memory mid-session.
final class TinyASRModelHandle {
  let asset: TinyASRModels.Asset
  let pointer: OpaquePointer

  init(store: TinyASRModels, asset: TinyASRModels.Asset) throws {
    guard store.present(asset), store.present(.vad) else { throw TinySpeechError.missingPack }
    guard tinyasr_version() == 10 else { throw TinySpeechError.incompatibleModel }
    var err = [CChar](repeating: 0, count: 512)
    guard let model = tinyasr_load_file(store.url(asset).path, store.url(.vad).path, &err, err.count) else {
      throw TinySpeechError.incompatibleModel
    }
    tinyasr_set_threads(model, tinyASROptimalThreads())
    self.asset = asset
    self.pointer = model
  }

  deinit {
    tinyasr_free(pointer)
  }
}

// Reference-counted wrapper around TinyLID with Silero VAD attached.
final class TinyASRLIDHandle {
  private let pointer: OpaquePointer
  private let lock = NSLock()

  init(store: TinyASRModels) throws {
    guard store.present(.lid), store.present(.vad) else { throw TinySpeechError.missingPack }
    let lidData = try Data(contentsOf: store.url(.lid), options: .mappedIfSafe)
    let vadData = try Data(contentsOf: store.url(.vad), options: .mappedIfSafe)
    let loaded: OpaquePointer? = lidData.withUnsafeBytes { raw in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return nil }
      return tinylid_load(base, raw.count)
    }
    guard let model = loaded else { throw TinySpeechError.incompatibleModel }
    let vadStatus: Int32 = vadData.withUnsafeBytes { raw in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return -1 }
      return tinylid_set_vad(model, base, raw.count)
    }
    guard vadStatus == 0 else {
      tinylid_free(model)
      throw TinySpeechError.incompatibleModel
    }
    tinylid_set_threads(model, tinyASROptimalThreads())
    self.pointer = model
  }

  func detect(pcm: Data, candidates: [String]) -> (language: String, probability: Float)? {
    guard !pcm.isEmpty, !candidates.isEmpty else { return nil }
    let samples = tinyASRPCM16ToFloat(pcm)
    let csv = candidates.joined(separator: ",")
    var langBuf = [CChar](repeating: 0, count: 32)
    var prob: Float = 0
    lock.lock()
    let status = samples.withUnsafeBufferPointer { buf in
      csv.withCString { cCandidates in
        tinylid_detect(pointer, buf.baseAddress, buf.count, cCandidates, &langBuf, langBuf.count, &prob)
      }
    }
    lock.unlock()
    guard status == 1 else { return nil }
    let code = String(cString: langBuf)
    guard !code.isEmpty else { return nil }
    return (code, prob)
  }

  deinit {
    tinylid_free(pointer)
  }
}

// Thread-safe warm model cache. Keeps at most 1 ASR pack resident on iOS, 2 on macOS.
final class TinyASRModelCache {
  private let lock = NSLock()
  private let maxASRModels: Int
  private var asrModels: [TinyASRModels.Asset: TinyASRModelHandle] = [:]
  private var lruOrder: [TinyASRModels.Asset] = []
  private var lidModel: TinyASRLIDHandle?

  init(maxASRModels: Int? = nil) {
    if let maxASRModels {
      self.maxASRModels = max(1, maxASRModels)
    } else {
      #if os(iOS)
      self.maxASRModels = 1
      #else
      self.maxASRModels = 2
      #endif
    }
  }

  func isWarm(asset: TinyASRModels.Asset) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return asrModels[asset] != nil
  }

  func isLIDWarm() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return lidModel != nil
  }

  func loadModel(store: TinyASRModels, asset: TinyASRModels.Asset) throws -> (handle: TinyASRModelHandle, warm: Bool) {
    lock.lock()
    if let existing = asrModels[asset] {
      lruOrder.removeAll { $0 == asset }
      lruOrder.append(asset)
      lock.unlock()
      return (existing, true)
    }
    lock.unlock()

    let handle = try TinyASRModelHandle(store: store, asset: asset)

    lock.lock()
    asrModels[asset] = handle
    lruOrder.removeAll { $0 == asset }
    lruOrder.append(asset)
    while lruOrder.count > maxASRModels {
      let oldest = lruOrder.removeFirst()
      asrModels.removeValue(forKey: oldest)
    }
    lock.unlock()
    return (handle, false)
  }

  func loadLID(store: TinyASRModels) throws -> (handle: TinyASRLIDHandle, warm: Bool) {
    lock.lock()
    if let existing = lidModel {
      lock.unlock()
      return (existing, true)
    }
    lock.unlock()

    let handle = try TinyASRLIDHandle(store: store)

    lock.lock()
    lidModel = handle
    lock.unlock()
    return (handle, false)
  }

  func prewarm(store: TinyASRModels, language: String) throws -> Bool {
    if language == "auto" {
      var anyCold = false
      if store.present(.lid) && store.present(.vad) {
        let (_, warm) = try loadLID(store: store)
        if !warm { anyCold = true }
      }
      // On iOS keep only one ASR pack warm even when prewarming Auto.
      let assetsToWarm: [TinyASRModels.Asset]
      #if os(iOS)
      assetsToWarm = [.french, .latin].filter { store.present($0) }.prefix(1).map { $0 }
      #else
      assetsToWarm = [.french, .latin].filter { store.present($0) }
      #endif
      for asset in assetsToWarm {
        let (_, warm) = try loadModel(store: store, asset: asset)
        if !warm { anyCold = true }
      }
      return !anyCold
    }
    let asset = try TinyASRModels.pack(language)
    let (_, warm) = try loadModel(store: store, asset: asset)
    return warm
  }

  func release(asset: TinyASRModels.Asset) {
    lock.lock()
    asrModels.removeValue(forKey: asset)
    lruOrder.removeAll { $0 == asset }
    if asset == .lid { lidModel = nil }
    lock.unlock()
  }

  func releaseAll() {
    lock.lock()
    asrModels.removeAll()
    lruOrder.removeAll()
    lidModel = nil
    lock.unlock()
  }
}

// Queue-confined. A session owns a strong ref to its model handle, so cache eviction
// or memory-pressure release cannot free a model mid-call.
final class TinyASRSpeech {
  let language: String
  let warm: Bool
  private let modelHandle: TinyASRModelHandle
  private let session: OpaquePointer
  private let vocabulary: [String]
  private var result = TinyTranscript()
  private var ended = false
  private let startUptime = DispatchTime.now().uptimeNanoseconds
  private var firstPartialMs: Int?

  init(
    store: TinyASRModels,
    language: String,
    cache: TinyASRModelCache? = nil,
    vocabulary: [String] = []
  ) throws {
    let pack = try TinyASRModels.pack(language)
    let loaded: (handle: TinyASRModelHandle, warm: Bool)
    if let cache {
      loaded = try cache.loadModel(store: store, asset: pack)
    } else {
      loaded = (try TinyASRModelHandle(store: store, asset: pack), false)
    }
    var err = [CChar](repeating: 0, count: 512)
    guard let active = tinyasr_session_new(loaded.handle.pointer, language, nil, 4, 0, &err, err.count) else {
      throw TinySpeechError.incompatibleModel
    }
    self.language = language
    self.warm = loaded.warm
    self.modelHandle = loaded.handle
    self.session = active
    self.vocabulary = vocabulary
    if !vocabulary.isEmpty {
      let cleaned = vocabulary
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
      if !cleaned.isEmpty {
        let contextText = cleaned.joined(separator: ", ")
        contextText.withCString { ptr in
          tinyasr_session_set_context(active, ptr, nil, nil, 1.5)
        }
      }
    }
  }

  private func consume(_ events: UnsafePointer<CChar>?) throws {
    guard let events else { throw TinySpeechError.invalidResult }
    let hadPartial = !result.partialText.isEmpty
    try result.consume(Data(bytes: events, count: strlen(events)))
    if !hadPartial && firstPartialMs == nil && (!result.partialText.isEmpty || !result.text.isEmpty) {
      firstPartialMs = Int((DispatchTime.now().uptimeNanoseconds - startUptime) / 1_000_000)
    }
  }

  func push(_ pcm: Data) throws {
    guard !ended else { throw TinySpeechError.alreadyFinished }
    guard pcm.count.isMultiple(of: 2) else { throw TinySpeechError.invalidPCM }
    if pcm.isEmpty { return }
    let samples = tinyASRPCM16ToFloat(pcm)
    try consume(tinyasr_session_push(session, samples, samples.count))
  }

  func finish() throws -> TinyASRResult {
    guard !ended else { throw TinySpeechError.alreadyFinished }
    ended = true
    let decodeStart = DispatchTime.now().uptimeNanoseconds
    try consume(tinyasr_session_finish(session))
    let formatted = TinyASRFormatter.apply(text: result.text, vocabulary: vocabulary)
    let decodeMs = Int((DispatchTime.now().uptimeNanoseconds - decodeStart) / 1_000_000)
    return TinyASRResult(
      text: formatted,
      language: language,
      confidence: nil,
      uncertain: false,
      firstPartialMs: firstPartialMs,
      decodeMs: decodeMs,
      warm: warm
    )
  }

  deinit {
    tinyasr_session_free(session)
    _ = modelHandle
  }
}

// High-level session supporting explicit language ("fr"/"en"/"es") and TinyLID "auto",
// plus optional in-memory PCM retention for 1-tap language-override retry.
final class TinyASRSessionController {
  static let autoDetectMinBytes = 48_000 // 1.5 s @ 16 kHz mono PCM16
  static let maxPCMBytes = 240 * 16_000 * 2 // 240 s cap
  static let uncertaintyThreshold: Float = 0.45

  let requestedLanguage: String
  private let store: TinyASRModels
  private let cache: TinyASRModelCache
  private let vocabulary: [String]
  private let retainForRetry: Bool
  private let candidates: [String]

  private var activeSpeech: TinyASRSpeech?
  private var detectedLanguage: String?
  private var detectedConfidence: Float?
  private var pendingBuffer = Data()
  private var retryBuffer = Data()
  private var totalBytes = 0
  private var finished = false
  private(set) var warm = false

  var hasRetryBuffer: Bool { !retryBuffer.isEmpty }
  var canRetryLanguages: [String] { candidates }

  init(
    store: TinyASRModels,
    language: String,
    cache: TinyASRModelCache,
    vocabulary: [String] = [],
    retainForRetry: Bool = false
  ) throws {
    let installed = store.installedLanguages()
    let distinctPacks = Set(installed.compactMap { try? TinyASRModels.pack($0) })
    let effectiveLanguage: String
    if language == "auto" {
      guard store.present(.vad), !installed.isEmpty else {
        throw TinySpeechError.missingPack
      }
      if distinctPacks.count == 1 {
        effectiveLanguage = installed.contains("en") ? "en" : installed[0]
      } else {
        guard store.present(.lid) else {
          throw TinySpeechError.missingPack
        }
        effectiveLanguage = "auto"
      }
      self.candidates = installed
    } else {
      let pack = try TinyASRModels.pack(language)
      guard store.present(.vad), store.present(pack) else {
        throw TinySpeechError.missingPack
      }
      effectiveLanguage = language
      self.candidates = installed
    }
    self.store = store
    self.requestedLanguage = effectiveLanguage
    self.cache = cache
    self.vocabulary = vocabulary
    self.retainForRetry = retainForRetry

    if effectiveLanguage != "auto" {
      let speech = try TinyASRSpeech(store: store, language: effectiveLanguage, cache: cache, vocabulary: vocabulary)
      self.activeSpeech = speech
      self.detectedLanguage = effectiveLanguage
      self.warm = speech.warm
    } else {
      // Ensure LID is warm before audio arrives.
      let (_, lidWarm) = try cache.loadLID(store: store)
      self.warm = lidWarm
    }
  }

  func push(_ pcm: Data) throws {
    guard !finished else { throw TinySpeechError.alreadyFinished }
    guard pcm.count.isMultiple(of: 2) else { throw TinySpeechError.invalidPCM }
    guard totalBytes + pcm.count <= Self.maxPCMBytes else { throw TinySpeechError.bufferTooLarge }
    if pcm.isEmpty { return }
    totalBytes += pcm.count

    if retainForRetry {
      retryBuffer.append(pcm)
    }

    if let activeSpeech {
      try activeSpeech.push(pcm)
      return
    }

    // Auto mode: buffer in memory until we have enough speech for TinyLID.
    pendingBuffer.append(pcm)
    if pendingBuffer.count >= Self.autoDetectMinBytes {
      try resolveAutoLanguage(finalAttempt: false)
    }
  }

  private func resolveAutoLanguage(finalAttempt: Bool) throws {
    if activeSpeech != nil { return }
    let (lid, _) = try cache.loadLID(store: store)
    if let match = lid.detect(pcm: pendingBuffer, candidates: candidates) {
      let speech = try TinyASRSpeech(
        store: store, language: match.language, cache: cache, vocabulary: vocabulary
      )
      try speech.push(pendingBuffer)
      clear(&pendingBuffer)
      activeSpeech = speech
      detectedLanguage = match.language
      detectedConfidence = match.probability
      warm = warm && speech.warm
    } else if finalAttempt {
      // No speech detected by TinyLID VAD; leave activeSpeech nil so finish returns empty cleanly.
      clear(&pendingBuffer)
    }
  }

  func finish() throws -> TinyASRResult {
    guard !finished else { throw TinySpeechError.alreadyFinished }
    finished = true
    if requestedLanguage == "auto" && activeSpeech == nil && !pendingBuffer.isEmpty {
      try resolveAutoLanguage(finalAttempt: true)
    }
    guard let speech = activeSpeech else {
      clear(&pendingBuffer)
      return TinyASRResult(
        text: "",
        language: detectedLanguage ?? (candidates.first ?? "en"),
        confidence: detectedConfidence,
        uncertain: true,
        firstPartialMs: nil,
        decodeMs: 0,
        warm: warm
      )
    }
    activeSpeech = nil
    let raw = try speech.finish()
    let confidence = detectedConfidence
    let uncertain = raw.text.isEmpty || (confidence.map { $0 < Self.uncertaintyThreshold } ?? false)
    return TinyASRResult(
      text: raw.text,
      language: detectedLanguage ?? raw.language,
      confidence: confidence,
      uncertain: uncertain,
      firstPartialMs: raw.firstPartialMs,
      decodeMs: raw.decodeMs,
      warm: warm
    )
  }

  func retry(language overrideLanguage: String, vocabulary overrideVocabulary: [String]? = nil) throws -> TinyASRResult {
    guard !retryBuffer.isEmpty else { throw TinySpeechError.unavailable }
    let pack = try TinyASRModels.pack(overrideLanguage)
    guard store.present(.vad), store.present(pack) else { throw TinySpeechError.missingPack }
    let vocab = overrideVocabulary ?? vocabulary
    let speech = try TinyASRSpeech(store: store, language: overrideLanguage, cache: cache, vocabulary: vocab)
    let chunkSize = 16_000 // 0.5 s chunks
    var offset = 0
    while offset < retryBuffer.count {
      let end = min(offset + chunkSize, retryBuffer.count)
      try speech.push(retryBuffer.subdata(in: offset..<end))
      offset = end
    }
    let raw = try speech.finish()
    detectedLanguage = overrideLanguage
    detectedConfidence = nil
    return TinyASRResult(
      text: raw.text,
      language: overrideLanguage,
      confidence: nil,
      uncertain: false,
      firstPartialMs: raw.firstPartialMs,
      decodeMs: raw.decodeMs,
      warm: raw.warm
    )
  }

  func cancel() {
    finished = true
    activeSpeech = nil
    clear(&pendingBuffer)
    clear(&retryBuffer)
  }

  func discardBuffer() {
    clear(&pendingBuffer)
    clear(&retryBuffer)
  }

  private func clear(_ data: inout Data) {
    if !data.isEmpty {
      data.resetBytes(in: 0..<data.count)
      data.removeAll(keepingCapacity: false)
    }
  }

  deinit {
    clear(&pendingBuffer)
    clear(&retryBuffer)
  }
}
#endif
