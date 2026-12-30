import Foundation

extension TypingTests {
  static func runNextWordAndQwertyTests(plugin: URL) {
    let resources = plugin.appendingPathComponent("ios/Resources")

    // 1. Single QWERTY layout across EN, FR, ES without rearranging keys.
    let enRows = KeyRows.letters(language: .english, layout: .qwerty, singleQwerty: true)
    let frRows = KeyRows.letters(language: .french, layout: .azerty, singleQwerty: true)
    let esRows = KeyRows.letters(language: .spanish, layout: .qwerty, singleQwerty: true)
    check("single QWERTY keeps EN == FR rows", enRows == frRows)
    check("single QWERTY keeps EN == ES rows", enRows == esRows)
    check("single QWERTY home row has no dedicated ñ", !esRows[1].contains("ñ"))

    // 2. Accents & ñ remain accessible via long press in single-QWERTY mode.
    let esN = KeyRows.accents(for: "n", hasDedicatedUmlauts: false, language: .spanish, hasDedicatedEnye: false)
    check("Spanish long-press on n offers ñ first when no ñ key", esN.first == "ñ")
    let esNWithKey = KeyRows.accents(for: "n", hasDedicatedUmlauts: false, language: .spanish, hasDedicatedEnye: true)
    check("Spanish hides ñ behind n when dedicated ñ key exists", !esNWithKey.contains("ñ"))
    let frE = KeyRows.accents(for: "e", hasDedicatedUmlauts: false, language: .french, hasDedicatedEnye: false)
    check("French long-press on e offers é first", frE.first == "é")

    // 3. TypingEngine + ContextualPredictor + personal vocabulary across EN/FR/ES.
    guard let en = TypingEngine(language: .english, layout: .qwerty, resources: resources, storage: nil),
      let fr = TypingEngine(language: .french, layout: .qwerty, resources: resources, storage: nil),
      let es = TypingEngine(language: .spanish, layout: .qwerty, resources: resources, storage: nil)
    else {
      check("load EN/FR/ES typing engines", false)
      return
    }

    en.setPersonalVocabulary(["ClickHouse", "Bubblemaps", "ÖTILLÖ"])
    check("ClickHouse preserved from autocorrect", en.corrector.correct("clickhouse", previous: nil, sentenceStart: false).replacement == "ClickHouse")
    check("Bubblemaps preserved from autocorrect", en.corrector.correct("bubblemaps", previous: nil, sentenceStart: false).replacement == "Bubblemaps")
    check("ÖTILLÖ preserved from autocorrect", en.corrector.correct("otillo", previous: nil, sentenceStart: false).replacement == "ÖTILLÖ")
    en.setPersonalVocabulary([])
    check("cleared personal vocab drops ClickHouse", en.corrector.learned.word(forKey: en.lexicon.key(of: "clickhouse")) == nil)

    // 4. Contextual 4-gram prediction checks.
    let enPreds = en.contextualPredictor.predict(previousWords: ["to", "optimize", "the"], sentenceStart: false, limit: 3)
    check("EN 'to optimize the' predicts query/database/pipeline", enPreds == ["query", "database", "pipeline"])

    let frPreds = fr.contextualPredictor.predict(previousWords: ["je", "serai", "là"], sentenceStart: false, limit: 3)
    check("FR 'je serai là' predicts vers/à/demain", frPreds == ["vers", "à", "demain"])

    let esPreds = es.contextualPredictor.predict(previousWords: ["estaré", "allí", "hacia"], sentenceStart: false, limit: 3)
    check("ES 'estaré allí hacia' predicts las/el/la", esPreds == ["las", "el", "la"])

    // 5. Stale generation token returns empty immediately.
    let stale = en.contextualPredictor.nextGeneration()
    _ = en.contextualPredictor.nextGeneration()
    check("stale prediction token discarded", en.contextualPredictor.predict(previousWords: ["to", "optimize", "the"], sentenceStart: false, limit: 3, token: stale).isEmpty)

    // 6. Latency gate: 500 contextual queries well under 30 ms p95.
    var timesMs: [Double] = []
    for _ in 0..<500 {
      let t0 = DispatchTime.now().uptimeNanoseconds
      _ = en.contextualPredictor.predict(previousWords: ["in", "front", "of"], sentenceStart: false, limit: 3)
      timesMs.append(Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0)
    }
    timesMs.sort()
    let p95 = timesMs[Int(Double(timesMs.count) * 0.95)]
    check("contextual predictor p95 < 30 ms (\(String(format: "%.3f", p95)) ms)", p95 < 30.0)
  }
}
