const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const {
  validateProviderUrl,
  executeProviderHttpFetch,
  isStrictOfflineMode,
} = require("../../src/helpers/providerHttpProxy");
const { CONTROL_PANEL_CONFIG } = require("../../src/helpers/windowConfig");

test("CONTROL_PANEL_CONFIG enforces sandbox: true and webSecurity: true", () => {
  assert.equal(CONTROL_PANEL_CONFIG.webPreferences.nodeIntegration, false);
  assert.equal(CONTROL_PANEL_CONFIG.webPreferences.contextIsolation, true);
  assert.equal(CONTROL_PANEL_CONFIG.webPreferences.sandbox, true);
  assert.equal(CONTROL_PANEL_CONFIG.webPreferences.webSecurity, true);
});

test("providerHttpProxy blocks external hosts in Strict Offline Mode and allows loopback only", async () => {
  assert.equal(isStrictOfflineMode(), true);
  assert.equal(validateProviderUrl("http://127.0.0.1:8080/v1/models").hostname, "127.0.0.1");
  assert.equal(validateProviderUrl("http://localhost:11434/api/tags").hostname, "localhost");
  assert.throws(
    () => validateProviderUrl("https://api.openai.com/v1/models"),
    (err) => err.code === "STRICT_OFFLINE_BLOCKED"
  );
  assert.throws(() => validateProviderUrl("file:///etc/passwd"));
  assert.throws(() => validateProviderUrl("javascript:alert(1)"));
  assert.throws(() => validateProviderUrl("https://user:pass@example.com/"));

  let calledWith = null;
  const result = await executeProviderHttpFetch(
    {
      url: "https://api.openai.com/v1/models",
      method: "GET",
      headers: {
        Authorization: "Bearer sk-test",
        Cookie: "session=secret",
        Origin: "https://evil.example",
      },
    },
    {
      strictOffline: false,
      fetchImpl: async (url, init) => {
        calledWith = { url, init };
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    }
  );
  assert.equal(result.ok, true);
  assert.equal(calledWith.init.credentials, "omit");
  assert.equal(calledWith.init.headers.Cookie, undefined);
  assert.equal(calledWith.init.headers.Origin, undefined);
  assert.equal(calledWith.init.headers.Authorization, "Bearer sk-test");
});

test("index.html sets full restrictive CSP without third-party avatar/blob origins", () => {
  const html = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
  assert.match(html, /default-src 'self'/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /object-src 'none'/);
  assert.match(html, /base-uri 'self'/);
  assert.match(html, /form-action 'none'/);
  assert.doesNotMatch(html, /gravatar\.com|googleusercontent\.com|vercel-storage\.com/);
});

test("desktop telemetry, affiliate tracking, background updates, and remote registry polling are disabled by default", () => {
  const ipcHandlers = fs.readFileSync(path.join(ROOT, "src/helpers/ipcHandlers.js"), "utf8");
  assert.match(ipcHandlers, /this\.metaActivation = null;/);
  assert.match(ipcHandlers, /this\.productEvents = null;/);

  const mainJs = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  assert.match(mainJs, /setPermissionRequestHandler/);
  assert.match(mainJs, /setPermissionCheckHandler/);
  assert.match(mainJs, /will-attach-webview/);

  const windowManager = fs.readFileSync(path.join(ROOT, "src/helpers/windowManager.js"), "utf8");
  assert.match(windowManager, /this\.notificationWindow = win;\s*\n\s*this\.registerExternalLinkHandlers\(win\);/);

  const updater = fs.readFileSync(path.join(ROOT, "src/updater.js"), "utf8");
  assert.match(updater, /this\.autoUpdatesEnabled === true/);

  const registryLoader = fs.readFileSync(path.join(ROOT, "src/helpers/registryLoader.js"), "utf8");
  assert.match(registryLoader, /process\.env\.OPENWHISPR_MODEL_REGISTRY_MODE === "remote"/);

  const settingsStore = fs.readFileSync(path.join(ROOT, "src/stores/settingsStore.ts"), "utf8");
  assert.match(settingsStore, /useLocalWhisper:\s*readBoolean\("useLocalWhisper",\s*true\)/);
  assert.match(settingsStore, /autoUpdatesEnabled:\s*readBoolean\("autoUpdatesEnabled",\s*false\)/);
  assert.match(settingsStore, /readString\("transcriptionMode",\s*"local"\)/);

  const affiliateLinks = fs.readFileSync(path.join(ROOT, "src/helpers/affiliateLinks.js"), "utf8");
  assert.doesNotMatch(affiliateLinks, /OPENWHISPR_AFFILIATE_ENABLED/);
});
