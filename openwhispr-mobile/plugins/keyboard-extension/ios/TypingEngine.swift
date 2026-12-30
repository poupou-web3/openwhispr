import Foundation

/// Everything the keyboard needs to type in one language: the bundled lexicon, the
/// corrector over it, the session that follows the text, and the user's learned words.
/// Loading it maps the lexicon file and reads the small learned-words file; nothing else.
final class TypingEngine {
  let language: TypingLanguage
  let lexicon: TypingLexicon
  let corrector: Autocorrector
  let session: TypingSession
  let learnedWords: LearnedWordStore
  /// Names from Contacts (`setSystemEntries`).
  private(set) var systemWords: SupplementaryWords
  /// Opt-in personal dictionary shared across typing and speech (erasable, never logs conversations).
  private(set) var personalWords: SupplementaryWords
  let contextualPredictor: ContextualPredictor
  var useContextualPredictor: Bool {
    get { session.useContextualPredictor }
    set { session.useContextualPredictor = newValue }
  }

  /// `resources` holds lexicon-<language>.bin. `storage` is the App Group container, where
  /// learned words stay; nil keeps them in memory (no Full Access, tests).
  init?(language: TypingLanguage, layout: KeyLayoutKind, resources: URL, storage: URL?) {
    let file = resources.appendingPathComponent("lexicon-\(language.rawValue).bin")
    guard let lexicon = TypingLexicon(url: file), !lexicon.readingKeys else { return nil }
    self.language = language
    self.lexicon = lexicon
    systemWords = SupplementaryWords(folding: lexicon.foldsAccents)
    personalWords = SupplementaryWords(folding: lexicon.foldsAccents)
    corrector = Autocorrector(
      lexicon: lexicon, language: language, geometry: .nominal(language: language, layout: layout)
    )
    contextualPredictor = ContextualPredictor(language: language, corrector: corrector, resources: resources)
    learnedWords = LearnedWordStore(url: storage.map { TypingEngine.learnedWordsURL(in: $0, language: language) })
    session = TypingSession(corrector: corrector)
    session.learnedWords = learnedWords
    session.contextualPredictor = contextualPredictor
    // Enabled by default after beating 2-gram baseline across held-out EN, FR, and ES tests (< 0.05 ms p95).
    session.useContextualPredictor = true
    applyLearnedWords()
  }

  static func learnedWordsURL(in storage: URL, language: TypingLanguage) -> URL {
    storage.appendingPathComponent("keyboard-learned-words-\(language.rawValue).json")
  }

  /// Forgets every learned word, in this keyboard and on disk, for every language.
  @discardableResult
  func clearLearnedWords(storage: URL?) -> Bool {
    var cleared = learnedWords.removeAll()
    applyLearnedWords()
    guard let storage else { return cleared }
    for language in TypingLanguage.alphabetic where language != self.language {
      if !LearnedWordStore(url: Self.learnedWordsURL(in: storage, language: language)).removeAll() { cleared = false }
    }
    return cleared
  }

  func reloadLearnedWords() {
    learnedWords.reload()
    applyLearnedWords()
  }

  private func applyLearnedWords() {
    corrector.learned = systemWords
    corrector.keptAsTyped.removeAll()
    for word in learnedWords.words { corrector.learned.insert(word) }
    for word in learnedWords.keptAsTyped { corrector.keepAsTyped(word) }
    for word in personalVocabularyList {
      corrector.learned.insert(word)
    }
    corrector.setPersonalVocabulary(personalVocabularyList)
    contextualPredictor.setPersonalVocabulary(personalVocabularyList)
    session.reset()
  }

  private var personalVocabularyList: [String] = []

  /// Applies an opt-in, erasable personal dictionary (e.g. ClickHouse, Bubblemaps, ÖTILLÖ).
  /// Passing an empty list immediately removes all personal entries from typing & predictions.
  func setPersonalVocabulary(_ words: [String]) {
    var seen = Set<String>()
    var cleaned: [String] = []
    personalWords = SupplementaryWords(folding: lexicon.foldsAccents)
    for raw in words {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard trimmed.count >= 2, trimmed.count <= 64 else { continue }
      let key = trimmed.lowercased()
      guard seen.insert(key).inserted else { continue }
      cleaned.append(trimmed)
      personalWords.insert(trimmed)
    }
    personalVocabularyList = cleaned
    applyLearnedWords()
  }

  /// iOS text replacements ("omw" → "On my way!") and names from Contacts, from UILexicon:
  /// (what the user types, what it stands for). An entry that stands for itself is a name
  /// the keyboard should know; any other is a replacement.
  func setSystemEntries(_ entries: [(input: String, replacement: String)]) {
    var replacements: [String: String] = [:]
    for entry in entries {
      if entry.input.lowercased() == entry.replacement.lowercased() {
        // Single words only: the corrector looks words up one at a time.
        if !entry.replacement.contains(" ") {
          systemWords.insert(entry.replacement)
          corrector.learned.insert(entry.replacement)
        }
      } else {
        replacements[entry.input.lowercased()] = entry.replacement
      }
    }
    session.replacements = replacements
  }
}
