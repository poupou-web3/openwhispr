#!/bin/sh
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d)/tinyasr-core-tests"
swiftc -swift-version 5 -parse-as-library -O \
  "$ROOT/modules/tiny-asr/ios/TinyASRModels.swift" \
  "$ROOT/modules/tiny-asr/ios/TinyASRSpeech.swift" \
  "$ROOT/modules/tiny-asr/tests/TinyASRCoreTests.swift" \
  -lz -o "$OUT"
"$OUT"
