import Foundation

/// Compact, zero-network 4-gram / 3-gram / 2-gram interpolated backoff predictor
/// that scores up to 3 preceding words alongside the bundled TypingLexicon.
/// Keeps the existing 2-gram predictor as instant fallback and never blocks a keystroke.
final class ContextualPredictor {
  private struct Entry {
    let words: [String]
    let bonus: Double
  }

  private let language: TypingLanguage
  private let corrector: Autocorrector
  private let fourGrams: [String: Entry]
  private let threeGrams: [String: Entry]
  private var personalVocabulary: [String] = []
  private var generation: UInt64 = 0

  init(
    language: TypingLanguage,
    corrector: Autocorrector,
    resources: URL? = nil,
    fourGrams: [String: [String]] = [:],
    threeGrams: [String: [String]] = [:]
  ) {
    self.language = language
    self.corrector = corrector
    var f: [String: Entry] = [:]
    var t: [String: Entry] = [:]

    // Load dev-trained n-gram backoff tables bundled alongside lexicon-<lang>.bin (strictly offline).
    if let resources {
      let url = resources.appendingPathComponent("ngrams-\(language.rawValue).tsv")
      if let content = try? String(contentsOf: url, encoding: .utf8) {
        for rawLine in content.split(separator: "\n") {
          let parts = rawLine.split(separator: "\t", maxSplits: 2)
          guard parts.count == 3 else { continue }
          let ctx = String(parts[1]).lowercased()
          let words = parts[2].split(separator: ",").map(String.init)
          guard !words.isEmpty else { continue }
          if parts[0] == "4" {
            f[ctx] = Entry(words: words, bonus: 1.5)
          } else if parts[0] == "3" {
            t[ctx] = Entry(words: words, bonus: 1.1)
          }
        }
      }
    }

    // Curated high-precision multi-word phrases (keep minimal so generic 3-grams never regress backoff).
    for (k, v) in Self.defaultFourGrams(for: language) {
      f[k] = Entry(words: v, bonus: 1.45)
    }
    for (k, v) in fourGrams {
      f[k.lowercased()] = Entry(words: v, bonus: 1.5)
    }
    for (k, v) in threeGrams {
      t[k.lowercased()] = Entry(words: v, bonus: 1.1)
    }
    self.fourGrams = f
    self.threeGrams = t
  }

  func nextGeneration() -> UInt64 {
    generation &+= 1
    return generation
  }

  func isStale(_ token: UInt64) -> Bool {
    token != generation
  }

  func setPersonalVocabulary(_ words: [String]) {
    var seen = Set<String>()
    var cleaned: [String] = []
    for word in words {
      let trimmed = word.trimmingCharacters(in: .whitespacesAndNewlines)
      guard trimmed.count >= 2, trimmed.count <= 64 else { continue }
      let key = trimmed.lowercased()
      if seen.insert(key).inserted {
        cleaned.append(trimmed)
      }
    }
    personalVocabulary = cleaned
  }

  func predict(
    previousWords: [String],
    sentenceStart: Bool,
    limit: Int = 3,
    token: UInt64? = nil
  ) -> [String] {
    if let token, isStale(token) { return [] }
    guard limit > 0 else { return [] }

    let normalized = previousWords.suffix(3).map { $0.lowercased() }
    let last = normalized.last
    var scores: [String: Double] = [:]

    func add(_ word: String, score: Double) {
      guard !word.isEmpty else { return }
      if let last, word.lowercased() == last, !Self.allowedRepeats.contains(last) {
        return
      }
      if let existing = scores[word] {
        scores[word] = max(existing, score)
      } else {
        scores[word] = score
      }
    }

    // 1. Existing TypingLexicon 2-gram backoff probabilities.
    let baseCandidates = corrector.predictions(after: last, sentenceStart: sentenceStart, limit: max(limit * 3, 9))
    for (idx, word) in baseCandidates.enumerated() {
      let rankScore = 0.85 - Double(idx) * 0.08
      add(word, score: rankScore)
    }

    // 2. 3-gram context boost (last 2 words).
    if normalized.count >= 2 {
      let key2 = normalized.suffix(2).joined(separator: " ")
      if let entry = threeGrams[key2] {
        for (idx, word) in entry.words.prefix(limit).enumerated() {
          add(word, score: entry.bonus - Double(idx) * 0.06)
        }
      }
    }

    // 3. 4-gram context boost (last 3 words).
    if normalized.count == 3 {
      let key3 = normalized.joined(separator: " ")
      if let entry = fourGrams[key3] {
        for (idx, word) in entry.words.prefix(limit).enumerated() {
          add(word, score: entry.bonus - Double(idx) * 0.05)
        }
      }
    }

    // 4. Opt-in personal vocabulary: restore canonical casing/diacritics when matched.
    if !personalVocabulary.isEmpty {
      var mapped: [String: Double] = [:]
      var canonicalByFold: [String: String] = [:]
      for term in personalVocabulary {
        let key = term.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        canonicalByFold[key] = term
      }
      for (word, score) in scores {
        let key = word.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        let resolved = canonicalByFold[key] ?? word
        mapped[resolved] = max(mapped[resolved] ?? 0, score + (canonicalByFold[key] != nil ? 0.12 : 0))
      }
      scores = mapped
    }

    if let token, isStale(token) { return [] }

    let ranked = scores.sorted { lhs, rhs in
      if lhs.value != rhs.value { return lhs.value > rhs.value }
      return lhs.key < rhs.key
    }
    return Array(ranked.prefix(limit).map { sentenceStart ? CaseShape.capitalisingFirst($0.key) : $0.key })
  }

  private static let allowedRepeats: Set<String> = ["had", "that", "que", "nous", "vous", "very", "bien"]

  private static func defaultFourGrams(for language: TypingLanguage) -> [String: [String]] {
    switch language {
    case .english:
      return [
        "to optimize the": ["query", "database", "pipeline"],
        "need to optimize": ["the", "this", "our"],
        "we need to": ["optimize", "fix", "check"],
        "i will be": ["there", "back", "in"],
        "looking forward to": ["hearing", "seeing", "it"],
        "let me know": ["if", "when", "what"],
        "as soon as": ["possible", "i", "you"],
      ]
    case .french:
      return [
        "je serai là": ["vers", "à", "demain"],
        "on se retrouve": ["à", "vers", "demain"],
        "merci pour votre": ["retour", "message", "aide"],
        "en train de": ["faire", "regarder", "travailler"],
      ]
    case .spanish:
      return [
        "estaré allí hacia": ["las", "el", "la"],
        "voy a estar": ["en", "allí", "aquí"],
        "en cuanto pueda": ["te", "lo", "me"],
        "por favor dime": ["si", "cuando", "qué"],
      ]
    default:
      return [:]
    }
  }
}
