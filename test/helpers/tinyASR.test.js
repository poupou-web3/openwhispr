const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const { TinyASRManager, sanitizeVocabulary } = require("../../src/helpers/tinyASR");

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
