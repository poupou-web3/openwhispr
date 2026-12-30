#!/bin/bash
# Fetch only the runtime source, never the upstream repository's bundled weights.
set -euo pipefail
cd "$(dirname "$0")/.."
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
  cargo build --manifest-path "$runtime/Cargo.toml" --target-dir "$root/target" \
    --offline --release --features c-api --target "$1"
}
case "${1:-mac}" in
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
