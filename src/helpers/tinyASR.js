const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { isFromWindow } = require("./ipcSender");

const LANGUAGES = new Set(["fr", "en", "es", "auto"]);
const OVERRIDE_LANGUAGES = new Set(["fr", "en", "es"]);
const MANAGE_ACTIONS = new Set(["status", "install", "remove", "prewarm", "unload"]);
const MAX_SECONDS = 240;
const MAX_CHUNK_BYTES = 32_000;
const MAX_VOCAB_TERMS = 200;
const MAX_VOCAB_TERM_LEN = 64;
const IDLE_UNLOAD_MS = 5 * 60 * 1000;
const MAX_LINE_BYTES = 512 * 1024;
const TINY_ASSETS = {
  vad: {
    file: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13-silero_vad.onnx",
    bytes: 1_936_861,
  },
  french: {
    file: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226-fr-de.tzf",
    bytes: 32_274_593,
  },
  latin: {
    file: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20-en-es-it-pt.tzf",
    bytes: 32_201_841,
  },
  lid: {
    file: "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876-tinylid.bin",
    bytes: 3_877_996,
  },
};

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

// Extracts mono 16 kHz PCM16 directly from a RIFF/WAVE buffer; returns null if conversion is needed.
function extractPcm16FromWav(input) {
  const buf = toBuffer(input);
  if (!buf || buf.length < 44) return null;
  if (
    buf.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buf.subarray(8, 12).toString("ascii") !== "WAVE"
  ) {
    return null;
  }
  let offset = 12;
  let fmtOk = false;
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString("ascii");
    const size = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (id === "fmt " && size >= 16 && offset + 16 <= buf.length) {
      const audioFormat = buf.readUInt16LE(offset);
      const channels = buf.readUInt16LE(offset + 2);
      const sampleRate = buf.readUInt32LE(offset + 4);
      const bitsPerSample = buf.readUInt16LE(offset + 14);
      fmtOk = audioFormat === 1 && channels === 1 && sampleRate === 16000 && bitsPerSample === 16;
    } else if (id === "data") {
      if (!fmtOk) return null;
      const end = Math.min(offset + size, buf.length);
      return buf.subarray(offset, offset + ((end - offset) & ~1));
    }
    offset += size + (size & 1);
  }
  return null;
}

function convertAudioWithFfmpeg(audioBuffer, ffmpegPath, signal) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error("FFmpeg not available for TinyASR audio conversion"));
      return;
    }
    if (signal?.aborted) {
      reject(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      return;
    }
    const child = spawn(
      ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-ar",
        "16000",
        "-ac",
        "1",
        "-f",
        "s16le",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "ignore"] }
    );
    const chunks = [];
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.("abort", onAbort);
      fn(val);
    };
    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish(reject, Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stdin.on("error", () => {});
    child.once("error", (err) => finish(reject, err));
    child.once("close", (code) => {
      if (code !== 0) {
        finish(reject, new Error("FFmpeg conversion failed for TinyASR"));
        return;
      }
      const out = Buffer.concat(chunks);
      finish(resolve, out.subarray(0, out.length & ~1));
    });
    child.stdin.end(audioBuffer);
  });
}

function sanitizeVocabulary(terms) {
  if (!Array.isArray(terms)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of terms) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length < 2 || trimmed.length > MAX_VOCAB_TERM_LEN) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_VOCAB_TERMS) break;
  }
  return out;
}

// Legacy one-shot launcher retained for standalone CLI usage and compatibility tests.
// Only an explicit finish may write the odd-byte commit marker.
function launch(binary, directory, action, language, spawnProcess = spawn) {
  const child = spawnProcess(binary, [action, directory, language], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  let output = "";
  let ended = false;
  let timer;
  const cancel = () => {
    ended = true;
    child.kill("SIGKILL");
  };
  const result = new Promise((resolve, reject) => {
    timer = setTimeout(cancel, (action === "install" ? 600 : MAX_SECONDS + 30) * 1000);
    child.once("error", reject);
    child.stdin.on("error", cancel);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > MAX_LINE_BYTES) cancel();
    });
    child.once("close", (code) => {
      try {
        if (code !== 0) throw new Error("TinyASR helper failed");
        resolve(JSON.parse(output));
      } catch (error) {
        reject(error);
      }
    });
  }).finally(() => clearTimeout(timer));
  return {
    result,
    cancel,
    write(bytes) {
      if (
        ended ||
        !(bytes instanceof ArrayBuffer) ||
        !bytes.byteLength ||
        bytes.byteLength % 2 ||
        bytes.byteLength > MAX_CHUNK_BYTES ||
        child.stdin.writableLength > 1024 * 1024
      ) {
        cancel();
        throw new Error("Invalid TinyASR stream");
      }
      child.stdin.write(Buffer.from(bytes));
    },
    finish() {
      if (ended) throw new Error("TinyASR already stopped");
      ended = true;
      child.stdin.end(Buffer.from([0xff]));
      clearTimeout(timer);
      timer = setTimeout(cancel, 15000);
      return result;
    },
  };
}

class TinyASRManager {
  constructor({
    binary,
    directory,
    spawnProcess = spawn,
    clipboardManager = null,
    getDictionary = null,
    textEditMonitor = null,
    windows = null,
    ownPid = process.pid,
    idleUnloadMs = IDLE_UNLOAD_MS,
  }) {
    this.binary = binary;
    this.directory = directory;
    this.spawnProcess = spawnProcess;
    this.clipboardManager = clipboardManager;
    this.getDictionary = getDictionary;
    this.textEditMonitor = textEditMonitor;
    this.windows = windows;
    this.ownPid = ownPid;
    this.idleUnloadMs = idleUnloadMs;

    this.child = null;
    this.stdoutBuffer = "";
    this.pending = new Map();
    this.current = null;
    this.retainedSessionId = null;
    this.idleTimer = null;
    this.modifying = false;
    this.disposed = false;
    this.activeBytes = 0;
    this.lastCancelled = null;
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _scheduleIdleUnload() {
    this._clearIdleTimer();
    if (this.disposed || this.current || this.modifying || !this.child || this.idleUnloadMs <= 0) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.current && !this.modifying && this.child) {
        this._send({ cmd: "unload" }, 5000).catch(() => {});
      }
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }

  _ensureChild() {
    if (this.disposed) throw new Error("TinyASR manager disposed");
    if (this.child && !this.child.killed) return this.child;
    const child = this.spawnProcess(this.binary, ["serve", this.directory], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child = child;
    this.stdoutBuffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this._onData(child, chunk));
    child.stdin.on("error", () =>
      this._teardownChild(child, new Error("TinyASR helper pipe closed"))
    );
    child.once("error", (err) => this._teardownChild(child, err));
    child.once("close", () => this._teardownChild(child, new Error("TinyASR helper exited")));
    return child;
  }

  _onData(child, chunk) {
    if (this.child !== child) return;
    this.stdoutBuffer += chunk;
    if (this.stdoutBuffer.length > MAX_LINE_BYTES * 2) {
      this._teardownChild(child, new Error("TinyASR helper output exceeded limit"));
      return;
    }
    let newlineIndex;
    while ((newlineIndex = this.stdoutBuffer.indexOf("\n")) !== -1) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const reqId = message.reqId;
      const entry = reqId ? this.pending.get(reqId) : null;
      if (!entry) continue;
      this.pending.delete(reqId);
      clearTimeout(entry.timer);
      if (message.ok === false) {
        entry.reject(new Error(message.error || "TinyASR helper failed"));
      } else {
        entry.resolve(message);
      }
    }
  }

  _teardownChild(child, error) {
    if (this.child !== child) return;
    this.child = null;
    this._clearIdleTimer();
    this.stdoutBuffer = "";
    try {
      child.kill("SIGKILL");
    } catch {
      // Already exited
    }
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    if (this.current) {
      const active = this.current;
      this.current = null;
      active.cleanup();
    }
    this.retainedSessionId = null;
  }

  _send(payload, timeoutMs = 30_000) {
    const child = this._ensureChild();
    const reqId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error("TinyASR helper timed out"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        child.stdin.write(JSON.stringify({ ...payload, reqId }) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err);
      }
    });
  }

  _sendChunk(sessionId, buffer) {
    if (!this.child || this.child.killed) throw new Error("TinyASR helper not running");
    if (this.child.stdin.writableLength > 4 * 1024 * 1024) {
      throw new Error("TinyASR input backpressure exceeded");
    }
    this.child.stdin.write(
      JSON.stringify({
        cmd: "chunk",
        sessionId,
        pcmBase64: buffer.toString("base64"),
      }) + "\n"
    );
  }

  _resolveVocabulary(usePersonalVocabulary) {
    if (usePersonalVocabulary !== true || typeof this.getDictionary !== "function") return [];
    try {
      return sanitizeVocabulary(this.getDictionary());
    } catch {
      return [];
    }
  }

  _presentAsset(assetKey) {
    const asset = TINY_ASSETS[assetKey];
    if (!asset || !this.directory) return false;
    try {
      const stat = fs.statSync(path.join(this.directory, asset.file));
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  }

  getInstalledStatus() {
    const hasVad = this._presentAsset("vad");
    const hasFr = this._presentAsset("french");
    const hasLatin = this._presentAsset("latin");
    const hasLid = this._presentAsset("lid");
    const installedLanguages = hasVad
      ? [...(hasFr ? ["fr"] : []), ...(hasLatin ? ["en", "es"] : [])]
      : [];
    const remainingBytes = (keys) =>
      keys.reduce((sum, key) => (this._presentAsset(key) ? sum : sum + TINY_ASSETS[key].bytes), 0);
    const remainingMB = {
      fr: remainingBytes(["vad", "french"]) / 1_000_000,
      en: remainingBytes(["vad", "latin"]) / 1_000_000,
      es: remainingBytes(["vad", "latin"]) / 1_000_000,
      auto: remainingBytes(["vad", "lid"]) / 1_000_000,
    };
    const installedBytes = Object.keys(TINY_ASSETS).reduce((sum, key) => {
      try {
        const stat = fs.statSync(path.join(this.directory, TINY_ASSETS[key].file));
        return stat.isFile() ? sum + stat.size : sum;
      } catch {
        return sum;
      }
    }, 0);
    return {
      remainingMB,
      installedBytes,
      installedLanguages,
      autoReady: hasVad && hasLid && hasFr && hasLatin,
    };
  }

  getInstalledLanguageHint(preferred) {
    if (!this.binary || !fs.existsSync(this.binary) || !this._presentAsset("vad")) return null;
    const hasFr = this._presentAsset("french");
    const hasLatin = this._presentAsset("latin");
    const hasLid = this._presentAsset("lid");
    if (!hasFr && !hasLatin) return null;
    const base = typeof preferred === "string" ? preferred.toLowerCase().split(/[-_]/)[0] : "";
    if (base === "fr" && hasFr) return "fr";
    if ((base === "en" || base === "es") && hasLatin) return base;
    if (hasFr && hasLatin && hasLid) return "auto";
    if (hasFr) return "fr";
    if (hasLatin) return "en";
    return null;
  }

  async transcribeAudioBuffer(audioBuffer, { language, ffmpegPath, signal } = {}) {
    const lang = this.getInstalledLanguageHint(language);
    if (!lang) throw new Error("No TinyASR language pack installed");
    const raw = toBuffer(audioBuffer);
    if (!raw || raw.length === 0) {
      return { success: true, text: "", source: "tinyasr", model: `tinyasr-${lang}` };
    }
    const pcm = extractPcm16FromWav(raw) ?? (await convertAudioWithFfmpeg(raw, ffmpegPath, signal));
    const evenPcm = pcm.subarray(0, pcm.length & ~1);
    if (evenPcm.length === 0) {
      return { success: true, text: "", source: "tinyasr", model: `tinyasr-${lang}` };
    }
    if (signal?.aborted) {
      throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
    }
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(this.binary, ["transcribe", this.directory, lang], {
        stdio: ["pipe", "pipe", "ignore"],
      });
      let output = "";
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
        fn(value);
      };
      const onAbort = () => {
        try {
          child.kill("SIGKILL");
        } catch {}
        finish(reject, Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      };
      const timer = setTimeout(
        () => {
          try {
            child.kill("SIGKILL");
          } catch {}
          finish(reject, new Error("TinyASR transcription timed out"));
        },
        (MAX_SECONDS + 30) * 1000
      );
      timer.unref?.();
      signal?.addEventListener?.("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.length > MAX_LINE_BYTES) {
          try {
            child.kill("SIGKILL");
          } catch {}
          finish(reject, new Error("TinyASR output exceeded limit"));
        }
      });
      child.stdin.on("error", () => {});
      child.once("error", (err) => finish(reject, err));
      child.once("close", (code) => {
        if (code !== 0) {
          finish(reject, new Error("TinyASR helper failed"));
          return;
        }
        try {
          const parsed = JSON.parse(output);
          const detected = parsed.detectedLanguage || lang;
          finish(resolve, {
            success: true,
            text: typeof parsed.text === "string" ? parsed.text.trim() : "",
            source: "tinyasr",
            model: `tinyasr-${detected}`,
          });
        } catch (err) {
          finish(reject, err);
        }
      });
      for (let off = 0; off < evenPcm.length; off += MAX_CHUNK_BYTES) {
        child.stdin.write(evenPcm.subarray(off, Math.min(off + MAX_CHUNK_BYTES, evenPcm.length)));
      }
      child.stdin.end();
    });
  }

  async manage(action, language, { policy } = {}) {
    if (!MANAGE_ACTIONS.has(action)) throw new Error("Invalid TinyASR action");
    if (action !== "status" && action !== "unload" && !LANGUAGES.has(language)) {
      throw new Error("Invalid TinyASR language");
    }
    if (this.modifying) {
      if (action === "status") return this.getInstalledStatus();
      throw new Error("TinyASR management already in progress");
    }
    this.modifying = true;
    this._clearIdleTimer();
    let lease = null;
    try {
      if (action === "install" && policy) {
        lease = await policy.authorize("transcription", "tinyasr");
      }
      if (action === "unload") {
        if (this.child) await this._send({ cmd: "unload" }, 5000);
        return { ok: true };
      }
      const timeoutMs = action === "install" ? 600_000 : action === "prewarm" ? 30_000 : 15_000;
      const result = await this._send({ cmd: action, language }, timeoutMs);
      if (action === "remove" || action === "install") {
        this.retainedSessionId = null;
      }
      return result;
    } finally {
      this.modifying = false;
      if (lease) policy.release(lease);
      this._scheduleIdleUnload();
    }
  }

  async startSession(sessionId, language, options = {}, { policy, sender } = {}) {
    if (!LANGUAGES.has(language) || typeof sessionId !== "string" || !sessionId || this.current) {
      throw new Error("TinyASR unavailable");
    }
    this._clearIdleTimer();
    const lease = policy ? await policy.authorize("transcription", "tinyasr") : null;
    const onAbort = () => this.cancelSession(sessionId);
    const onDestroy = () => this.cancelSession(sessionId);
    const cleanup = () => {
      sender?.off?.("destroyed", onDestroy);
      lease?.signal?.removeEventListener("abort", onAbort);
      if (lease && policy) policy.release(lease);
      this._scheduleIdleUnload();
    };
    try {
      if (lease && policy) policy.assertCurrent(lease);
      if (this.current || sender?.isDestroyed?.()) {
        throw new Error("Stale TinyASR start");
      }
      const vocabulary = this._resolveVocabulary(options.usePersonalVocabulary === true);
      const retainForRetry = options.retainForRetry !== false;
      this.current = {
        id: sessionId,
        lease,
        usePersonalVocabulary: options.usePersonalVocabulary === true,
        cleanup,
      };
      this.activeBytes = 0;
      this.retainedSessionId = null;
      this.lastCancelled = null;
      sender?.once?.("destroyed", onDestroy);
      lease?.signal?.addEventListener("abort", onAbort, { once: true });
      await this._send(
        {
          cmd: "start",
          sessionId,
          language,
          vocabulary,
          retainForRetry,
          ownPid: this.ownPid,
          fallbackTargetPid: this.textEditMonitor?.lastTargetPid || null,
        },
        30_000
      );
      return true;
    } catch (error) {
      if (this.current?.id === sessionId) {
        this.current = null;
        this.cancelSession(sessionId);
      }
      cleanup();
      throw error;
    }
  }

  pushChunk(sessionId, bytes) {
    if (!this.current || this.current.id !== sessionId) return false;
    if (
      !(bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) ||
      bytes.byteLength === 0 ||
      bytes.byteLength % 2 !== 0 ||
      bytes.byteLength > MAX_CHUNK_BYTES
    ) {
      this.cancelSession(sessionId, "invalid_audio");
      return false;
    }
    this.activeBytes += bytes.byteLength;
    if (this.activeBytes > MAX_SECONDS * 16_000 * 2) {
      this.cancelSession(sessionId, "max_duration");
      return false;
    }
    const buf =
      bytes instanceof ArrayBuffer
        ? Buffer.from(bytes)
        : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
      this._sendChunk(sessionId, buf);
      return true;
    } catch {
      this.cancelSession(sessionId, "audio_backpressure");
      return false;
    }
  }

  async validateDestination(sessionId) {
    if (!this.child) return false;
    try {
      const res = await this._send({ cmd: "validate", sessionId }, 3000);
      return res.ok === true;
    } catch {
      return false;
    }
  }

  async _maybeFallbackPaste(sessionId, result) {
    if (!result || result.inserted || !result.fallbackAllowed || !result.text) return result;
    if (!this.clipboardManager?.pasteText) return result;
    try {
      if (process.platform === "darwin") {
        const mainWindow = this.windows?.mainWindow;
        const hideFocusedOverlay = async () => {
          if (mainWindow && !mainWindow.isDestroyed?.() && mainWindow.isFocused?.()) {
            mainWindow.hide();
            await new Promise((resolve) => setTimeout(resolve, 120));
            mainWindow.showInactive();
          }
        };
        const targetPid = result.targetPid || this.textEditMonitor?.lastTargetPid || null;
        if (targetPid && targetPid !== this.ownPid && this.textEditMonitor?.activatePid) {
          const activated = await this.textEditMonitor.activatePid(targetPid).catch(() => false);
          if (!activated) await hideFocusedOverlay();
        } else {
          await hideFocusedOverlay();
        }
      }
      const pasteResult = await this.clipboardManager.pasteText(result.text, {
        restoreClipboard: true,
        transientTranscript: true,
        raw: true,
        silentAccessibilityCheck: true,
        validateTarget: () => this.validateDestination(sessionId),
      });
      if (pasteResult?.pasted !== false) {
        return {
          ...result,
          inserted: true,
          method: "clipboard_paste",
          fallbackAllowed: false,
          reason: undefined,
        };
      }
      return {
        ...result,
        inserted: false,
        reason:
          pasteResult?.reason === "accessibility-missing"
            ? "accessibility_denied"
            : pasteResult?.reason || "paste_failed",
      };
    } catch (error) {
      return {
        ...result,
        inserted: false,
        reason:
          error?.code === "PASTE_TARGET_CHANGED"
            ? "target_changed"
            : error?.code === "ACCESSIBILITY_PERMISSION_REQUIRED"
              ? "accessibility_denied"
              : "paste_failed",
      };
    }
  }

  async finishSession(sessionId, commit, { policy } = {}) {
    if (!this.current || this.current.id !== sessionId) {
      if (commit === true && this.lastCancelled?.id === sessionId) {
        const reason = this.lastCancelled.reason;
        this.lastCancelled = null;
        return { text: "", inserted: false, reason, candidates: [] };
      }
      return null;
    }
    const active = this.current;
    this.current = null;
    try {
      if (commit !== true) {
        await this._send({ cmd: "cancel", sessionId }, 5000).catch(() => {});
        return null;
      }
      if (active.lease && policy) policy.assertCurrent(active.lease);
      let result = await this._send({ cmd: "finish", sessionId, commit: true }, 30_000);
      result = await this._maybeFallbackPaste(sessionId, result);
      if (result.canRetry && !result.inserted) {
        this.retainedSessionId = sessionId;
      } else {
        this.retainedSessionId = null;
        await this._send({ cmd: "discard", sessionId }, 3000).catch(() => {});
      }
      return {
        text: result.text || "",
        inserted: result.inserted === true,
        method: result.method,
        reason: result.reason,
        detectedLanguage: result.detectedLanguage,
        confidence: result.confidence,
        uncertain: result.uncertain === true,
        canRetry: this.retainedSessionId === sessionId,
        candidates: result.candidates || [],
        decodeMs: result.decodeMs,
        warm: result.warm === true,
      };
    } finally {
      active.cleanup();
    }
  }

  async retrySession(sessionId, overrideLanguage, options = {}, { policy } = {}) {
    if (!OVERRIDE_LANGUAGES.has(overrideLanguage)) throw new Error("Invalid TinyASR language");
    if (!this.retainedSessionId || this.retainedSessionId !== sessionId) {
      throw new Error("No retained TinyASR buffer");
    }
    this._clearIdleTimer();
    const lease = policy ? await policy.authorize("transcription", "tinyasr") : null;
    try {
      if (lease && policy) policy.assertCurrent(lease);
      const vocabulary = this._resolveVocabulary(options.usePersonalVocabulary === true);
      let result = await this._send(
        {
          cmd: "retry",
          sessionId,
          language: overrideLanguage,
          vocabulary,
        },
        30_000
      );
      if (lease && policy) policy.assertCurrent(lease);
      result = await this._maybeFallbackPaste(sessionId, result);
      if (result.inserted) {
        this.retainedSessionId = null;
        await this._send({ cmd: "discard", sessionId }, 3000).catch(() => {});
      }
      return {
        text: result.text || "",
        inserted: result.inserted === true,
        method: result.method,
        reason: result.reason,
        detectedLanguage: result.detectedLanguage || overrideLanguage,
        uncertain: result.uncertain === true,
        canRetry: this.retainedSessionId === sessionId,
        candidates: result.candidates || [],
        decodeMs: result.decodeMs,
        warm: result.warm === true,
      };
    } finally {
      if (lease && policy) policy.release(lease);
      this._scheduleIdleUnload();
    }
  }

  async discardSession(sessionId) {
    if (!sessionId || this.retainedSessionId === sessionId) {
      this.retainedSessionId = null;
    }
    if (this.child) {
      await this._send({ cmd: "discard", sessionId }, 3000).catch(() => {});
    }
    this._scheduleIdleUnload();
    return true;
  }

  cancelSession(sessionId, reason = null) {
    if (this.current && this.current.id === sessionId) {
      const active = this.current;
      this.current = null;
      if (reason) this.lastCancelled = { id: sessionId, reason };
      if (this.child) {
        this._send({ cmd: "cancel", sessionId }, 3000).catch(() => {});
      }
      active.cleanup();
    } else if (this.retainedSessionId === sessionId) {
      this.retainedSessionId = null;
      if (this.child) {
        this._send({ cmd: "cancel", sessionId }, 3000).catch(() => {});
      }
    }
  }

  restartForSleep() {
    if (this.child) {
      this._teardownChild(this.child, new Error("TinyASR reset after sleep"));
    }
  }

  dispose() {
    this.disposed = true;
    this._clearIdleTimer();
    if (this.child) {
      this._teardownChild(this.child, new Error("TinyASR manager disposed"));
    }
  }
}

function registerTinyASR({
  app,
  ipcMain,
  windows,
  policy,
  clipboardManager = null,
  powerMonitor = null,
  databaseManager = null,
  textEditMonitor = null,
  ownPid = process.pid,
}) {
  const binary = path.join(
    app.isPackaged ? process.resourcesPath : path.join(__dirname, "../../resources"),
    "bin",
    "tinyasr-helper"
  );
  const directory = path.join(app.getPath("userData"), "TinyASR");
  const supported = () =>
    process.platform === "darwin" && process.arch === "arm64" && fs.existsSync(binary);

  const manager = new TinyASRManager({
    binary,
    directory,
    clipboardManager,
    getDictionary: databaseManager ? () => databaseManager.getDictionary() : null,
    windows,
    textEditMonitor,
    ownPid,
  });

  ipcMain.handle("tinyasr-manage", async (event, action, language) => {
    if (
      !isFromWindow(event, windows.controlPanelWindow) &&
      !isFromWindow(event, windows.mainWindow)
    ) {
      return null;
    }
    if (!supported()) return null;
    return manager.manage(action, language, { policy });
  });

  ipcMain.handle("tinyasr-start", async (event, id, language, options = {}) => {
    if (!isFromWindow(event, windows.mainWindow) || !supported()) {
      throw new Error("TinyASR unavailable");
    }
    return manager.startSession(id, language, options || {}, { policy, sender: event.sender });
  });

  ipcMain.on("tinyasr-chunk", (event, id, bytes) => {
    if (!isFromWindow(event, windows.mainWindow)) return;
    manager.pushChunk(id, bytes);
  });

  ipcMain.handle("tinyasr-end", async (event, id, commit) => {
    if (!isFromWindow(event, windows.mainWindow)) return null;
    return manager.finishSession(id, commit, { policy });
  });

  ipcMain.handle("tinyasr-retry", async (event, id, overrideLanguage, options = {}) => {
    if (!isFromWindow(event, windows.mainWindow) || !supported()) return null;
    return manager.retrySession(id, overrideLanguage, options || {}, { policy });
  });

  ipcMain.handle("tinyasr-discard", async (event, id) => {
    if (!isFromWindow(event, windows.mainWindow)) return false;
    return manager.discardSession(id);
  });

  powerMonitor?.on?.("resume", () => manager.restartForSleep());
  app.on("will-quit", () => manager.dispose());
  return manager;
}

module.exports = {
  registerTinyASR,
  TinyASRManager,
  launch,
  sanitizeVocabulary,
  extractPcm16FromWav,
  LANGUAGES,
  IDLE_UNLOAD_MS,
};
