const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/pcmTap.js").then((m) => (m.PcmTap ? m : m.default));

function installFakes(t, { failModule = false, onStop } = {}) {
  const nodes = [];
  class FakeAudioContext {
    constructor({ sampleRate }) {
      this.sampleRate = sampleRate;
      this.state = "running";
      this.audioWorklet = {
        addModule: async () => {
          if (failModule) throw new Error("worklet failed");
        },
      };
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
          if (msg === "stop") {
            queueMicrotask(() => {
              if (onStop) onStop(this);
              else this.port.onmessage?.({ data: "flushed" });
            });
          }
        },
      };
      nodes.push(this);
    }
    reply(data) {
      this.port.onmessage?.({ data });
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
  return { nodes };
}

test("streamTo flushes pre-roll chunks in order, then streams live chunks without building a WAV", async (t) => {
  const { nodes } = installFakes(t);
  const { PcmTap } = await load();
  let now = 0;
  const tap = new PcmTap("blob:worklet", { now: () => now });
  tap.attach({ id: "mic" });
  await new Promise((r) => setImmediate(r));

  nodes[0].reply(Int16Array.from({ length: 8000 }, () => 1).buffer);
  const received = [];
  tap.streamTo((buf) => received.push(Array.from(new Int16Array(buf))));
  nodes[0].reply(Int16Array.from({ length: 8000 }, () => 2).buffer);

  assert.equal(received.length, 2);
  assert.equal(received[0][0], 1);
  assert.equal(received[1][0], 2);

  now = 1000;
  const covered = await tap.stop();
  assert.equal(covered, true);
});

test("streaming stop succeeds when AudioWorklet startup delays samples past 100 ms", async (t) => {
  const { nodes } = installFakes(t);
  const { PcmTap } = await load();
  let now = 0;
  const tap = new PcmTap("blob:worklet", { now: () => now });
  tap.attach({ id: "mic" });
  await new Promise((r) => setImmediate(r));

  tap.streamTo(() => {});
  // Only 500 ms of audio delivered over 2000 ms elapsed (e.g. cold worklet init).
  nodes[0].reply(Int16Array.from({ length: 8000 }, () => 7).buffer);
  now = 2000;
  assert.equal(await tap.stop(), true);
});

test("streaming stop returns 'empty' for zero samples and null when worklet drops/fails", async (t) => {
  const { PcmTap } = await load();

  installFakes(t);
  const emptyTap = new PcmTap("blob:worklet", { now: () => 0 });
  emptyTap.attach({ id: "mic" });
  await new Promise((r) => setImmediate(r));
  emptyTap.streamTo(() => {});
  assert.equal(await emptyTap.stop(), "empty");

  installFakes(t, { failModule: true });
  const failedTap = new PcmTap("blob:worklet", { now: () => 0 });
  failedTap.attach({ id: "mic" });
  await new Promise((r) => setImmediate(r));
  failedTap.streamTo(() => {});
  assert.equal(await failedTap.stop(), null);

  const { nodes } = installFakes(t);
  const capped = new PcmTap("blob:worklet", { now: () => 0, maxSamples: 4 });
  capped.attach({ id: "mic" });
  await new Promise((r) => setImmediate(r));
  capped.streamTo(() => {});
  nodes[0].reply(Int16Array.from([1, 2, 3, 4]).buffer);
  nodes[0].reply(Int16Array.from([5]).buffer);
  assert.equal(await capped.stop(), "partial");
});
