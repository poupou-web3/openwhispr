import Foundation

/// Benchmarks Baseline 2-gram (`Autocorrector.predictions`) vs Contextual 4-gram backoff
/// (`ContextualPredictor`) on held-out FR, EN, and ES sentence corpora (`sentences.<lang>.test.txt`).
/// Reports top-3 accuracy, keystrokes saved, median latency (ms), and p95 latency (ms).
enum NextWordBench {
  private struct Stats {
    var total = 0
    var top3Hits = 0
    var keystrokesSaved = 0
    var totalKeystrokes = 0
    var latenciesMs: [Double] = []

    var top3Accuracy: Double { total > 0 ? Double(top3Hits) * 100.0 / Double(total) : 0 }
    var ksSavedPct: Double { totalKeystrokes > 0 ? Double(keystrokesSaved) * 100.0 / Double(totalKeystrokes) : 0 }
    var medianMs: Double {
      guard !latenciesMs.isEmpty else { return 0 }
      let s = latenciesMs.sorted()
      return s[s.count / 2]
    }
    var p95Ms: Double {
      guard !latenciesMs.isEmpty else { return 0 }
      let s = latenciesMs.sorted()
      return s[min(s.count - 1, Int(Double(s.count) * 0.95))]
    }
  }

  private static func tokenize(_ line: String) -> [String] {
    var words: [String] = []
    var current = ""
    for ch in line {
      if ch.isLetter {
        current.append(ch)
      } else if !current.isEmpty {
        words.append(current.lowercased())
        current = ""
      }
    }
    if !current.isEmpty { words.append(current.lowercased()) }
    return words
  }

  /// Trains compact top-3 3-gram and 4-gram tables ONLY on `dev` split (zero test leakage).
  private static func trainDevTables(url: URL, maxEntries: Int = 25_000) -> (three: [String: [String]], four: [String: [String]]) {
    guard let text = try? String(contentsOf: url, encoding: .utf8) else { return ([:], [:]) }
    var c3: [String: [String: Int]] = [:]
    var c4: [String: [String: Int]] = [:]
    for line in text.split(separator: "\n") {
      let words = tokenize(String(line))
      guard words.count >= 3 else { continue }
      for i in 2..<words.count {
        let k2 = words[i - 2] + " " + words[i - 1]
        c3[k2, default: [:]][words[i], default: 0] += 1
        if i >= 3 {
          let k3 = words[i - 3] + " " + words[i - 2] + " " + words[i - 1]
          c4[k3, default: [:]][words[i], default: 0] += 1
        }
      }
    }
    func top(_ counts: [String: [String: Int]]) -> [String: [String]] {
      var out: [String: [String]] = [:]
      for (k, nexts) in counts.prefix(maxEntries) {
        let ranked = nexts
          .filter { $0.value >= 2 }
          .sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
          .prefix(3)
          .map(\.key)
        if !ranked.isEmpty { out[k] = ranked }
      }
      return out
    }
    return (top(c3), top(c4))
  }

  private static func evaluate(
    label: String,
    sentences: [[String]],
    predict: (_ context: [String], _ sentenceStart: Bool) -> [String]
  ) -> Stats {
    var stats = Stats()
    for words in sentences {
      for i in 0..<words.count {
        let target = words[i]
        let ctx = Array(words[max(0, i - 3)..<i])
        let t0 = DispatchTime.now().uptimeNanoseconds
        let preds = predict(ctx, i == 0)
        let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0
        stats.total += 1
        stats.totalKeystrokes += target.count + 1 // word + space
        stats.latenciesMs.append(elapsedMs)
        if preds.contains(where: { $0.lowercased() == target }) {
          stats.top3Hits += 1
          stats.keystrokesSaved += target.count + 1
        }
      }
    }
    print(String(
      format: "  %-28s n=%5d  top3=%5.2f%%  ks_saved=%5.2f%%  median=%.4f ms  p95=%.4f ms",
      (label as NSString).utf8String!,
      stats.total, stats.top3Accuracy, stats.ksSavedPct, stats.medianMs, stats.p95Ms
    ))
    return stats
  }

  static func run(plugin: URL) {
    let resources = plugin.appendingPathComponent("ios/Resources")
    let benchmarks = plugin.appendingPathComponent("tests/benchmarks")
    for lang in [TypingLanguage.english, .french, .spanish] {
      guard let engine = TypingEngine(language: lang, layout: .qwerty, resources: resources, storage: nil) else {
        print("Skipping \(lang.rawValue): lexicon missing")
        continue
      }
      let testURL = benchmarks.appendingPathComponent("sentences.\(lang.rawValue).test.txt")
      let devURL = benchmarks.appendingPathComponent("sentences.\(lang.rawValue).dev.txt")
      guard let text = try? String(contentsOf: testURL, encoding: .utf8) else { continue }
      let sentences = text.split(separator: "\n")
        .map { tokenize(String($0)) }
        .filter { $0.count >= 3 }
      print("[\(lang.rawValue.uppercased())] Held-out test sentences: \(sentences.count)")

      _ = evaluate(label: "Baseline 2-gram", sentences: sentences) { ctx, start in
        engine.corrector.predictions(after: ctx.last, sentenceStart: start, limit: 3)
      }

      let shipped = engine.contextualPredictor
      _ = evaluate(label: "Contextual 4-gram (shipped)", sentences: sentences) { ctx, start in
        shipped.predict(previousWords: ctx, sentenceStart: start, limit: 3)
      }

      let devTables = trainDevTables(url: devURL)
      let trained = ContextualPredictor(
        language: lang,
        corrector: engine.corrector,
        fourGrams: devTables.four,
        threeGrams: devTables.three
      )
      _ = evaluate(label: "Contextual 4-gram (dev-fit)", sentences: sentences) { ctx, start in
        trained.predict(previousWords: ctx, sentenceStart: start, limit: 3)
      }
    }
  }
}
