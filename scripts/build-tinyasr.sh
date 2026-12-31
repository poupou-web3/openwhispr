#!/bin/bash
# Fetch only the runtime source, never the upstream repository's bundled weights.
set -euo pipefail
cd "$(dirname "$0")/.."
cmd="${1:-mac}"
shift || true
target_arch="${TARGET_ARCH:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch)
      target_arch="${2:-}"
      shift 2
      ;;
    --arch=*)
      target_arch="${1#--arch=}"
      shift
      ;;
    *)
      shift
      ;;
  esac
done
if [[ "$cmd" == "mac" ]]; then
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "[tinyasr] Skipping (macOS arm64 only)"
    exit 0
  fi
  resolved_arch="${target_arch:-$(uname -m)}"
  if [[ "$resolved_arch" != "arm64" && "$resolved_arch" != "aarch64" ]]; then
    echo "[tinyasr] Skipping for arch '$resolved_arch' (macOS arm64 only)"
    exit 0
  fi
fi
rev=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
root="$PWD/.tinyasr"
runtime="$root/runtime"
ios="$PWD/openwhispr-mobile/modules/tiny-asr/ios"
mkdir -p "$runtime"
while read -r hash file; do
  dest="$runtime/$file"
  if [[ ! -f "$dest" || "$(git hash-object "$dest")" != "$hash" ]]; then
    mkdir -p "$(dirname "$dest")"
    curl -fsSL --retry 3 "https://raw.githubusercontent.com/dkaraush/tinyasr/$rev/$file" -o "$dest.part"
    [[ "$(git hash-object "$dest.part")" == "$hash" ]] || { echo "Invalid $file" >&2; exit 1; }
    mv "$dest.part" "$dest"
  fi
done < native/tinyasr/runtime.lock
mkdir -p "$root/headers"
cp "$runtime/include/tinyasr.h" "$runtime/include/tinylid.h" "$root/headers/"
echo 'module CTinyASR { header "tinyasr.h" header "tinylid.h" export * }' > "$root/headers/module.modulemap"
build() {
  if ! cargo build --manifest-path "$runtime/Cargo.toml" --target-dir "$root/target" \
    --offline --release --features c-api --target "$1"; then
    cargo build --manifest-path "$runtime/Cargo.toml" --target-dir "$root/target" \
      --release --features c-api --target "$1"
  fi
}
case "$cmd" in
  mac)
    target=aarch64-apple-darwin
    build "$target"
    mkdir -p resources/bin
    swiftc -O -parse-as-library -target arm64-apple-macosx13.0 -I "$root/headers" \
      "$ios/TinyASRModels.swift" "$ios/TinyASRSpeech.swift" native/tinyasr/Helper.swift \
      "$root/target/$target/release/libtinyasr.a" -lz -o resources/bin/tinyasr-helper
    cp "$runtime/LICENSE" resources/bin/tinyasr-LICENSE
    cp native/tinyasr/THIRD_PARTY_LICENSES.txt resources/bin/tinyasr-THIRD_PARTY_LICENSES.txt
    ;;
  ios)
    xcrun --sdk iphoneos --show-sdk-path >/dev/null
    export IPHONEOS_DEPLOYMENT_TARGET=17.0
    build aarch64-apple-ios
    build aarch64-apple-ios-sim
    out="$ios/CTinyASR.xcframework"
    tmp="$(mktemp -d "$root/framework.XXXXXX")"
    xcodebuild -create-xcframework \
      -library "$root/target/aarch64-apple-ios/release/libtinyasr.a" -headers "$root/headers" \
      -library "$root/target/aarch64-apple-ios-sim/release/libtinyasr.a" -headers "$root/headers" \
      -output "$tmp/CTinyASR.xcframework"
    cp "$runtime/LICENSE" "$tmp/CTinyASR.xcframework/LICENSE"
    cp native/tinyasr/THIRD_PARTY_LICENSES.txt "$tmp/CTinyASR.xcframework/THIRD_PARTY_LICENSES.txt"
    rm -rf "$out"
    mv "$tmp/CTinyASR.xcframework" "$out"
    ;;
  *) echo 'Usage: scripts/build-tinyasr.sh [mac|ios]' >&2; exit 2 ;;
esac
