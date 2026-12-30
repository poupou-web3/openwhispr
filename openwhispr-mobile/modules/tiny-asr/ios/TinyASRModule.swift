import ExpoModulesCore
import Foundation

public final class TinyASRModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TinyASR")
    AsyncFunction("manage") { (action: String, language: String) async throws -> [String: Any] in
      #if canImport(CTinyASR)
      guard let id = Bundle.main.bundleIdentifier,
        let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + id),
        let preferences = UserDefaults(suiteName: "group." + id)
      else { throw TinySpeechError.unavailable }
      let store = TinyASRModels(root: container.appendingPathComponent("Library/Application Support/TinyASR"))
      let key = "tinyASRKeyboardLanguage"
      let vocabEnabledKey = "tinyASRUsePersonalVocab"
      let vocabKey = "tinyASRPersonalVocabulary"
      switch action {
      case "install":
        try await store.install(language)
      case "remove":
        if let current = preferences.string(forKey: key) {
          if language == "auto" && current == "auto" {
            throw TinySpeechError.unavailable
          }
          if language != "auto" && current != "auto",
             try TinyASRModels.pack(current) == TinyASRModels.pack(language) {
            throw TinySpeechError.unavailable
          }
        }
        try store.remove(language)
      case "select":
        if language.isEmpty {
          preferences.removeObject(forKey: key)
        } else if language == "auto" {
          guard store.detailedStatus().autoReady else { throw TinySpeechError.missingPack }
          preferences.set("auto", forKey: key)
        } else {
          guard store.status()[language] == 0 else { throw TinySpeechError.missingPack }
          preferences.set(language, forKey: key)
        }
      case "setVocabulary":
        let terms = language
          .split(separator: "\n")
          .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { $0.count >= 2 && $0.count <= 64 }
        preferences.set(Array(terms.prefix(200)), forKey: vocabKey)
        preferences.set(!terms.isEmpty, forKey: vocabEnabledKey)
      case "clearVocabulary":
        preferences.removeObject(forKey: vocabKey)
        preferences.set(false, forKey: vocabEnabledKey)
      case "status":
        break
      default:
        throw TinySpeechError.unavailable
      }
      var payload = store.detailedStatus().asDictionary()
      payload["selected"] = preferences.string(forKey: key) ?? ""
      payload["usePersonalVocabulary"] = preferences.bool(forKey: vocabEnabledKey)
      payload["vocabularyCount"] = (preferences.stringArray(forKey: vocabKey) ?? []).count
      return payload
      #else
      throw TinySpeechError.unavailable
      #endif
    }
  }
}
