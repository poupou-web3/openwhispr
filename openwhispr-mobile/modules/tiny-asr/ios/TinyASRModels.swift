import CryptoKit
import Foundation
import zlib

enum TinySpeechError: String, Error {
  case unsupportedLanguage, downloadFailed, badChecksum, invalidArchive, missingPack
  case incompatibleModel, invalidPCM, invalidResult, alreadyFinished, unavailable
  case bufferTooLarge
}

// The same manifest and install code run in the containing app and the macOS helper.
// The keyboard only reads the expanded, content-addressed files.
struct TinyASRModels {
  static let revision = "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239"
  static let supportedLanguages = ["fr", "en", "es"]
  static let maxDecompressedBytes = 128 * 1024 * 1024

  enum Asset: String, CaseIterable, Hashable {
    case vad = "silero_vad.onnx"
    case french = "fr-de.tzf"
    case latin = "en-es-it-pt.tzf"
    case lid = "tinylid.bin"

    var sha256: String {
      switch self {
      case .vad: return "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"
      case .french: return "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226"
      case .latin: return "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20"
      case .lid: return "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876"
      }
    }

    var downloadBytes: Int64 {
      switch self {
      case .vad: return 1_936_861
      case .french: return 32_274_593
      case .latin: return 32_201_841
      case .lid: return 3_877_996
      }
    }

    var downloadMB: Double {
      Double(downloadBytes) / 1_000_000.0
    }
  }

  struct DetailedStatus: Equatable {
    let remainingMB: [String: Double]
    let remainingBytes: [String: Int64]
    let installedBytes: Int64
    let installedLanguages: [String]
    let autoReady: Bool

    func asDictionary() -> [String: Any] {
      [
        "remainingMB": remainingMB,
        "remainingBytes": remainingBytes,
        "installedBytes": installedBytes,
        "installedLanguages": installedLanguages,
        "autoReady": autoReady,
      ]
    }
  }

  let root: URL

  static func pack(_ language: String) throws -> Asset {
    switch language {
    case "fr": return .french
    case "en", "es": return .latin
    default: throw TinySpeechError.unsupportedLanguage
    }
  }

  static func requiredAssets(for language: String) throws -> [Asset] {
    if language == "auto" {
      return [.vad, .lid]
    }
    return [.vad, try pack(language)]
  }

  func url(_ asset: Asset) -> URL {
    root.appendingPathComponent(asset.sha256 + "-" + asset.rawValue)
  }

  func present(_ asset: Asset) -> Bool {
    let attributes = try? url(asset).resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
    return attributes?.isRegularFile == true && (attributes?.fileSize ?? 0) > 0
  }

  func installedLanguages() -> [String] {
    guard present(.vad) else { return [] }
    return Self.supportedLanguages.filter { language in
      guard let pack = try? Self.pack(language) else { return false }
      return present(pack)
    }
  }

  func installedBytes() -> Int64 {
    Asset.allCases.reduce(Int64(0)) { total, asset in
      guard present(asset),
        let size = try? url(asset).resourceValues(forKeys: [.fileSizeKey]).fileSize
      else { return total }
      return total + Int64(size)
    }
  }

  func detailedStatus() -> DetailedStatus {
    var remainingMB: [String: Double] = [:]
    var remainingBytes: [String: Int64] = [:]
    for language in Self.supportedLanguages + ["auto"] {
      guard let assets = try? Self.requiredAssets(for: language) else { continue }
      let missing = assets.filter { !present($0) }
      let bytes = missing.reduce(Int64(0)) { $0 + $1.downloadBytes }
      remainingBytes[language] = bytes
      remainingMB[language] = missing.reduce(0.0) { $0 + $1.downloadMB }
    }
    let installed = installedLanguages()
    let distinctPacks = Set(installed.compactMap { try? Self.pack($0) })
    let autoReady = present(.vad) && present(.lid) && distinctPacks.count >= 2
    return DetailedStatus(
      remainingMB: remainingMB,
      remainingBytes: remainingBytes,
      installedBytes: installedBytes(),
      installedLanguages: installed,
      autoReady: autoReady
    )
  }

  func status() -> [String: Double] {
    detailedStatus().remainingMB
  }

  func cleanupTemporaryFiles() {
    guard let entries = try? FileManager.default.contentsOfDirectory(
      at: root, includingPropertiesForKeys: nil
    ) else { return }
    for entry in entries where entry.lastPathComponent.hasPrefix(".tmp-") {
      try? FileManager.default.removeItem(at: entry)
    }
  }

  func remove(_ language: String) throws {
    if language == "auto" {
      if present(.lid) { try FileManager.default.removeItem(at: url(.lid)) }
      if !present(.french) && !present(.latin) && present(.vad) {
        try FileManager.default.removeItem(at: url(.vad))
      }
      return
    }
    let pack = try Self.pack(language)
    if present(pack) { try FileManager.default.removeItem(at: url(pack)) }
    let remainingPacks = Set(installedLanguages().compactMap { try? Self.pack($0) })
    if remainingPacks.count < 2 && present(.lid) {
      try FileManager.default.removeItem(at: url(.lid))
    }
    if !present(.french) && !present(.latin) && present(.vad) {
      try FileManager.default.removeItem(at: url(.vad))
    }
  }

  // Networking is only reachable from the explicit install action.
  func install(_ language: String, from offline: URL? = nil) async throws {
    let assets = try Self.requiredAssets(for: language)
    cleanupTemporaryFiles()
    for asset in assets where !present(asset) {
      if let offline {
        try importArchive(offline.appendingPathComponent(asset.rawValue + ".gz"), as: asset)
      } else {
        let path = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/\(Self.revision)/models/\(asset.rawValue).gz"
        guard let source = URL(string: path) else { throw TinySpeechError.downloadFailed }
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let (file, response) = try await session.download(from: source)
        defer { try? FileManager.default.removeItem(at: file) }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw TinySpeechError.downloadFailed }
        try importArchive(file, as: asset)
      }
    }
  }

  func importArchive(_ input: URL, as asset: Asset) throws {
    let handle = try FileHandle(forReadingFrom: input)
    defer { try? handle.close() }
    var digest = SHA256()
    while let chunk = try handle.read(upToCount: 131_072), !chunk.isEmpty { digest.update(data: chunk) }
    guard digest.finalize().map({ String(format: "%02x", $0) }).joined() == asset.sha256 else {
      throw TinySpeechError.badChecksum
    }
    let fm = FileManager.default
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    var directory = root
    var props = URLResourceValues()
    props.isExcludedFromBackup = true
    try directory.setResourceValues(props)
    let temporary = root.appendingPathComponent(".tmp-" + UUID().uuidString)
    defer { try? fm.removeItem(at: temporary) }
    try Self.expand(input, to: temporary)
    // rename on the same volume leaves an existing working asset intact on failure.
    guard rename(temporary.path, url(asset).path) == 0 else { throw TinySpeechError.unavailable }
  }

  private static func expand(_ input: URL, to output: URL) throws {
    guard let gz = gzopen(input.path, "rb") else { throw TinySpeechError.invalidArchive }
    defer { gzclose(gz) }
    guard FileManager.default.createFile(atPath: output.path, contents: nil) else {
      throw TinySpeechError.unavailable
    }
    let writer = try FileHandle(forWritingTo: output)
    defer { try? writer.close() }
    var buffer = [UInt8](repeating: 0, count: 131_072)
    var size = 0
    while true {
      let n = buffer.withUnsafeMutableBytes { gzread(gz, $0.baseAddress, UInt32($0.count)) }
      if n == 0 && gzeof(gz) != 0 && size > 0 { break }
      size += Int(n)
      guard n > 0, size <= maxDecompressedBytes else { throw TinySpeechError.invalidArchive }
      try writer.write(contentsOf: buffer.prefix(Int(n)))
    }
    try writer.synchronize()
  }
}
