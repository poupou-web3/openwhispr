#!/usr/bin/env node
// Builds an Apple Silicon macOS app bundle (dist/mac-arm64/OpenWhispr.app) for
// local testing without a paid Apple Developer account or optional sidecar downloads.
// Signs the bundle inside-out with a local code-signing cert ("OpenWhispr Local Dev"
// or LOCAL_MAC_SIGN_IDENTITY) when available, otherwise ad-hoc ("-"), so macOS TCC
// binds Accessibility permissions to com.gizmolabs.openwhispr instead of raw Electron.
//
// Options:
//   --compile-only            Compile Apple Silicon native helpers only.
//   --install                 Install the signed bundle into --dest (default /Applications)
//                             and remove the duplicate dist/mac-arm64/OpenWhispr.app copy.
//   --install-only            Skip building/signing and install the existing dist bundle.
//   --dest <dir>              Destination directory for --install/--install-only (or --dest=<dir>).
//   --open                    Launch the installed or built app bundle when finished.
//   --no-reset-accessibility  Skip resetting stale TCC Accessibility entries on ad-hoc installs.

const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const projectRoot = path.resolve(__dirname, "..");
const assetsCarPath = path.join(projectRoot, "src", "assets", "Assets.car");
const entitlementsPath = path.join(projectRoot, "resources", "mac", "entitlements.mac.plist");
const appBundlePath = path.join(projectRoot, "dist", "mac-arm64", "OpenWhispr.app");
const binDir = path.join(appBundlePath, "Contents", "Resources", "bin");
const expectedBundleId = "com.gizmolabs.openwhispr";
const DEFAULT_LOCAL_CERT_NAME = "OpenWhispr Local Dev";
const DEFAULT_INSTALL_DIR = "/Applications";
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

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function parseArgs(argv) {
  const options = {
    compileOnly: false,
    install: false,
    installOnly: false,
    destDir: DEFAULT_INSTALL_DIR,
    open: false,
    resetAccessibility: true,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--compile-only") {
      options.compileOnly = true;
    } else if (arg === "--install") {
      options.install = true;
    } else if (arg === "--install-only") {
      options.installOnly = true;
      options.install = true;
    } else if (arg === "--open") {
      options.open = true;
    } else if (arg === "--no-reset-accessibility") {
      options.resetAccessibility = false;
    } else if (arg === "--dest") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        console.error("[build-mac-local] --dest requires a directory path.");
        process.exit(1);
      }
      options.destDir = next;
      i++;
    } else if (arg.startsWith("--dest=")) {
      const value = arg.slice("--dest=".length);
      if (!value) {
        console.error("[build-mac-local] --dest requires a non-empty directory path.");
        process.exit(1);
      }
      options.destDir = value;
    } else {
      console.error(`[build-mac-local] Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (options.compileOnly && (options.install || options.installOnly || options.open)) {
    console.error(
      "[build-mac-local] --compile-only cannot be combined with --install, --install-only, or --open."
    );
    process.exit(1);
  }

  return options;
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
      sleepMs(delayMs);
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

  verifyAppSignature(appPath);
  console.log(
    `[build-mac-local] Verified signature: Identifier=${expectedBundleId}, bound Info.plist, sealed resources.`
  );
}

function verifyAppSignature(targetPath) {
  execFileSync("codesign", ["--verify", "--deep", "--strict", targetPath], { stdio: "inherit" });
  const inspect = spawnSync("codesign", ["-dvv", targetPath], { encoding: "utf8" });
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
  return {
    isAdHoc: details.includes("Signature=adhoc"),
    details,
  };
}

function isProcessRunning() {
  const check = spawnSync("pgrep", ["-x", "OpenWhispr"], { stdio: "ignore" });
  return check.status === 0;
}

function quitRunningApp() {
  if (!isProcessRunning()) return;
  console.log("[build-mac-local] Quitting running OpenWhispr...");
  spawnSync("osascript", ["-e", `tell application id "${expectedBundleId}" to quit`], {
    stdio: "ignore",
  });
  for (let i = 0; i < 10; i++) {
    sleepMs(200);
    if (!isProcessRunning()) return;
  }
  spawnSync("pkill", ["-x", "OpenWhispr"], { stdio: "ignore" });
  sleepMs(300);
}

function installAppBundle(srcAppPath, destDir, { isAdHoc, resetAccessibility }) {
  const resolvedDestDir = path.resolve(destDir);
  const destAppPath = path.join(resolvedDestDir, path.basename(srcAppPath));
  const isSamePath = path.resolve(destAppPath) === path.resolve(srcAppPath);
  const isApplicationsInstall =
    resolvedDestDir === "/Applications" ||
    resolvedDestDir === path.join(os.homedir(), "Applications");

  if (isApplicationsInstall) {
    quitRunningApp();
  }

  try {
    fs.mkdirSync(resolvedDestDir, { recursive: true });
    if (!isSamePath) {
      fs.rmSync(destAppPath, { recursive: true, force: true });
      execFileSync("ditto", [srcAppPath, destAppPath], { stdio: "inherit" });
      spawnSync("xattr", ["-dr", "com.apple.quarantine", destAppPath], { stdio: "ignore" });
    }
  } catch (err) {
    console.error(
      `[build-mac-local] Failed to install app bundle to ${destAppPath}: ${err.message}`
    );
    console.error(
      `[build-mac-local] The built bundle is still intact at ${srcAppPath}. You can retry with --dest "$HOME/Applications" or run: sudo ditto "${srcAppPath}" "${destAppPath}"`
    );
    process.exit(1);
  }

  const sigInfo = verifyAppSignature(destAppPath);
  if (!isSamePath) {
    fs.rmSync(srcAppPath, { recursive: true, force: true });
  }

  const adHoc = isAdHoc ?? sigInfo.isAdHoc;
  if (isApplicationsInstall && adHoc && resetAccessibility) {
    console.log(
      `[build-mac-local] Resetting stale Accessibility entry for ${expectedBundleId} (ad-hoc signature changed)...`
    );
    try {
      spawnSync("tccutil", ["reset", "Accessibility", expectedBundleId], { stdio: "inherit" });
    } catch {
      // Best-effort only.
    }
    console.log(
      `[build-mac-local] Re-enable ${destAppPath} in System Settings → Privacy & Security → Accessibility when prompted.`
    );
    console.log(
      `[build-mac-local] Tip: create a self-signed "${DEFAULT_LOCAL_CERT_NAME}" code-signing certificate in Keychain Access to keep Accessibility permission across rebuilds.`
    );
  }

  return destAppPath;
}

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.error(
    `build-mac-local: requires Apple Silicon macOS (darwin/arm64), got ${process.platform}/${process.arch}`
  );
  process.exit(1);
}

const options = parseArgs(process.argv.slice(2));
let finalAppPath = appBundlePath;

if (options.installOnly) {
  if (!fs.existsSync(appBundlePath)) {
    console.error(
      `[build-mac-local] Missing built app bundle at ${appBundlePath}. Run "npm run build:mac:local" or "npm run install:mac:local" first.`
    );
    process.exit(1);
  }
  const { isAdHoc } = verifyAppSignature(appBundlePath);
  finalAppPath = installAppBundle(appBundlePath, options.destDir, {
    isAdHoc,
    resetAccessibility: options.resetAccessibility,
  });
  console.log(`[build-mac-local] Installed to: ${finalAppPath}`);
  console.log(`[build-mac-local] Launch with: open "${finalAppPath}"`);
} else {
  for (const script of MAC_COMPILE_SCRIPTS) {
    console.log(`[build-mac-local] npm run ${script}`);
    run("npm", ["run", script]);
  }

  if (options.compileOnly) {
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

  if (options.install) {
    finalAppPath = installAppBundle(appBundlePath, options.destDir, {
      isAdHoc: signingIdentity === "-",
      resetAccessibility: options.resetAccessibility,
    });
    console.log(
      `[build-mac-local] Installed locally signed Apple Silicon app (${signingIdentity === "-" ? "ad-hoc" : signingIdentity}) to: ${finalAppPath}`
    );
    console.log(`[build-mac-local] Launch with: open "${finalAppPath}"`);
  } else {
    console.log(
      `[build-mac-local] Built locally signed Apple Silicon app (${signingIdentity === "-" ? "ad-hoc" : signingIdentity}): ${appBundlePath}`
    );
    console.log("[build-mac-local] Install to /Applications with: npm run install:mac:local");
    console.log("[build-mac-local] Launch with: open dist/mac-arm64/OpenWhispr.app");
  }
}

if (options.open) {
  execFileSync("open", [finalAppPath], { stdio: "inherit" });
}
