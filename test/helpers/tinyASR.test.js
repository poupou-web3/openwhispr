const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TinyASRManager, sanitizeVocabulary, extractPcm16FromWav } = require("../../src/helpers/tinyASR");

function createFakeSpawn(handler) {
  const spawns = [];
  const spawnProcess = (binary, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      queueMicrotask(() => child.emit("close", 0));
    };
    const commands = [];
    let buffer = "";
    child.stdin.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        commands.push(msg);
        const reply = handler(msg, { child, commands });
        if (reply !== undefined) {
          queueMicrotask(() => {
            child.stdout.write(JSON.stringify({ reqId: msg.reqId, ...reply }) + "\n");
          });
        }
      }
    });
    spawns.push({ binary, args, child, commands });
    return child;
  };
  return { spawnProcess, spawns };
}

test("resident serve helper is reused across takes and unloads when idle", async () => {
  const { spawnProcess, spawns } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: msg.sessionId !== "s1", loadMs: 5 };
    if (msg.cmd === "chunk") return undefined;
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Je serai là vers dix heures.",
        inserted: true,
        method: "ax",
        detectedLanguage: "fr",
        uncertain: false,
        canRetry: false,
        warm: msg.sessionId !== "s1",
      };
    }
    if (msg.cmd === "unload") return { ok: true };
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });

  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    idleUnloadMs: 25,
  });

  await manager.startSession("s1", "fr", { usePersonalVocabulary: false });
  assert.equal(manager.pushChunk("s1", new ArrayBuffer(3200)), true);
  const res1 = await manager.finishSession("s1", true);
  assert.equal(res1.inserted, true);
  assert.equal(res1.text, "Je serai là vers dix heures.");

  await manager.startSession("s2", "fr", { usePersonalVocabulary: false });
  const res2 = await manager.finishSession("s2", true);
  assert.equal(res2.warm, true);
  assert.equal(spawns.length, 1, "reuses the same resident helper process");
  assert.deepEqual(spawns[0].args, ["serve", "/tmp/tinyasr"]);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(
    spawns[0].commands.some((cmd) => cmd.cmd === "unload"),
    "sends unload after idle timeout"
  );
  manager.dispose();
});

test("personal vocabulary is opt-in only and sanitized", async () => {
  assert.deepEqual(sanitizeVocabulary(["ClickHouse", "a", "clickhouse", "  ÖTILLÖ  "]), [
    "ClickHouse",
    "ÖTILLÖ",
  ]);
  const { spawnProcess, spawns } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "cancel") return { ok: true };
    return { ok: true };
  });
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    getDictionary: () => ["ClickHouse", "Bubblemaps", "ÖTILLÖ"],
    idleUnloadMs: 0,
  });

  await manager.startSession("optout", "en", { usePersonalVocabulary: false });
  assert.deepEqual(spawns[0].commands[0].vocabulary, []);
  await manager.finishSession("optout", false);

  await manager.startSession("optin", "en", { usePersonalVocabulary: true });
  const startCmd = spawns[0].commands.find((cmd) => cmd.sessionId === "optin");
  assert.deepEqual(startCmd.vocabulary, ["ClickHouse", "Bubblemaps", "ÖTILLÖ"]);
  await manager.finishSession("optin", false);
  manager.dispose();
});

test("fallback paste preserves clipboard and re-validates destination before pasting", async () => {
  let destinationValid = true;
  let pasteCalls = 0;
  const clipboardManager = {
    async pasteText(text, options) {
      pasteCalls += 1;
      assert.equal(options.restoreClipboard, true);
      assert.equal(options.transientTranscript, true);
      assert.equal(options.raw, true);
      const valid = await options.validateTarget();
      if (!valid) throw Object.assign(new Error("changed"), { code: "PASTE_TARGET_CHANGED" });
      return { pasted: true, text };
    },
  };
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Hello world.",
        inserted: false,
        fallbackAllowed: true,
        reason: "ax_unsupported",
        detectedLanguage: "en",
        uncertain: false,
        canRetry: true,
        candidates: ["fr", "en", "es"],
      };
    }
    if (msg.cmd === "validate") return { ok: destinationValid };
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });

  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    clipboardManager,
    idleUnloadMs: 0,
  });

  // Case 1: valid target -> inserts once via clipboard-preserving fallback
  await manager.startSession("fb1", "en");
  const okRes = await manager.finishSession("fb1", true);
  assert.equal(okRes.inserted, true);
  assert.equal(okRes.method, "clipboard_paste");
  assert.equal(pasteCalls, 1);

  // Case 2: target changed right before paste -> blocked and held
  destinationValid = false;
  await manager.startSession("fb2", "en");
  const heldRes = await manager.finishSession("fb2", true);
  assert.equal(heldRes.inserted, false);
  assert.equal(heldRes.reason, "target_changed");
  assert.equal(heldRes.text, "Hello world.");
  assert.equal(heldRes.canRetry, true);
  manager.dispose();
});

test("TinyLID uncertain auto result allows 1-tap retry on retained in-memory buffer", async () => {
  const { spawnProcess, spawns } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Je serai la",
        inserted: false,
        fallbackAllowed: false,
        reason: "target_changed",
        detectedLanguage: "en",
        confidence: 0.48,
        uncertain: true,
        canRetry: true,
        candidates: ["fr", "en", "es"],
      };
    }
    if (msg.cmd === "retry") {
      return {
        ok: true,
        text: "Je serai là vers dix heures.",
        inserted: true,
        method: "ax",
        detectedLanguage: msg.language,
        uncertain: false,
        canRetry: true,
      };
    }
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });

  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    idleUnloadMs: 0,
  });
  await manager.startSession("auto1", "auto");
  const initial = await manager.finishSession("auto1", true);
  assert.equal(initial.uncertain, true);
  assert.equal(initial.canRetry, true);

  const retried = await manager.retrySession("auto1", "fr");
  assert.equal(retried.detectedLanguage, "fr");
  assert.equal(retried.inserted, true);
  assert.equal(retried.text, "Je serai là vers dix heures.");
  assert.ok(spawns[0].commands.some((c) => c.cmd === "discard" && c.sessionId === "auto1"));
  manager.dispose();
});

test("cancel, invalid chunk, secure field, and sleep reset never insert", async () => {
  const { spawnProcess, spawns } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "secret",
        inserted: false,
        fallbackAllowed: false,
        reason: "secure_field",
        canRetry: false,
      };
    }
    return { ok: true };
  });

  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    idleUnloadMs: 0,
  });

  // Cancel sends cancel, never finish.
  await manager.startSession("c1", "fr");
  const cancelled = await manager.finishSession("c1", false);
  assert.equal(cancelled, null);
  assert.ok(!spawns[0].commands.some((c) => c.cmd === "finish"));

  // Odd-byte PCM chunk cancels immediately.
  await manager.startSession("c2", "fr");
  assert.equal(manager.pushChunk("c2", new ArrayBuffer(3)), false);

  // Secure field refuses fallback paste.
  await manager.startSession("c3", "fr");
  const sec = await manager.finishSession("c3", true);
  assert.equal(sec.inserted, false);
  assert.equal(sec.reason, "secure_field");

  // Sleep reset kills old child and starts fresh on next call.
  manager.restartForSleep();
  await manager.startSession("c4", "fr");
  assert.equal(spawns.length, 2);
  manager.dispose();
});

test("finishSession discards buffer when inserted even if uncertain", async () => {
  const { spawnProcess, spawns } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Hello there.",
        inserted: true,
        method: "ax",
        detectedLanguage: "en",
        confidence: 0.4,
        uncertain: true,
        canRetry: true,
        candidates: ["fr", "en", "es"],
      };
    }
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    idleUnloadMs: 0,
  });
  await manager.startSession("ins1", "auto");
  const res = await manager.finishSession("ins1", true);
  assert.equal(res.inserted, true);
  assert.equal(res.canRetry, false);
  assert.equal(manager.retainedSessionId, null);
  assert.ok(spawns[0].commands.some((c) => c.cmd === "discard" && c.sessionId === "ins1"));
  manager.dispose();
});

test("manage('status') returns disk status while another operation is modifying", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinyasr-status-"));
  const fakeBin = path.join(dir, "tinyasr-helper");
  fs.writeFileSync(fakeBin, "");
  fs.writeFileSync(
    path.join(dir, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13-silero_vad.onnx"),
    Buffer.alloc(16)
  );
  fs.writeFileSync(
    path.join(dir, "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226-fr-de.tzf"),
    Buffer.alloc(16)
  );
  const manager = new TinyASRManager({
    binary: fakeBin,
    directory: dir,
    idleUnloadMs: 0,
  });
  manager.modifying = true;
  try {
    const status = await manager.manage("status", "fr");
    assert.deepEqual(status.installedLanguages, ["fr"]);
    assert.equal(status.remainingMB.fr, 0);
    assert.equal(status.autoReady, false);
    assert.equal(manager.getInstalledLanguageHint("fr"), "fr");
    assert.equal(manager.getInstalledLanguageHint("en"), "fr");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("transcribeAudioBuffer extracts 16kHz mono WAV PCM without odd-byte marker", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinyasr-wav-"));
  const fakeBin = path.join(dir, "tinyasr-helper");
  fs.writeFileSync(fakeBin, "");
  fs.writeFileSync(
    path.join(dir, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13-silero_vad.onnx"),
    Buffer.alloc(16)
  );
  fs.writeFileSync(
    path.join(dir, "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20-en-es-it-pt.tzf"),
    Buffer.alloc(16)
  );
  // Build minimal valid 16kHz mono PCM16 WAV (4 samples = 8 bytes).
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  assert.deepEqual(extractPcm16FromWav(wav), pcm);

  let receivedArgs = null;
  let receivedPcm = Buffer.alloc(0);
  const spawnProcess = (binary, args) => {
    receivedArgs = [binary, ...args];
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => {};
    const chunks = [];
    child.stdin.on("data", (c) => chunks.push(c));
    child.stdin.on("end", () => {
      receivedPcm = Buffer.concat(chunks);
      child.stdout.write(JSON.stringify({ text: "Hello fallback.", detectedLanguage: "en" }));
      child.stdout.end();
      queueMicrotask(() => child.emit("close", 0));
    });
    return child;
  };
  const manager = new TinyASRManager({
    binary: fakeBin,
    directory: dir,
    spawnProcess,
    idleUnloadMs: 0,
  });
  try {
    const out = await manager.transcribeAudioBuffer(wav, { language: "en" });
    assert.deepEqual(out, {
      success: true,
      text: "Hello fallback.",
      source: "tinyasr",
      model: "tinyasr-en",
    });
    assert.deepEqual(receivedArgs, [fakeBin, "transcribe", dir, "en"]);
    assert.deepEqual(receivedPcm, pcm);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("startSession authorizes policy without memoryOnly so offline cold starts adopt held verdicts", async () => {
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: false, loadMs: 2 };
    if (msg.cmd === "cancel") return { ok: true };
    return { ok: true };
  });
  const calls = [];
  const policy = {
    authorize: async (scope, modelId, options) => {
      calls.push({ scope, modelId, options });
      return { signal: new AbortController().signal };
    },
    assertCurrent: () => {},
    release: () => {},
  };
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    idleUnloadMs: 0,
  });

  await manager.startSession("policy-1", "fr", {}, { policy });
  assert.deepEqual(calls, [{ scope: "transcription", modelId: "tinyasr", options: undefined }]);
  await manager.finishSession("policy-1", false);
  manager.dispose();
});

test("pushChunk failure records cancellation reason for finishSession", async () => {
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "cancel") return { ok: true };
    return { ok: true };
  });
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    idleUnloadMs: 0,
  });

  await manager.startSession("bad-chunk", "fr");
  // Odd byte length triggers invalid_audio cancellation.
  assert.equal(manager.pushChunk("bad-chunk", new ArrayBuffer(3)), false);
  const res = await manager.finishSession("bad-chunk", true);
  assert.deepEqual(res, {
    text: "",
    inserted: false,
    reason: "invalid_audio",
    candidates: [],
  });
  assert.equal(await manager.finishSession("bad-chunk", true), null);
  manager.dispose();
});

test("_maybeFallbackPaste maps accessibility errors to accessibility_denied while keeping transcript", async () => {
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Bonjour tout le monde.",
        inserted: false,
        fallbackAllowed: true,
        reason: "ax_unsupported",
        detectedLanguage: "fr",
        uncertain: false,
        canRetry: false,
        candidates: ["fr"],
      };
    }
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });
  const clipboardManager = {
    pasteText: async () => {
      throw Object.assign(new Error("Accessibility required"), {
        code: "ACCESSIBILITY_PERMISSION_REQUIRED",
      });
    },
  };
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    clipboardManager,
    idleUnloadMs: 0,
  });

  await manager.startSession("ax-throw", "fr");
  const res1 = await manager.finishSession("ax-throw", true);
  assert.equal(res1.inserted, false);
  assert.equal(res1.text, "Bonjour tout le monde.");
  assert.equal(res1.reason, "accessibility_denied");

  clipboardManager.pasteText = async () => ({ pasted: false, reason: "accessibility-missing" });
  await manager.startSession("ax-missing", "fr");
  const res2 = await manager.finishSession("ax-missing", true);
  assert.equal(res2.inserted, false);
  assert.equal(res2.text, "Bonjour tout le monde.");
  assert.equal(res2.reason, "accessibility_denied");
  manager.dispose();
});

test("startSession sends ownPid and fallbackTargetPid from textEditMonitor", async () => {
  const { spawnProcess, spawns } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "cancel") return { ok: true };
    return { ok: true };
  });
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    textEditMonitor: { lastTargetPid: 4242 },
    ownPid: 9999,
    idleUnloadMs: 0,
  });

  await manager.startSession("pid-1", "fr");
  assert.equal(spawns[0].commands[0].ownPid, 9999);
  assert.equal(spawns[0].commands[0].fallbackTargetPid, 4242);
  await manager.finishSession("pid-1", false);
  manager.dispose();
});

test("_maybeFallbackPaste reactivates targetPid on overlay_focused and validates before pasting", async () => {
  const events = [];
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Je serai là.",
        inserted: false,
        fallbackAllowed: true,
        reason: "overlay_focused",
        targetPid: 5555,
        detectedLanguage: "fr",
        uncertain: false,
        canRetry: false,
        candidates: ["fr"],
      };
    }
    if (msg.cmd === "validate") {
      events.push("validate");
      return { ok: true };
    }
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });
  const textEditMonitor = {
    lastTargetPid: 5555,
    activatePid: async (pid) => {
      events.push(`activate:${pid}`);
      return true;
    },
  };
  const clipboardManager = {
    pasteText: async (text, opts) => {
      events.push(`paste:${text}`);
      const valid = await opts.validateTarget();
      assert.equal(valid, true);
      return { pasted: true };
    },
  };
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    clipboardManager,
    textEditMonitor,
    ownPid: 9999,
    idleUnloadMs: 0,
  });

  await manager.startSession("overlay-1", "fr");
  const res = await manager.finishSession("overlay-1", true);
  assert.equal(res.inserted, true);
  assert.equal(res.method, "clipboard_paste");
  assert.deepEqual(events, ["activate:5555", "paste:Je serai là.", "validate"]);
  manager.dispose();
});

test("_maybeFallbackPaste never pastes when fallbackAllowed is false", async () => {
  let pasted = false;
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Secret",
        inserted: false,
        fallbackAllowed: false,
        reason: "target_changed",
        targetPid: 5555,
        detectedLanguage: "en",
        uncertain: false,
        canRetry: false,
        candidates: ["en"],
      };
    }
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    clipboardManager: {
      pasteText: async () => {
        pasted = true;
        return { pasted: true };
      },
    },
    textEditMonitor: {
      lastTargetPid: 5555,
      activatePid: async () => true,
    },
    ownPid: 9999,
    idleUnloadMs: 0,
  });

  await manager.startSession("blocked-1", "en");
  const res = await manager.finishSession("blocked-1", true);
  assert.equal(pasted, false);
  assert.equal(res.inserted, false);
  assert.equal(res.reason, "target_changed");
  manager.dispose();
});

test("_maybeFallbackPaste hides and showInactive()s a focused mainWindow when activatePid fails", async () => {
  const events = [];
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "Hello overlay.",
        inserted: false,
        fallbackAllowed: true,
        reason: "overlay_focused",
        targetPid: 5555,
        detectedLanguage: "en",
        uncertain: false,
        canRetry: false,
        candidates: ["en"],
      };
    }
    if (msg.cmd === "validate") return { ok: true };
    if (msg.cmd === "discard") return { ok: true };
    return { ok: true };
  });
  const windows = {
    mainWindow: {
      isDestroyed: () => false,
      isFocused: () => true,
      hide: () => events.push("hide"),
      showInactive: () => events.push("showInactive"),
    },
  };
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    windows,
    textEditMonitor: {
      lastTargetPid: 5555,
      activatePid: async () => {
        events.push("activateFailed");
        return false;
      },
    },
    clipboardManager: {
      pasteText: async (_text, opts) => {
        events.push("paste");
        assert.equal(await opts.validateTarget(), true);
        return { pasted: true };
      },
    },
    ownPid: 9999,
    idleUnloadMs: 0,
  });

  await manager.startSession("overlay-hide", "en");
  const res = await manager.finishSession("overlay-hide", true);
  assert.equal(res.inserted, true);
  assert.deepEqual(events, ["activateFailed", "hide", "showInactive", "paste"]);
  manager.dispose();
});

test("retrySession enforces policy gate and forwards uncertain flag", async () => {
  let pasted = false;
  const { spawnProcess } = createFakeSpawn((msg) => {
    if (msg.cmd === "start") return { ok: true, warm: true, loadMs: 0 };
    if (msg.cmd === "finish") {
      return {
        ok: true,
        text: "maybe",
        inserted: false,
        fallbackAllowed: false,
        detectedLanguage: "en",
        uncertain: true,
        canRetry: true,
        candidates: ["en", "fr"],
      };
    }
    if (msg.cmd === "retry") {
      return {
        ok: true,
        text: "peut-être",
        inserted: false,
        fallbackAllowed: true,
        detectedLanguage: "fr",
        uncertain: true,
        canRetry: true,
        candidates: ["en", "fr"],
      };
    }
    return { ok: true };
  });
  const manager = new TinyASRManager({
    binary: "/bin/tinyasr-helper",
    directory: "/tmp/tinyasr",
    spawnProcess,
    clipboardManager: {
      pasteText: async () => {
        pasted = true;
        return { pasted: true };
      },
    },
    idleUnloadMs: 0,
  });

  await manager.startSession("retry-policy", "auto", { retainForRetry: true });
  await manager.finishSession("retry-policy", true);

  let released = 0;
  const denyPolicy = {
    authorize: async () => {
      throw new Error("POLICY_MODEL_BLOCKED");
    },
    assertCurrent: () => {},
    release: () => {
      released += 1;
    },
  };
  await assert.rejects(
    () => manager.retrySession("retry-policy", "fr", {}, { policy: denyPolicy }),
    /POLICY_MODEL_BLOCKED/
  );
  assert.equal(pasted, false);

  const allowPolicy = {
    authorize: async (scope, modelId) => {
      assert.equal(scope, "transcription");
      assert.equal(modelId, "tinyasr");
      return { signal: new AbortController().signal };
    },
    assertCurrent: () => {},
    release: () => {
      released += 1;
    },
  };
  const retried = await manager.retrySession("retry-policy", "fr", {}, { policy: allowPolicy });
  assert.equal(retried.uncertain, true);
  assert.equal(retried.inserted, true);
  assert.equal(pasted, true);
  assert.equal(released, 1);
  manager.dispose();
});

test("getInstalledStatus requires both french and latin packs for autoReady", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinyasr-autoready-"));
  const fakeBin = path.join(dir, "tinyasr-helper");
  fs.writeFileSync(fakeBin, "");
  fs.writeFileSync(
    path.join(dir, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13-silero_vad.onnx"),
    Buffer.alloc(16)
  );
  fs.writeFileSync(
    path.join(dir, "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20-en-es-it-pt.tzf"),
    Buffer.alloc(16)
  );
  fs.writeFileSync(
    path.join(dir, "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876-tinylid.bin"),
    Buffer.alloc(16)
  );
  const manager = new TinyASRManager({ binary: fakeBin, directory: dir, idleUnloadMs: 0 });
  try {
    assert.equal(manager.getInstalledStatus().autoReady, false);
    fs.writeFileSync(
      path.join(dir, "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226-fr-de.tzf"),
      Buffer.alloc(16)
    );
    assert.equal(manager.getInstalledStatus().autoReady, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
