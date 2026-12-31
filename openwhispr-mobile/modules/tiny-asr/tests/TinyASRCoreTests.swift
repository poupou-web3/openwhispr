import Foundation
import zlib

private func expect(_ actual: String, _ expected: String, _ label: String) {
  if actual != expected {
    fputs("FAIL \(label): got \(actual.debugDescription), expected \(expected.debugDescription)\n", stderr)
    exit(1)
  }
}

private func expectBool(_ actual: Bool, _ expected: Bool, _ label: String) {
  if actual != expected {
    fputs("FAIL \(label): got \(actual), expected \(expected)\n", stderr)
    exit(1)
  }
}

private func expectClose(_ actual: Double, _ expected: Double, _ label: String, tol: Double = 0.01) {
  if abs(actual - expected) > tol {
    fputs("FAIL \(label): got \(actual), expected \(expected)\n", stderr)
    exit(1)
  }
}

@main
struct TinyASRCoreTests {
  static func main() throws {
    try testTranscript()
    try testFormatter()
    try testModelsLifecycle()
    print("PASS")
  }

  static func testTranscript() throws {
    var t = TinyTranscript()
    try t.consume(Data(#"[{"type":"partial","open":[{"text":"Je"}],"tail":[{"text":"serai"}]}]"#.utf8))
    expect(t.text, "", "partial does not commit")
    expect(t.partialText, "Je serai", "partial text tracked")

    try t.consume(Data(#"[{"type":"commit","words":[{"text":"Je"},{"text":"serai"},{"text":"là"}]}]"#.utf8))
    expect(t.text, "Je serai là", "commit appends words")

    try t.consume(Data(#"[{"type":"commit","words":[{"text":".","join":true}]}]"#.utf8))
    expect(t.text, "Je serai là.", "join attaches punctuation")

    try t.consume(Data(#"[{"type":"eou","at":1.2,"p":0.95}]"#.utf8))
    expect(t.text, "Je serai là.", "eou leaves commits unchanged")

    try t.consume(Data(#"[{"type":"replace","words":[{"text":"Je"},{"text":"serai"},{"text":"là"},{"text":"vers"},{"text":"dix"},{"text":"heures."}]}]"#.utf8))
    expect(t.text, "Je serai là vers dix heures.", "replace supersedes commits")

    var failed = false
    do {
      try t.consume(Data(#"[{"type":"unknown"}]"#.utf8))
    } catch {
      failed = true
    }
    expectBool(failed, true, "unknown event rejected")
  }

  static func testFormatter() throws {
    let vocab = ["ClickHouse", "Bubblemaps", "ÖTILLÖ", "OpenWhispr"]
    expect(
      TinyASRFormatter.apply(text: "We need to optimize clickhouse and bubble maps for otillo.", vocabulary: vocab),
      "We need to optimize ClickHouse and Bubblemaps for ÖTILLÖ.",
      "vocabulary casing, collapse, and diacritic restoration"
    )
    expect(
      TinyASRFormatter.apply(text: "Visit https://clickhouse.com/docs or email dev@bubblemaps.io for 42 items.", vocabulary: vocab),
      "Visit https://clickhouse.com/docs or email dev@bubblemaps.io for 42 items.",
      "URLs, emails, and numbers preserved untouched"
    )
    expect(
      TinyASRFormatter.apply(text: "  openwhispr is fast.  ", vocabulary: vocab),
      "OpenWhispr is fast.",
      "trims and restores exact case"
    )
    expect(
      TinyASRFormatter.apply(text: "Je serai là vers dix heures.", vocabulary: []),
      "Je serai là vers dix heures.",
      "empty vocabulary leaves text unchanged"
    )
  }

  static func testModelsLifecycle() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("tinyasr-model-tests-\(UUID().uuidString)", isDirectory: true)
    defer { try? fm.removeItem(at: root) }
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    let store = TinyASRModels(root: root)

    let empty = store.detailedStatus()
    expectClose(empty.remainingMB["fr"]!, 34.21, "empty FR MB")
    expectClose(empty.remainingMB["en"]!, 34.14, "empty EN MB")
    expectClose(empty.remainingMB["es"]!, 34.14, "empty ES MB")
    expectClose(empty.remainingMB["auto"]!, 5.81, "empty Auto MB")
    expectBool(empty.autoReady, false, "empty not autoReady")

    // Seed fake VAD + French + Latin + LID files to verify deduplication & removal rules.
    try Data("vad".utf8).write(to: store.url(.vad))
    try Data("latin".utf8).write(to: store.url(.latin))
    let latinOnly = store.detailedStatus()
    expectClose(latinOnly.remainingMB["en"]!, 0, "EN installed")
    expectClose(latinOnly.remainingMB["es"]!, 0, "ES shares latin pack")
    expectClose(latinOnly.remainingMB["fr"]!, 32.27, "FR only needs fr-de pack")
    expectClose(latinOnly.remainingMB["auto"]!, 3.88, "Auto only needs tinylid when VAD present")
    expectBool(latinOnly.autoReady, false, "Auto not ready without LID")

    try Data("lid".utf8).write(to: store.url(.lid))
    let latinWithLid = store.detailedStatus()
    expectBool(latinWithLid.autoReady, false, "EN+ES share one pack so LID alone is not autoReady")

    try Data("french".utf8).write(to: store.url(.french))
    let all = store.detailedStatus()
    expect(all.installedLanguages.joined(separator: ","), "fr,en,es", "all languages installed")
    expectBool(all.autoReady, true, "FR + EN/ES (2 distinct packs) + LID is autoReady")

    // Removing EN removes the shared latin pack; only FR remains so LID must be cleaned up.
    try store.remove("en")
    expectBool(store.present(.latin), false, "latin pack deleted")
    expectBool(store.present(.lid), false, "LID cleaned up when < 2 distinct packs remain")
    expectBool(store.present(.vad), true, "VAD kept while FR remains")

    // Removing FR cleans up VAD too.
    try store.remove("fr")
    expectBool(store.present(.vad), false, "VAD cleaned up when no ASR packs remain")

    // Tampered archive is rejected without replacing an existing good file.
    try Data("good-french".utf8).write(to: store.url(.french))
    let badArchive = root.appendingPathComponent("bad.gz")
    try Data("not-matching-sha256".utf8).write(to: badArchive)
    var badChecksum = false
    do {
      try store.importArchive(badArchive, as: .french)
    } catch TinySpeechError.badChecksum {
      badChecksum = true
    }
    expectBool(badChecksum, true, "tampered archive fails checksum")
    expect(try String(contentsOf: store.url(.french), encoding: .utf8), "good-french", "existing working file preserved")

    // Temporary files are cleaned up without deleting installed files.
    let tmpFile = root.appendingPathComponent(".tmp-aborted")
    try Data("partial".utf8).write(to: tmpFile)
    store.cleanupTemporaryFiles()
    expectBool(fm.fileExists(atPath: tmpFile.path), false, "stale .tmp file removed")
    expectBool(store.present(.french), true, "installed asset untouched by cleanup")
  }
}
