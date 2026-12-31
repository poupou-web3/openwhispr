const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAudioManager } = require("./harness/audioManager");

async function load(t) {
  return loadAudioManager(t, {
    cachePrefix: "openwhispr-tinyasr-audiomanager-test-",
    settingsKey: "__tinyAsrAudioManagerSettings",
    settings: { useLocalWhisper: true },
  });
}

function installFakeWebAudio(t) {
  const createdTaps = [];
  class FakeAudioContext {
    constructor({ sampleRate }) {
      this.sampleRate = sampleRate;
      this.state = "running";
      this.audioWorklet = { addModule: async () => {} };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    async close() {}
  }
  class FakeAudioWorkletNode {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          if (msg === "stop") queueMicrotask(() => this.port.onmessage?.({ data: "flushed" }));
        },
      };
      createdTaps.push(this);
    }
    connect() {}
    disconnect() {}
  }
  globalThis.AudioContext = FakeAudioContext;
  globalThis.AudioWorkletNode = FakeAudioWorkletNode;
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.AudioWorkletNode;
  });
  return { createdTaps };
}

function fakeStream() {
  const track = { readyState: "live", stop() {}, onended: null };
  return {
    track,
    getAudioTracks: () => [track],
    getTracks: () => [track],
  };
}

function fakeTap() {
  return {
    closed: false,
    streamed: false,
    attach() {},
    streamTo(sink) {
      this.streamed = true;
      sink(new ArrayBuffer(3200));
    },
    stop: async () => true,
    close() {
      this.closed = true;
    },
  };
}

function attachElectronAPI(window, overrides = {}) {
  const api = {
    tinyASRStart: async () => true,
    tinyASRChunk: () => {},
    tinyASREnd: async () => ({ inserted: true, text: "Je serai là.", detectedLanguage: "fr" }),
    ...overrides,
  };
  window.electronAPI = api;
  return api;
}

test("startTiny succeeds when cold tinyASRStart takes longer than PRE_ROLL_MAX_AGE_MS", async (t) => {
  const { window, createManager } = await load(t);
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  t.after(() => {
    Date.now = realNow;
  });

  const chunks = [];
  const errors = [];
  const tap = fakeTap();
  const stream = fakeStream();
  attachElectronAPI(window, {
    tinyASRStart: async () => {
      // Simulate a 2.5s cold model load (> PRE_ROLL_MAX_AGE_MS = 2000 ms).
      now += 2500;
      return true;
    },
    tinyASRChunk: (_id, bytes) => chunks.push(bytes),
  });

  const manager = createManager({
    preparedMicCapture: {
      active: false,
      take: async () => ({ stream, recorder: null, chunks: [], pcmTap: tap, startedAt: now }),
    },
    onError: (err) => errors.push(err),
    onStateChange: () => {},
    _markCaptureStreamReleased: () => {},
  });

  const ok = await manager.startTiny("fr", () => true);
  assert.equal(ok, true);
  assert.equal(tap.streamed, true);
  assert.equal(chunks.length, 1);
  assert.deepEqual(errors, []);
  manager._cancelTiny(false);
});

test("startTiny discards stale pre-roll on live stream and opens fresh stream when missing", async (t) => {
  const { window, createManager } = await load(t);
  const { createdTaps } = installFakeWebAudio(t);
  attachElectronAPI(window);

  const staleTap = fakeTap();
  const liveStream = fakeStream();
  const errors = [];
  const managerStale = createManager({
    getWorkletBlobUrl: () => "blob:worklet",
    preparedMicCapture: {
      active: false,
      take: async () => ({
        stream: liveStream,
        recorder: null,
        chunks: [],
        pcmTap: staleTap,
        startedAt: Date.now() - 5000,
      }),
    },
    onError: (err) => errors.push(err),
    onStateChange: () => {},
    _markCaptureStreamReleased: () => {},
  });

  assert.equal(await managerStale.startTiny("fr", () => true), true);
  assert.equal(staleTap.closed, true, "stale tap is discarded");
  assert.equal(managerStale._tiny.prepared.stream, liveStream, "reuses live stream");
  assert.ok(managerStale._tiny.prepared.pcmTap !== staleTap, "creates fresh PcmTap");
  assert.deepEqual(errors, []);
  managerStale._cancelTiny(false);

  const freshStream = fakeStream();
  let acquiredFresh = false;
  const managerMissing = createManager({
    getWorkletBlobUrl: () => "blob:worklet",
    getAudioConstraints: async () => ({ audio: true }),
    _acquireCaptureStream: async () => {
      acquiredFresh = true;
      return freshStream;
    },
    preparedMicCapture: {
      active: false,
      take: async () => null,
    },
    onError: (err) => errors.push(err),
    onStateChange: () => {},
    _markCaptureStreamReleased: () => {},
  });

  assert.equal(await managerMissing.startTiny("fr", () => true), true);
  assert.equal(acquiredFresh, true);
  assert.equal(managerMissing._tiny.prepared.stream, freshStream);
  assert.ok(managerMissing._tiny.prepared.pcmTap);
  assert.deepEqual(errors, []);
  managerMissing._cancelTiny(false);
  assert.ok(createdTaps.length >= 0);
});

test("_finishTiny routes empty tap and empty no_target result to onNoAudio without error", async (t) => {
  const { window, createManager } = await load(t);
  let noAudio = 0;
  const errors = [];

  attachElectronAPI(window, {
    tinyASREnd: async () => ({ text: "", inserted: false, reason: "no_target" }),
  });

  const manager1 = createManager({
    _markCaptureStreamReleased: () => {},
    onNoAudio: () => {
      noAudio += 1;
    },
    onError: (err) => errors.push(err),
    onStateChange: () => {},
  });
  const take1 = {
    id: "empty-tap",
    sameOwner: () => true,
    prepared: { stream: fakeStream(), pcmTap: { stop: async () => "empty", close() {} } },
  };
  manager1._tiny = take1;
  await manager1._finishTiny(take1);
  assert.equal(noAudio, 1);
  assert.deepEqual(errors, []);

  const take2 = {
    id: "empty-no-target",
    sameOwner: () => true,
    prepared: { stream: fakeStream(), pcmTap: { stop: async () => true, close() {} } },
  };
  manager1._tiny = take2;
  await manager1._finishTiny(take2);
  assert.equal(noAudio, 2);
  assert.deepEqual(errors, []);
});

test("_finishTiny emits no error when result is inserted", async (t) => {
  const { window, createManager } = await load(t);
  const errors = [];
  attachElectronAPI(window, {
    tinyASREnd: async () => ({ text: "Je serai là.", inserted: true, detectedLanguage: "fr" }),
  });

  const manager = createManager({
    _markCaptureStreamReleased: () => {},
    onError: (err) => errors.push(err),
    onStateChange: () => {},
  });
  const take = {
    id: "inserted-1",
    sameOwner: () => true,
    prepared: { stream: fakeStream(), pcmTap: fakeTap() },
  };
  manager._tiny = take;
  await manager._finishTiny(take);
  assert.deepEqual(errors, []);
});

test("startTiny surfaces underlying tinyASRStart error message in onError", async (t) => {
  const { window, createManager } = await load(t);
  const errors = [];
  attachElectronAPI(window, {
    tinyASRStart: async () => {
      throw new Error("Policy blocked TinyASR offline");
    },
  });

  const manager = createManager({
    preparedMicCapture: {
      active: false,
      take: async () => ({
        stream: fakeStream(),
        recorder: null,
        chunks: [],
        pcmTap: fakeTap(),
        startedAt: Date.now(),
      }),
    },
    onError: (err) => errors.push(err),
    onStateChange: () => {},
    _markCaptureStreamReleased: () => {},
  });

  assert.equal(await manager.startTiny("fr", () => true), false);
  assert.deepEqual(errors, [
    {
      code: "TINY_ASR",
      reason: "start_failed",
      detail: "Policy blocked TinyASR offline",
    },
  ]);
});

test("_finishTiny finalizes streamed audio when pcmTap stop returns 'partial'", async (t) => {
  const { window, createManager } = await load(t);
  let endedCommit = null;
  const errors = [];
  attachElectronAPI(window, {
    tinyASREnd: async (_id, commit) => {
      endedCommit = commit;
      return { text: "Je serai là.", inserted: true, detectedLanguage: "fr" };
    },
  });

  const manager = createManager({
    _markCaptureStreamReleased: () => {},
    onError: (err) => errors.push(err),
    onStateChange: () => {},
  });
  const take = {
    id: "partial-1",
    sameOwner: () => true,
    prepared: { stream: fakeStream(), pcmTap: { stop: async () => "partial", close() {} } },
  };
  manager._tiny = take;
  await manager._finishTiny(take);
  assert.equal(endedCommit, true);
  assert.deepEqual(errors, []);
});
