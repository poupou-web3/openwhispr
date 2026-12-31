import { getSettings, useSettingsStore } from "../stores/settingsStore";
import { getASRModelOrganization } from "./localASROrganization";

export type LocalEngineResolution =
  | { kind: "ready" }
  | { kind: "tinyasr"; language: string }
  | { kind: "parakeet"; provider: "cohere" | "nvidia"; model: string }
  | { kind: "whisper"; model: string }
  | { kind: "none" };

interface ModelEntry {
  model: string;
  downloaded?: boolean;
}

interface TinyStatus {
  autoReady?: boolean;
  installedLanguages?: string[];
}

export interface LocalInventoryApi {
  listWhisperModels?: () => Promise<
    { success?: boolean; models?: ModelEntry[] } | null | undefined
  >;
  listParakeetModels?: () => Promise<
    { success?: boolean; models?: ModelEntry[] } | null | undefined
  >;
  tinyASRManage?: (action: string, language?: string) => Promise<TinyStatus | null | undefined>;
}

export interface LocalEngineSettings {
  useLocalWhisper?: boolean;
  localTranscriptionProvider?: string;
  whisperModel?: string;
  parakeetModel?: string;
  cohereModel?: string;
}

const PREFERRED_PARAKEET_MODELS = ["cohere-transcribe-2.0-nano", "openwhispr-ribbon-1"];

function downloadedIds(result: { models?: ModelEntry[] } | null | undefined): string[] {
  if (!result || !Array.isArray(result.models)) return [];
  return result.models.filter((entry) => entry?.downloaded === true).map((entry) => entry.model);
}

function isTinyInstalled(tinyRes: TinyStatus | null | undefined, lang: string): boolean {
  if (!tinyRes) return false;
  if (lang === "auto") return tinyRes.autoReady === true;
  return Array.isArray(tinyRes.installedLanguages) && tinyRes.installedLanguages.includes(lang);
}

export async function resolveInstalledLocalEngine({
  settings,
  tinyASRLanguage,
  api,
}: {
  settings: LocalEngineSettings;
  tinyASRLanguage: string | null | undefined;
  api: LocalInventoryApi | null | undefined;
}): Promise<LocalEngineResolution> {
  if (!settings.useLocalWhisper) {
    return { kind: "ready" };
  }
  const storedTiny = typeof tinyASRLanguage === "string" ? tinyASRLanguage.trim() : "";
  if (storedTiny && typeof api?.tinyASRManage !== "function") {
    return { kind: "ready" };
  }
  const hasAnyInventory =
    typeof api?.listWhisperModels === "function" ||
    typeof api?.listParakeetModels === "function" ||
    typeof api?.tinyASRManage === "function";
  if (!hasAnyInventory || !api) {
    return { kind: "ready" };
  }

  let tinyRes: TinyStatus | null | undefined;
  let whisperRes: { success?: boolean; models?: ModelEntry[] } | null | undefined;
  let parakeetRes: { success?: boolean; models?: ModelEntry[] } | null | undefined;

  if (storedTiny) {
    tinyRes = await api.tinyASRManage!("status", "fr").catch(() => undefined);
    if (isTinyInstalled(tinyRes, storedTiny)) {
      return { kind: "ready" };
    }
    [whisperRes, parakeetRes] = await Promise.all([
      typeof api.listWhisperModels === "function"
        ? api.listWhisperModels().catch(() => undefined)
        : Promise.resolve(undefined),
      typeof api.listParakeetModels === "function"
        ? api.listParakeetModels().catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
  } else {
    [whisperRes, parakeetRes, tinyRes] = await Promise.all([
      typeof api.listWhisperModels === "function"
        ? api.listWhisperModels().catch(() => undefined)
        : Promise.resolve(undefined),
      typeof api.listParakeetModels === "function"
        ? api.listParakeetModels().catch(() => undefined)
        : Promise.resolve(undefined),
      typeof api.tinyASRManage === "function"
        ? api.tinyASRManage("status", "fr").catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
  }

  const whisperModels = downloadedIds(whisperRes);
  const parakeetModels = downloadedIds(parakeetRes);
  const provider = settings.localTranscriptionProvider || "whisper";

  // Check if the currently configured standard model is already installed.
  // When storedTiny is stale, return the standard engine explicitly so callers clear the stale key.
  if (!storedTiny) {
    if (provider === "whisper") {
      if (typeof api.listWhisperModels !== "function") return { kind: "ready" };
      if (whisperModels.includes(settings.whisperModel || "base")) return { kind: "ready" };
    } else if (provider === "cohere") {
      if (typeof api.listParakeetModels !== "function") return { kind: "ready" };
      if (settings.cohereModel && parakeetModels.includes(settings.cohereModel)) {
        return { kind: "ready" };
      }
    } else if (provider === "nvidia") {
      if (typeof api.listParakeetModels !== "function") return { kind: "ready" };
      if (settings.parakeetModel && parakeetModels.includes(settings.parakeetModel)) {
        return { kind: "ready" };
      }
    }
  }

  // 1. Prefer Telegram TinyASR when installed.
  if (tinyRes?.autoReady) {
    return { kind: "tinyasr", language: "auto" };
  }
  if (Array.isArray(tinyRes?.installedLanguages) && tinyRes.installedLanguages.length > 0) {
    return { kind: "tinyasr", language: tinyRes.installedLanguages[0] };
  }

  // 2. If a stale TinyASR selection existed, keep the user's configured standard model when downloaded.
  if (storedTiny) {
    if (provider === "whisper" && whisperModels.includes(settings.whisperModel || "base")) {
      return { kind: "whisper", model: settings.whisperModel || "base" };
    }
    if (
      provider === "cohere" &&
      settings.cohereModel &&
      parakeetModels.includes(settings.cohereModel)
    ) {
      return { kind: "parakeet", provider: "cohere", model: settings.cohereModel };
    }
    if (
      provider === "nvidia" &&
      settings.parakeetModel &&
      parakeetModels.includes(settings.parakeetModel)
    ) {
      return { kind: "parakeet", provider: "nvidia", model: settings.parakeetModel };
    }
  }

  // 3. Prefer downloaded Cohere / Ribbon 1 / Parakeet models.
  if (parakeetModels.length > 0) {
    const preferred =
      PREFERRED_PARAKEET_MODELS.find((id) => parakeetModels.includes(id)) ?? parakeetModels[0];
    const org = getASRModelOrganization(preferred);
    return {
      kind: "parakeet",
      provider: org === "cohere" ? "cohere" : "nvidia",
      model: preferred,
    };
  }

  // 4. Fall back to any downloaded Whisper model.
  if (whisperModels.length > 0) {
    return { kind: "whisper", model: whisperModels[0] };
  }

  return { kind: "none" };
}

export function applyReconciledLocalEngine(
  resolution: LocalEngineResolution,
  deps?: {
    storage?: Pick<Storage, "setItem" | "removeItem"> | null;
    api?: LocalInventoryApi | null;
    store?: {
      setLocalTranscriptionProvider: (provider: "whisper" | "nvidia" | "cohere") => void;
      setCohereModel: (model: string) => void;
      setParakeetModel: (model: string) => void;
      setWhisperModel: (model: string) => void;
      setCloudTranscriptionForAllScopes: (settings: { useLocalWhisper: boolean }) => void;
    };
  }
): LocalEngineResolution {
  const storage = deps?.storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const api = deps?.api ?? (typeof window !== "undefined" ? window.electronAPI : null);
  const store = deps?.store ?? useSettingsStore.getState();

  if (resolution.kind === "tinyasr") {
    storage?.setItem("tinyASRLanguage", resolution.language);
    void api?.tinyASRManage?.("prewarm", resolution.language)?.catch(() => {});
    store.setCloudTranscriptionForAllScopes({ useLocalWhisper: true });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("tinyasr-selection-changed"));
    }
  } else if (resolution.kind === "parakeet") {
    storage?.removeItem("tinyASRLanguage");
    store.setLocalTranscriptionProvider(resolution.provider);
    if (resolution.provider === "cohere") store.setCohereModel(resolution.model);
    else store.setParakeetModel(resolution.model);
    store.setCloudTranscriptionForAllScopes({ useLocalWhisper: true });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("tinyasr-selection-changed"));
    }
  } else if (resolution.kind === "whisper") {
    storage?.removeItem("tinyASRLanguage");
    store.setLocalTranscriptionProvider("whisper");
    store.setWhisperModel(resolution.model);
    store.setCloudTranscriptionForAllScopes({ useLocalWhisper: true });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("tinyasr-selection-changed"));
    }
  } else if (resolution.kind === "none") {
    storage?.removeItem("tinyASRLanguage");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("tinyasr-selection-changed"));
    }
  }
  return resolution;
}

export async function reconcileInstalledLocalEngine(): Promise<LocalEngineResolution> {
  const tinyASRLanguage =
    typeof localStorage !== "undefined" ? localStorage.getItem("tinyASRLanguage") : null;
  const resolution = await resolveInstalledLocalEngine({
    settings: getSettings(),
    tinyASRLanguage,
    api: typeof window !== "undefined" ? window.electronAPI : null,
  });
  if (resolution.kind !== "ready") {
    applyReconciledLocalEngine(resolution);
  }
  return resolution;
}
