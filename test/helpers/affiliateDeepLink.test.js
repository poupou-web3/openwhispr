const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const os = require("node:os");

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { app: { getPath: () => os.tmpdir() }, net: {} };
  if (parent?.filename.endsWith("affiliateLinks.js") && request === "./tokenStore") {
    return { getState: () => ({ token: null, generation: 0 }) };
  }
  if (parent?.filename.endsWith("affiliateLinks.js") && request === "./accountScopeBinding") {
    return {
      read: () => null,
      resolveActiveAccountScope: () => null,
      hashToken: (value) => value,
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { configuration, capture } = require("../../src/helpers/affiliateLinks");
Module._load = originalLoad;

test("affiliate deep links are ignored in this offline fork", () => {
  assert.equal(configuration(), null);
  assert.equal(
    capture("openwhispr://affiliate?link=https://try.openwhispr.com/alice&dub_id=123", "openwhispr"),
    false
  );
  assert.equal(capture("openwhispr://affiliate?dub_id=abc", "openwhispr"), false);
});
