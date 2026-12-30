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
const { configuration, parseLink, parseArrival, capture } = require("../../src/helpers/affiliateLinks");
Module._load = originalLoad;

test("affiliate tracking is hard-disabled regardless of environment variables", () => {
  const prevEnabled = process.env.OPENWHISPR_AFFILIATE_ENABLED;
  const prevDomain = process.env.OPENWHISPR_AFFILIATE_DOMAIN;
  try {
    process.env.OPENWHISPR_AFFILIATE_ENABLED = "true";
    process.env.OPENWHISPR_AFFILIATE_DOMAIN = "try.openwhispr.com";
    assert.equal(configuration(), null);
  } finally {
    if (prevEnabled === undefined) delete process.env.OPENWHISPR_AFFILIATE_ENABLED;
    else process.env.OPENWHISPR_AFFILIATE_ENABLED = prevEnabled;
    if (prevDomain === undefined) delete process.env.OPENWHISPR_AFFILIATE_DOMAIN;
    else process.env.OPENWHISPR_AFFILIATE_DOMAIN = prevDomain;
  }
});

test("affiliate link parsers remain strict when invoked directly", () => {
  assert.equal(
    parseLink("https://try.openwhispr.com/creator", "try.openwhispr.com"),
    "https://try.openwhispr.com/creator"
  );
  assert.equal(parseLink("https://evil.example/creator", "try.openwhispr.com"), null);
  assert.equal(
    parseArrival("openwhispr://affiliate?link=https://evil.example/x", "openwhispr", "try.openwhispr.com"),
    null
  );
  assert.equal(
    capture("openwhispr://affiliate?link=https://try.openwhispr.com/creator", "openwhispr"),
    false
  );
});
