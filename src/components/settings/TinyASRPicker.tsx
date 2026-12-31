import React, { useEffect, useState } from "react";
import { TINY_ASR_LANGUAGES } from "../../models/ModelRegistry";
import { useSettingsStore } from "../../stores/settingsStore";
import { Button } from "../ui/button";

type TinyStatus = {
  remainingMB: Record<string, number>;
  installedBytes?: number;
  installedLanguages?: string[];
  autoReady?: boolean;
};

export function TinyASRPicker() {
  const [selected, setSelected] = useState(() => localStorage.getItem("tinyASRLanguage") || "");
  const [usePersonalVocab, setUsePersonalVocab] = useState(
    () => localStorage.getItem("tinyASRUsePersonalVocab") === "1"
  );
  const [status, setStatus] = useState<TinyStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const choose = (language: string) => {
    if (language) {
      localStorage.setItem("tinyASRLanguage", language);
      useSettingsStore.getState().setCloudTranscriptionForAllScopes({ useLocalWhisper: true });
      void manage("prewarm", language);
    } else {
      localStorage.removeItem("tinyASRLanguage");
      void manage("unload", "fr");
    }
    setSelected(language);
    window.dispatchEvent(new Event("tinyasr-selection-changed"));
  };

  async function manage(
    action: "status" | "install" | "remove" | "prewarm" | "unload",
    language = "fr"
  ) {
    setBusy(true);
    setError(false);
    try {
      const result = await window.electronAPI.tinyASRManage(action, language);
      if (result && "remainingMB" in result) {
        setStatus(result);
        const installed = result.installedLanguages ?? [];
        const current = localStorage.getItem("tinyASRLanguage") || "";
        const currentValid =
          !current ||
          (current === "auto" ? result.autoReady === true : installed.includes(current));
        if (!currentValid) {
          const repaired = result.autoReady ? "auto" : (installed[0] ?? "");
          if (repaired) localStorage.setItem("tinyASRLanguage", repaired);
          else localStorage.removeItem("tinyASRLanguage");
          setSelected(repaired);
          window.dispatchEvent(new Event("tinyasr-selection-changed"));
        } else if (action === "install" && (!selected || language === "auto")) {
          const next = result.autoReady && language === "auto" ? "auto" : language;
          localStorage.setItem("tinyASRLanguage", next);
          useSettingsStore.getState().setCloudTranscriptionForAllScopes({ useLocalWhisper: true });
          setSelected(next);
          window.dispatchEvent(new Event("tinyasr-selection-changed"));
          void window.electronAPI.tinyASRManage("prewarm", next).catch(() => {});
        }
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void manage("status");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const sync = () => setSelected(localStorage.getItem("tinyASRLanguage") || "");
    const onStorage = (event: StorageEvent) => {
      if (event.key === "tinyASRLanguage") sync();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("tinyasr-selection-changed", sync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("tinyasr-selection-changed", sync);
    };
  }, []);

  if (!status && !selected) return null;

  const togglePersonalVocab = () => {
    const next = !usePersonalVocab;
    setUsePersonalVocab(next);
    if (next) localStorage.setItem("tinyASRUsePersonalVocab", "1");
    else localStorage.removeItem("tinyASRUsePersonalVocab");
  };

  const sizes = status?.remainingMB || null;
  const installedMB = ((status?.installedBytes || 0) / 1_000_000).toFixed(1);
  const packOf = (lang: string) => (lang === "fr" ? "fr-de" : "en-es-it-pt");
  const installedPackCount = new Set((status?.installedLanguages ?? []).map(packOf)).size;

  return (
    <section className="space-y-3 rounded-lg border border-default p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">TinyASR · offline shortcut dictation</h3>
            {selected && (
              <span className="rounded-full bg-brand-solid/10 px-2 py-0.5 text-[11px] font-medium text-brand-solid">
                Active · {selected === "auto" ? "Auto (TinyLID)" : selected.toUpperCase()}
              </span>
            )}
          </div>
          <p className="text-xs text-secondary">
            Runs locally in a resident helper with zero network requests during dictation. Raw audio
            stays in memory only, history is disabled, and clipboard contents are preserved on
            fallback paste.
          </p>
        </div>
        {status && (status.installedBytes || 0) > 0 && (
          <span className="shrink-0 text-xs text-secondary">{installedMB} MB on disk</span>
        )}
      </div>

      {selected && (
        <Button size="sm" variant="outline" onClick={() => choose("")}>
          Use standard local model
        </Button>
      )}

      {sizes &&
        TINY_ASR_LANGUAGES.map(({ code, name, pack }) => {
          const missingMB = sizes[code] ?? 0;
          const missing = missingMB > 0;
          if (code === "auto" && installedPackCount < 2) {
            return (
              <div className="flex items-center gap-2 text-xs text-secondary" key={code}>
                <span className="flex-1">
                  {name} — install both French and English/Spanish packs to enable automatic
                  detection
                </span>
              </div>
            );
          }
          if (missing && code === "es") return null;
          const inUse =
            selected === code ||
            (selected === "auto" && pack !== "tinylid") ||
            (code !== "auto" &&
              selected !== "auto" &&
              TINY_ASR_LANGUAGES.some((item) => item.code === selected && item.pack === pack));
          const displayName =
            missing && code === "en"
              ? "English + Spanish (shared pack)"
              : code === "auto"
                ? "Auto (TinyLID)"
                : name;
          const deleteLabel =
            code === "fr"
              ? "Delete French"
              : code === "auto"
                ? "Delete TinyLID"
                : "Delete English + Spanish";
          return (
            <div className="flex items-center gap-2" key={code}>
              <span className="flex-1">{displayName}</span>
              {missing ? (
                <Button size="sm" disabled={busy} onClick={() => void manage("install", code)}>
                  Download {missingMB.toFixed(2)} MB
                </Button>
              ) : (
                <>
                  {!inUse && code !== "es" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void manage("remove", code)}
                    >
                      {deleteLabel}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || selected === code}
                    onClick={() => choose(code)}
                  >
                    {selected === code ? "Active" : "Use"}
                  </Button>
                </>
              )}
            </div>
          );
        })}

      <div className="flex items-center justify-between gap-2 border-t border-default pt-2 text-xs">
        <label className="flex items-center gap-2 text-secondary">
          <input type="checkbox" checked={usePersonalVocab} onChange={togglePersonalVocab} />
          Opt-in: apply local personal dictionary to TinyASR transcripts
        </label>
        {usePersonalVocab && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              localStorage.removeItem("tinyASRUsePersonalVocab");
              setUsePersonalVocab(false);
            }}
          >
            Disable &amp; clear
          </Button>
        )}
      </div>

      {busy && <p role="status">Updating TinyASR models…</p>}
      {(error || (!busy && !sizes)) && (
        <p role="alert">TinyASR unavailable. Check your build or retry the download.</p>
      )}
    </section>
  );
}
