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
    idleUnloadMs = IDLE_UNLOAD_MS,
  }) {
    this.binary = binary;
    this.directory = directory;
    this.spawnProcess = spawnProcess;
    this.clipboardManager = clipboardManager;
    this.getDictionary = getDictionary;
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
    child.stdin.on("error", () => this._teardownChild(child, new Error("TinyASR helper pipe closed")));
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
    if (this.child.stdin.writableLength > 1024 * 1024) {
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

  async manage(action, language, { policy } = {}) {
    if (!MANAGE_ACTIONS.has(action)) throw new Error("Invalid TinyASR action");
    if (action !== "status" && action !== "unload" && !LANGUAGES.has(language)) {
      throw new Error("Invalid TinyASR language");
    }
    if (this.modifying) throw new Error("TinyASR management already in progress");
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
    const lease = policy
      ? await policy.authorize("transcription", "tinyasr", { memoryOnly: true })
      : null;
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
      sender?.once?.("destroyed", onDestroy);
      lease?.signal?.addEventListener("abort", onAbort, { once: true });
      await this._send(
        {
          cmd: "start",
          sessionId,
          language,
          vocabulary,
          retainForRetry,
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
      this.cancelSession(sessionId);
      return false;
    }
    this.activeBytes += bytes.byteLength;
    if (this.activeBytes > MAX_SECONDS * 16_000 * 2) {
      this.cancelSession(sessionId);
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
      this.cancelSession(sessionId);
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
        reason: pasteResult?.reason || "paste_failed",
      };
    } catch (error) {
      return {
        ...result,
        inserted: false,
        reason: error?.code === "PASTE_TARGET_CHANGED" ? "target_changed" : "paste_failed",
      };
    }
  }

  async finishSession(sessionId, commit, { policy } = {}) {
    if (!this.current || this.current.id !== sessionId) return null;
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
      if (result.canRetry && (!result.inserted || result.uncertain)) {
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

  async retrySession(sessionId, overrideLanguage, options = {}) {
    if (!OVERRIDE_LANGUAGES.has(overrideLanguage)) throw new Error("Invalid TinyASR language");
    if (!this.retainedSessionId || this.retainedSessionId !== sessionId) {
      throw new Error("No retained TinyASR buffer");
    }
    this._clearIdleTimer();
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
    result = await this._maybeFallbackPaste(sessionId, result);
    if (result.inserted) {
      this.retainedSessionId = null;
      await this._send({ cmd: "discard", sessionId }, 3000).catch(() => {});
    }
    this._scheduleIdleUnload();
    return {
      text: result.text || "",
      inserted: result.inserted === true,
      method: result.method,
      reason: result.reason,
      detectedLanguage: result.detectedLanguage || overrideLanguage,
      uncertain: false,
      canRetry: this.retainedSessionId === sessionId,
      candidates: result.candidates || [],
      decodeMs: result.decodeMs,
      warm: result.warm === true,
    };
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

  cancelSession(sessionId) {
    if (this.current && this.current.id === sessionId) {
      const active = this.current;
      this.current = null;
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
    return manager.retrySession(id, overrideLanguage, options || {});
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
  LANGUAGES,
  IDLE_UNLOAD_MS,
};
