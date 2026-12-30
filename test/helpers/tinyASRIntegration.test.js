const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { TinyASRManager } = require("../../src/helpers/tinyASR");

const ROOT = path.resolve(__dirname, "../..");
const BINARY = path.join(ROOT, "resources/bin/tinyasr-helper");
const MODELS_DIR = path.join(ROOT, ".tinyasr/bench-models");
const AUDIO_DIR = path.join(ROOT, ".tinyasr/bench-audio");

const hasFixtures =
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  fs.existsSync(BINARY) &&
  fs.existsSync(MODELS_DIR) &&
  ["fr.wav", "en.wav", "es.wav"].every((f) => fs.existsSync(path.join(AUDIO_DIR, f)));

function readWavPCM(name) {
  const raw = fs.readFileSync(path.join(AUDIO_DIR, name));
  let offset = 12;
  while (offset + 8 <= raw.length) {
    const id = raw.subarray(offset, offset + 4).toString("ascii");
    const size = raw.readUInt32LE(offset + 4);
    offset += 8;
    if (id === "data") return raw.subarray(offset, Math.min(offset + size, raw.length));
    offset += size + (size & 1);
  }
  throw new Error(`No data chunk in ${name}`);
}

function streamPCM(manager, sessionId, pcm) {
  const chunkSize = 3200;
  for (let off = 0; off < pcm.length; off += chunkSize) {
    const slice = pcm.subarray(off, Math.min(off + chunkSize, pcm.length));
    const ab = slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
    assert.equal(manager.pushChunk(sessionId, ab), true);
  }
}

test(
  "real native tinyasr-helper serve: status, prewarm, FR/EN/ES, TinyLID auto, retry, discard, cancel, unload",
  { skip: !hasFixtures ? "TinyASR helper binary or .tinyasr bench fixtures missing" : false },
  async (t) => {
    const manager = new TinyASRManager({
      binary: BINARY,
      directory: MODELS_DIR,
      getDictionary: () => ["ClickHouse", "Bubblemaps", "ÖTILLÖ"],
      idleUnloadMs: 0,
    });
    t.after(() => manager.dispose());

    // 1. Status verifies all 4 pinned assets & Auto readiness.
    const status = await manager.manage("status", "fr");
    assert.equal(status.autoReady, true);
    assert.deepEqual(status.installedLanguages.sort(), ["en", "es", "fr"]);
    assert.deepEqual(status.remainingMB, { fr: 0, en: 0, es: 0, auto: 0 });

    // 2. Prewarm + warm French streaming dictation.
    await manager.manage("prewarm", "fr");
    const frPcm = readWavPCM("fr.wav");
    await manager.startSession("fr-warm", "fr", { usePersonalVocabulary: false });
    streamPCM(manager, "fr-warm", frPcm);
    const frRes = await manager.finishSession("fr-warm", true);
    assert.equal(frRes.warm, true);
    assert.equal(frRes.detectedLanguage, "fr");
    assert.match(frRes.text, /^Je serai là vers (dix|10) heures\.$/);

    // 3. English dictation with opt-in personal vocabulary restores ClickHouse.
    const enPcm = readWavPCM("en.wav");
    await manager.startSession("en-vocab", "en", { usePersonalVocabulary: true });
    streamPCM(manager, "en-vocab", enPcm);
    const enRes = await manager.finishSession("en-vocab", true);
    assert.equal(enRes.detectedLanguage, "en");
    assert.equal(enRes.text, "We need to optimize the database pipeline with ClickHouse.");

    // 4. Spanish dictation.
    const esPcm = readWavPCM("es.wav");
    await manager.startSession("es-1", "es", { usePersonalVocabulary: false });
    streamPCM(manager, "es-1", esPcm);
    const esRes = await manager.finishSession("es-1", true);
    assert.equal(esRes.detectedLanguage, "es");
    assert.equal(esRes.text, "Estaré allí hacia las diez.");

    // 5. TinyLID Auto detects FR and ES cleanly offline.
    await manager.startSession("auto-fr", "auto", { retainForRetry: true });
    streamPCM(manager, "auto-fr", frPcm);
    const autoFr = await manager.finishSession("auto-fr", true);
    assert.equal(autoFr.detectedLanguage, "fr");
    assert.match(autoFr.text, /^Je serai là vers (dix|10) heures\.$/);
    assert.ok(autoFr.confidence > 0.65);

    await manager.startSession("auto-es", "auto", { retainForRetry: true });
    streamPCM(manager, "auto-es", esPcm);
    const autoEs = await manager.finishSession("auto-es", true);
    assert.equal(autoEs.detectedLanguage, "es");
    assert.equal(autoEs.text, "Estaré allí hacia las diez.");

    // 6. Wrong-language EN pass on FR audio -> buffered 1-tap retry in FR -> discard blocks re-retry.
    await manager.startSession("retry-1", "en", { retainForRetry: true });
    streamPCM(manager, "retry-1", frPcm);
    const wrongLang = await manager.finishSession("retry-1", true);
    assert.equal(wrongLang.canRetry, true);
    const retried = await manager.retrySession("retry-1", "fr");
    assert.equal(retried.detectedLanguage, "fr");
    assert.match(retried.text, /^Je serai là vers (dix|10) heures\.$/);
    await manager.discardSession("retry-1");
    await assert.rejects(() => manager.retrySession("retry-1", "fr"), /No retained TinyASR buffer/);

    // 7. Cancel returns null and never inserts.
    await manager.startSession("cancel-1", "fr");
    streamPCM(manager, "cancel-1", frPcm.subarray(0, 6400));
    const cancelled = await manager.finishSession("cancel-1", false);
    assert.equal(cancelled, null);

    // 8. Unload releases cached models cleanly.
    const unloaded = await manager.manage("unload", "fr");
    assert.equal(unloaded.ok, true);
  }
);
