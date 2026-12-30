#!/usr/bin/env node
// Builds an unsigned Apple Silicon macOS app bundle (dist/mac-arm64/OpenWhispr.app)
// for local testing without a paid Apple Developer account or optional sidecar downloads.

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "..");
const assetsCarPath = path.join(projectRoot, "src", "assets", "Assets.car");
const appBundlePath = path.join(projectRoot, "dist", "mac-arm64", "OpenWhispr.app");
const binDir = path.join(appBundlePath, "Contents", "Resources", "bin");
const REQUIRED_PACKAGED_BINARIES = [
  "tinyasr-helper",
  "whisper-server-darwin-arm64",
  "sherpa-onnx-ws-darwin-arm64",
  path.join("llama", "llama-server-darwin-arm64"),
];

const MAC_DOWNLOAD_SCRIPTS = [
  "download:whisper-cpp",
  "download:sherpa-onnx",
  "download:llama-server",
  "download:whisper-vad-model",
];

const MAC_COMPILE_SCRIPTS = [
  "compile:tinyasr",
  "compile:globe",
  "compile:fast-paste",
  "compile:text-monitor",
  "compile:meeting-chat",
  "compile:media-remote",
  "compile:mediaremote-adapter",
  "compile:mic-listener",
  "compile:managed-policy",
  "compile:calendar-listener",
  "compile:audio-tap",
  "compile:window-bounds",
  "compile:app-launcher",
  "compile:macos-desktop-agent",
  "compile:mac-icon",
];

function run(command, args, extraEnv = {}) {
  execFileSync(command, args, {
    cwd: projectRoot,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
}

function runWithRetry(command, args, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      run(command, args);
      return;
    } catch (err) {
      if (attempt === attempts) throw err;
      const delayMs = attempt * 2000;
      console.warn(
        `[build-mac-local] Attempt ${attempt}/${attempts} failed for ${command} ${args.join(" ")}; retrying in ${delayMs}ms...`
      );
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error(
    `build-mac-local: requires Apple Silicon macOS (darwin/arm64), got ${process.platform}/${process.arch}`
  );
  process.exit(1);
}

const compileOnly = process.argv.includes("--compile-only");

for (const script of MAC_COMPILE_SCRIPTS) {
  console.log(`[build-mac-local] npm run ${script}`);
  run("npm", ["run", script]);
}

if (compileOnly) {
  console.log("[build-mac-local] Apple Silicon native helpers compiled.");
  process.exit(0);
}

for (const script of MAC_DOWNLOAD_SCRIPTS) {
  console.log(`[build-mac-local] npm run ${script}`);
  runWithRetry("npm", ["run", script]);
}

console.log("[build-mac-local] npm run build:renderer");
run("npm", ["run", "build:renderer"]);

const builderArgs = [
  "electron-builder",
  "--mac",
  "--arm64",
  "--dir",
  "-c.mac.identity=null",
  "-c.mac.notarize=false",
];

if (!fs.existsSync(assetsCarPath)) {
  console.warn(
    "[build-mac-local] src/assets/Assets.car not found (full Xcode actool unavailable); using icon.icns fallback."
  );
  builderArgs.push("-c.mac.extraResources=[]");
}

console.log(`[build-mac-local] npx ${builderArgs.join(" ")}`);
run("npx", builderArgs, { CSC_IDENTITY_AUTO_DISCOVERY: "false" });

for (const relPath of REQUIRED_PACKAGED_BINARIES) {
  const fullPath = path.join(binDir, relPath);
  if (!fs.existsSync(fullPath)) {
    console.error(`[build-mac-local] Missing packaged helper: ${fullPath}`);
    process.exit(1);
  }
}

console.log(`[build-mac-local] Built unsigned Apple Silicon app: ${appBundlePath}`);
console.log("[build-mac-local] Launch with: open dist/mac-arm64/OpenWhispr.app");
