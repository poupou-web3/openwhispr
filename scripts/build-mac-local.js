#!/usr/bin/env node
// Builds an Apple Silicon macOS app bundle (dist/mac-arm64/OpenWhispr.app) for
// local testing without a paid Apple Developer account or optional sidecar downloads.
// Signs the bundle inside-out with a local code-signing cert ("OpenWhispr Local Dev"
// or LOCAL_MAC_SIGN_IDENTITY) when available, otherwise ad-hoc ("-"), so macOS TCC
// binds Accessibility permissions to com.gizmolabs.openwhispr instead of raw Electron.

const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "..");
const assetsCarPath = path.join(projectRoot, "src", "assets", "Assets.car");
const entitlementsPath = path.join(projectRoot, "resources", "mac", "entitlements.mac.plist");
const appBundlePath = path.join(projectRoot, "dist", "mac-arm64", "OpenWhispr.app");
const binDir = path.join(appBundlePath, "Contents", "Resources", "bin");
const expectedBundleId = "com.gizmolabs.openwhispr";
const DEFAULT_LOCAL_CERT_NAME = "OpenWhispr Local Dev";
const MACH_O_MAGICS = new Set([
  0xfeedface, // MH_MAGIC (32-bit BE)
  0xcefaedfe, // MH_CIGAM (32-bit LE)
  0xfeedfacf, // MH_MAGIC_64 (64-bit BE)
  0xcffaedfe, // MH_CIGAM_64 (64-bit LE)
]);
const FAT_MAGICS = new Set([0xcafebabe, 0xbebafeca]);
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

function resolveSigningIdentity() {
  const override = process.env.LOCAL_MAC_SIGN_IDENTITY?.trim();
  if (override) return override;
  try {
    const out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (out.includes(`"${DEFAULT_LOCAL_CERT_NAME}"`)) {
      return DEFAULT_LOCAL_CERT_NAME;
    }
  } catch {
    // Fall back to ad-hoc signing when Keychain cannot be queried.
  }
  return "-";
}

function isMachOBinary(filePath) {
  let fd;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, header, 0, 8, 0);
    if (bytesRead < 4) return false;
    const magic = header.readUInt32BE(0);
    if (MACH_O_MAGICS.has(magic)) return true;
    if (FAT_MAGICS.has(magic) && bytesRead >= 8) {
      const nfatArch = magic === 0xcafebabe ? header.readUInt32BE(4) : header.readUInt32LE(4);
      return nfatArch >= 1 && nfatArch <= 20;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function isBundlePrimaryBinary(filePath, appPath, frameworks, nestedApps) {
  const fileName = path.basename(filePath);
  const parentDir = path.dirname(filePath);

  if (parentDir === path.join(appPath, "Contents", "MacOS")) {
    const outerName = path.basename(appPath, ".app");
    if (fileName === outerName) return true;
  }

  for (const appDir of nestedApps) {
    if (parentDir === path.join(appDir, "Contents", "MacOS")) {
      if (fileName === path.basename(appDir, ".app")) return true;
    }
  }

  for (const fwDir of frameworks) {
    const fwName = path.basename(fwDir, ".framework");
    if (fileName !== fwName) continue;
    if (parentDir === fwDir) return true;
    const versionsDir = path.join(fwDir, "Versions");
    if (path.dirname(parentDir) === versionsDir) return true;
  }

  return false;
}

function byDepthDesc(a, b) {
  return b.split(path.sep).length - a.split(path.sep).length;
}

function signAppBundle(appPath, identity, entitlements) {
  const contentsDir = path.join(appPath, "Contents");
  const frameworks = [];
  const nestedApps = [];
  const candidateFiles = [];

  const queue = [contentsDir];
  while (queue.length > 0) {
    const dir = queue.pop();
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.endsWith(".framework")) {
          frameworks.push(fullPath);
        } else if (entry.name.endsWith(".app")) {
          nestedApps.push(fullPath);
        }
        queue.push(fullPath);
      } else if (entry.isFile()) {
        candidateFiles.push(fullPath);
      }
    }
  }

  const machOFiles = candidateFiles.filter(
    (filePath) =>
      isMachOBinary(filePath) && !isBundlePrimaryBinary(filePath, appPath, frameworks, nestedApps)
  );

  const hasEntitlements = Boolean(entitlements && fs.existsSync(entitlements));
  const codesignItem = (targetPath, { withEntitlements = false } = {}) => {
    const args = ["--force", "--sign", identity, "--timestamp=none"];
    if (withEntitlements && hasEntitlements) {
      args.push("--entitlements", entitlements);
    }
    args.push(targetPath);
    execFileSync("codesign", args, { stdio: "inherit" });
  };

  const modeLabel = identity === "-" ? "ad-hoc (-)" : identity;
  console.log(
    `[build-mac-local] Signing app bundle (${modeLabel}): ${machOFiles.length} Mach-O file(s), ${frameworks.length} framework(s), ${nestedApps.length} nested app(s)`
  );

  // Sign strictly inside-out (deepest paths first in each phase).
  for (const filePath of machOFiles.sort(byDepthDesc)) {
    const isSharedLib = /\.(dylib|so|node)(\.|$)/i.test(filePath);
    codesignItem(filePath, { withEntitlements: !isSharedLib });
  }
  for (const fwPath of frameworks.sort(byDepthDesc)) {
    codesignItem(fwPath, { withEntitlements: false });
  }
  for (const nestedAppPath of nestedApps.sort(byDepthDesc)) {
    codesignItem(nestedAppPath, { withEntitlements: true });
  }
  codesignItem(appPath, { withEntitlements: true });

  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
  const inspect = spawnSync("codesign", ["-dvv", appPath], { encoding: "utf8" });
  const details = `${inspect.stdout || ""}${inspect.stderr || ""}`;
  if (inspect.status !== 0) {
    throw new Error(`codesign -dvv failed:\n${details}`);
  }
  if (!details.includes(`Identifier=${expectedBundleId}`)) {
    throw new Error(`Expected Identifier=${expectedBundleId}, got:\n${details}`);
  }
  if (details.includes("Info.plist=not bound") || !details.includes("Info.plist entries=")) {
    throw new Error(`Expected bound Info.plist in signature, got:\n${details}`);
  }
  if (details.includes("Sealed Resources=none")) {
    throw new Error(`Expected sealed resources in signature, got:\n${details}`);
  }
  console.log(`[build-mac-local] Verified signature: Identifier=${expectedBundleId}, bound Info.plist, sealed resources.`);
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

const signingIdentity = resolveSigningIdentity();
signAppBundle(appBundlePath, signingIdentity, entitlementsPath);

console.log(
  `[build-mac-local] Built locally signed Apple Silicon app (${signingIdentity === "-" ? "ad-hoc" : signingIdentity}): ${appBundlePath}`
);
console.log("[build-mac-local] Launch with: open dist/mac-arm64/OpenWhispr.app");
