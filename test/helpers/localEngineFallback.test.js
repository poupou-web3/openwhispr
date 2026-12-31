const assert = require("node:assert/strict");
const test = require("node:test");

const load = () =>
  import("../../src/helpers/localEngineFallback.ts").then((m) =>
    m.resolveInstalledLocalEngine ? m : m.default
  );

function makeStore() {
  const calls = {
    provider: [],
    cohere: [],
    parakeet: [],
    whisper: [],
    scopes: [],
  };
  return {
    calls,
    store: {
      setLocalTranscriptionProvider: (p) => calls.provider.push(p),
      setCohereModel: (m) => calls.cohere.push(m),
      setParakeetModel: (m) => calls.parakeet.push(m),
      setWhisperModel: (m) => calls.whisper.push(m),
      setCloudTranscriptionForAllScopes: (s) => calls.scopes.push(s),
    },
  };
}

function makeStorage() {
  const map = new Map();
  return {
    map,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    getItem: (k) => map.get(k) ?? null,
  };
}

test("configured Whisper model already downloaded stays ready", async () => {
  const { resolveInstalledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {
      listWhisperModels: async () => ({
        success: true,
        models: [{ model: "base", downloaded: true }],
      }),
      listParakeetModels: async () => ({ success: true, models: [] }),
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
    },
  });
  assert.deepEqual(res, { kind: "ready" });
});

test("missing Whisper base resolves installed TinyASR fr and activates it", async () => {
  const { resolveInstalledLocalEngine, applyReconciledLocalEngine } = await load();
  const prewarmed = [];
  const api = {
    listWhisperModels: async () => ({ success: true, models: [] }),
    listParakeetModels: async () => ({ success: true, models: [] }),
    tinyASRManage: async (action, lang) => {
      if (action === "prewarm") prewarmed.push(lang);
      return { autoReady: false, installedLanguages: ["fr"] };
    },
  };
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api,
  });
  assert.deepEqual(res, { kind: "tinyasr", language: "fr" });

  const storage = makeStorage();
  const { store, calls } = makeStore();
  applyReconciledLocalEngine(res, { storage, api, store });
  assert.equal(storage.getItem("tinyASRLanguage"), "fr");
  assert.deepEqual(prewarmed, ["fr"]);
  assert.deepEqual(calls.scopes, [{ useLocalWhisper: true }]);
});

test("missing Whisper base resolves TinyASR auto when autoReady is true", async () => {
  const { resolveInstalledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {
      listWhisperModels: async () => ({ success: true, models: [] }),
      listParakeetModels: async () => ({ success: true, models: [] }),
      tinyASRManage: async () => ({ autoReady: true, installedLanguages: ["fr", "en"] }),
    },
  });
  assert.deepEqual(res, { kind: "tinyasr", language: "auto" });
});

test("missing Whisper base prefers Cohere Nano then Ribbon 1 when TinyASR is absent", async () => {
  const { resolveInstalledLocalEngine, applyReconciledLocalEngine } = await load();
  const cohereRes = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {
      listWhisperModels: async () => ({ success: true, models: [] }),
      listParakeetModels: async () => ({
        success: true,
        models: [
          { model: "openwhispr-ribbon-1", downloaded: true },
          { model: "cohere-transcribe-2.0-nano", downloaded: true },
        ],
      }),
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
    },
  });
  assert.deepEqual(cohereRes, {
    kind: "parakeet",
    provider: "cohere",
    model: "cohere-transcribe-2.0-nano",
  });

  const ribbonRes = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {
      listWhisperModels: async () => ({ success: true, models: [] }),
      listParakeetModels: async () => ({
        success: true,
        models: [{ model: "openwhispr-ribbon-1", downloaded: true }],
      }),
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
    },
  });
  assert.deepEqual(ribbonRes, {
    kind: "parakeet",
    provider: "nvidia",
    model: "openwhispr-ribbon-1",
  });

  const storage = makeStorage();
  storage.setItem("tinyASRLanguage", "fr");
  const { store, calls } = makeStore();
  applyReconciledLocalEngine(cohereRes, { storage, api: {}, store });
  assert.equal(storage.getItem("tinyASRLanguage"), null);
  assert.deepEqual(calls.provider, ["cohere"]);
  assert.deepEqual(calls.cohere, ["cohere-transcribe-2.0-nano"]);
});

test("missing Whisper base falls back to another downloaded Whisper model", async () => {
  const { resolveInstalledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {
      listWhisperModels: async () => ({
        success: true,
        models: [{ model: "small", downloaded: true }],
      }),
      listParakeetModels: async () => ({ success: true, models: [] }),
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
    },
  });
  assert.deepEqual(res, { kind: "whisper", model: "small" });
});

test("returns none when no local models are downloaded anywhere", async () => {
  const { resolveInstalledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {
      listWhisperModels: async () => ({ success: true, models: [] }),
      listParakeetModels: async () => ({ success: true, models: [] }),
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
    },
  });
  assert.deepEqual(res, { kind: "none" });
});

test("returns ready when inventory APIs are absent (unit tests / minimal mocks)", async () => {
  const { resolveInstalledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: null,
    api: {},
  });
  assert.deepEqual(res, { kind: "ready" });
});

test("stale tinyASRLanguage falls back to downloaded Whisper base and clears key", async () => {
  const { resolveInstalledLocalEngine, applyReconciledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: {
      useLocalWhisper: true,
      localTranscriptionProvider: "whisper",
      whisperModel: "base",
    },
    tinyASRLanguage: "fr",
    api: {
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
      listWhisperModels: async () => ({
        success: true,
        models: [{ model: "base", downloaded: true }],
      }),
      listParakeetModels: async () => ({ success: true, models: [] }),
    },
  });
  assert.deepEqual(res, { kind: "whisper", model: "base" });

  const storage = makeStorage();
  storage.setItem("tinyASRLanguage", "fr");
  const { store, calls } = makeStore();
  applyReconciledLocalEngine(res, { storage, api: {}, store });
  assert.equal(storage.getItem("tinyASRLanguage"), null);
  assert.deepEqual(calls.provider, ["whisper"]);
  assert.deepEqual(calls.whisper, ["base"]);
});

test("stale tinyASRLanguage auto repairs to installed fr pack", async () => {
  const { resolveInstalledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: { useLocalWhisper: true, localTranscriptionProvider: "whisper", whisperModel: "base" },
    tinyASRLanguage: "auto",
    api: {
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: ["fr"] }),
      listWhisperModels: async () => ({ success: true, models: [] }),
      listParakeetModels: async () => ({ success: true, models: [] }),
    },
  });
  assert.deepEqual(res, { kind: "tinyasr", language: "fr" });
});

test("stale tinyASRLanguage clears key when resolution is none", async () => {
  const { resolveInstalledLocalEngine, applyReconciledLocalEngine } = await load();
  const res = await resolveInstalledLocalEngine({
    settings: { useLocalWhisper: true, localTranscriptionProvider: "whisper", whisperModel: "base" },
    tinyASRLanguage: "fr",
    api: {
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: [] }),
      listWhisperModels: async () => ({ success: true, models: [] }),
      listParakeetModels: async () => ({ success: true, models: [] }),
    },
  });
  assert.deepEqual(res, { kind: "none" });

  const storage = makeStorage();
  storage.setItem("tinyASRLanguage", "fr");
  const { store } = makeStore();
  applyReconciledLocalEngine(res, { storage, api: {}, store });
  assert.equal(storage.getItem("tinyASRLanguage"), null);
});

test("valid tinyASRLanguage short-circuits without querying Whisper or Parakeet", async () => {
  const { resolveInstalledLocalEngine } = await load();
  let whisperCalled = false;
  let parakeetCalled = false;
  const res = await resolveInstalledLocalEngine({
    settings: { useLocalWhisper: true, localTranscriptionProvider: "whisper", whisperModel: "base" },
    tinyASRLanguage: "fr",
    api: {
      tinyASRManage: async () => ({ autoReady: false, installedLanguages: ["fr"] }),
      listWhisperModels: async () => {
        whisperCalled = true;
        return { success: true, models: [] };
      },
      listParakeetModels: async () => {
        parakeetCalled = true;
        return { success: true, models: [] };
      },
    },
  });
  assert.deepEqual(res, { kind: "ready" });
  assert.equal(whisperCalled, false);
  assert.equal(parakeetCalled, false);
});
