const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/helpers/pcmTap.js").then((m) => (m.PcmTap ? m : m.default));

function installFakes(t) {
  const nodes = [];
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
